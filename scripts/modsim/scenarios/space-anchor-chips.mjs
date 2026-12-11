// space-anchor: a click on a task's issue chip opens the issue's page in the browser, and does not
// focus the agent working on the task as a click on the card does.
import { make } from "./space-anchor.mjs";

const base = make("tab");
export default {
  ...base,
  async play(sim, View) {
    await sim.mount(View, { space: "spA" });
    await sim.advance(3000);
    await sim.click("anchor-task-P2HD-issue");
    sim.snapshot("clicked the issue chip");
  },
};
