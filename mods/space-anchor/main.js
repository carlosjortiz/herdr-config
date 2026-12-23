// A space's anchor tab: a mod pane, so a program exiting, a lost core terminal or a
// closed shell never leaves its space without tabs (Herdr closes a space with its
// last tab). my-tabs creates one per permanent space, keeps it first and refuses to
// close it. On top, one line: the space (its name and where it lives) and a search bar (F) that drops
// down the folder's closed sessions to resume, newest first or best match first for a query. Below, the
// tasks of the space's place
// (the folder and what is inside it) in five columns by stage, from
// backlog to done, each card with the status of the agent working on it; above them, the open agents
// that work on no task. The row at the bottom has New task (the create-task dialog), then a button per
// thing to open in a new tab: a shell and each installed agent, each with a letter key; in a narrow
// pane they show their icon and letter only. Props: { space }.
// With props { global: true } it is the global task board instead: the tasks of every place, each card
// saying where it belongs, shown by the layout's work-stack in place of the work area (my-brand's
// button). Esc, or focusing any pane, brings the work area back.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, Popover } from "gpui-base";
import { spaces, panes, focused, props, run, theme, shared, setShared, knownAgents, checking, exec, layout, home, openOverlay, settings } from "herdr";
import { norm, under, fold, age, shortFolder, agentIcon, heading, boardItems, taskBoard } from "./board.js";

// The code several mods use lives in mods/my-brand/lib, which publishes it on this object: a mod can't
// import another mod's files. `rev` is set once it is there.
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

// The agents list new-menu caches per machine ("" = this computer); reused so every
// anchor doesn't ask each machine's shell again.
const KNOWN = "new-menu.agents";
// board lists the sessions of Claude Code, Codex, Copilot and pi, each with its agent (a program key) and
// the arguments that resume it; an older board gave Claude's only, with neither.
const SESSION_AGENT = "claude";
const KANBAN_EVERY = 4000;
// Every live anchor's kanban comes from one `board agents` run for all their places, at most every
// KANBAN_EVERY: one process however many anchors are alive, and a hidden anchor's board stays current,
// so coming back to one shows its agents where they are. Shared by every copy (one VM).
const kanbans = globalThis[Symbol.for("herdr.spaceAnchor.kanbans.v1")] ??= { asked: new Map(), answers: new Map(), at: 0, since: 0 };
// An anchor that stopped asking (closed) drops out of the run after this long.
const ASKED_FOR = 10000;
// The height of the bottom row's buttons.
const BUTTON_H = 30;
// The session search at the end of the head: its widest and narrowest, and its bar's height, which its
// drop-down covers.
const SEARCH_W = 360;
const SEARCH_MIN = 200;
const SEARCH_H = 30;
// The search's key, never a launcher's.
const SEARCH_KEY = "f";

// The New task dialog (mods/create-task): a space's anchor sends its space; the global board picks one.
const newTask = (p) => openOverlay({ mod: "create-task", kind: "dialog", modal: true, width: 680, props: p });

// The layout's stack that holds the work area and the global board (layouts/my-main.json).
const WORK_STACK = "work-stack";
function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}
const boardShown = () => findNode(layout(), WORK_STACK)?.active === "board";
const backToWork = () => run("layout.select", { stack: WORK_STACK, child: "work" });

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

// Each launcher's key, in order: the first letter of its name that no earlier one took, else none.
function letters(names) {
  const taken = new Set([SEARCH_KEY]);
  return names.map((name) => {
    const key = [...fold(name)].find((ch) => ch >= "a" && ch <= "z" && !taken.has(ch)) ?? null;
    if (key) taken.add(key);
    return key;
  });
}

function kbd(t, label) {
  return h_flex().flex_none().h(18).min_w(18).px(5).items_center().justify_center().rounded(4).border(1)
    .border_color(t.border).bg(t.background).text_size(10.5).font_medium().text_color(t.muted).child(label);
}

export default class Anchor extends View {
  // The shared code (lib) comes with my-brand: a view made before it has loaded waits for it.
  init(props, cx) {
    if (lib.rev) return this.setup(props, cx);
    this.waiting = true;
    cx.spawn(async (cx) => {
      while (!lib.rev) await cx.sleep(50);
      await this.setup(props, cx);
      this.waiting = false;
      cx.notify();
    });
  }

