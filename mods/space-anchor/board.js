// The task board that the anchor tab and the global board both draw, so the two never drift: the tasks
// in a column per stage, and above them the open agents that work on no task. boardItems() joins
// `board agents`' answer with Herdr's live agents and panes; taskBoard() draws them. Each card says where
// it belongs (style B); the global board adds its workspace, and a filter narrows the cards. A discarded
// task is in no column: Done's foot counts them and shows them in its place.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { panes, agents, terminals, spaces, run, home, shared, openOverlay, notify } from "herdr";

// The code several mods use lives in mods/my-brand/lib, which publishes it on this object: a mod can't
// import another mod's files. `rev` is set once it is there.
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

// One spelling per folder, as board compares them: lowercase, backslashes, no trailing separator.
export const norm = (p) => String(p ?? "").replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
export const under = (p, root) => { const a = norm(p), r = norm(root); return r !== "" && (a === r || a.startsWith(r + "\\")); };

// Lowercase without accents, so "pagina" finds "Página".
export const fold = (text) => String(text ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export function age(ms) {
  if (ms < 3600000) return Math.max(1, Math.floor(ms / 60000)) + "m ago";
  if (ms < 86400000) return Math.floor(ms / 3600000) + "h ago";
  return Math.floor(ms / 86400000) + "d ago";
}

export function shortFolder(path) {
  if (!path) return "~";
  const h = home();
  return path === h ? "~" : path.startsWith(h) ? "~" + path.slice(h.length) : path;
}

export function agentIcon(a, color, size = 14) {
  if (!a.icon) return null;
  return a.tint ? svg(a.icon).size(size).flex_none().text_color(color) : image(a.icon).size(size).flex_none();
}

export function heading(t, text) {
  return div().flex_none().text_size(11).font_semibold().text_color(t.dim).child(text);
}

// Claude Code reports working while only its in-process sub-agents run. Its Stop hook labels the
// terminal main=free (scripts/claude-main.mjs): that reads done, then idle once my-agents has
// listed it in shared "main.seen". Kept in step with mainFree in my-agents.
const mainFree = () => {
  const seen = new Set(shared("main.seen") ?? []);
  return new Map(terminals().filter((x) => x.labels?.main === "free").map((x) => [x.address, seen.has(x.address) ? "idle" : "done"]));
};

// The stages a session works in.
export const OPEN_STAGES = ["todo", "progress", "review"];
// The task columns, in order: the stage `board agents` gives, its title, its icon's color, what it says empty.
const COLUMNS = [
  ["backlog", "Backlog", "muted", "Nothing put off"],
  ["todo", "To do", "green", "Nothing taken"],
  ["progress", "In progress", "working", "Nothing in progress"],
  ["review", "Review", "green", "Nothing in review"],
  ["done", "Done", "done", "Nothing done this week"],
];
const DISCARDED = ["discarded", "Discarded", "muted", "Nothing discarded"];

// A workspace's mark, as the sidebar draws it under the list. Kept in step with badge() in the workspace mod.
const WS_COLORS = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a", neutral: null };
function workspaceBadge(t, w, size) {
  const tint = WS_COLORS[w.color] ?? null;
  if (!/^[a-z0-9-]+$/.test(w.icon ?? "")) return div().flex_none().text_size(size * 0.6).child(w.icon || [...(w.name || "?")][0].toUpperCase());
  const icon = svg(`mods/workspace/icons/${w.icon}.svg`);
  if (w.style === "plain") return icon.size(size * 0.7).flex_none().text_color(tint ?? t.foreground);
  return h_flex().size(size).flex_none().rounded(Math.round(size * 0.28)).items_center().justify_center().bg(tint ?? t.hover)
    .child(icon.size(size * 0.6).text_color(tint ? "#ffffff" : t.foreground));
}

// The workspace a card belongs to, in its top right corner (global board only).
function workspaceCorner(t, id, cwd, ix) {
  const w = ix && cwd ? belonging(cwd, ix)?.workspace : null;
  return w ? div().id(`${id}-ws`).flex_none().tooltip(w.name || "Workspace").child(workspaceBadge(t, w, 18)) : null;
}

function stageIcon(t, stage, size = 13) {
  const color = ([...COLUMNS, DISCARDED].find(([key]) => key === stage) ?? COLUMNS[0])[2];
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

// A task read in a dialog (the task-detail mod): what was written about it, where it came from, and
// a way to the agent working on it; a backlog task starts from there.
// `discard`: it opens asking why the task is discarded.
function openTask(task, entry, discard = false) {
  openOverlay({ mod: "task-detail", kind: "dialog", width: 540, height: 460, props: { task, discard, agent: entry?.terminal ? { name: entry.name, terminal: entry.terminal } : null } });
}

// Start a backlog task: the create-task dialog on it, as the task's own dialog does.
function startTask(task) {
  openOverlay({ mod: "create-task", kind: "dialog", modal: true, width: 680, props: { task } });
}

// What the global board needs to say where each card belongs, read from Herdr once per render: every
// space of this computer with its place, the parent map, and each top space's workspace. Asking spaces()
// and panes() per card made a render with many spaces run out of time.
function lineageIndex() {
  const firstCwd = new Map();
  for (const p of panes()) if (p.cwd && !firstCwd.has(p.tab)) firstCwd.set(p.tab, p.cwd);
  const all = spaces();
  const list = all.filter((s) => !s.machine).map((s) => ({ s, at: norm((s.tabs ?? []).map((c) => firstCwd.get(c.id)).find(Boolean) || s.folder) }));
  return {
    list,
    byId: new Map(all.map((x) => [x.id, x])),
    subs: shared("subspaces") ?? {},
    spaceWs: shared("space.workspace") ?? {},
    workspaces: Array.isArray(shared("workspaces")) ? shared("workspaces") : [],
    placeOf: new Map(list.map((x) => [x.s.id, x.at])),
    worktrees: new Set(list.filter((x) => /\\\.worktrees\\/.test(x.at)).map((x) => x.s.id)),
    memo: new Map(),
  };
}

// A top space's workspace, picked as the sidebar picks it (own() in my-spaces): one chosen from the menu,
// else the workspace whose root folder holds its place (the deepest root), else the one it was seen in.
// Only menu picks and first sightings are stored, so the stored map alone misses every root match.
function workspaceOf(top, ix) {
  const byId = (id) => ix.workspaces.find((w) => w.id === id) ?? null;
  const stored = ix.spaceWs[top.id];
  if (stored?.manual && byId(stored.ws)) return byId(stored.ws);
  const at = ix.placeOf.get(top.id) ?? "";
  let rule = null;
  for (const w of ix.workspaces) for (const root of w.roots ?? []) {
    if (under(at, root) && norm(root).length > (rule?.depth ?? -1)) rule = { w, depth: norm(root).length };
  }
  return rule?.w ?? byId(stored?.ws);
}

// Where a folder belongs in Herdr, as the sidebar shows it: the space of this computer whose place
// holds it (the deepest), and above it its parent spaces (a worktree's is the space of its checkout)
// and its workspace. { top, chain, workspace } or null when no space holds it.
function belonging(cwd, ix) {
  const key = norm(cwd);
  if (ix.memo.has(key)) return ix.memo.get(key);
  let best = null;
  for (const x of ix.list) if (x.at && under(key, x.at) && x.at.length > (best?.at.length ?? -1)) best = x;
  let out = null;
  if (best) {
    let chain = [best.s];
    const seen = new Set([best.s.id]);
    for (let id = ix.subs[best.s.id]; id && !seen.has(id) && ix.byId.has(id); id = ix.subs[id]) { seen.add(id); chain.unshift(ix.byId.get(id)); }
    const tree = /^(.*?)\\\.worktrees(\\|$)/.exec(best.at);
    if (tree && chain.length === 1) {
      const main = belonging(tree[1], ix);
      if (main) chain = [...main.chain, best.s];
    }
    const top = chain[0];
    out = { top, chain, workspace: workspaceOf(top, ix) };
  }
  ix.memo.set(key, out);
  return out;
}

// Where card `card` belongs: space › subspace (a worktree by its branch), after `lead` when given. A
// space's name goes to that space. The workspace is the card's corner badge. A folder no space holds
// shows as a path.
function lineageRow(t, card, cwd, ix, lead = null) {
  const b = cwd ? belonging(cwd, ix) : null;
  const sep = () => div().flex_none().text_color(t.border).child("›");
  const parts = b ? b.chain.map((sp) => h_flex().id(`${card}-space-${sp.id}`).gap(4).items_center().min_w(0).text_color(t.muted)
    .cursor_pointer().hover((st) => st.text_color(t.foreground)).tooltip(`Go to ${sp.name}`)
    .on_click((_e, cx) => { cx.stop_propagation(); run("space.select", { id: sp.id }); })
    .when(ix.worktrees.has(sp.id), (el) => el.child(svg("mods/workspace-chrome/git-branch.svg").size(10).flex_none()))
    .child(div().min_w(0).truncate().child(sp.name))) : cwd ? [div().min_w(0).truncate().child(shortFolder(cwd))] : [];
  return h_flex().gap(5).items_center().min_w(0).text_size(11).text_color(t.dim)
    .children((lead ? [lead, ...parts] : parts).flatMap((part, i) => (i ? [sep(), part] : [part])));
}

// The global board's filter: a task or agent whose title, id or place holds every word.
function matches(filter, text, cwd, ix) {
  const words = fold(filter).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const b = cwd ? belonging(cwd, ix) : null;
  const hay = fold([text, b?.workspace?.name, ...(b?.chain ?? []).map((x) => x.name), cwd].filter(Boolean).join(" "));
  return words.every((w) => hay.includes(w));
}

// The tasks, each with the board entry and Herdr agent of the open session working on it, and the open
// agents that work on no task: those board knows with no task, and Herdr's agents board doesn't know
// (another program, a session without hooks) inside `roots`, or anywhere on the global board.
export function boardItems(k, { global = false } = {}) {
  if (!k) return { tasks: [], loose: [] };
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
    ...[...live.values()].filter((a) => !known.has(a.address) && (global || k.scope.roots.some((r) => under(paneOf.get(a.address)?.cwd, r))))
      .map((a) => ({ entry: null, agent: a, pane: paneOf.get(a.address) ?? null })),
  ];
  return { tasks, loose };
}

// The closed session of an open task resumes in a new tab of the space where it ran (the deepest that
// holds its folder), which comes to the front; with no such space left, in `here`, the anchor's space.
function resumeTask(task, ix, here) {
  const { id, cwd, name: title } = task.session;
  const space = belonging(cwd, ix)?.chain.at(-1)?.id ?? here;
  const name = (title ?? "session").slice(0, 40);
  run("tab.new", { name, ...(space ? { space } : {}), mod: "session-loader", props: { agent: "claude", args: ["--resume", id], folder: cwd, name } });
  if (space) run("space.select", { id: space });
}

// A chip does its own thing, never the card's: a page (issue, pull request) opens in the browser.
// Its icon goes first; another may go after the label.
function chip(t, id, [icon, after], label, url, tip = url) {
  return h_flex().id(id).flex_none().h(18).px(6).gap(4).items_center().rounded(9).bg(t.hover).text_size(10.5).text_color(t.muted)
    .when(Boolean(url), (el) => el.cursor_pointer().hover((st) => st.bg(t.border).text_color(t.foreground)).tooltip(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); cx.open_url(url); }))
    .child(icon)
    .child(label)
    .when(Boolean(after), (el) => el.child(after));
}

