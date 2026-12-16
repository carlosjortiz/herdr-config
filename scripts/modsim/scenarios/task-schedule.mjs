// task-schedule (the Schedule task dialog) on a backlog task of a folder with two repos: a time typed
// reads back in words; Repeat, Model and Runs in are chips; a worktree asks for the repo; Save writes
// one `board ops` schedule with what was picked and closes. A time that is none says so and writes
// nothing. A scheduled task opens with its schedule filled in, and Remove schedule takes it off.
import { ok } from "./lib.mjs";
import { serialize } from "../runtime.mjs";

const FOLDER = "D:\\businet\\caos-devspace";
const REPOS = [{ name: "caos", path: "D:/businet/caos-devspace/repos/caos" }, { name: "caos-api", path: "D:/businet/caos-devspace/repos/caos-api" }];
const AGENTS = [
  { key: "claude", name: "Claude Code", run: ["pwsh", "-File", "claude.ps1"], installed: true, agent: true, icon: "icons/claude.svg" },
  { key: "pi", name: "Pi", run: ["pi"], installed: true, agent: true, icon: "icons/pi.svg" },
];
const task = { id: "1289", title: "Weekly dependency report", detail: "List the outdated packages.", stage: "backlog", cwd: FOLDER, schedule: null };
const line = (o) => JSON.stringify(o) + "\n";

export default {
  state: { props: { task, overlay: "ov1" }, shared: { "new-menu.agents": { "": AGENTS } }, spaces: [], panes: [], agents: [] },
  exec(a) {
    if (a.args.includes("--repos")) return ok(line({ repos: REPOS }));
    return ok("#1289 scheduled\n");
  },
  async play(sim, View) {
    const text = () => { sim.frame(true); return JSON.stringify(serialize(sim.tree)); };
    const check = (cond, msg) => { if (!cond) sim.errors.push(`check failed: ${msg}`); };
    const type = async (value, input = "whenInput") => { sim.view[input].set_value(value); sim.view[input].emit("change", {}, sim.cx()); await sim.advance(10); };
    const writes = () => sim.trace.filter((e) => e.kind === "exec" && e.args.includes("ops"));
    const closes = () => sim.trace.filter((e) => e.kind === "closeOverlay").length;
    const now = new Date(sim.now);

    await sim.mount(View, { task, overlay: "ov1" });
    await sim.advance(200);
    sim.snapshot("open");
    check(text().includes("ts-repo-caos-api") && !text().includes("ts-remove"), "two repos: the worktree asks which; nothing to remove yet");
    await type("soon");
    check(text().includes("Not a time yet."), "what is no time says so");
    await sim.click("ts-save");
    await sim.advance(50);
    check(!writes().length && text().includes("ts-problem"), "Save with no time writes nothing and says why");
    await type(`${now.getFullYear() + 1}-03-05 09:30`);
    check(text().includes("Starts") && text().includes("09:30"), "a date and time reads back in words");
    await sim.click("ts-every-week");
    await sim.click("ts-model-opus");
    await sim.click("ts-save");
    await sim.advance(50);
    check(!writes().length && text().includes("Pick the repo"), "a worktree in a folder with several repos needs one picked");
    await sim.click("ts-repo-caos-api");
    await sim.click("ts-save");
    await sim.advance(100);
    const op = JSON.parse(writes().at(-1)?.args[writes().at(-1).args.indexOf("ops") + 1] ?? "[{}]")[0];
    check(op.op === "schedule" && op.id === "1289" && op.at === new Date(now.getFullYear() + 1, 2, 5, 9, 30).getTime(), "Save schedules the task at the time typed");
    check(op.every === "week" && op.model === "opus" && op.where === "worktree" && op.repo === REPOS[1].path && op.agent === "claude" && op.agentRun === null, "with what was picked");
    check(writes().at(-1).args.includes(FOLDER), "from the task's folder");
    check(closes() === 1, "and closes");

    // Another agent in the space: its command line goes along, and no repo.
    await sim.mount(View, { task, overlay: "ov2" });
    await sim.advance(200);
    await type("09:00");
    await sim.click("ts-agent-pi");
    await sim.click("ts-where-space");
    check(!text().includes("ts-repo-caos") && !text().includes("ts-model-opus"), "the space asks for no repo; Claude's model names are Claude's");
    await sim.click("ts-save");
    await sim.advance(100);
    const other = JSON.parse(writes().at(-1).args[writes().at(-1).args.indexOf("ops") + 1])[0];
    check(other.agent === "pi" && JSON.stringify(other.agentRun) === '["pi"]' && other.where === "space" && other.repo === "" && other.every === "once", "another agent, in the space, once");

    // A scheduled task: filled in, and removable.
    const at = new Date(now.getFullYear() + 1, 2, 5, 9, 30).getTime();
    const scheduled = { ...task, schedule: { at, every: "day", model: "haiku", where: "space" } };
    await sim.mount(View, { task: scheduled, overlay: "ov3" });
    await sim.advance(200);
    sim.snapshot("scheduled");
    check(sim.view.whenInput.value().endsWith("-03-05 09:30") && sim.view.modelInput.value() === "haiku" && text().includes("daily"), "opens with its schedule");
    await sim.click("ts-remove");
    await sim.advance(100);
    const off = JSON.parse(writes().at(-1).args[writes().at(-1).args.indexOf("ops") + 1])[0];
    check(off.off === true && off.id === "1289" && closes() === 3, "Remove schedule takes it off and closes");
  },
};
