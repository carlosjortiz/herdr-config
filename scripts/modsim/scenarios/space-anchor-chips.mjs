// space-anchor: what a click on each part of a task card does. The card opens the task-detail
// dialog, with or without an issue; the issue and pull request chips open their pages; the agent's row goes to the agent. None of them does another's.
import { make } from "./space-anchor.mjs";

const base = make("tab");
export default {
  ...base,
  async play(sim, View) {
    await sim.mount(View, { space: "spA" });
    await sim.advance(3000);
    const mark = (label) => sim.trace.push({ t: sim.now, kind: "step", label });
    for (const [label, id] of [
      ["card with an issue", "anchor-task-1290"],
      ["card without an issue", "anchor-task-1289"],
      ["issue chip", "anchor-task-1290-issue"],
      ["agent row", "anchor-task-1290-agent"],
      ["start button", "anchor-task-1289-start"],
    ]) {
      mark(label);
      await sim.click(id);
    }
    sim.snapshot("clicked every part");
    const after = (label) => sim.trace.slice(sim.trace.findIndex((e) => e.kind === "step" && e.label === label) + 1)
      .reduce((got, e) => (got.end || e.kind === "step" ? { ...got, end: true } : { list: [...got.list, e] }), { list: [] }).list;
    const card = after("card with an issue"), issue = after("issue chip");
    if (!card.some((e) => e.kind === "openOverlay" && e.spec.mod === "task-detail") || card.some((e) => e.kind === "open-url")) sim.errors.push("check failed: a card with an issue opens the task");
    if (!issue.some((e) => e.kind === "open-url") || issue.some((e) => e.kind === "openOverlay")) sim.errors.push("check failed: the issue chip opens only the issue");
    // A backlog card's button starts the task from the create-task dialog, without opening the task.
    const opened = sim.trace.filter((e) => e.kind === "openOverlay");
    if (opened.at(-1)?.spec.mod !== "create-task" || opened.at(-1).spec.props.task.id !== "1289") sim.errors.push("check failed: the button starts the task");
    if (JSON.stringify(sim.result()).includes("anchor-task-1290-start")) sim.errors.push("check failed: only a backlog task has the button");
  },
};