  setup(_props, cx) {
    this.repo = null;
    this.repoFor = null;
    this.closed = [];
    this.query = "";
    this.sessionsFor = null;
    this.sessionsAt = 0;
    // The letter keys work while this handle has the keyboard; the search box takes it while you type.
    this.handle = cx.focus_handle();
    this.typing = false;
    this.searching = false;
    this.paneFocused = false;
    this.initProps = _props ?? null;
    this.shownAt = null;
    this.filter = "";
    this.showDiscarded = false; // the discarded tasks, in Done's place
    if (checking()) return;
    // The global board's parts. Its props may arrive after init, so the timers ask this.global each time.
    this.filterInput = InputState.new({ placeholder: "Filter by title or space…" });
    this.filterInput.on("change", (_e, cx) => { this.filter = this.filterInput.value(); cx.notify(); });
    this.filterInput.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.filterInput.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    // Shown: take the keyboard (Esc goes back) and note where the focus is; going to another space,
    // tab or pane while it shows brings the work area back (my-spaces and my-agents also do so).
    const focusAt = () => { const f = focused(); return `${f?.space ?? ""}|${f?.tab ?? ""}|${f?.pane ?? ""}`; };
    cx.timer.every(300, (cx) => {
      if (!this.global) return;
      const shown = boardShown();
      if (shown && this.shownAt === null) {
        this.shownAt = focusAt();
        cx.timer.after(0, () => this.handle.focus());
        this.refreshKanban(this.space(), cx);
      } else if (!shown) this.shownAt = null;
      else if (focusAt() !== this.shownAt) backToWork();
    });
    cx.timer.every(3000, (cx) => { if (this.global && boardShown()) this.refreshKanban(this.space(), cx); });
    // A change of the board makes the shared run's answers old: the next one reads it.
    cx.spawn((cx) => lib.board.onBoardChange(home().replace(/[\\/]+$/, "") + "/.agent-board", () => {
      kanbans.at = 0;
      const s = this.space();
      if (this.global ? boardShown() : s) this.refreshKanban(s, cx);
    }));
    if (this.global) return;
    this.input = InputState.new({ placeholder: "Search recent sessions…" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); cx.notify(); });
    this.input.on("submit", () => { const first = this.shown()[0]; if (first) this.resume(first); });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.refreshRepo(cx);
    cx.timer.every(3000, (cx) => {
      this.refreshRepo(cx);
      const s = this.space();
      if (s && !this.global) this.refreshKanban(s, cx);
    });
    // A hidden anchor doesn't render, so render can't see Herdr's focus leave its pane: notice it here,
    // or coming back to the space would not hand the keys to the anchor again.
    cx.timer.every(300, () => { if (this.paneFocused && focused()?.pane !== this.pane) this.paneFocused = false; });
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

