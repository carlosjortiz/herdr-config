// create-task (the New task dialog) against a fake create-task.mjs, driven by the keyboard as a person
// would: from the global board, Workspace → Space → Issue by typing and ↵, Alt+← going
// back; from a space's anchor, the locked chips and straight to Issue; a devspace with two repos and
// its Repo step; an issue number's autocomplete; a description's "New task from this text" row with
// the issues that share its words; Tab for Backlog; Alt+A and the agent search; the progress line;
// the branch that exists (ask, ↵ reruns with --existing), the worktree that exists, a failed step;
// from the command palette, the focused space prefilled and unlocked; a backlog task started from its dialog ({ task }):
// the task shown, ↵ runs --task with the agent picked, and a folder with two repos asks for the repo first;
// Alt+→ to go on, and a workspace's root space, which has no repo and takes a description.
// Each case remounts the dialog; a failed check lands in the result's errors.
import { ok, space, tab } from "./lib.mjs";
import { serialize } from "../runtime.mjs";

const SANDBOX = "D:\\personal\\create-task-sandbox";
const DEVSPACE = "D:\\personal\\space-dev";
const CAOS = "D:\\businet\\caos-devspace";
const REPOS = {
  [SANDBOX]: [{ name: "create-task-sandbox", path: "D:/personal/create-task-sandbox" }],
  [DEVSPACE]: [{ name: "space-dev", path: "D:/personal/space-dev/repos/space-dev" }],
  [CAOS]: [{ name: "caos", path: "D:/businet/caos-devspace/repos/caos" }, { name: "caos-api", path: "D:/businet/caos-devspace/repos/caos-api" }],
};
const ISSUES = [
  { number: 1072, title: "fix(delivery-address): store real address id", branch: "fix/1072-x", worktree: null },
  { number: 1070, title: "feat(zendesk): migrate outbound auth to OAuth", branch: "feat/1070-x", worktree: null },
  { number: 1069, title: "Auditoría de inspector_actions del gateway", branch: "fix/1069-x", worktree: "D:/w/1069" },
  { number: 3, title: "El total de la exportación redondea mal los decimales", branch: null, worktree: null },
  { number: 2, title: "Añadir el botón de exportación en la vista de historial", branch: null, worktree: null },
];
const AGENTS = [
  { key: "claude", name: "Claude Code", run: ["pwsh", "-File", "claude.ps1"], installed: true, agent: true, icon: "icons/claude.svg" },
  { key: "pi", name: "Pi", run: ["pi"], installed: true, agent: true, icon: "icons/pi.svg" },
  { key: "codex", name: "Codex", run: ["codex"], installed: false, agent: true, icon: "icons/codex.svg" },
];
const line = (o) => JSON.stringify(o) + "\n";
const DONE = { done: { task: "880", title: "T", branch: "b", path: "p", space: "sp9", warnings: [] } };
let answer = DONE;
const LOG = [line({ step: "config", label: "Reading settings…" }), line({ step: "read", label: "Reading the issue…" })].join("");

