// space-anchor: what a click on each part of a task card does. The card opens the task (its issue
// when it has one, else the task-detail dialog); the id chip opens the dialog; the issue and pull
// request chips open their pages; the agent's row goes to the agent; a scheduled task's clock opens
// its schedule. None of them does another's.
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
      ["schedule clock", "anchor-task-1289-schedule"],
    ]) {
      mark(label);
      await sim.click(id);
    }
    sim.snapshot("clicked every part");
    // The clock of a scheduled backlog task says when and with what, and opens its schedule, not the task.
    const opened = sim.trace.filter((e) => e.kind === "openOverlay").at(-1);
    if (opened?.spec.mod !== "task-schedule" || opened.spec.props.task.id !== "1289") sim.errors.push("check failed: the clock opens task-schedule with the task");
    if (!JSON.stringify(sim.result()).includes("daily")) sim.errors.push("check failed: the clock says how often");
  },
};
