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
      ["card with an issue", "anchor-task-P2HD"],
      ["card without an issue", "anchor-task-P7K2"],
      ["id chip", "anchor-task-P2HD-id"],
      ["issue chip", "anchor-task-P2HD-issue"],
      ["agent row", "anchor-task-P2HD-agent"],
    ]) {
      mark(label);
      await sim.click(id);
    }
    sim.snapshot("clicked every part");
  },
};
