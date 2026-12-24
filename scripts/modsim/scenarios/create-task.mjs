// create-task (the New task dialog) against a fake create-task.mjs, driven by the keyboard as a person
// would: from the global board, Workspace → Space → Issue by typing and ↵, Alt+← going
// back; from a space's anchor, that space picked, straight to Issue, and only the workspace locked; a devspace with two repos and
// its Repo step; an issue number's autocomplete; a description's "New task from this text" row with
// the issues that share its words; Tab for Backlog; Alt+A and the agent search; ↵ hands the run to
// lib.launches, flies its card with task-launch (their scenario plays the run) and closes the dialog;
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
  { number: 1, title: "Preparar la estructura base", branch: null, worktree: null },
];
// A repo with more issues than the list shows at once.
const MANY = Array.from({ length: 24 }, (_, i) => ({ number: 24 - i, title: `Historia ${24 - i}`, branch: null, worktree: null }));
const AGENTS = [
  { key: "claude", name: "Claude Code", run: ["pwsh", "-File", "claude.ps1"], installed: true, agent: true, icon: "icons/claude.svg" },
  { key: "pi", name: "Pi", run: ["pi"], installed: true, agent: true, icon: "icons/pi.svg" },
  { key: "codex", name: "Codex", run: ["codex"], installed: false, agent: true, icon: "icons/codex.svg" },
];
const line = (o) => JSON.stringify(o) + "\n";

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
      space("spT", 8, "E:\\trees\\feat-3-x", [tab("t8", 1)], { name: "feat-3-x" }),
      space("spU", 9, "E:\\trees\\feat-4-x", [tab("t9", 1)], { name: "feat-4-x" }),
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
      "space.kinds": { spU: { of: "spD", folder: "E:\\trees\\feat-4-x", at: 1 }, spT: { of: "spS", folder: "E:\\trees\\feat-3-x", at: 1 }, spD: { kind: "devspace", folder: DEVSPACE, at: 1 }, spDR: { kind: "code", folder: `${DEVSPACE}\\repos\\space-dev`, at: 1 } },
      "space.workspace": { spB: { ws: "w3", manual: true } },
    },
  },
  exec(a) {
    if (a.args[0].endsWith("improve-prompt.mjs")) return ok(JSON.stringify({ text: "Corrige el total.\nRevisa el redondeo." }));
    if (a.args.includes("--checkouts")) return ok(line({ checkouts: Object.fromEntries(JSON.parse(a.args.at(-1)).map((f) => [f, f === SANDBOX || f.endsWith("\\repos\\space-dev") ? "main" : null])) }));
    if (a.args.includes("--repos")) return ok(line({ repos: REPOS[a.args[a.args.indexOf("--folder") + 1]] ?? [] }));
    if (a.args.includes("--issues")) return ok(line({ issues: a.args.at(-1).endsWith("/repos/caos") ? MANY : ISSUES }));
    return ok("");
  },
  // Claude takes a while to improve a text, so the dialog shows it at work meanwhile.
  latency(kind, args) {
    return kind === "exec" && args.args[0].endsWith("improve-prompt.mjs") ? 300 : 50;
  },
  async play(sim, View) {
    const lib = () => globalThis[Symbol.for("herdr.lib.v1")].launches;
    const text = () => { sim.frame(true); return JSON.stringify(serialize(sim.tree)); };
    const check = (cond, msg) => { if (!cond) sim.errors.push(`check failed: ${msg}`); };
    // A run is what the dialog handed to lib.launches, with the script's arguments.
    const runs = () => lib().list();
    const arg = (name) => { const a = runs().at(-1)?.args ?? []; return a.includes(name) ? a[a.indexOf(name) + 1] : undefined; };
    const type = async (value, input = "input") => { sim.view[input].set_value(value); sim.view[input].emit("change", {}, sim.cx()); await sim.advance(10); };
    const key = async (k, modifiers = {}) => { await sim.click("create-task", "on_key_down", { key: k, modifiers }); await sim.advance(200); };
    const closes = () => sim.trace.filter((e) => e.kind === "closeOverlay").length;
    const mount = async (props) => { await sim.mount(View, props); await sim.advance(200); };

    const locks = () => [...sim.view.locked].join();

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
    await type("1");
    check(sim.view.rows().map((r) => r.number).join() === "1,1072,1070,1069", `the exact number comes first, so longer ones never push it out (${sim.view.rows().map((r) => r.number)})`);
    await type("10");
    check(text().includes("issue-1072") && text().includes("issue-1069") && !text().includes("issue-3\""), "a number lists the issues it starts");
    const enters = (text().match(/"↵"/g) ?? []).length;
    check(enters === 3, `every row keeps its ↵ slot, so moving never shifts a row (${enters} for 3 rows)`);
    await key("down");
    let before = closes();
    await key("enter");
    check(arg("--issue") === "1070" && arg("--stage") === "todo" && arg("--folder") === SANDBOX, "↓↵ runs the second issue, todo, from the space's folder");
    check(arg("--agent") === "claude" && arg("--repo") === "D:/personal/create-task-sandbox", "Claude Code by default, on the space's repo");
    const launch = sim.trace.filter((e) => e.kind === "openOverlay").at(-1).spec;
    check(launch.kind === "window" && launch.frame === "none" && launch.props.fly && launch.props.run === runs()[0].id && launch.props.dialog.w === 680, "task-launch flies the run's card from the dialog's place");
    check(runs()[0].title === "#1070 feat(zendesk): migrate outbound auth to OAuth" && runs()[0].log.endsWith(".jsonl") && arg("--log") === runs()[0].log, "with the issue as its title, and the run's log");
    check(runs()[0].ws?.name === "personal" && runs()[0].ws?.icon === "user" && JSON.stringify(runs()[0].space) === JSON.stringify({ id: "spS", name: "create-task-sandbox", depth: 0, path: "create-task-sandbox", branch: "main" }),
      `and where it starts, for its card's chips (${JSON.stringify([runs()[0].ws, runs()[0].space])})`);
    check(closes() === before + 1, "and the dialog closes at once");
    await key("enter");
    check(runs().length === 1, "a second ↵ starts nothing more");

    // 2. A space's anchor: its space picked, straight to Issue; Alt+← changes the space, not the workspace. Tab for Backlog; a description offers a new
    // task first, then the issues that share its words.
    await mount({ space: "spS", overlay: "ov2" });
    check(text().includes("chip-workspace") && text().includes("chip-space") && locks() === "workspace" && text().includes("back to space"), "the space picked, only the workspace locked");
    await key("left", { alt: true });
    check(sim.view.step === "space" && sim.view.rows()[sim.view.at]?.id === "sp-spS" && text().includes("sp-spRoot") && text().includes("sp-spD"), "Alt+← opens the workspace's spaces, on the one it left");
    await key("left", { alt: true });
    check(sim.view.step === "space" && !text().includes("back to"), "Alt+← never leaves the locked workspace, and the keys row offers no way back");
    await key("enter");
    await key("tab");
    await type("Avisar cuando la exportación tarda");
    check(text().includes("new-text") && text().includes("issue-3") && text().includes("issue-2") && !text().includes("issue-1072"), "new-task row, then issues with the same words");
    before = closes();
    await key("enter");
    check(arg("--text") === "Avisar cuando la exportación tarda" && arg("--stage") === "backlog" && runs().at(-1).stage === "backlog", "↵ creates from the text in the backlog");
    check(runs().at(-1).title === "Avisar cuando la exportación tarda" && closes() === before + 1, "the text is the card's title; the dialog closes");

    // A worktree's anchor: the task is its repo's space's, by the folder and by the record my-spaces keeps.
    const own = () => sim.view.space?.id;
    await mount({ space: "spW", overlay: "ov2w" });
    check(own() === "spS" && locks() === "workspace" && !text().includes("feat-2-x"), `a worktree's anchor picks its repo's space (${own()})`);
    await type("From a worktree");
    await key("enter");
    check(arg("--folder") === SANDBOX && runs().at(-1).space.id === "spS", "and the task goes there");
    await mount({ space: "spT", overlay: "ov2t" });
    check(own() === "spS" && sim.view.ws?.id === "w1", `a worktree outside its repo's folder too (${own()})`);
    await mount({ space: "spU", overlay: "ov2u" });
    check(own() === "spD" && sim.view.step === "issue" && locks() === "workspace", `a worktree of a space with subspaces: that space, straight to Issue (${own()}, ${sim.view.step})`);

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

    // 4. A devspace with two repos: a Repo step; Alt+← from Issue goes back to Repo.
    await mount({ space: "spC", overlay: "ov4" });
    await sim.advance(200);
    check(text().includes("repo-caos-api") && text().includes("repo-caos\""), "two repos: the Repo step lists them");
    await type("api");
    await key("enter");
    await sim.advance(200);
    check(text().includes("chip-repo") && text().includes("issue-1072"), "the repo picked, on to Issue");
    await key("left", { alt: true });
    check(text().includes("repo-caos-api") && !text().includes("chip-repo"), "Alt+← goes back to Repo");

    // 5. A number with no open issue.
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
    check(sim.view.agent.key === "pi" && text().includes("Opens Pi in a new branch"), "Alt+A picks the agent, and the screen names it");
    before = closes();
    await key("enter");
    await sim.advance(400);
    check(arg("--task") === "1504" && arg("--issue") === undefined && arg("--text") === undefined, "↵ runs --task, no issue, no text");
    check(arg("--stage") === "todo" && arg("--folder") === SANDBOX && arg("--agent") === "pi" && arg("--repo") === "D:/personal/create-task-sandbox", "todo, from the task's folder, on its repo, with Pi");
    check(runs().at(-1).title === "#1504 Verify the shared lib" && closes() === before + 1, "the task is the card's title; the dialog closes");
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

    // 9b. More issues than the seven on screen: all of them are in the list, ↓ goes past the seventh with the
    // list following, and typing goes back to the top.
    await mount({ space: "spC", overlay: "ov14" });
    await key("enter");
    await sim.advance(300);
    check(MANY.every((it) => text().includes(`"issue-${it.number}"`)), "every open issue is in the list, not only the first seven");
    const scrolled = [];
    sim.view.listScroll = new Proxy(sim.view.listScroll, { get: (h, k) => (k === "scroll_to_item" ? (i) => scrolled.push(i) : h[k]) });
    for (let i = 0; i < 23; i++) await key("down");
    check(scrolled.at(-1) === 23, `the list follows the highlighted row (${scrolled.at(-1)})`);
    await type("Historia");
    check(scrolled.at(-1) === 0 && sim.view.rows().length === 25, "typing goes back to the top, with every match");
    await type("2");
    check(sim.view.rows().map((r) => r.number).join() === "2,24,23,22,21,20", "a number still filters, the exact one first");
    await type("");
    await key("up");
    await key("enter");
    check(arg("--issue") === "1", `↑ from the first row wraps to the last, and ↵ starts it (${arg("--issue")})`);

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
    // Any space's anchor starts in that space, whatever spaces it holds or is under; Alt+← opens the whole tree on it.
    for (const id of ["spD", "spDR", "spRoot"]) {
      await mount({ space: id, overlay: `ov16-${id}` });
      check(own() === id && sim.view.step === "issue" && locks() === "workspace", `the anchor of ${id}: that space, nothing to choose (${own()}, ${sim.view.step})`);
      await key("left", { alt: true });
      check(["spRoot", "spS", "spD", "spDR"].every((s) => text().includes(`"sp-${s}"`)) && sim.view.rows()[sim.view.at]?.id === `sp-${id}`, `Alt+← from ${id}: the whole workspace, itself highlighted`);
    }
    // The palette in a workspace's own space starts there too.
    sim.state.focused = { space: "spRoot", tab: "t1", pane: null };
    await mount({ overlay: "ov17" });
    check(own() === "spRoot" && sim.view.step === "issue" && locks() === "", "the palette in the workspace's own space: that space, nothing locked");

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

    // 14. Where a task with no issue starts: Auto unless Alt+W or a click says otherwise; never asked for
    // an issue, the backlog or a space with no repo.
    await mount({ space: "spS", overlay: "ov22" });
    check(text().includes("where-auto") && sim.view.where === "auto", "a repo's space asks where, Auto picked");
    sim.snapshot("where");
    await type("mejora la skill");
    await key("enter");
    check(arg("--where") === "auto" && Boolean(arg("--repo")), "Auto goes to the script with the repo");
    await mount({ space: "spS", overlay: "ov23" });
    await key("w", { alt: true });
    await key("w", { alt: true });
    await type("mejora la skill");
    await key("enter");
    check(arg("--where") === "space" && Boolean(arg("--repo")), "Alt+W twice: a session with no branch");
    await mount({ space: "spS", overlay: "ov24" });
    await sim.click("where-space");
    await type("1072");
    await key("enter");
    check(arg("--issue") === "1072" && arg("--where") === "worktree", "an issue gets its worktree whatever is picked");
    await mount({ space: "spS", overlay: "ov25" });
    await key("tab");
    check(!text().includes("where-auto"), "the backlog has no where");
    await mount({ space: "spRoot", overlay: "ov26" });
    check(!text().includes("where-auto"), "nor has a space with no repo");
    const backlog = { id: "1610", title: "Mejorar la skill", detail: "En ~/.claude/skills", cwd: SANDBOX, stage: "backlog", issue: null };
    await mount({ task: backlog, overlay: "ov27" });
    check(text().includes("where-auto"), "a backlog task's start asks where too");
    await sim.click("where-space");
    check(text().includes("with no branch"), "and says what the pick does");
    sim.snapshot("start where");
    await key("enter");
    check(arg("--task") === "1610" && arg("--where") === "space", "the backlog task starts as a session");
    await mount({ task: { ...backlog, issue: { number: 1072 } }, overlay: "ov28" });
    check(!text().includes("where-auto"), "a backlog task with an issue has no where");
  },
};
