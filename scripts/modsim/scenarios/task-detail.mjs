// task-detail: a paused task with an issue, a pull request, a detail of several lines and an agent.
// The dialog shows them all; its links open their pages, "Go to" closes it and focuses the agent.
// A backlog task has a Start button, which hands the task to the create-task dialog, and a Schedule
// button, which hands it to the task-schedule dialog.
const FOLDER = "D:\\personal\\herdr-config";
const task = {
  id: "1290", title: "Task entity in board", detail: "First line of what to do.\nSecond line, with the context.", stage: "progress",
  stageAt: 1_699_999_000_000, doneAt: null, pause: { reason: "Waits on the GitHub issue format another person decides" },
  issue: { number: 17, url: "https://github.com/o/r/issues/17" }, pr: { number: 57, state: "OPEN", url: "https://github.com/o/r/pull/57" },
  branch: "feat/17-board-tasks", merged: null, from: { name: "Planning session", cwd: FOLDER, at: 1_699_996_400_000 },
  session: { id: "S1", cwd: FOLDER, open: true, terminal: "t1" },
};

export default {
  state: { props: { task, agent: { name: "Board tasks", terminal: "t1" }, overlay: "ov1" } },
  exec: () => ({ code: 0, stdout: "", stderr: "" }),
  async play(sim, View) {
    await sim.mount(View, { task, agent: { name: "Board tasks", terminal: "t1" }, overlay: "ov1" });
    sim.snapshot("open");
    await sim.click("td-issue");
    await sim.click("td-pr");
    await sim.click("td-agent");
    // In progress it has no Start; a backlog task has one, which closes this dialog and opens create-task on it.
    if (JSON.stringify(sim.result()).includes("td-start")) sim.errors.push("check failed: a task in progress offers Start");
    const later = { ...task, id: "1289", stage: "backlog", pause: null, pr: null, branch: null, session: null };
    await sim.mount(View, { task: later, agent: null, overlay: "ov2" });
    await sim.click("td-start");
    const opened = sim.trace.filter((e) => e.kind === "openOverlay").at(-1);
    if (opened?.spec.mod !== "create-task" || opened.spec.props.task.id !== "1289") sim.errors.push("check failed: Start opens create-task with the task");
    if (sim.trace.filter((e) => e.kind === "closeOverlay").length !== 2) sim.errors.push("check failed: Start closes the dialog");
    // A backlog task can also be scheduled: the button hands it to the task-schedule dialog; a scheduled one says when it starts.
    await sim.mount(View, { task: later, agent: null, overlay: "ov3" });
    await sim.click("td-schedule");
    const scheduling = sim.trace.filter((e) => e.kind === "openOverlay").at(-1);
    if (scheduling?.spec.mod !== "task-schedule" || scheduling.spec.props.task.id !== "1289") sim.errors.push("check failed: Schedule opens task-schedule with the task");
    await sim.mount(View, { task: { ...later, schedule: { at: sim.now + 3600000 * 30, every: "day", model: "opus", where: "space" } }, agent: null, overlay: "ov4" });
    sim.snapshot("scheduled");
    const shown = JSON.stringify(sim.result());
    if (!shown.includes("Change schedule") || !shown.includes("daily · opus · in the space")) sim.errors.push("check failed: a scheduled task says when and how it starts");
    // Delete asks once; Keep it goes back with nothing done; a second yes deletes it on the board and closes.
    const deletes = () => sim.trace.filter((e) => e.kind === "exec" && e.args.includes("delete"));
    const closed = sim.trace.filter((e) => e.kind === "closeOverlay").length;
    await sim.mount(View, { task: later, agent: null, overlay: "ov5" });
    await sim.click("td-delete");
    sim.snapshot("asking");
    await sim.click("td-keep");
    if (deletes().length) sim.errors.push("check failed: asking deletes nothing");
    await sim.click("td-delete");
    await sim.click("td-delete-now");
    await sim.advance(100);
    if (deletes().length !== 1 || !deletes()[0].args.includes("1289") || !deletes()[0].args.includes("--any")) sim.errors.push("check failed: Delete deletes the task, wherever it belongs");
    if (sim.trace.filter((e) => e.kind === "closeOverlay").length !== closed + 1) sim.errors.push("check failed: and closes the dialog");
  },
};
