// A space's anchor tab: a mod pane, so a program exiting, a lost core terminal or a
// closed shell never leaves its space without tabs (Herdr closes a space with its
// last tab). my-tabs creates one per permanent space, keeps it first and refuses to
// close it. On top, the space (its name and where it lives) beside a tile per thing to open in a new
// tab: a shell and each installed agent, each with a letter key. Below, the tasks of the space's place
// (the folder and what is inside it, as the Tasks panel counts it) in five columns by stage, from
// backlog to done, each card with the status of the agent working on it; above them, the open agents
// that work on no task. Beside them the folder's closed sessions to resume, newest first or best match
// first for a search (F). Props: { space }.
// With props { global: true } it is the global task board instead: the tasks of every place, each card
// saying where it belongs, shown by the layout's work-stack in place of the work area (my-brand's
// button). Esc, or focusing any pane, brings the work area back.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { spaces, panes, agents, terminals, focused, props, run, theme, home, shared, setShared, knownAgents, checking, exec, openOverlay, layout } from "herdr";

// Claude Code reports working while only its in-process sub-agents run. Its Stop hook labels the
// terminal main=free (scripts/claude-main.mjs): that reads done, then idle once my-agents has
// listed it in shared "main.seen". Kept in step with mainFree in my-agents.
const mainFree = () => {
  const seen = new Set(shared("main.seen") ?? []);
  return new Map(terminals().filter((x) => x.labels?.main === "free").map((x) => [x.address, seen.has(x.address) ? "idle" : "done"]));
};

// The agents list new-menu caches per machine ("" = this computer); reused so every
// anchor doesn't ask each machine's shell again.
const KNOWN = "new-menu.agents";
// The Tasks panel's source: `board view` lists the Claude sessions of a folder.
const BOARD = "D:/personal/agent-plugins/board/board.mjs";
// board lists Claude Code sessions only, and they resume with it.
const SESSION_AGENT = "claude";
// The task columns, in order: the stage `board agents` gives, its title, its icon's color, what it says empty.
const COLUMNS = [
  ["backlog", "Backlog", "muted", "Nothing put off"],
  ["todo", "To do", "green", "Nothing taken"],
  ["progress", "In progress", "working", "Nothing in progress"],
  ["review", "Review", "green", "Nothing in review"],
  ["done", "Done", "done", "Nothing done this week"],
];
// The stages a session works in.
const OPEN_STAGES = ["todo", "progress", "review"];
const KANBAN_EVERY = 4000;
// Every live anchor's kanban comes from one `board agents` run for all their places, at most every
// KANBAN_EVERY: one process however many anchors are alive, and a hidden anchor's board stays current,
// so coming back to one shows its agents where they are. Shared by every copy (one VM).
const kanbans = globalThis[Symbol.for("herdr.spaceAnchor.kanbans.v1")] ??= { asked: new Map(), answers: new Map(), at: 0, since: 0 };
// An anchor that stopped asking (closed) drops out of the run after this long.
const ASKED_FOR = 10000;
// A launcher tile's height; the head fits two rows of them.
const TILE = 40;
// The search's key, never a launcher's.
const SEARCH_KEY = "f";

// One spelling per folder, as board compares them: lowercase, backslashes, no trailing separator.
const norm = (p) => String(p ?? "").replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
const under = (p, root) => { const a = norm(p), r = norm(root); return r !== "" && (a === r || a.startsWith(r + "\\")); };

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

// A space avatar's color, as my-spaces draws it from shared "space.colors". Kept in step with MARK there.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
// A top-level space's type icon replaces its letter (my-spaces' TYPE_ICONS, read from shared "space.types").
const TYPE_ICONS = { devspace: "brain", code: "code", test: "flask", docs: "book" };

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

