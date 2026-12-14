// create-task (the New task dialog) against a fake create-task.mjs: a space's own folder fixed, a
// workspace root picking a space, the global board picking the workspace first; the progress line
// read from the run's log; done closing the dialog (a backlog task with a notice); the branch that
// exists (ask, then --existing), the worktree that exists, a failed step, and an empty field.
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
const line = (o) => JSON.stringify(o) + "\n";
// What the fake script answers next run, and the log lines it leaves.
let answer = { done: { task: "880", title: "T", branch: "feat/3-x", path: "p", space: "sp9", warnings: [] } };
const LOG = [line({ step: "config", label: "Reading settings…" }), line({ step: "read", label: "Reading the issue…" })].join("");

export default {
  state: {
    props: { space: "spS" },
    spaces: [
      space("spRoot", 1, "D:\\personal", [tab("t1", 1)], { name: "personal" }),
      space("spS", 2, SANDBOX, [tab("t2", 1)], { name: "create-task-sandbox" }),
      space("spD", 3, DEVSPACE, [tab("t3", 1)], { name: "space-dev" }),
      space("spW", 4, `${SANDBOX}\\.worktrees\\feat-2-x`, [tab("t4", 1)], { name: "feat-2-x" }),
      space("spC", 5, CAOS, [tab("t5", 1)], { name: "caos-devspace" }),
    ],
    panes: [], agents: [], focused: { space: "spS", tab: "t2", pane: null },
    shared: {
      workspaces: [
        { id: "w1", name: "personal", roots: ["D:\\personal"] },
        { id: "w2", name: "bussinet", roots: ["D:\\businet"] },
      ],
    },
  },
  exec(a) {
    if (a.args.includes("--repos")) return ok(line({ repos: REPOS[a.args[a.args.indexOf("--folder") + 1]] ?? [] }));
    return ok(line({ step: "config", label: "Reading settings…" }) + line(answer));
  },
  readTextFile() {
    return LOG;
  },
  // A run takes a while, as the real script does, so the dialog polls its log meanwhile.
  latency(kind, args) {
    return kind === "exec" && !args.args.includes("--repos") ? 300 : 50;
  },
  async play(sim, View) {
    const text = () => { sim.frame(true); return JSON.stringify(serialize(sim.tree)); };
    const check = (cond, msg) => { if (!cond) sim.errors.push(`check failed: ${msg}`); };
    const runs = () => sim.trace.filter((e) => e.kind === "exec" && !e.args.includes("--repos"));
    const lastRun = () => runs().at(-1)?.args ?? [];
    const type = (value) => { sim.view.input.set_value(value); sim.view.input.emit("change", {}, sim.cx()); sim.frame(true); };
    const submit = async () => { sim.view.input.emit("submit", {}, sim.cx()); await sim.advance(400); sim.frame(true); };
    const key = (k) => sim.click("create-task", "on_key_down", { key: k });
    const closes = () => sim.trace.filter((e) => e.kind === "closeOverlay").length;

    // 1. A space's anchor: its space and repo fixed; an issue number starts it in todo; done closes.
    answer = { done: { task: "880", title: "T", branch: "feat/3-x", path: "p", space: "sp9", warnings: [] } };
    await sim.mount(View, { space: "spS", overlay: "ov1" });
    await sim.advance(200);
    sim.snapshot("fixed");
    check(text().includes("create-task-sandbox") && !text().includes("sp-spD"), "fixed space shows its repo, no space chips");
    type("#3");
    check(text().includes("Issue #3"), "the field reads #3 as an issue");
    let before = closes();
    sim.view.input.emit("submit", {}, sim.cx());
    await sim.advance(260);
    sim.frame(true);
    sim.snapshot("running");
    check(text().includes("Reading the issue…"), "the running line shows the log's last step");
    await sim.advance(400);
    const a1 = lastRun();
    check(a1.includes("--issue") && a1[a1.indexOf("--issue") + 1] === "3", "runs with --issue 3");
    check(a1[a1.indexOf("--stage") + 1] === "todo" && a1.includes("--log"), "todo with a log");
    check(a1[a1.indexOf("--repo") + 1] === "D:/personal/create-task-sandbox", "the space's repo");
    check(a1[a1.indexOf("--space") + 1] === "spS", "the repo's own space for a story");
    check(closes() === before + 1, "done closes the dialog");

    // 2. Backlog from a description: no issue, a notice, closed.
    await sim.mount(View, { space: "spS", overlay: "ov2" });
    await sim.advance(200);
    await sim.click("stage-backlog");
    type("Exportar en PDF también");
    check(text().includes("A new task from this description"), "a description reads as a new task");
    before = closes();
    // Enter after a chip click (the chip took the field's focus) still creates.
    await key("enter");
    await sim.advance(400);
    const a2 = lastRun();
    check(a2[a2.indexOf("--text") + 1] === "Exportar en PDF también" && a2[a2.indexOf("--stage") + 1] === "backlog", "backlog with --text");
    check(sim.trace.some((e) => e.kind === "notify" && e.n.title === "Task in the backlog"), "a notice for the backlog");
    check(closes() === before + 1, "backlog closes the dialog");

    // 3. The branch exists: ask, Enter reruns with --existing.
    answer = { ask: { branch: "feat/2-history-export-button" } };
    await sim.mount(View, { space: "spS", overlay: "ov3" });
    await sim.advance(200);
    type("2");
    await submit();
    sim.snapshot("ask");
    check(text().includes("The branch feat/2-history-export-button exists."), "ask shows the branch");
    answer = { done: { task: "881", title: "T", branch: "feat/2-history-export-button", path: "p", space: "sp9", warnings: [] } };
    before = closes();
    await key("enter");
    await sim.advance(400);
    check(lastRun().includes("--existing"), "Enter on ask reruns with --existing");
    check(closes() === before + 1, "then closes");

    // 4. A worktree has it: told, nothing rerun.
    answer = { exists: { branch: "story/1", path: "D:/personal/create-task-sandbox" } };
    await sim.mount(View, { space: "spS", overlay: "ov4" });
    await sim.advance(200);
    type("1");
    await submit();
    const n4 = runs().length;
    await key("enter");
    await sim.advance(200);
    sim.snapshot("exists");
    check(text().includes("A worktree already has story/1") && runs().length === n4, "exists tells and does nothing");

    // 5. A failed step: its label and output; Enter goes back to the form.
    answer = { error: { step: "read", label: "Reading the issue…", output: "gh api graphql: TLS handshake timeout" } };
    await sim.mount(View, { space: "spS", overlay: "ov5" });
    await sim.advance(200);
    type("9");
    await submit();
    sim.snapshot("error");
    check(text().includes("Failed: Reading the issue…") && text().includes("TLS handshake timeout"), "error shows the step and its output");
    await key("enter");
    check(text().includes("stage-todo"), "Enter on an error goes back to the form");

    // 6. Empty field: a problem, no run.
    await sim.mount(View, { space: "spS", overlay: "ov6" });
    await sim.advance(200);
    const n6 = runs().length;
    await submit();
    check(runs().length === n6 && text().includes("Type an issue number"), "an empty field runs nothing");

    // 7. A workspace root's anchor: pick one of its spaces (no root, no worktree); its repo follows.
    answer = { done: { task: "882", title: "T", branch: "feat/5-x", path: "p", space: "sp9", warnings: [] } };
    await sim.mount(View, { space: "spRoot", overlay: "ov7" });
    await sim.advance(200);
    sim.snapshot("workspace");
    check(text().includes("sp-spS") && text().includes("sp-spD") && !text().includes("sp-spRoot") && !text().includes("sp-spW") && !text().includes("sp-spC"),
      "the root lists its own spaces, not itself, a worktree or another workspace's");
    type("5");
    await submit();
    check(text().includes("Pick a space."), "no space picked: asked to pick one");
    await sim.click("sp-spD");
    await sim.advance(200);
    check(text().includes("space-dev"), "the devspace's repo shows");
    await submit();
    const a7 = lastRun();
    check(a7[a7.indexOf("--repo") + 1] === "D:/personal/space-dev/repos/space-dev" && a7[a7.indexOf("--folder") + 1] === DEVSPACE, "a devspace runs on repos/<repo> with its own folder");

    // 8. The global board: the workspace first, then its spaces; several repos give repo chips.
    await sim.mount(View, { global: true, overlay: "ov8" });
    await sim.advance(200);
    check(text().includes("ws-w1") && text().includes("ws-w2"), "global lists the workspaces");
    await sim.click("ws-w2");
    check(text().includes("sp-spC") && !text().includes("sp-spS"), "picking a workspace lists its spaces");
    await sim.click("sp-spC");
    await sim.advance(200);
    sim.snapshot("global");
    check(text().includes("repo-caos-api"), "several repos give repo chips");
    await sim.click("repo-caos-api");
    type("7");
    await submit();
    check(lastRun()[lastRun().indexOf("--repo") + 1] === "D:/businet/caos-devspace/repos/caos-api", "the picked repo runs");
  },
};