// A small button on a card, with its icon when it has one.
function cardButton(t, id, icon, label, action) {
  return h_flex().id(id).h(26).px(9).gap(6).items_center().min_w(0).rounded(7).border(1).border_color(t.input).bg(t.background)
    .text_size(11.5).font_medium().text_color(t.foreground).cursor_pointer().hover((st) => st.border_color(t.accent).bg(t.selected))
    .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
    .when(Boolean(icon), (el) => el.child(icon))
    .child(div().min_w(0).truncate().child(label));
}

// Changes a task on the board; the card moves when the board's next answer comes.
function change(task, action, cx) {
  cx.spawn(async () => {
    try { await action(task); } catch (e) { notify({ title: `Task #${task.id} did not change`, body: e.message, level: "error" }); }
  });
}

// Why a task is in done, in words.
function doneBy(task) {
  if (task.pr?.state === "MERGED") return "PR merged";
  if (task.merged) return `merged into ${task.merged}`;
  return task.issue?.state === "COMPLETED" ? "issue closed" : "done";
}

// A pull request's chip: its icon says its state, and another checks that failed or still run.
function prChip(t, id, task) {
  const pr = lib.remote.taskPr(task.pr);
  return chip(t, id, [lib.github.prIcon(pr, 12), lib.github.checksIcon(pr, 11)], `PR #${pr.number}`, pr.url, `${lib.github.prWords(pr)} · open in the browser`);
}

