// space-anchor: a task in review whose pull request was closed asks whether it goes on; a discarded task
// is in no column, only counted at Done's foot, which shows it in Done's place, where it can be restored.
import { fixture, ok } from "./lib.mjs";
import { make } from "./space-anchor.mjs";

const FOLDER = "D:\\personal\\herdr-config";
const AGENTS = fixture("board-agents.json");
const task = (id, title, stage, more = {}) => ({
  id, title, detail: null, cwd: FOLDER, stage, stageAt: 1_699_999_000_000, doneAt: null, pause: null, discard: null, issue: null, pr: null,
  branch: null, merged: null, session: null, from: { name: null, cwd: FOLDER, at: 1_699_999_000_000 }, ...more,
});
const pr = (number, state) => ({ number, state, url: `https://github.com/o/r/pull/${number}` });
const TASKS = [
  task("1490", "Take categories from the catalog", "review", { issue: { number: 251, state: "OPEN", url: "https://github.com/o/r/issues/251" }, pr: pr(252, "CLOSED") }),
  task("1491", "Still reviewed", "review", { pr: pr(253, "OPEN") }),
  task("1492", "Dropped idea", "discarded", { doneAt: 1_699_999_500_000, discard: { reason: "Done another way" } }),
  task("1493", "Finished by its issue", "done", { doneAt: 1_699_999_500_000, issue: { number: 9, state: "COMPLETED", url: "https://github.com/o/r/issues/9" } }),
];

const base = make("tab");
export default {
  ...base,
  exec(a, sim) { return a.args[1] === "agents" ? ok({ ...AGENTS, agents: [], tasks: TASKS }) : base.exec(a, sim); },
  async play(sim, View) {
    const check = (what, good) => { if (!good) sim.errors.push(`check failed: ${what}`); };
    const ran = (...words) => sim.trace.filter((e) => e.kind === "exec" && words.every((w) => e.args.includes(w))).length;
    await sim.mount(View, { space: "spA" });
    await sim.advance(3000);
    sim.snapshot("shown");
    const tree = () => JSON.stringify(sim.result().snapshots.at(-1).tree);
    check("the closed pull request asks", tree().includes("anchor-task-1490-redo"));
    check("the open one does not", !tree().includes("anchor-task-1491-redo"));
    check("the discarded task is out of the columns", !sim.text().includes("Dropped idea") && sim.text().includes("1 discarded") && sim.text().includes("TASKS · 3"));
    check("a task its issue ended says so", sim.text().includes("issue closed"));
    await sim.click("anchor-task-1490-discard");
    const opened = sim.trace.filter((e) => e.kind === "openOverlay").at(-1)?.spec;
    check("Discard asks why in the dialog", opened?.mod === "task-detail" && opened.props.discard === true && opened.props.task.id === "1490");
    await sim.click("anchor-task-1490-redo");
    await sim.advance(100);
    check("Back to To do moves it", ran("stage", "1490", "todo", "--any") === 1);
    await sim.click("anchor-discarded");
    sim.snapshot("discarded shown");
    check("the discarded ones take Done's place", sim.text().includes("Done another way") && !sim.text().includes("Finished by its issue"));
    await sim.click("anchor-task-1492-restore");
    await sim.advance(100);
    check("Restore sends a task with no session to the backlog", ran("stage", "1492", "backlog", "--any") === 1);
    await sim.click("anchor-discarded");
    check("and back", sim.text().includes("Finished by its issue"));
  },
};