export default {
  state: {
    props: { global: true },
    spaces: [
      space("spRoot", 1, "D:\\personal", [tab("t1", 1)], { name: "personal" }),
      space("spS", 2, SANDBOX, [tab("t2", 1)], { name: "create-task-sandbox" }),
      space("spD", 3, DEVSPACE, [tab("t3", 1)], { name: "space-dev" }),
      space("spW", 4, `${SANDBOX}\\.worktrees\\feat-2-x`, [tab("t4", 1)], { name: "feat-2-x" }),
      space("spC", 5, CAOS, [tab("t5", 1)], { name: "caos-devspace" }),
      space("spDR", 6, `${DEVSPACE}\\repos\\space-dev`, [tab("t6", 1)], { name: "space-dev-repo" }),
      space("spB", 7, "D:\\bitallink\\logo", [tab("t7", 1)], { name: "logo" }),
    ],
    panes: [], agents: [], focused: { space: "spS", tab: "t2", pane: null },
    shared: {
      workspaces: [
        { id: "w1", name: "personal", icon: "user", style: "filled", color: "ansi3", roots: ["D:\\personal"] },
        { id: "w2", name: "bussinet", roots: ["D:\\businet"] },
        { id: "w3", name: "bitallink", icon: "rocket", style: "plain", color: "ansi2", roots: [] },
      ],
      "new-menu.agents": { "": AGENTS },
      subspaces: { spW: "spS", spX: "spS", spDR: "spD" },
      "space.types": { spD: "devspace", spDR: "code" },
      "space.workspace": { spB: { ws: "w3", manual: true } },
    },
  },
  exec(a) {
    if (a.args[0].endsWith("improve-prompt.mjs")) return ok(JSON.stringify({ text: "Corrige el total.\nRevisa el redondeo." }));
    if (a.args.includes("--checkouts")) return ok(line({ checkouts: Object.fromEntries(JSON.parse(a.args.at(-1)).map((f) => [f, f === SANDBOX || f.endsWith("\\repos\\space-dev") ? "main" : null])) }));
    if (a.args.includes("--repos")) return ok(line({ repos: REPOS[a.args[a.args.indexOf("--folder") + 1]] ?? [] }));
    if (a.args.includes("--issues")) return ok(line({ issues: ISSUES }));
    return ok(line({ step: "config", label: "Reading settings…" }) + line(answer));
  },
  readTextFile() {
    return LOG;
  },
  // A run takes a while, as the real script does, so the dialog polls its log meanwhile.
  latency(kind, args) {
    return kind === "exec" && !args.args.includes("--repos") && !args.args.includes("--checkouts") && !args.args.includes("--issues") ? 300 : 50;
  },
  async play(sim, View) {
    const text = () => { sim.frame(true); return JSON.stringify(serialize(sim.tree)); };
    const check = (cond, msg) => { if (!cond) sim.errors.push(`check failed: ${msg}`); };
    const runs = () => sim.trace.filter((e) => e.kind === "exec" && !e.args[0].endsWith("improve-prompt.mjs") && !e.args.includes("--repos") && !e.args.includes("--checkouts") && !e.args.includes("--issues"));
    const arg = (name) => { const a = runs().at(-1)?.args ?? []; return a.includes(name) ? a[a.indexOf(name) + 1] : undefined; };
    const type = async (value, input = "input") => { sim.view[input].set_value(value); sim.view[input].emit("change", {}, sim.cx()); await sim.advance(10); };
    const key = async (k, modifiers = {}) => { await sim.click("create-task", "on_key_down", { key: k, modifiers }); await sim.advance(200); };
    const closes = () => sim.trace.filter((e) => e.kind === "closeOverlay").length;
    const mount = async (props) => { answer = DONE; await sim.mount(View, props); await sim.advance(200); };

    // 1. The global board: Workspace → Space by typing and ↵; Alt+← goes back; an issue
    // number lists the open issues it starts; ↓ then ↵ creates with the second one.
    await mount({ global: true, overlay: "ov1" });
    check(text().includes("ws-w1") && text().includes("ws-w2") && !text().includes("chip-workspace"), "starts at Workspace, nothing picked");
    check(text().includes("mods/workspace/icons/user.svg") && text().includes("4 spaces"), "workspaces show their badge and space count (its root too, no worktree)");
    await type("bu");
    check(text().includes("ws-w2") && !text().includes("ws-w1"), "typing filters the workspaces");
    await key("enter");
    check(text().includes("chip-workspace") && text().includes("sp-spC") && !text().includes("sp-spS"), "↵ picks bussinet and lists its spaces");
    await key("left", { alt: true });
    check(text().includes("ws-w1") && !text().includes("chip-workspace"), "Alt+← goes back to Workspace");
    await type("per");
    await key("enter");
    check(text().includes("mods/my-spaces/icons/brain.svg") && text().includes("sp-spDR") && text().includes(DEVSPACE.replace(/\\/g, "\\\\")), "the tree shows every space with its mark and folder");
    await type("sand");
    check(text().includes("sp-spS") && !text().includes("sp-spD") && !text().includes("sp-spW") && !text().includes("sp-spRoot"), "spaces filter; no worktree");
    await key("enter");
    await sim.advance(300);
    sim.snapshot("issue step");
    check(text().includes("chip-space") && !text().includes("chip-repo") && text().includes("issue-1072"), "one repo: straight to Issue, the issues listed");
    await type("10");
    check(text().includes("issue-1072") && text().includes("issue-1069") && !text().includes("issue-3\""), "a number lists the issues it starts");
    const enters = (text().match(/"↵"/g) ?? []).length;
    check(enters === 3, `every row keeps its ↵ slot, so moving never shifts a row (${enters} for 3 rows)`);
    await key("down");
    let before = closes();
    await key("enter");
    await sim.advance(160);
    sim.snapshot("running");
    check(text().includes("Reading the issue…"), "the running line shows the log's last step");
    await sim.advance(400);
    check(arg("--issue") === "1070" && arg("--stage") === "todo" && arg("--folder") === SANDBOX, "↓↵ runs the second issue, todo, from the space's folder");
    check(arg("--agent") === "claude" && arg("--repo") === "D:/personal/create-task-sandbox", "Claude Code by default, on the space's repo");
    check(closes() === before + 1, "done closes the dialog");

    // 2. A space's anchor: locked chips, straight to Issue. Tab for Backlog; a description offers a new
    // task first, then the issues that share its words.
    await mount({ space: "spS", overlay: "ov2" });
    check(text().includes("chip-workspace") && text().includes("chip-space") && text().includes("lock.svg"), "workspace and space locked");
    await key("left", { alt: true });
    check(text().includes("issue-1072") && !text().includes("back to"), "Alt+← never leaves the locked steps, and the keys row offers no way back");
    await key("tab");
    await type("Avisar cuando la exportación tarda");
    check(text().includes("new-text") && text().includes("issue-3") && text().includes("issue-2") && !text().includes("issue-1072"), "new-task row, then issues with the same words");
    before = closes();
    await key("enter");
    await sim.advance(400);
    check(arg("--text") === "Avisar cuando la exportación tarda" && arg("--stage") === "backlog", "↵ creates from the text in the backlog");
    check(sim.trace.some((e) => e.kind === "notify" && e.n.title === "Task in the backlog") && closes() === before + 1, "a notice, closed");

    // 3. Alt+A (keys.json binds it for this mod): the agent search lists installed agents only; picking Pi runs with Pi's argv.
    await mount({ space: "spS", overlay: "ov3" });
    await key("a", { alt: true });
    check(text().includes("agent-menu") && text().includes("agent-claude") && text().includes("agent-pi") && !text().includes("agent-codex"), "Alt+A lists the installed agents");
    // One Esc comes as the key and as keys.json's command in the same tick: only the menu closes.
    let shut = closes();
    await sim.click("create-task", "on_key_down", { key: "escape", modifiers: {} });
    sim.view.escapeOnce(sim.cx(), "command");
    await sim.advance(100);
    check(!text().includes("agent-menu") && closes() === shut, "Esc closes the agent menu, not the dialog");
    await key("a", { alt: true });
    await type("p", "agentInput");
    check(text().includes("agent-pi") && !text().includes("agent-claude"), "the agent search filters");
    // herdr reports one ↵ twice: the dialog's key and the field's submit. Pi must stay picked.
    await sim.click("create-task", "on_key_down", { key: "enter", modifiers: {} });
    sim.view.agentInput.emit("submit", {}, sim.cx());
    await sim.advance(200);
    check(!text().includes("agent-menu") && sim.view.agent.key === "pi", "↵ picks Pi and closes the menu, even with the field's submit after the key");
    await type("3");
    await key("enter");
    await sim.advance(400);
    check(arg("--agent") === "pi" && arg("--agent-run") === JSON.stringify(["pi"]) && arg("--issue") === "3", "the run uses Pi");

    // Esc with no menu open closes the dialog.
    shut = closes();
    await key("escape");
    check(closes() === shut + 1, "Esc with no menu closes the dialog");

    // 4. A devspace with two repos: a Repo step; Alt+← from Issue goes back to Repo, not past the lock.
    await mount({ space: "spC", overlay: "ov4" });
    await sim.advance(200);
    check(text().includes("repo-caos-api") && text().includes("repo-caos\""), "two repos: the Repo step lists them");
    await type("api");
    await key("enter");
    await sim.advance(200);
    check(text().includes("chip-repo") && text().includes("issue-1072"), "the repo picked, on to Issue");
    await key("left", { alt: true });
    check(text().includes("repo-caos-api") && !text().includes("chip-repo"), "Alt+← goes back to Repo");

    // 5. The branch exists: ask, ↵ reruns with --existing.
    await mount({ space: "spS", overlay: "ov5" });
    answer = { ask: { branch: "feat/2-x" } };
    await type("2");
    await key("enter");
    await sim.advance(400);
    check(text().includes("The branch feat/2-x exists."), "ask shows the branch");
    answer = DONE;
    await key("enter");
    await sim.advance(400);
    check(runs().at(-1).args.includes("--existing") && arg("--issue") === "2", "↵ on ask reruns with --existing");

    // 6. A worktree has it; a failed step; a number with no open issue.
    await mount({ space: "spS", overlay: "ov6" });
    answer = { exists: { branch: "story/1", path: "D:/x" } };
    await type("3");
    await key("enter");
    await sim.advance(400);
    check(text().includes("A worktree already has story/1"), "exists is told");
    await mount({ space: "spS", overlay: "ov7" });
    answer = { error: { step: "read", label: "Reading the issue…", output: "gh: TLS handshake timeout" } };
    await type("3");
    await key("enter");
    await sim.advance(400);
    check(text().includes("Failed: Reading the issue…") && text().includes("TLS handshake timeout"), "a failed step shows its label and output");
    await key("enter");
    check(text().includes("stage-todo"), "↵ on an error goes back to the form");
    await mount({ space: "spS", overlay: "ov8" });
    const n = runs().length;
    await type("999");
    await key("enter");
    check(runs().length === n && text().includes("No open issue #999"), "a number with no open issue runs nothing");

    // 7. The command palette (mod.open, no props): the focused space, prefilled but unlocked; Alt+← changes it.
    await mount({ overlay: "ov9" });
    check(text().includes("chip-space") && !text().includes("lock.svg") && text().includes("issue-1072"), "prefilled from the focused space, nothing locked");
    await key("left", { alt: true });
    check(!text().includes("chip-space") && text().includes("sp-spS") && text().includes("chip-workspace"), "Alt+← goes back to Space, the workspace kept");
    await key("left", { alt: true });
    check(text().includes("ws-w1") && !text().includes("chip-workspace"), "Alt+← again goes back to Workspace");

    // 8. A backlog task's Start: no field, the task and what was written about it; Tab changes nothing;
    // Alt+A picks the agent; ↵ runs --task from the task's folder, and done closes.
    const TASK = { id: "1504", title: "Verify the shared lib", detail: "After the next restart\nopen each panel once.", cwd: SANDBOX, stage: "backlog", issue: null };
    await mount({ task: TASK, overlay: "ov10" });
    check(text().includes("Start task") && text().includes("#1504") && text().includes("After the next restart open each panel once."), "the task and its detail are shown");
    check(text().includes("chip-space") && text().includes("lock.svg") && !text().includes("stage-backlog") && !text().includes("issue-1072"), "its place locked, no issue list, no stage chips");
    await key("tab");
    await key("a", { alt: true });
    await type("p", "agentInput");
    await key("enter");
    check(sim.view.agent.key === "pi" && text().includes("opens Pi on it"), "Alt+A picks the agent, and the screen names it");
    before = closes();
    await key("enter");
    await sim.advance(400);
    check(arg("--task") === "1504" && arg("--issue") === undefined && arg("--text") === undefined, "↵ runs --task, no issue, no text");
    check(arg("--stage") === "todo" && arg("--folder") === SANDBOX && arg("--agent") === "pi" && arg("--repo") === "D:/personal/create-task-sandbox", "todo, from the task's folder, on its repo, with Pi");
    check(closes() === before + 1, "done closes the dialog");
    // The Start button does what ↵ does.
    await mount({ task: TASK, overlay: "ov11" });
    const ran = runs().length;
    await sim.click("start-task");
    await sim.advance(400);
    check(runs().length === ran + 1 && arg("--task") === "1504", "the Start button runs it");
    // A folder with two repos: Repo first, then the task; Alt+← goes back to Repo.
    await mount({ task: { ...TASK, cwd: CAOS, issue: { number: 3, url: "u" } }, overlay: "ov12" });
    check(text().includes("repo-caos-api") && !text().includes("#1504"), "two repos: the Repo step first");
    await type("api");
    await key("enter");
    await sim.advance(200);
    check(text().includes("#1504") && text().includes("Starts issue #3") && text().includes("back to repo"), "then the task, which says its issue starts");
    await key("left", { alt: true });
    check(text().includes("repo-caos-api"), "Alt+← goes back to Repo");

    // 9. Alt+→ goes on with the highlighted row; ⌫ only edits the field. A workspace's own root is a
    // space like the others: with no repository it takes a description, and the task is the folder's.
    await mount({ global: true, overlay: "ov13" });
    await key("right", { alt: true });
    check(text().includes("chip-workspace") && text().includes("sp-spRoot") && text().includes("sp-spS"), "Alt+→ picks the workspace; its root is among its spaces");
    await key("backspace");
    check(text().includes("chip-workspace"), "⌫ on an empty field stays in the step");
    await type("personal");
    await key("right", { alt: true });
    await sim.advance(300);
    check(text().includes("chip-space") && text().includes("This space has no repo") && !text().includes("issue-1072") && text().includes("What the task is about"), "the root has no repo: straight to the description");
    const before9 = runs().length;
    await key("right", { alt: true });
    check(runs().length === before9, "Alt+→ creates nothing in the last step");
    await type("42");
    check(text().includes("new-text"), "with no repo a number is a description too");
    await type("Review the week's notes");
    await key("enter");
    await sim.advance(400);
    check(runs().length === before9 + 1 && arg("--repo") === undefined && arg("--where") === "space" && arg("--folder") === "D:\\personal" && arg("--text") === "Review the week's notes", "the task goes to the folder, with no repo");

    // 10. The tree of spaces, as the sidebar draws it: the sidebar's order, a subspace under its parent
    // with its type's plain icon, and each row says whether its folder is a repo. Any level is one pick.
    await mount({ global: true, overlay: "ov15" });
    await type("per");
    await key("enter");
    const order = ["sp-spRoot", "sp-spS", "sp-spD", "sp-spDR"].map((id) => text().indexOf(`"${id}"`));
    check(order.every((at, i) => at > (order[i - 1] ?? 0)), `the sidebar's order, the subspace under its parent (${order})`);
    check(text().includes("mods/my-spaces/icons/brain.svg") && text().includes("mods/my-spaces/icons/code.svg") && text().includes("1 repo inside"), "type icons, and the repos a space holds");
    check((text().match(/"no repo"/g) ?? []).length === 2 && (text().match(/"repo"/g) ?? []).length === 2, "each row says repo or no repo");
    sim.snapshot("tree");
    await type("space-dev-r");
    check(text().includes('"sp-spD"') && text().includes('"sp-spDR"') && !text().includes("sp-spS"), "a filter keeps the parent of what matches");
    await key("enter");
    await sim.advance(300);
    check(text().includes("space-dev › space-dev-repo") && text().includes("What the task is about"), "and ↵ picks the match, not its parent (no repo in the fake: a description)");
    await key("left", { alt: true });
    check(sim.view.rows()[sim.view.at]?.id === "sp-spDR", "Alt+← goes back to the tree, on the space it left");
    await type("space");
    await key("enter");
    await sim.advance(300);
    check(sim.view.space?.id === "spD", "the parent itself is a pick like any other");
    await mount({ space: "spD", overlay: "ov16" });
    check(text().includes('"sp-spD"') && text().includes('"sp-spDR"') && !text().includes("sp-spS") && !text().includes("back to"), "the anchor of a space with subspaces: that space and its own, nothing above");
    await mount({ space: "spRoot", overlay: "ov17" });
    check(text().includes('"sp-spS"') && sim.view.rows()[sim.view.at]?.id === "sp-spRoot", "the anchor of the workspace's own space: the whole workspace, itself highlighted");

    // 11. A workspace with no root folder holds the spaces put there by hand, as in the sidebar.
    await mount({ global: true, overlay: "ov18" });
    await type("bita");
    await key("enter");
    check(text().includes('"sp-spB"') && !text().includes("sp-spRoot"), "a workspace with no root lists its spaces");

    // 12. Shift+↵ breaks the line of the description instead of creating: the text goes on in a field of
    // several lines, broken at the cursor, and ↵ creates with every line and no break of its own.
    await mount({ space: "spS", overlay: "ov19" });
    await type("First lineSecond line");
    sim.view.input.selected_range = () => ({ start: 10, end: 10 });
    const before12 = runs().length;
    sim.view.input.emit("submit", { shift: true }, sim.cx());
    await key("enter", { shift: true });
    check(runs().length === before12 && sim.view.draft.value() === "First line\nSecond line", "Shift+↵ breaks the line once, at the cursor, and creates nothing");
    check(text().includes("Shift+↵ new line") && !text().includes("↑↓ choose") && text().includes("new-text"), "the keys row says so; the new task row stays");
    sim.snapshot("several lines");
    await type("First line\nSecond line\n", "draft");
    sim.view.draft.emit("submit", { shift: true }, sim.cx());
    await sim.advance(50);
    check(runs().length === before12, "Shift+↵ again only breaks the line");
    await type("First line\nSecond line\nThird", "draft");
    // A plain ↵ reaches the field first, which breaks the line before it reports it.
    await type("First line\nSec\nond line\nThird", "draft");
    sim.view.draft.emit("submit", {}, sim.cx());
    await sim.advance(400);
    check(runs().length === before12 + 1 && arg("--text") === "First line\nSecond line\nThird", `↵ creates with the lines as written (${JSON.stringify(arg("--text"))})`);
    await mount({ global: true, overlay: "ov20" });
    await key("enter", { shift: true });
    check(!text().includes("chip-workspace") && !sim.view.lined, "Shift+↵ does nothing where there is no description");

    // 13. Improve: a description only; while Claude writes, ↵ creates nothing; a long answer takes the
    // field of several lines, and Undo brings back what was typed.
    await mount({ space: "spS", overlay: "ov21" });
    const asks = () => sim.trace.filter((e) => e.kind === "exec" && e.args[0].endsWith("improve-prompt.mjs"));
    await type("107");
    await sim.click("improve");
    check(!asks().length, "an issue's number is not improved");
    await type("arregla el total");
    await sim.click("improve");
    const before13 = runs().length;
    await key("enter");
    check(text().includes("Improving…") && text().includes("improving-row-0") && runs().length === before13, "while it writes the field is covered and ↵ waits");
    await sim.advance(1500);
    const ask = JSON.parse(asks().at(-1).args[1]);
    check(ask.text === "arregla el total" && ask.kind === "task" && ask.folder === SANDBOX, "Claude gets the text and the folder");
    check(sim.view.lined && sim.view.draft.value() === "Corrige el total.\nRevisa el redondeo." && !text().includes("improving-row-0"), "the answer is in the field, over several lines");
    await sim.click("improve-undo");
    check(sim.view.draft.value() === "arregla el total" && !text().includes("improve-undo"), "Undo brings back what was typed");
  },
};