// A task, as a GitHub card: a header with its stage, its id and where it belongs, its workspace (on the global board),
// the status of the agent on it, then its whole title on as many lines as it takes. Then its issue and
// pull request, the session working on it, its branch (or how it ended) and the session's steps, and
// why it is paused; a backlog task, a button that starts it. What was written about it is read in the dialog, not cut short here.
function taskCard(t, { task, entry, agent }, { now, ix, global, here }) {
  const mark = agent ? agentMark(t, agent.status) : null;
  const where = task.stage === "done"
    ? `${doneBy(task)} · ${age(now - (task.doneAt ?? now))}`
    : task.stage === "discarded" ? `${task.discard?.reason ?? "discarded"} · ${age(now - (task.doneAt ?? now))}`
    : OPEN_STAGES.includes(task.stage) ? task.branch ?? "" : "";
  const steps = entry?.total ? `${entry.done}/${entry.total}` : null;
  const waiting = task.session && !task.session.open && OPEN_STAGES.includes(task.stage);
  const focus = entry?.terminal ?? null;
  const gone = task.stage === "discarded";
  // Closed without merging, with its issue still open: the person says whether the task goes on.
  const undecided = task.stage === "review" && Boolean(task.pr) && lib.remote.taskPr(task.pr).state === "closed";
  const ws = global ? workspaceCorner(t, `anchor-task-${task.id}`, task.cwd, ix) : null;
  const id = div().id(`anchor-task-${task.id}-id`).flex_none().text_size(10.5).text_color(t.dim).cursor_pointer()
    .hover((st) => st.text_color(t.foreground)).tooltip("Open the task")
    .on_click((_e, cx) => { cx.stop_propagation(); openTask(task, entry); })
    .child("#" + task.id);
  // The card opens the task: its issue when it has one, else the task itself; the id always the task.
  // A backlog or discarded card always opens the task, which starts or comes back from its dialog (its
  // issue chip goes to the issue).
  return v_flex().id(`anchor-task-${task.id}`).p(10).gap(7).rounded(8).border(1).border_color(t.border).bg(t.raised)
    .cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => (task.issue?.url && task.stage !== "backlog" && !gone ? cx.open_url(task.issue.url) : openTask(task, entry)))
    .child(h_flex().gap(7).items_center().min_w(0)
      .child(stageIcon(t, task.stage, 14))
      .child(div().flex_1().min_w(0).child(lineageRow(t, `anchor-task-${task.id}`, task.cwd, ix, id)))
      .when(Boolean(mark), (el) => el.child(mark))
      .when(Boolean(ws), (el) => el.child(ws)))
    .child(div().min_w(0).text_size(13.5).font_semibold().text_color(gone ? t.muted : t.foreground).child(task.title))
    .when(Boolean(task.issue) || Boolean(task.pr), (el) => el.child(h_flex().gap(5).flex_wrap().min_w(0)
      .when(Boolean(task.issue), (row) => row.child(chip(t, `anchor-task-${task.id}-issue`, [lib.github.issueIcon(task.issue, 12)], `#${task.issue.number}`, task.issue.url, `${lib.github.issueWords(task.issue)} · open in the browser`)))
      .when(Boolean(task.pr), (row) => row.child(prChip(t, `anchor-task-${task.id}-pr`, task)))))
    // The agent's row goes to the agent.
    .when(Boolean(entry), (el) => el.child(h_flex().id(`anchor-task-${task.id}-agent`).gap(6).items_center().min_w(0).text_size(11).text_color(t.muted)
      .when(Boolean(focus), (row) => row.cursor_pointer().hover((st) => st.text_color(t.foreground)).tooltip("Go to the agent")
        .on_click((_e, cx) => { cx.stop_propagation(); run("pane.focus", { terminal: focus }); }))
      .when(Boolean(agent?.program?.icon), (row) => row.child(agentIcon(agent.program, t.muted, 11)))
      .child(div().flex_1().min_w(0).truncate().child(entry.name))
      .when(Boolean(steps), (row) => row.child(div().flex_none().child(steps)))))
    // A closed session keeps its row, marked closed at the end of its name, and resumes where it ran.
    .when(waiting, (el) => el.child(closedRow(t, task, ix, here)))
    .when(Boolean(where), (el) => el.child(h_flex().gap(6).items_center().min_w(0).text_size(11).text_color(t.dim)
      .when(OPEN_STAGES.includes(task.stage), (row) => row.child(svg("mods/workspace-chrome/git-branch.svg").size(11).flex_none()))
      .child(div().flex_1().min_w(0).truncate().child(where))))
    .when(Boolean(task.pause), (el) => el.child(h_flex().px(7).py(5).gap(6).items_start().rounded(6).bg(t.working + "17")
      .text_size(11).text_color(t.working)
      .child(svg("mods/space-anchor/icons/pause.svg").size(11).flex_none().mt(2))
      .child(div().flex_1().min_w(0).child(`Paused · ${task.pause.reason}`))))
    .when(undecided, (el) => el.child(v_flex().gap(7).min_w(0)
      .child(div().text_size(11).text_color(t.working).child("PR closed without merging. Does the task go on?"))
      .child(h_flex().gap(6).flex_wrap().min_w(0)
        .child(cardButton(t, `anchor-task-${task.id}-discard`, stageIcon(t, "discarded", 11), "Discard", () => openTask(task, entry, true)))
        .child(cardButton(t, `anchor-task-${task.id}-redo`, stageIcon(t, "todo", 11), "Back to To do", (cx) => change(task, (x) => lib.board.moveTask(x, "todo"), cx))))))
    .when(gone, (el) => el.child(h_flex().min_w(0)
      .child(cardButton(t, `anchor-task-${task.id}-restore`, null, "Restore", (cx) => change(task, lib.board.restoreTask, cx)))))
    .when(task.stage === "backlog", (el) => el.child(h_flex().min_w(0)
      .child(cardButton(t, `anchor-task-${task.id}-start`, svg("mods/space-anchor/icons/play.svg").size(10).flex_none().text_color(t.ansi10 || t.ansi2),
        "Start with an agent", () => startTask(task)))));
}