// Where a folder belongs in Herdr, as the sidebar shows it: the space of this computer whose place
// holds it (the deepest), and above it its parent spaces (a worktree's is the space of its checkout)
// and its workspace. { top, chain, workspace } or null when no space holds it.
function belonging(cwd) {
  let best = null, depth = -1;
  for (const s of spaces()) {
    const at = s.machine ? null : place(s);
    if (at && under(cwd, at) && norm(at).length > depth) { best = s; depth = norm(at).length; }
  }
  if (!best) return null;
  let chain = [...ancestors(best), best];
  const tree = /^(.*?)\\\.worktrees(\\|$)/.exec(norm(place(best)));
  if (tree && chain.length === 1) {
    const main = belonging(tree[1]);
    if (main) chain = [...main.chain, best];
  }
  const top = chain[0];
  const wsId = (shared("space.workspace") ?? {})[top.id]?.ws;
  const workspace = (Array.isArray(shared("workspaces")) ? shared("workspaces") : []).find((w) => w.id === wsId)?.name ?? null;
  return { top, chain, workspace };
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

function agentIcon(a, color, size = 14) {
  if (!a.icon) return null;
  return a.tint ? svg(a.icon).size(size).flex_none().text_color(color) : image(a.icon).size(size).flex_none();
}

// A task read in a dialog (the task-detail mod): what was written about it, where it came from, and
// a way to the agent working on it.
function openTask(task, entry) {
  openOverlay({ mod: "task-detail", kind: "dialog", width: 540, height: 460, props: { task, agent: entry?.terminal ? { name: entry.name, terminal: entry.terminal } : null } });
}

function stageIcon(t, stage, size = 13) {
  const color = (COLUMNS.find(([key]) => key === stage) ?? COLUMNS[0])[2];
  return svg(`mods/space-anchor/icons/stage-${stage}.svg`).size(size).flex_none().text_color(color === "green" ? t.ansi10 || t.ansi2 : t[color]);
}

// An agent's status as the Agents panel draws it (my-agents' status()): working spins, blocked asks
// for you, later is a clock, idle a ring, done a dot. Kept in step with my-agents.
function agentMark(t, status) {
  if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
  if (status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
  if (status === "later") return svg("mods/workspace-chrome/clock.svg").size(12).mx(1).flex_none().text_color(t.ansi10 || t.ansi2);
  if (status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
  if (status === "done") return div().size(7).mx(3).flex_none().rounded(4).bg(t.done);
  return null;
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

function heading(t, text) {
  return div().flex_none().text_size(11).font_semibold().text_color(t.dim).child(text);
}

export default class Anchor extends View {
  init(_props, cx) {
    this.repo = null;
    this.repoFor = null;
    this.closed = [];
    this.query = "";
    this.sessionsFor = null;
    this.sessionsAt = 0;
    // The letter keys work while this handle has the keyboard; the search box takes it while you type.
    this.handle = cx.focus_handle();
    this.typing = false;
    this.paneFocused = false;
    this.global = Boolean(props()?.global);
    this.filter = "";
    if (checking()) return;
    if (this.global) {
      this.filterInput = InputState.new({ placeholder: "Filter by title or space…" });
      this.filterInput.on("change", (_e, cx) => { this.filter = this.filterInput.value(); cx.notify(); });
      this.filterInput.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
      this.filterInput.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
      // Shown: take the keyboard (Esc goes back) and note the focused pane; focusing another pane
      // (a space in the sidebar, an agent) brings the work area back.
      cx.timer.every(300, (cx) => {
        const shown = boardShown();
        if (shown && !this.shownAt) {
          this.shownAt = focused()?.pane ?? "";
          cx.timer.after(0, () => this.handle.focus());
          this.refreshKanban(this.space(), cx);
        } else if (!shown) this.shownAt = null;
        else if ((focused()?.pane ?? "") !== this.shownAt) backToWork();
      });
      cx.timer.every(3000, (cx) => { if (boardShown()) this.refreshKanban(this.space(), cx); });
      return;
    }
    this.input = InputState.new({ placeholder: "Search recent sessions…" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); cx.notify(); });
    this.input.on("submit", () => { const first = this.shown()[0]; if (first) this.resume(first); });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.refreshRepo(cx);
    cx.timer.every(3000, (cx) => {
      this.refreshRepo(cx);
      const s = this.space();
      if (s) this.refreshKanban(s, cx);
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
        const r = await exec("node", [BOARD, "agents", ...places.flatMap((p) => ["--cwd", p])], { timeout: 20000 });
        if (r.code === 0) {
          const out = JSON.parse(r.stdout);
          const each = places.length > 1 ? out.places : { [places[0]]: out };
          for (const p of places) if (each[p]) kanbans.answers.set(p, { ...each[p], for: p, at: Date.now() });
        } else console.log(`space-anchor: board agents failed: ${r.stderr}`);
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

  // The place's tasks, each with the board entry and Herdr agent of the open session working on it, and
  // the open agents of the place that work on no task: those board knows with no task, and Herdr's
  // agents inside the place board doesn't know (another program, a session without hooks).
  board(s) {
    const k = this.kanban;
    if (!k || k.for !== this.kanbanKey(s)) return { tasks: [], loose: [] };
    const free = mainFree();
    const live = new Map(agents().map((a) => [a.address, { ...a, status: (a.status === "working" && free.get(a.address)) || a.status }]));
    const paneOf = new Map(panes().filter((p) => p.terminal).map((p) => [p.terminal, p]));
    const bySession = new Map(k.agents.map((x) => [x.sessionId, x]));
    const at = (terminal) => ({ agent: terminal ? live.get(terminal) ?? null : null, pane: terminal ? paneOf.get(terminal) ?? null : null });
    // A done task's session may have moved on: only an open task shows its agent.
    const tasks = (k.tasks ?? []).map((task) => {
      const entry = task.session?.open && OPEN_STAGES.includes(task.stage) ? bySession.get(task.session.id) ?? null : null;
      return { task, entry, ...at(entry?.terminal ?? (task.session?.open ? task.session.terminal : null)) };
    });
    const known = new Set(k.agents.map((x) => x.terminal).filter(Boolean));
    const loose = [
      ...k.agents.filter((x) => !x.work).map((entry) => ({ entry, ...at(entry.terminal) })),
      ...[...live.values()].filter((a) => !known.has(a.address) && (this.global || k.scope.roots.some((r) => under(paneOf.get(a.address)?.cwd, r))))
        .map((a) => ({ entry: null, agent: a, pane: paneOf.get(a.address) ?? null })),
    ];
    return { tasks, loose };
  }

  // A task: its stage, title and the status of the agent on it; its id, issue and pull request; the
  // session working on it; where it is (branch, or how it ended) and the session's steps; why it waits.
  taskCard(t, { task, entry, agent }) {
    const now = this.kanban?.now ?? Date.now();
    const mark = agent ? agentMark(t, agent.status) : null;
    // A chip does its own thing, never the card's: a page (issue, pull request) opens in the browser,
    // the id opens the task.
    const chip = (id, icon, label, color, open = null, tip = null) => h_flex().id(id).flex_none().h(18).px(6).gap(4).items_center().rounded(9).bg(t.hover)
      .text_size(10.5).text_color(t.muted)
      .when(Boolean(open), (el) => el.cursor_pointer().hover((st) => st.bg(t.border).text_color(t.foreground)).when(Boolean(tip), (c) => c.tooltip(tip))
        .on_click((_e, cx) => { cx.stop_propagation(); open(cx); }))
      .when(Boolean(icon), (el) => el.child(svg(icon).size(10).flex_none().text_color(color)))
      .child(label);
    const prState = task.pr?.state ? ` · ${task.pr.state.toLowerCase()}` : "";
    const where = task.stage === "done"
      ? `${task.pr ? "PR merged" : task.merged ? `merged into ${task.merged}` : "done"} · ${age(now - (task.doneAt ?? now))}`
      : task.stage === "backlog" ? task.detail ?? `put off ${age(now - task.stageAt)}` : task.branch ?? "";
    const steps = entry?.total ? `${entry.done}/${entry.total}` : null;
    const waiting = task.session && !task.session.open && OPEN_STAGES.includes(task.stage);
    const focus = entry?.terminal ?? null;
    const page = (url) => (url ? (cx) => cx.open_url(url) : null);
    // The card opens the task: its issue when it has one, else the task itself.
    return v_flex().id(`anchor-task-${task.id}`).p(9).gap(6).rounded(8).border(1).border_color(t.border).bg(t.raised)
      .cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => (task.issue?.url ? cx.open_url(task.issue.url) : openTask(task, entry)))
      .when(this.global, (el) => el.child(this.lineageRow(t, task.cwd)))
      .child(h_flex().gap(7).items_center().min_w(0)
        .child(stageIcon(t, task.stage))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(task.title))
        .when(Boolean(mark), (el) => el.child(mark)))
      .child(h_flex().gap(5).flex_wrap().min_w(0)
        .child(chip(`anchor-task-${task.id}-id`, null, task.id, null, () => openTask(task, entry), "Open the task"))
        .when(Boolean(task.issue), (el) => el.child(chip(`anchor-task-${task.id}-issue`, "mods/space-anchor/icons/issue.svg", `#${task.issue.number}`, t.ansi10 || t.ansi2, page(task.issue.url), task.issue.url)))
        .when(Boolean(task.pr), (el) => el.child(chip(`anchor-task-${task.id}-pr`, "mods/space-anchor/icons/pull-request.svg", `PR #${task.pr.number}${prState}`, t.muted, page(task.pr.url), task.pr.url))))
      // The agent's row goes to the agent.
      .when(Boolean(entry), (el) => el.child(h_flex().id(`anchor-task-${task.id}-agent`).gap(6).items_center().min_w(0).text_size(11).text_color(t.dim)
        .when(Boolean(focus), (row) => row.cursor_pointer().hover((st) => st.text_color(t.foreground)).tooltip("Go to the agent")
          .on_click((_e, cx) => { cx.stop_propagation(); run("pane.focus", { terminal: focus }); }))
        .when(Boolean(agent?.program?.icon), (row) => row.child(agentIcon(agent.program, t.muted, 11)))
        .child(div().min_w(0).truncate().text_color(t.muted).child(entry.name))))
      .when(waiting, (el) => el.child(div().text_size(11).text_color(t.dim).child("Its session is closed")))
      .when(Boolean(where) || Boolean(steps), (el) => el.child(h_flex().gap(6).items_center().min_w(0).text_size(11).text_color(t.dim)
        .when(Boolean(task.branch) && !["done", "backlog"].includes(task.stage), (row) => row.child(svg("mods/workspace-chrome/git-branch.svg").size(11).flex_none()))
        .child(div().flex_1().min_w(0).truncate().child(where))
        .when(Boolean(steps), (row) => row.child(div().flex_none().text_color(t.muted).child(steps)))))
      .when(Boolean(task.pause), (el) => el.child(h_flex().px(7).py(5).gap(6).items_start().rounded(6).bg(t.working + "17")
        .text_size(11).text_color(t.working)
        .child(svg("mods/space-anchor/icons/pause.svg").size(11).flex_none().mt(2))
        .child(div().flex_1().min_w(0).child(`Paused · ${task.pause.reason}`))));
  }

  // An open agent with no task: its name and status, its steps and what it works on.
  looseCard(t, { entry, agent, pane }) {
    const named = (x) => (x && !/^\d+$/.test(x) ? x : null);
    const name = entry?.name || pane?.name || named(agent?.tab_name) || agent?.title || agent?.program?.name || entry?.sessionId || agent?.address;
    const mark = agent ? agentMark(t, agent.status) : null;
    // A request with no plan yet has no goal: what the agent is doing stands in for it.
    const work = entry?.goal || entry?.activity || (entry ? "No plan yet" : "No board");
    const focus = entry?.terminal ?? agent?.address ?? null;
    return v_flex().id(`anchor-loose-${focus ?? entry?.sessionId}`).w(250).h(54).flex_none().px(10).py(8).gap(4).justify_center()
      .rounded(8).border(1).border_dashed().border_color(t.border).bg(t.raised)
      .when(Boolean(focus), (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click(() => run("pane.focus", { terminal: focus })))
      .when(this.global, (el) => el.h(72).child(this.lineageRow(t, entry?.cwd ?? pane?.cwd)))
      .child(h_flex().gap(7).items_center().min_w(0)
        .when(Boolean(agent?.program?.icon), (row) => row.child(agentIcon(agent.program, t.muted, 12)))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(name))
        .when(Boolean(mark), (row) => row.child(mark)))
      .child(h_flex().gap(6).items_center().min_w(0).text_size(11).text_color(t.dim)
        .when(Boolean(entry?.total), (row) => row.child(div().flex_none().text_color(t.muted).child(`${entry.done}/${entry.total}`)))
        .child(div().flex_1().min_w(0).truncate().child(work)));
  }

  // Where a card belongs, style B: the top space's avatar as the sidebar draws it, then workspace › space ›
  // subspace (a worktree by its branch). A folder no space holds shows as a path.
  lineageRow(t, cwd) {
    const b = cwd ? belonging(cwd) : null;
    const row = h_flex().gap(5).items_center().min_w(0).text_size(11).text_color(t.dim);
    if (!b) return row.child(div().min_w(0).truncate().child(shortFolder(cwd)));
    const color = (shared("space.colors") ?? {})[b.top.id] ?? "ansi6";
    const type = (shared("space.types") ?? {})[b.top.id];
    const avatar = h_flex().size(14).flex_none().rounded(4).items_center().justify_center()
      .bg(color.startsWith("#") ? color : MARK[color] ?? t[color])
      .child(TYPE_ICONS[type] ? svg(`mods/my-spaces/icons/${TYPE_ICONS[type]}.svg`).size(9).text_color("#ffffff")
        : div().text_size(9).font_semibold().text_color("#ffffff").child([...(b.top.name || "?")][0].toUpperCase()));
    const sep = () => div().flex_none().text_color(t.border).child("›");
    const parts = b.chain.map((sp) => {
      const tree = /\\\.worktrees\\/.test(norm(place(sp)));
      return h_flex().gap(4).items_center().min_w(0).text_color(t.muted)
        .when(tree, (el) => el.child(svg("mods/workspace-chrome/git-branch.svg").size(10).flex_none()))
        .child(div().min_w(0).truncate().child(sp.name));
    });
    return row.child(avatar)
      .when(Boolean(b.workspace), (el) => el.child(div().flex_none().child(b.workspace)).child(sep()))
      .children(parts.flatMap((part, i) => (i ? [sep(), part] : [part])));
  }

  // The global board's filter: a task or agent whose title, id or place holds every word.
  matches(text, cwd) {
    const words = fold(this.filter).split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const b = cwd ? belonging(cwd) : null;
    const hay = fold([text, b?.workspace, ...(b?.chain ?? []).map((x) => x.name), cwd].filter(Boolean).join(" "));
    return words.every((w) => hay.includes(w));
  }

  // The agents with no task in one row that scrolls sideways, then the tasks in a column per stage. A
  // column with none says so in one box, not an empty column.
  tasksView(t, s) {
    if (s?.machine && !this.global) return div().flex_1().min_w(0).text_size(12).text_color(t.dim).child("Tasks list on this computer only.");
    const all = this.board(s);
    const tasks = all.tasks.filter((x) => !this.global || this.matches(`${x.task.title} ${x.task.id}`, x.task.cwd));
    const loose = all.loose.filter((x) => !this.global || this.matches(x.entry?.name ?? x.agent?.title ?? "", x.entry?.cwd ?? x.pane?.cwd));
    const when = (x) => (x.task.stage === "done" ? x.task.doneAt : x.task.stageAt) ?? 0;
    const column = ([key, title, , empty]) => {
      const mine = tasks.filter((x) => x.task.stage === key).sort((a, b) => when(b) - when(a));
      return v_flex().id(`anchor-column-${key}`).flex_1().min_w(0).min_h(0).gap(10)
        .child(h_flex().flex_none().gap(7).items_center()
          .child(stageIcon(t, key, 14))
          .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(12.5).text_color(t.foreground).child(title))
          .child(div().flex_none().px(5).py(1).rounded(4).border(1).border_color(t.border).text_size(10).text_color(t.muted).child(String(mine.length))))
        .child(mine.length
          ? div().flex_1().min_h(0).relative()
            .child(v_flex().id(`anchor-list-${key}`).absolute().inset_0().overflow_y_scroll().gap(8).children(mine.map((x) => this.taskCard(t, x))))
            .child(Scrollbar.vertical(`anchor-list-${key}`).absolute().inset_0())
          : h_flex().h(56).flex_none().px(10).items_center().justify_center().rounded(8).border(1).border_dashed().border_color(t.border)
            .text_size(12).text_color(t.dim).child(empty));
    };
    return v_flex().flex_1().min_w(0).min_h(0).gap(12)
      .when(loose.length > 0, (el) => el
        .child(heading(t, `NO TASK · ${loose.length}`))
        // A fixed height: a scrolling row takes all the height it is given.
        .child(div().flex_none().h(this.global ? 84 : 66).w_full().min_w(0)
          .child(h_flex().id("anchor-loose").h_full().w_full().items_start().gap(10).overflow_x_scrollbar().children(loose.map((x) => this.looseCard(t, x))))))
      .child(heading(t, `TASKS · ${tasks.length}`))
      .child(h_flex().id("anchor-columns").flex_1().min_h(0).gap(12).items_stretch().children(COLUMNS.map(column)));
  }

  // The closed sessions, newest first, or with a query the ones that match, best first (newest on a tie).
  shown() {
    const q = this.query.trim();
    if (!q) return this.closed;
    return this.closed.map((x) => [score(x.name ?? "", q), x]).filter(([n]) => n > 0)
      .sort((a, b) => b[0] - a[0] || b[1].mtimeMs - a[1].mtimeMs).map(([, x]) => x);
  }

  // A closed session resumes in a new tab of this space, through session-loader, as the Tasks panel does.
  resume(x) {
    const s = this.space();
    if (!s) return;
    const name = (x.name ?? "session").slice(0, 40);
    run("tab.new", { name, space: s.id, mod: "session-loader", props: { agent: SESSION_AGENT, args: ["--resume", x.id], folder: place(s), name } });
  }

  // A search box over the folder's closed sessions; Enter resumes the first row. The list takes the
  // rail's height and scrolls.
  rail(t, s) {
    const loaded = !s.machine && this.closedFor === place(s);
    const now = Date.now();
    const rows = loaded ? this.shown() : [];
    const empty = s.machine ? "Sessions list on this computer only."
      : !loaded ? "Loading sessions…" : this.closed.length ? "No session matches." : "No closed sessions here yet.";
    const kind = (shared(KNOWN)?.[""] ?? []).find((a) => a.key === SESSION_AGENT);
    const row = (x) => h_flex().id(`anchor-session-${x.id}`).h(30).flex_none().px(8).gap(8).items_center().rounded(6)
      .cursor_pointer().hover((st) => st.bg(t.hover)).on_click(() => this.resume(x))
      .child(agentIcon(kind ?? { icon: `icons/${SESSION_AGENT}.svg` }, t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(x.name ?? x.id))
      .when(x.total > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${x.done}/${x.total}`)))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(age(now - x.mtimeMs)));
    return v_flex().id("anchor-resume").w(320).flex_none().pl(20).gap(10).border_l(1).border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(heading(t, "RESUME")).child(div().flex_1())
        .when(loaded, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${this.closed.length} closed`))))
      .when(Boolean(this.input), (el) => el.child(h_flex().h(32).px(8).gap(8).items_center().rounded(7).border(1)
        .border_color(this.typing ? t.accent : t.input).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(12).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(12.5).text_color(t.foreground))
        .child(kbd(t, this.typing ? "Esc" : "F"))))
      .child(rows.length
        ? div().flex_1().min_h(0).relative()
          .child(v_flex().id("anchor-sessions").absolute().inset_0().pr(12).overflow_y_scroll().gap(1).children(rows.map(row)))
          .child(Scrollbar.vertical("anchor-sessions").absolute().inset_0())
        : div().flex_1().px(8).py(6).text_size(12).text_color(t.dim).child(empty))
      .child(div().px(8).text_size(11).text_color(t.dim).child("Enter resumes the first"));
  }

  // Space, then its workspace › parent spaces; parents are links to their space.
  lineage(t, s, parents, root) {
    const wsId = (shared("space.workspace") ?? {})[root.id]?.ws;
    const ws = (Array.isArray(shared("workspaces")) ? shared("workspaces") : []).find((w) => w.id === wsId);
    const sep = (mark) => div().flex_none().text_color(t.dim).child(mark);
    const crumbs = [];
    if (ws) crumbs.push(h_flex().flex_none().gap(5).items_center().text_color(t.dim)
      .child(svg("mods/workspace-chrome/layers.svg").size(12)).child(ws.name));
    parents.forEach((p) => {
      if (crumbs.length) crumbs.push(sep("›"));
      crumbs.push(div().id(`anchor-up-${p.id}`).flex_none().text_color(t.muted)
        .hover((st) => st.text_color(t.foreground)).on_click(() => run("space.select", { id: p.id })).child(p.name));
    });
    return h_flex().gap(6).items_center().min_w(0).text_size(12).text_color(t.dim)
      .child(svg("mods/space-anchor/anchor.svg").size(12).flex_none())
      .child(div().flex_none().font_semibold().child("Space"))
      .when(crumbs.length > 0, (el) => el.child(sep("·")).children(crumbs));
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
    ];
    const keys = letters(all.map((l) => l.name));
    return all.map((l, i) => ({ ...l, key: keys[i] }));
  }

  tile(t, l) {
    return h_flex().id(`anchor-new-${l.id}`).flex_none().h(TILE).pl(7).pr(8).gap(9).items_center().rounded(9).border(1)
      .border_color(t.border).bg(t.raised).cursor_pointer().hover((st) => st.bg(t.hover)).on_click(() => l.open())
      .child(h_flex().size(26).flex_none().items_center().justify_center().rounded(6).bg(t.background).child(l.icon))
      .child(div().flex_none().text_size(12.5).font_medium().text_color(t.foreground).child(l.name))
      .when(Boolean(l.key), (el) => el.child(kbd(t, l.key.toUpperCase())));
  }

  // With the anchor's handle on the keyboard, a launcher's letter opens it and F goes to the search;
  // Escape in the search gives the keyboard back.
  key(e, cx, launchers) {
    if (e.key === "escape" && this.typing) {
      this.typing = false;
      this.handle.focus();
      cx.stop_propagation();
      cx.notify();
      return;
    }
    const { control, alt, platform } = e.modifiers;
    if (!this.handle.is_focused() || control || alt || platform || e.is_held) return;
    const launcher = launchers.find((l) => l.key === e.key);
    if (e.key === SEARCH_KEY) this.input.focus();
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
        .child(h_flex().flex_none().gap(5).items_center().text_size(11.5).text_color(t.dim).child(kbd(t, "Esc")).child("back to work")))
      .child(h_flex().flex_1().min_h(0).child(this.tasksView(t, s)));
  }

  render(cx) {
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
    const hint = (keys, text) => h_flex().flex_none().gap(4).items_center().children(keys.map((k) => kbd(t, k))).child(div().pl(2).child(text));
    // The space and the launchers, then the tasks beside the sessions to resume, which take the
    // rest of the height, then the keys. The head keeps its height: the tiles wrap into a second row
    // inside it when the pane is narrow.
    return v_flex().id("anchor").size_full().p(30).gap(24).bg(t.background)
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx, launchers))
      .child(h_flex().id("anchor-head").flex_none().h(2 * TILE + 8).gap(24).items_start()
        .child(v_flex().flex_1().min_w(0).gap(6)
          .child(this.lineage(t, s, parents, parents[0] ?? parent ?? s))
          .child(div().id("anchor-name").truncate().text_size(26).font_semibold().text_color(t.foreground).tooltip(s.name).child(s.name))
          .child(this.location(t, s, parent)))
        .child(h_flex().flex_1().min_w(0).flex_wrap().justify_end().content_start().gap(8).children(launchers.map((l) => this.tile(t, l)))))
      .child(h_flex().id("anchor-body").flex_1().min_h(0).gap(24).items_stretch()
        .child(this.tasksView(t, s))
        .child(this.rail(t, s)))
      .child(h_flex().id("anchor-keys").flex_none().pt(12).gap(20).items_center().flex_wrap().border_t(1).border_color(t.border)
        .text_size(11.5).text_color(t.dim)
        .child(hint(launchers.filter((l) => l.key).map((l) => l.key.toUpperCase()), "open a new tab"))
        .child(hint(["F"], "search sessions"))
        .child(hint(["Esc"], "leave the search")));
  }
}
