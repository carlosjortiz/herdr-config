// task-detail: a paused task with an issue, a pull request, a detail of several lines and an agent.
// The dialog shows them all; its links open their pages, "Go to" closes it and focuses the agent.
// A backlog task has a Start button, which hands the task to the create-task dialog.
const FOLDER = "D:\\personal\\herdr-config";
const task = {
  id: "1290", title: "Task entity in board", detail: "First line of what to do.\nSecond line, with the context.", stage: "progress",
  stageAt: 1_699_999_000_000, doneAt: null, pause: { reason: "Waits on the GitHub issue format another person decides" },
  issue: { number: 17, url: "https://github.com/o/r/issues/17" }, pr: { number: 57, state: "OPEN", url: "https://github.com/o/r/pull/57" },
  branch: "feat/17-board-tasks", merged: null, from: { name: "Planning session", cwd: FOLDER, at: 1_699_996_400_000 },
  session: { id: "S1", cwd: FOLDER, open: true, terminal: "t1" },
};

// What GitHub gives for its pull request and its issue: a person's comment, then a bot's review.
const said = (bodyText, createdAt, login, __typename = "User") => ({ bodyText, createdAt, author: { __typename, login } });
let github = { p0: { comments: { nodes: [said("The business\nchanged its mind", "2023-11-14T10:00:00Z", "ana")] }, reviews: { nodes: [said("Needs a closer look", "2023-11-14T11:00:00Z", "copilot", "Bot")] } }, p1: { comments: { nodes: [said("On the issue", "2023-11-14T12:00:00Z", "eva")] } } };

export default {
  state: { props: { task, agent: { name: "Board tasks", terminal: "t1" }, overlay: "ov1" } },
  exec: (a) => (a.command !== "gh" ? { code: 0, stdout: "", stderr: "" } : github ? { code: 0, stdout: JSON.stringify({ data: github }), stderr: "" } : { code: 1, stdout: "", stderr: "offline" }),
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
    // Discard asks why: a usual reason fills the field, and the board gets it. Opened with `discard` it asks at once.
    const ran = (...words) => sim.trace.filter((e) => e.kind === "exec" && words.every((w) => e.args.includes(w))).length;
    await sim.mount(View, { task, agent: null, overlay: "ov6" });
    await sim.click("td-discard");
    await sim.click("td-reason-1");
    sim.snapshot("discarding");
    if (ran("discard")) sim.errors.push("check failed: asking discards nothing");
    await sim.click("td-discard-now");
    await sim.advance(100);
    if (ran("discard", "1290", "--reason", "Done another way", "--any") !== 1) sim.errors.push("check failed: Discard sends the reason");
    await sim.mount(View, { task, agent: null, overlay: "ov7", discard: true });
    await sim.click("td-discard-now");
    await sim.advance(100);
    if (ran("discard") !== 2 || ran("discard", "--reason") !== 1) sim.errors.push("check failed: the reason is optional");
    // The last comment a person left on the pull request is a reason too; with none there, the issue's. The
    // facts and the detail make room while it asks.
    const asks = async (overlay, of = task) => {
      await sim.mount(View, { task: of, agent: null, overlay, discard: true });
      await sim.advance(200);
      return sim.text();
    };
    const text = await asks("ov9");
    sim.snapshot("with the last comment");
    if (!text.includes("Last comment on PR #57 · @ana") || text.includes("closer look")) sim.errors.push("check failed: the person's comment shows");
    if (text.includes("Folder") || text.includes("First line")) sim.errors.push("check failed: the facts and the detail make room");
    await sim.click("td-comment");
    await sim.click("td-discard-now");
    await sim.advance(100);
    if (ran("discard", "--reason", "The business changed its mind") !== 1) sim.errors.push("check failed: the comment is the reason");
    github = { ...github, p0: { comments: { nodes: [] }, reviews: { nodes: [] } } };
    if (!(await asks("ov10")).includes("Last comment on issue #17 · @eva")) sim.errors.push("check failed: else the issue's");
    github = { p0: github.p1 };
    if (!(await asks("ov11", { ...task, pr: null })).includes("Last comment on issue #17 · @eva")) sim.errors.push("check failed: a task with only an issue");
    github = null;
    if (!(await asks("ov12")).includes("did not give")) sim.errors.push("check failed: gh failing says so");
    if ((await asks("ov13", { ...task, pr: null, issue: null })).includes("comment")) sim.errors.push("check failed: nothing to read, nothing said");
    // A discarded task says why and can be restored, to the session it had.
    const gone = { ...task, stage: "discarded", pause: null, doneAt: 1_699_999_000_000, discard: { reason: "No longer needed" } };
    await sim.mount(View, { task: gone, agent: null, overlay: "ov8" });
    sim.snapshot("discarded");
    if (!sim.text().includes("No longer needed")) sim.errors.push("check failed: a discarded task says why");
    await sim.click("td-restore");
    await sim.advance(100);
    if (ran("stage", "1290", "todo", "--any") !== 1) sim.errors.push("check failed: Restore");
  },
};
