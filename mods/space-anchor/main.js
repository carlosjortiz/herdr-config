// A space's anchor tab: a mod pane, so a program exiting, a lost core terminal or a
// closed shell never leaves its space without tabs (Herdr closes a space with its
// last tab). my-tabs creates one per permanent space, keeps it first and refuses to
// close it. Below, a kanban of the agents open in the space's place (the folder and what is inside it,
// as the Tasks panel's To do box counts it), each in the column `board agents` gives from its tasks.
// Above it, the folder's closed sessions to resume: the five most recent, or the five that best match a
// search. Props: { space }.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { spaces, panes, agents, props, run, theme, home, shared, setShared, knownAgents, checking, exec } from "herdr";

// The agents list new-menu caches per machine ("" = this computer); reused so every
// anchor doesn't ask each machine's shell again.
const KNOWN = "new-menu.agents";
// The Tasks panel's source: `board view` lists the Claude sessions of a folder.
const BOARD = "D:/personal/agent-plugins/board/board.mjs";
const RECENT = 5;
// board lists Claude Code sessions only, and they resume with it.
const SESSION_AGENT = "claude";
// The kanban's columns, in order, by the stage `board agents` gives each agent.
const COLUMNS = [["backlog", "Backlog"], ["todo", "To do"], ["progress", "In progress"], ["review", "In review"], ["done", "Done"]];
const KANBAN_EVERY = 4000;

// One spelling per folder, as board compares them: lowercase, backslashes, no trailing separator.
const norm = (p) => String(p ?? "").replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
const under = (p, root) => { const a = norm(p), r = norm(root); return r !== "" && (a === r || a.startsWith(r + "\\")); };

// Lowercase without accents, so "pagina" finds "Página".
const fold = (text) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// How well a session's name matches the query: every word must appear; a word that starts the
// name or one of its words counts more, and the whole query as typed counts most. 0 is no match.
function score(name, query) {
  const text = fold(name);
  const words = fold(query).split(/\s+/).filter(Boolean);
  let total = 0;
  for (const w of words) {
    const at = text.indexOf(w);
    if (at < 0) return 0;
    total += at === 0 ? 3 : new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text) ? 2 : 1;
  }
  return total + (words.length > 1 && text.includes(fold(query).trim()) ? 2 : 0);
}

function age(ms) {
  if (ms < 3600000) return Math.max(1, Math.floor(ms / 60000)) + "m ago";
  if (ms < 86400000) return Math.floor(ms / 3600000) + "h ago";
  return Math.floor(ms / 86400000) + "d ago";
}

function shortFolder(path) {
  if (!path) return "~";
  const h = home();
  return path === h ? "~" : path.startsWith(h) ? "~" + path.slice(h.length) : path;
}

// Where a space is now: its first terminal's live folder (the anchor pane has none),
// else the folder it was made in. Same rule as Herdr's own naming and my-menu.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// Parent spaces from the top, through my-spaces' "subspaces" map (child id -> parent id).
function ancestors(s) {
  const subs = shared("subspaces") ?? {};
  const byId = new Map(spaces().map((x) => [x.id, x]));
  const out = [];
  const seen = new Set([s.id]);
  for (let id = subs[s.id]; id && !seen.has(id); id = subs[id]) {
    seen.add(id);
    const parent = byId.get(id);
    if (!parent) break;
    out.unshift(parent);
  }
  return out;
}

// git prints C:/x/y on Windows; show paths the way the rest of the app does.
function nativePath(p) {
  return /^[A-Za-z]:\//.test(p) ? p.replace(/\//g, "\\") : p;
}

async function git(args, cwd, on) {
  const r = await exec("git", args, { cwd, on, timeout: 5000 });
  return r.code === 0 ? r.stdout.trim() : null;
}

// null outside a repo; else the main checkout's path, the branch, and for a linked
// worktree its own path.
async function checkout(folder, on) {
  const top = await git(["rev-parse", "--show-toplevel"], folder, on);
  if (!top) return null;
  const common = await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], folder, on);
  const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"], folder, on);
  const linked = Boolean(common) && common !== `${top}/.git`;
  return {
    root: nativePath(linked ? common.replace(/\/\.git$/, "") : top),
    branch: branch && branch !== "HEAD" ? branch : null,
    worktree: linked ? nativePath(top) : null,
  };
}

