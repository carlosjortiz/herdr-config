// space-anchor: what a click on each part of a task card does. The card opens the task (its issue
// when it has one, else the task-detail dialog); the id chip opens the dialog; the issue and pull
// request chips open their pages; the agent's row goes to the agent. None of them does another's.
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
      ["id chip", "anchor-task-1290-id"],
      ["issue chip", "anchor-task-1290-issue"],
      ["agent row", "anchor-task-1290-agent"],
      ["start button", "anchor-task-1289-start"],
    ]) {
      mark(label);
      await sim.click(id);
    }
    sim.snapshot("clicked every part");
    // A backlog card's button starts the task from the create-task dialog, without opening the task.
    const opened = sim.trace.filter((e) => e.kind === "openOverlay");
    if (opened.at(-1)?.spec.mod !== "create-task" || opened.at(-1).spec.props.task.id !== "1289") sim.errors.push("check failed: the button starts the task");
    if (JSON.stringify(sim.result()).includes("anchor-task-1290-start")) sim.errors.push("check failed: only a backlog task has the button");
  },
};