function closedRow(t, task, ix, here) {
  const known = (shared("new-menu.agents")?.[""] ?? []).find((a) => a.key === "claude");
  const kind = known?.icon ? known : { icon: "icons/claude.svg" };
  const home = belonging(task.session.cwd, ix);
  const tip = home ? `Session closed · resume it in ${home.chain.at(-1).name}` : `Session closed · no space holds ${shortFolder(task.session.cwd)} now: it resumes here`;
  const steps = task.steps?.total ? `${task.steps.done}/${task.steps.total}` : null;
  return h_flex().id(`anchor-task-${task.id}-closed`).gap(6).items_center().min_w(0).text_size(11).text_color(t.muted)
    .cursor_pointer().hover((st) => st.text_color(t.foreground)).tooltip(tip)
    .on_click((_e, cx) => { cx.stop_propagation(); resumeTask(task, ix, here); })
    .child(agentIcon(kind, t.muted, 11))
    .child(div().min_w(0).truncate().child(task.session.name ?? task.session.id))
    .child(svg("mods/space-anchor/icons/session-closed.svg").size(11).flex_none().text_color(t.dim))
    .child(div().flex_1())
    .when(Boolean(steps), (row) => row.child(div().flex_none().child(steps)));
}

// An open agent with no task:its name and status, its steps and what it works on, and where it works.
function looseCard(t, { entry, agent, pane }, { ix, global }) {
  const named = (x) => (x && !/^\d+$/.test(x) ? x : null);
  const name = entry?.name || pane?.name || named(agent?.tab_name) || agent?.title || agent?.program?.name || entry?.sessionId || agent?.address;
  const mark = agent ? agentMark(t, agent.status) : null;
  // What the agent is doing stands in for a goal.
  const work = entry?.goal || entry?.activity || (entry ? "Idle" : "No board");
  const focus = entry?.terminal ?? agent?.address ?? null;
  const id = `anchor-loose-${focus ?? entry?.sessionId}`;
  const ws = global ? workspaceCorner(t, id, entry?.cwd ?? pane?.cwd, ix) : null;
  return v_flex().id(id).w(250).h(74).flex_none().px(10).py(8).gap(4).justify_center()
    .rounded(8).border(1).border_dashed().border_color(t.border).bg(t.raised)
    .when(Boolean(focus), (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click(() => run("pane.focus", { terminal: focus })))
    .child(h_flex().gap(7).items_center().min_w(0)
      .when(Boolean(agent?.program?.icon), (row) => row.child(agentIcon(agent.program, t.muted, 12)))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(name))
      .when(Boolean(mark), (row) => row.child(mark))
      .when(Boolean(ws), (row) => row.child(ws)))
    .child(h_flex().gap(6).items_center().min_w(0).text_size(11).text_color(t.dim)
      .when(Boolean(entry?.total), (row) => row.child(div().flex_none().text_color(t.muted).child(`${entry.done}/${entry.total}`)))
      .child(div().flex_1().min_w(0).truncate().child(work)))
    .child(lineageRow(t, id, entry?.cwd ?? pane?.cwd, ix));
}