function agentIcon(a, color) {
  if (!a.icon) return null;
  return a.tint ? svg(a.icon).size(14).flex_none().text_color(color) : image(a.icon).size(14).flex_none();
}

export default class Anchor extends View {
  init(_props, cx) {
    this.repo = null;
    this.repoFor = null;
    this.closed = [];
    this.query = "";
    this.sessionsFor = null;
    this.sessionsAt = 0;
    if (checking()) return;
    this.input = InputState.new({ placeholder: "Search recent sessions…" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); cx.notify(); });
    this.input.on("submit", () => { const first = this.shown()[0]; if (first) this.resume(first); });
    this.refreshRepo(cx);
    cx.timer.every(3000, (cx) => {
      this.refreshRepo(cx);
      const s = this.space();
      if (s) this.refreshKanban(s, cx);
    });
    const space = this.space();
    const where = space?.machine ?? "";
    if (shared(KNOWN)?.[where]) return;
    cx.spawn(async (cx) => {
      try {
        const found = await knownAgents({ on: space?.machine ?? null });
        setShared(KNOWN, { ...(shared(KNOWN) ?? {}), [where]: found });
      } catch (e) {
        console.log(`space-anchor: agent check failed: ${e}`);
      }
      cx.notify();
    });
  }

  space() {
    return spaces().find((x) => x.id === props()?.space) ?? spaces().find((x) => x.active);
  }

  repoKey(s) {
    return s ? `${s.machine ?? ""}|${place(s)}` : null;
  }

  // Runs git only when the space's place changed; the timer just notices that.
  refreshRepo(cx) {
    const s = this.space();
    const key = this.repoKey(s);
    if (!key || key === this.repoFor) return;
    this.repoFor = key;
    this.repo = null;
    cx.spawn(async (cx) => {
      const found = await checkout(place(s), s.machine).catch(() => null);
      if (this.repoFor === key) this.repo = found;
      cx.notify();
    });
  }

  // board view runs only while the anchor shows (render asks), at most every 15 s per folder.
  // It reads this computer's sessions, so a space on another machine lists none.
  // The last list board gave for a folder shows at once (localStorage, shared by every anchor); board
  // then replaces it.
  refreshSessions(s, cx) {
    const key = s.machine ? null : place(s);
    if (!key || checking()) return;
    if (key !== this.closedFor) {
      try {
        const kept = JSON.parse(localStorage.getItem(`sessions:${key}`) ?? "null");
        if (Array.isArray(kept)) { this.closed = kept; this.closedFor = key; }
      } catch {}
    }
    if (this.sessionsBusy) return;
    if (key === this.sessionsFor && Date.now() - this.sessionsAt < 15000) return;
    this.sessionsBusy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [BOARD, "view", "--cwd", key], { timeout: 20000 });
        if (r.code !== 0) throw new Error(r.stderr || `exit ${r.code}`);
        const all = JSON.parse(r.stdout).sessions ?? [];
        this.closed = all.filter((x) => !x.running).sort((a, b) => b.mtimeMs - a.mtimeMs);
        this.closedFor = key;
        localStorage.setItem(`sessions:${key}`, JSON.stringify(this.closed));
      } catch (e) {
        console.log(`space-anchor: sessions failed: ${e}`);
        if (this.closedFor !== key) { this.closed = []; this.closedFor = key; }
      } finally {
        this.sessionsFor = key;
        this.sessionsAt = Date.now();
        this.sessionsBusy = false;
        cx.notify();
      }
    });
  }

  // board agents runs while the anchor shows, at most every 4 s; this computer's spaces only.
  refreshKanban(s, cx) {
    const key = s.machine ? null : place(s);
    if (!key || this.kanbanBusy || checking()) return;
    if (key === this.kanban?.for && Date.now() - this.kanban.at < KANBAN_EVERY) return;
    this.kanbanBusy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [BOARD, "agents", "--cwd", key], { timeout: 20000 });
        if (r.code === 0) this.kanban = { ...JSON.parse(r.stdout), for: key, at: Date.now() };
        else console.log(`space-anchor: board agents failed: ${r.stderr}`);
      } catch (e) {
        console.log(`space-anchor: board agents failed: ${e}`);
      } finally {
        this.kanbanBusy = false;
        cx.notify();
      }
    });
  }

  // Herdr's open agents inside the place (by their pane's folder, or because board places their
  // session there, as for a worktree kept elsewhere), each with its board entry and column.
  cards(s) {
    const k = this.kanban;
    if (!k || k.for !== place(s)) return [];
    const byTerminal = new Map(k.agents.filter((x) => x.terminal).map((x) => [x.terminal, x]));
    const paneOf = new Map(panes().filter((p) => p.terminal).map((p) => [p.terminal, p]));
    return agents().filter((a) => byTerminal.has(a.address) || k.scope.roots.some((r) => under(paneOf.get(a.address)?.cwd, r)))
      .map((a) => {
        const entry = byTerminal.get(a.address) ?? null;
        return { agent: a, pane: paneOf.get(a.address) ?? null, entry, stage: entry?.stage ?? "backlog" };
      })
      .sort((x, y) => y.agent.seq - x.agent.seq);
  }

  card(t, c, root) {
    const { agent: a, pane: p, entry: e } = c;
    const named = (x) => (x && !/^\d+$/.test(x) ? x : null);
    const name = e?.name || p?.name || named(a.tab_name) || a.title || a.program?.name || a.address;
    const cwd = p?.cwd || e?.cwd;
    // A folder inside the place reads relative to it; the place itself by its name.
    const clean = (cwd ?? "").replace(/[\\/]+$/, "");
    const folder = !cwd || !under(cwd, root) ? shortFolder(cwd) : clean.slice(norm(root).length + 1) || clean.split(/[\\/]/).pop();
    const mark = a.status === "working" ? svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)
      : a.status === "blocked" ? svg("mods/tasks/icons/wait.svg").size(12).flex_none().text_color(t.blocked)
      : a.status === "done" ? svg("mods/tasks/icons/check.svg").size(12).flex_none().text_color(t.done) : null;
    const task = e?.task;
    // A request with no plan yet has no goal: what the agent is doing stands in for it.
    const work = task ? `${task.id} ${task.title}` : e?.goal || e?.activity || (e ? "No tasks yet" : "No board");
    return v_flex().id(`anchor-card-${a.address}`).p(9).gap(5).rounded(8).border(1).border_color(t.border).bg(t.raised)
      .cursor_pointer().hover((st) => st.bg(t.hover)).on_click(() => run("pane.focus", { terminal: a.address }))
      .child(h_flex().gap(7).items_center().min_w(0)
        .when(Boolean(a.program?.icon), (el) => el.child(agentIcon(a.program, t.muted)))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(name))
        .when(Boolean(mark), (el) => el.child(mark)))
      .child(h_flex().gap(6).items_center().min_w(0).text_size(11).text_color(t.dim)
        .child(svg("mods/workspace-chrome/folder.svg").size(11).flex_none())
        .child(div().min_w(0).truncate().child(folder))
        .when(Boolean(p?.branch), (el) => el
          .child(svg("mods/workspace-chrome/git-branch.svg").size(11).flex_none())
          .child(div().flex_none().max_w(110).truncate().child(p.branch))))
      .child(h_flex().gap(6).items_center().min_w(0).text_size(11)
        .when(Boolean(e?.total), (el) => el.child(div().flex_none().text_color(t.muted).child(`${e.done}/${e.total}`)))
        .child(div().flex_1().min_w(0).truncate()
          .text_color(task?.status === "blocked" ? t.blocked : task ? t.foreground : t.dim).child(work)));
  }

  kanbanView(t, s) {
    const cards = this.cards(s);
    const root = this.kanban?.scope?.node ?? norm(place(s));
    const column = ([key, title]) => {
      const mine = cards.filter((c) => c.stage === key);
      return v_flex().id(`anchor-col-${key}`).flex_1().min_w(0).min_h(0).rounded(10).border(1).border_color(t.border).overflow_hidden()
        .child(h_flex().h(32).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
          .child(div().flex_none().font_semibold().text_size(12).text_color(t.foreground).child(title))
          .child(div().flex_none().px(5).py(1).rounded(4).border(1).border_color(t.border).text_size(10).text_color(t.muted).child(String(mine.length))))
        .child(div().flex_1().min_h(0).relative()
          .child(v_flex().id(`anchor-list-${key}`).absolute().inset_0().overflow_y_scroll().p(6).gap(6).children(mine.map((c) => this.card(t, c, root))))
          .child(Scrollbar.vertical(`anchor-list-${key}`).absolute().inset_0()));
    };
    return h_flex().id("anchor-kanban").flex_1().min_h(0).w_full().px(14).gap(8).items_stretch().children(COLUMNS.map(column));
  }

  // The five most recent closed sessions, or with a query the five best matches (newest first on a tie).
  shown() {
    const q = this.query.trim();
    if (!q) return this.closed.slice(0, RECENT);
    return this.closed.map((x) => [score(x.name ?? "", q), x]).filter(([n]) => n > 0)
      .sort((a, b) => b[0] - a[0] || b[1].mtimeMs - a[1].mtimeMs).slice(0, RECENT).map(([, x]) => x);
  }

  // A closed session resumes in a new tab of this space, through session-loader, as the Tasks panel does.
  resume(x) {
    const s = this.space();
    if (!s) return;
    const name = (x.name ?? "session").slice(0, 40);
    run("tab.new", { name, space: s.id, mod: "session-loader", props: { agent: SESSION_AGENT, args: ["--resume", x.id], folder: place(s), name } });
  }

  // A search box over the folder's closed sessions; Enter resumes the first row. The list keeps the
  // height of five rows however many there are, so the cards keep their height.
  // The box and the rows' space show at once, before board answers, so the card never changes shape.
  recent(t, s) {
    if (!this.input) return null;
    const loaded = !s.machine && this.closedFor === place(s);
    const now = Date.now();
    const rows = loaded ? this.shown() : [];
    const empty = s.machine ? "Sessions list on this computer only."
      : !loaded ? "Loading sessions…" : this.closed.length ? "No session matches." : "No closed sessions here yet.";
    const kind = (shared(KNOWN)?.[""] ?? []).find((a) => a.key === SESSION_AGENT);
    const row = (x) => h_flex().id(`anchor-session-${x.id}`).h(30).px(8).gap(8).items_center().rounded(6)
      .cursor_pointer().hover((st) => st.bg(t.hover)).on_click(() => this.resume(x))
      .child(agentIcon(kind ?? { icon: `icons/${SESSION_AGENT}.svg` }, t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(x.name ?? x.id))
      .when(x.total > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${x.done}/${x.total}`)))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(age(now - x.mtimeMs)));
    return v_flex().gap(1)
      .child(h_flex().h(30).mb(4).px(8).gap(8).items_center().rounded(7).border(1).border_color(t.input).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(12).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(12.5).text_color(t.foreground)))
      .child(v_flex().h(RECENT * 30 + (RECENT - 1)).gap(1).children(rows.map(row))
        .when(!rows.length, (el) => el.child(div().px(8).py(6).text_size(12).text_color(t.dim).child(empty))));
  }

  // Workspace › parent spaces, above the name; parents are links to their space.
  lineage(t, s) {
    const parents = ancestors(s);
    const root = parents[0] ?? s;
    const wsId = (shared("space.workspace") ?? {})[root.id]?.ws;
    const ws = (Array.isArray(shared("workspaces")) ? shared("workspaces") : []).find((w) => w.id === wsId);
    if (!ws && !parents.length) return null;
    const sep = () => div().flex_none().text_color(t.dim).child("›");
    const crumbs = [];
    if (ws) crumbs.push(h_flex().flex_none().gap(5).items_center().text_color(t.dim)
      .child(svg("mods/workspace-chrome/layers.svg").size(12)).child(ws.name));
    parents.forEach((p) => {
      if (crumbs.length) crumbs.push(sep());
      crumbs.push(div().id(`anchor-up-${p.id}`).flex_none().text_color(t.muted)
        .hover((st) => st.text_color(t.foreground)).on_click(() => run("space.select", { id: p.id })).child(p.name));
    });
    return h_flex().gap(6).items_center().text_size(12).children(crumbs);
  }

  // Where the space is, a line each: the repo by name (outside a repo, the folder), the branch, and
  // for a linked worktree its folder. Full paths are tooltips.
  location(t, s) {
    // git answers for the place it was asked about; a stale answer is not shown.
    const repo = this.repoFor === this.repoKey(s) ? this.repo : null;
    const branch = s.branch ?? repo?.branch;
    const row = (id, icon, label, tip, color) => h_flex().id(id).gap(7).items_center().min_w(0)
      .child(svg(icon).size(13).flex_none().text_color(t.dim))
      .child(div().min_w(0).truncate().text_color(color).child(label))
      .when(Boolean(tip), (el) => el.tooltip(tip));
    return v_flex().min_w(0).gap(6).text_size(12)
      .child(repo
        ? row("anchor-path", "mods/workspace-chrome/folder.svg", repo.root.split(/[\\/]/).pop(), shortFolder(repo.root), t.muted)
        : row("anchor-path", "mods/workspace-chrome/folder.svg", shortFolder(place(s)), null, t.muted))
      .when(Boolean(branch), (el) => el.child(row("anchor-branch", "mods/workspace-chrome/git-branch.svg", branch, branch, t.foreground)))
      .when(Boolean(repo?.worktree), (el) => el.child(
        row("anchor-worktree", "mods/workspace-chrome/git-compare.svg", repo.worktree.split(/[\\/]/).pop(), shortFolder(repo.worktree), t.muted)));
  }

  render(cx) {
    const t = theme();
    const s = this.space();
    if (!s) return div().size_full().bg(t.background);
    this.refreshSessions(s, cx);
    this.refreshKanban(s, cx);
    const recent = this.recent(t, s);
    const here = place(s);
    const folder = here ? { folder: here } : {};
    const lineage = this.lineage(t, s);
    const launchers = (shared(KNOWN)?.[s.machine ?? ""] ?? []).filter((a) => a.installed && a.agent);
    const card = (id, icon, title, note, ...body) => v_flex().id(id).flex_1().min_w(0).p(12).gap(10)
      .rounded(10).border(1).border_color(t.border).bg(t.raised)
      .child(h_flex().gap(6).items_center().text_size(11).text_color(t.dim)
        .child(svg(icon).size(12).flex_none())
        .child(div().flex_1().font_semibold().child(title))
        .when(Boolean(note), (el) => el.child(div().flex_none().child(note))))
      .children(body);
    const button = (id, icon, label, onClick) =>
      h_flex().id(id).h(32).px(12).gap(8).items_center().rounded(7).border(1).border_color(t.border)
        .bg(t.background).text_size(12.5).text_color(t.foreground).hover((st) => st.bg(t.hover))
        .on_click(onClick).when(Boolean(icon), (el) => el.child(icon)).child(label);
    // Three cards (where the space is, a new agent, a closed session to resume), then the kanban,
    // which takes the rest of the height and scrolls.
    return v_flex().size_full().gap(12).py(12).bg(t.background)
      .child(h_flex().id("anchor-head").flex_none().w_full().px(14).gap(8).items_stretch()
        .child(card("anchor-space", "mods/space-anchor/anchor.svg", "Space", null,
          ...(lineage ? [lineage] : []),
          div().id("anchor-name").truncate().text_size(15).font_semibold().text_color(t.foreground).tooltip(s.name).child(s.name),
          this.location(t, s)))
        .child(card("anchor-new", "mods/workspace-chrome/plus.svg", "New", null,
          h_flex().flex_wrap().gap(8)
            .child(button("anchor-shell", svg("icons/shell.svg").size(14).flex_none().text_color(t.muted), "Shell",
              () => run("tab.new", { space: s.id, ...folder })))
            .children(launchers.map((a) => button(`anchor-${a.key}`, agentIcon(a, t.muted), a.name,
              () => run("tab.new", { name: a.name, space: s.id, argv: a.run, ...folder }))))))
        .child(card("anchor-resume", "mods/workspace-chrome/clock.svg", "Resume",
          !s.machine && this.closedFor === place(s) ? `${this.closed.length} closed` : null, ...(recent ? [recent] : []))))
      .child(s.machine ? div().flex_1() : this.kanbanView(t, s));
  }
}