  // A layout block's props may reach the copy after init: read them each time.
  get global() {
    return Boolean((props() ?? this.initProps)?.global);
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
        const all = (await lib.board.boardRead("view", { cwd: key })).sessions ?? [];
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

  // This computer's spaces only. Takes the shared run's latest answer for its place, and starts the
  // next run (for every anchor's place) when the last one is KANBAN_EVERY old. Render uses the answer
  // it takes right away, so it doesn't ask for another frame.
  // The global board asks for every place at once ("*").
  kanbanKey(s) {
    return this.global ? "*" : s && !s.machine ? place(s) : null;
  }

  refreshKanban(s, cx, rendering = false) {
    const key = this.kanbanKey(s);
    if (!key || checking()) return;
    const now = Date.now();
    kanbans.asked.set(key, now);
    if (this.takeKanban(key) && !rendering) cx.notify();
    // A run whose anchor closed mid-way never reports back: after the exec's own timeout, start over.
    if ((kanbans.since && now - kanbans.since < 25000) || (kanbans.answers.has(key) && now - kanbans.at < KANBAN_EVERY)) return;
    kanbans.since = now;
    cx.spawn(async (cx) => {
      for (const [where, at] of kanbans.asked) if (now - at > ASKED_FOR) kanbans.asked.delete(where);
      const places = [...kanbans.asked.keys()];
      try {
        const out = await lib.board.boardRead("agents", { cwd: places });
        const each = places.length > 1 ? out.places : { [places[0]]: out };
        for (const p of places) if (each[p]) kanbans.answers.set(p, { ...each[p], for: p, at: Date.now() });
      } catch (e) {
        console.log(`space-anchor: board agents failed: ${e}`);
      } finally {
        kanbans.since = 0;
        kanbans.at = Date.now();
        this.takeKanban(key);
        cx.notify();
      }
      // An anchor that first asked while this run was under way gets its own run now, not a tick later.
      if ([...kanbans.asked.keys()].some((p) => !places.includes(p))) this.refreshKanban(s, cx);
    });
  }

  // True when the shared runs have a newer answer for this place than the one shown.
  takeKanban(key) {
    const answer = kanbans.answers.get(key);
    if (!answer || answer === this.kanban) return false;
    this.kanban = answer;
    return true;
  }

  // The board of this place, or of every place on the global board: board.js draws it.
  tasksView(t, s) {
    if (s?.machine && !this.global) return div().flex_1().min_w(0).text_size(12).text_color(t.dim).child("Tasks list on this computer only.");
    const k = this.kanban;
    const items = k && k.for === this.kanbanKey(s) ? boardItems(k, { global: this.global }) : { tasks: [], loose: [] };
    return taskBoard(t, items, { global: this.global, filter: this.filter, now: k?.now ?? Date.now(), here: s?.id ?? null,
      discarded: { shown: this.showDiscarded, toggle: (cx) => { this.showDiscarded = !this.showDiscarded; cx.notify(); } } });
  }

  // The closed sessions, newest first, or with a query the ones that match, best first (newest on a tie).
  shown() {
    const q = this.query.trim();
    if (!q) return this.closed;
    return this.closed.map((x) => [score(x.name ?? "", q), x]).filter(([n]) => n > 0)
      .sort((a, b) => b[0] - a[0] || b[1].mtimeMs - a[1].mtimeMs).map(([, x]) => x);
  }

  // A closed session resumes in a new tab of this space, through session-loader, with its own agent.
  resume(x) {
    const s = this.space();
    if (!s) return;
    const name = (x.name ?? "session").slice(0, 40);
    this.searching = false;
    const args = x.resume ?? ["--resume", x.id];
    run("tab.new", { name, space: s.id, mod: "session-loader", props: { agent: x.agent ?? SESSION_AGENT, args, folder: place(s), name } });
  }

  // Open or close the session search; closed, the anchor's handle takes the keys back.
  setSearching(open, cx) {
    this.searching = open;
    if (open) this.input.focus();
    else this.handle.focus();
    cx.notify();
  }

  // A search bar over the folder's closed sessions. A click or F drops the list down over the board,
  // with the field where the bar was; typing narrows it, Enter resumes the first row, Esc closes it.
  search(t, s) {
    const loaded = !s.machine && this.closedFor === place(s);
    const now = Date.now();
    const rows = loaded ? this.shown() : [];
    const empty = s.machine ? "Sessions list on this computer only."
      : !loaded ? "Loading sessions…" : this.closed.length ? "No session matches." : "No closed sessions here yet.";
    const known = shared(KNOWN)?.[""] ?? [];
    const kind = (key) => known.find((a) => a.key === key && a.icon) ?? { icon: `icons/${key}.svg` };
    const row = (x) => h_flex().id(`anchor-session-${x.id}`).h(30).flex_none().px(8).gap(8).items_center().rounded(6)
      .cursor_pointer().hover((st) => st.bg(t.hover)).on_click(() => this.resume(x))
      .child(div().id(`anchor-session-agent-${x.id}`).flex_none().tooltip(x.agent ?? SESSION_AGENT).child(agentIcon(kind(x.agent ?? SESSION_AGENT), t.muted)))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(x.name ?? x.id))
      .when(x.total > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${x.done}/${x.total}`)))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(age(now - x.mtimeMs)));
    const icon = () => svg("mods/workspace-chrome/search.svg").size(12).flex_none().text_color(t.dim);
    const query = this.query.trim();
    const width = this.rowW ? Math.round(Math.min(SEARCH_W, Math.max(SEARCH_MIN, this.rowW * 0.3))) : SEARCH_W;
    const bar = h_flex().id("anchor-search").w(width).h(SEARCH_H).px(8).gap(8).items_center().rounded(7).border(1)
      .border_color(t.input).bg(t.background).cursor_pointer().hover((st) => st.border_color(t.accent))
      .child(icon())
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(query ? t.foreground : t.dim).child(query || "Search recent sessions…"))
      .when(loaded && width >= 280, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${this.closed.length} closed`)))
      .child(kbd(t, "F"));
    return Popover.new("anchor-search-pop").anchor("top_right").open(this.searching)
      .on_open_change((open, cx) => this.setSearching(open, cx))
      .trigger(bar)
      .content(v_flex().id("anchor-search-drop").w(SEARCH_W).mt(-SEARCH_H).rounded(7).border(1).border_color(t.accent).bg(t.background)
        .text_color(t.foreground).shadow_lg()
        .child(h_flex().h(SEARCH_H - 2).flex_none().px(7).gap(8).items_center().border_b(1).border_color(t.border)
          .child(icon())
          .child(Input.new(this.input).flex_1().h_full().text_size(12.5).text_color(t.foreground))
          .child(kbd(t, "Esc")))
        .child(rows.length
          ? v_flex().id("anchor-sessions").max_h(380).p(4).overflow_y_scroll().gap(1).children(rows.map(row))
          : div().px(12).py(8).text_size(12).text_color(t.dim).child(empty))
        .when(rows.length > 0, (el) => el.child(div().px(12).py(6).border_t(1).border_color(t.border).text_size(11).text_color(t.dim).child("Enter resumes the first"))));
  }

  // The space's name after its workspace › parent spaces; parents are links to their space.
  title(t, s, parents, root) {
    const wsId = (shared("space.workspace") ?? {})[root.id]?.ws;
    const ws = (Array.isArray(shared("workspaces")) ? shared("workspaces") : []).find((w) => w.id === wsId);
    const sep = () => div().flex_none().text_color(t.dim).child("›");
    const crumbs = [];
    if (ws) crumbs.push(h_flex().min_w(0).gap(5).items_center().text_color(t.dim)
      .child(svg("mods/workspace-chrome/layers.svg").size(12).flex_none()).child(div().min_w(0).truncate().child(ws.name)), sep());
    parents.forEach((p) => crumbs.push(div().id(`anchor-up-${p.id}`).min_w(0).truncate().text_color(t.muted).cursor_pointer()
      .hover((st) => st.text_color(t.foreground)).on_click(() => run("space.select", { id: p.id })).child(p.name), sep()));
    return h_flex().gap(7).items_center().min_w(0).text_size(12.5)
      .child(svg("mods/space-anchor/anchor.svg").size(14).flex_none().text_color(t.dim))
      .children(crumbs)
      .child(div().id("anchor-name").min_w(0).truncate().text_size(18).font_semibold().text_color(t.foreground).tooltip(s.name).child(s.name));
  }

  // A linked worktree's space belongs to its repo's main checkout, as the sidebar nests it: the first
  // space of the same machine whose place is in the main checkout, not in a worktree kept inside it.
  mainSpace(s) {
    const repo = this.repoFor === this.repoKey(s) ? this.repo : null;
    if (!repo?.worktree) return null;
    return spaces().find((x) => x.id !== s.id && (x.machine ?? "") === (s.machine ?? "") && under(place(x), repo.root)
      && !/[\\/]\.worktrees([\\/]|$)/.test(place(x) ?? "")) ?? null;
  }

  // Where the space lives, on one line: the repo by name (outside a repo, the folder; the full path is a
  // tooltip) and the branch. A linked worktree names instead the space it was made from, as a link to
  // it, else its main checkout's folder.
  location(t, s, parent) {
    // git answers for the place it was asked about; a stale answer is not shown.
    const repo = this.repoFor === this.repoKey(s) ? this.repo : null;
    const branch = s.branch ?? repo?.branch;
    const item = (id, icon, label, tip, color) => h_flex().id(id).gap(7).items_center().min_w(0)
      .child(svg(icon).size(13).flex_none().text_color(t.dim))
      .child(div().min_w(0).truncate().text_color(color).child(label))
      .when(Boolean(tip), (el) => el.tooltip(tip));
    const where = repo?.worktree
      ? h_flex().id("anchor-worktree").min_w(0).h(26).pl(9).pr(3).gap(7).items_center().rounded(13).border(1)
        .border_color(t.accent + "40").bg(t.accent + "14")
        .child(svg("mods/workspace-chrome/git-compare.svg").size(13).flex_none().text_color(t.accent))
        .child(div().flex_none().text_color(t.muted).child("Worktree of"))
        .child(parent
          ? h_flex().id("anchor-main").min_w(0).h(20).px(8).items_center().rounded(10).bg(t.accent + "26").cursor_pointer()
            .hover((st) => st.bg(t.accent + "40")).on_click(() => run("space.select", { id: parent.id }))
            .child(div().min_w(0).truncate().font_medium().text_color(t.foreground).child(parent.name))
          : div().min_w(0).pr(6).truncate().font_medium().text_color(t.foreground).child(repo.root.split(/[\\/]/).pop()))
      : repo ? item("anchor-path", "mods/workspace-chrome/folder.svg", repo.root.split(/[\\/]/).pop(), shortFolder(repo.root), t.muted)
      : item("anchor-path", "mods/workspace-chrome/folder.svg", shortFolder(place(s)), null, t.muted);
    return h_flex().min_w(0).gap(16).items_center().text_size(12.5)
      .child(where)
      .when(Boolean(branch), (el) => el.child(item("anchor-branch", "mods/workspace-chrome/git-branch.svg", branch, branch, t.foreground)));
  }

  // A shell and each installed agent, to open in a new tab of the space, each with its letter key.
  launchers(t, s) {
    const here = place(s);
    const folder = here ? { folder: here } : {};
    const all = [
      { id: "shell", name: "Shell", icon: svg("icons/shell.svg").size(16).flex_none().text_color(t.muted), open: () => run("tab.new", { space: s.id, mod: "session-loader", props: folder }) },
      ...(shared(KNOWN)?.[s.machine ?? ""] ?? []).filter((a) => a.installed && a.agent).map((a) => ({
        id: a.key, name: a.name, icon: agentIcon(a, t.muted, 16), open: () => run("tab.new", { name: a.name, space: s.id, mod: "session-loader", props: { argv: a.run, agent: a.key, name: a.name, ...folder } }),
      })),
      ...(s.machine ? [] : [{ id: "task", name: "New task", icon: svg("mods/workspace-chrome/plus.svg").size(16).flex_none().text_color(t.muted), open: () => newTask({ space: s.id }) }]),
    ];
    const keys = letters(all.map((l) => l.name));
    return all.map((l, i) => ({ ...l, key: keys[i] }));
  }

  // A launcher in the bottom row: its icon, its name unless `short`, and its letter.
  button(t, l, short) {
    const task = l.id === "task";
    const name = !short || task;
    return h_flex().id(`anchor-new-${l.id}`).flex_none().h(BUTTON_H).pl(8).pr(6).gap(7).items_center().rounded(7).border(1)
      .border_color(task ? t.accent : t.border).bg(task ? t.selected : t.raised).cursor_pointer().hover((st) => st.bg(t.hover)).on_click(() => l.open())
      .when(!name, (el) => el.tooltip(l.name))
      .child(l.icon)
      .when(name, (el) => el.child(div().flex_none().text_size(12.5).font_medium().text_color(t.foreground).child(l.name)))
      .when(Boolean(l.key), (el) => el.child(kbd(t, l.key.toUpperCase())));
  }

  // The bottom row: New task | the shell | the agents. The names go when they don't fit in one line.
  launchRow(t, launchers) {
    const task = launchers.filter((l) => l.id === "task");
    const shell = launchers.filter((l) => l.id === "shell");
    const agents = launchers.filter((l) => l.id !== "task" && l.id !== "shell");
    // About what each button takes with its name (7.5 a letter), its gap and the lines between groups.
    const needed = launchers.reduce((sum, l) => sum + 68 + l.name.length * 7.5, 40);
    const short = Boolean(this.rowW) && this.rowW < needed;
    const line = () => div().flex_none().w(1).h(20).mx(4).bg(t.border);
    const groups = [task, shell, agents].filter((g) => g.length);
    return h_flex().id("anchor-keys").flex_none().w_full().pt(10).gap(6).items_center().flex_wrap().border_t(1).border_color(t.border)
      .children(groups.flatMap((g, i) => [...(i ? [line()] : []), ...g.map((l) => this.button(t, l, short))]));
  }

  // With the anchor's handle on the keyboard, a launcher's letter opens it and F goes to the search;
  // Escape in the search gives the keyboard back.
  key(e, cx, launchers) {
    if (e.key === "escape" && (this.typing || this.searching)) {
      this.typing = false;
      this.setSearching(false, cx);
      cx.stop_propagation();
      return;
    }
    const { control, alt, platform } = e.modifiers;
    if (!this.handle.is_focused() || control || alt || platform || e.is_held) return;
    const launcher = launchers.find((l) => l.key === e.key);
    if (e.key === SEARCH_KEY) this.setSearching(true, cx);
    else if (launcher) launcher.open();
    else return;
    cx.stop_propagation();
  }

  // Herdr focuses the anchor's pane without giving its handle the keyboard. Take it once each time the
  // pane gains Herdr's focus, not every frame, so a popup or field that takes the keyboard later keeps it.
  claimKeys(s, cx) {
    const tabs = new Set((s.tabs ?? []).map((c) => c.id));
    this.pane = panes().find((p) => p.mod === "space-anchor" && tabs.has(p.tab))?.pane;
    const mine = Boolean(this.pane) && focused()?.pane === this.pane;
    const free = () => !this.typing && !this.handle.is_focused();
    if (mine && !this.paneFocused && free()) {
      const pane = this.pane;
      // After this render: focus() throws during render, and a spawn body runs right away.
      cx.timer.after(0, () => { if (focused()?.pane === pane && free()) this.handle.focus(); });
    }
    this.paneFocused = mine;
  }

  // The global board: a header with the count and the filter, then the same board as an anchor's.
  renderGlobal(t, s, cx) {
    this.refreshKanban(s, cx, true);
    const count = this.kanban?.for === "*" ? (this.kanban.tasks ?? []).length : 0;
    return v_flex().id("task-board").size_full().p(26).gap(16).bg(t.background)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        if (this.typing) { this.typing = false; this.handle.focus(); } else backToWork();
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().flex_none().gap(10).items_center()
        .child(div().flex_none().text_size(22).font_semibold().text_color(t.foreground).child("All tasks"))
        .child(div().flex_none().px(5).py(1).rounded(4).border(1).border_color(t.border).text_size(10).text_color(t.muted).child(String(count)))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child("every workspace · done ones for a week"))
        .when(Boolean(this.filterInput), (el) => el.child(h_flex().w(260).h(30).flex_none().px(8).gap(8).items_center().rounded(7).border(1)
          .border_color(this.typing ? t.accent : t.input).bg(t.background)
          .child(svg("mods/workspace-chrome/search.svg").size(12).flex_none().text_color(t.dim))
          .child(Input.new(this.filterInput).flex_1().h_full().text_size(12.5).text_color(t.foreground))))
        .child(h_flex().id("board-new-task").flex_none().h(30).px(10).gap(6).items_center().rounded(7).border(1).border_color(t.border).bg(t.raised)
          .cursor_pointer().hover((st) => st.bg(t.hover)).on_click(() => newTask({ global: true, space: s?.id }))
          .child(svg("mods/workspace-chrome/plus.svg").size(12).flex_none().text_color(t.muted))
          .child(div().text_size(12.5).text_color(t.foreground).child("New task")))
        .child(h_flex().flex_none().gap(5).items_center().text_size(11.5).text_color(t.dim).child(kbd(t, "Esc")).child("back to work")))
      // Stretched: an h_flex centers its children, and the columns' lists fill their box, so a centered
      // board was one card tall.
      .child(h_flex().flex_1().min_h(0).w_full().items_stretch().child(this.tasksView(t, s)));
  }

  render(cx) {
    if (this.waiting) return div();
    const t = theme();
    const s = this.space();
    if (this.global) return this.renderGlobal(t, s, cx);
    if (!s) return div().size_full().bg(t.background);
    this.refreshSessions(s, cx);
    this.refreshKanban(s, cx, true);
    this.claimKeys(s, cx);
    const parents = ancestors(s);
    const parent = parents[parents.length - 1] ?? this.mainSpace(s);
    const launchers = this.launchers(t, s);
    // One line with the space and the session search, then the tasks, which take the whole width and the
    // rest of the height, then the launchers.
    return v_flex().id("anchor").size_full().px(24).py(14).gap(14).bg(t.background)
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx, launchers))
      .child(h_flex().id("anchor-head").flex_none().w_full().h(SEARCH_H).gap(12).items_center()
        .on_size_change((size, cx) => {
          const width = Math.floor(size.width / (settings().zoom || 1));
          if (width === this.rowW) return;
          this.rowW = width;
          cx.notify();
        })
        .child(this.title(t, s, parents, parents[0] ?? parent ?? s))
        .child(div().flex_none().w(1).h(20).bg(t.border))
        .child(this.location(t, s, parent))
        .child(div().flex_1())
        .when(Boolean(this.input), (el) => el.child(div().flex_none().child(this.search(t, s)))))
      .child(h_flex().id("anchor-body").flex_1().min_h(0).items_stretch()
        .child(this.tasksView(t, s)))
      .child(this.launchRow(t, launchers));
  }
}