// The board: the agents with no task in one row that scrolls sideways, then the tasks in a column per
// stage. A column with none says so in one box, not an empty column. `global` adds each card's
// workspace and narrows the cards by `filter`.
export function taskBoard(t, { tasks, loose }, { global = false, filter = "", now = Date.now(), here = null, discarded = { shown: false, toggle() {} } } = {}) {
  // Herdr's spaces are read once for every card's place on this render.
  const ix = lineageIndex();
  if (global) {
    tasks = tasks.filter((x) => matches(filter, `${x.task.title} ${x.task.id}`, x.task.cwd, ix));
    loose = loose.filter((x) => matches(filter, x.entry?.name ?? x.agent?.title ?? "", x.entry?.cwd ?? x.pane?.cwd, ix));
  }
  const when = (x) => x.task.doneAt ?? x.task.stageAt ?? 0;
  const gone = tasks.filter((x) => x.task.stage === "discarded").length;
  const columns = COLUMNS.map((c) => (c[0] === "done" && gone && discarded.shown ? DISCARDED : c));
  // The way between Done and the discarded tasks, at the column's foot while there are any.
  const foot = (key) => h_flex().id("anchor-discarded").flex_none().h(26).px(6).gap(6).items_center().rounded(6).cursor_pointer()
    .text_size(11.5).text_color(t.dim).hover((st) => st.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => discarded.toggle(cx))
    .child(stageIcon(t, key === "done" ? "discarded" : "done", 12))
    .child(key === "done" ? `${gone} discarded` : "Back to Done");
  const column = ([key, title, , empty]) => {
    const mine = tasks.filter((x) => x.task.stage === key).sort((a, b) => when(b) - when(a));
    return v_flex().id(`anchor-column-${key}`).flex_1().min_w(0).min_h(0).gap(10)
      .child(h_flex().flex_none().gap(7).items_center()
        .child(stageIcon(t, key, 14))
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(12.5).text_color(t.foreground).child(title))
        .child(div().flex_none().px(5).py(1).rounded(4).border(1).border_color(t.border).text_size(10).text_color(t.muted).child(String(mine.length))))
      .child(mine.length
        ? div().flex_1().min_h(0).relative()
          .child(v_flex().id(`anchor-list-${key}`).absolute().inset_0().overflow_y_scroll().gap(8).children(mine.map((x) => taskCard(t, x, { now, ix, global, here }))))
          .child(Scrollbar.vertical(`anchor-list-${key}`).absolute().inset_0())
        : h_flex().h(56).flex_none().px(10).items_center().justify_center().rounded(8).border(1).border_dashed().border_color(t.border)
          .text_size(12).text_color(t.dim).child(empty))
      .when(gone > 0 && (key === "done" || key === "discarded"), (el) => el.child(foot(key)));
  };
  return v_flex().flex_1().min_w(0).min_h(0).gap(12)
    .when(loose.length > 0, (el) => el
      .child(heading(t, `NO TASK · ${loose.length}`))
      // A fixed height: a scrolling row takes all the height it is given.
      .child(div().flex_none().h(86).w_full().min_w(0)
        .child(h_flex().id("anchor-loose").h_full().w_full().items_start().gap(10).overflow_x_scrollbar().children(loose.map((x) => looseCard(t, x, { ix, global }))))))
    .child(heading(t, `TASKS · ${tasks.length - gone}`))
    .child(h_flex().id("anchor-columns").flex_1().min_h(0).gap(12).items_stretch().children(columns.map(column)));
}
