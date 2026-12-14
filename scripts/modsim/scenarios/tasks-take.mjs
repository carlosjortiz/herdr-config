// tasks: "Work on it here" on a To do item takes it for the session on screen and types the task into
// its agent when the agent can take a message: done or idle, not working or waiting on you. `status`
// is the agent's status when the button is pressed.
import { make as base } from "./tasks-action.mjs";
import { ok } from "./lib.mjs";

export const make = (status) => {
  const s = base();
  s.state.agents = s.state.agents.map((a) => ({ ...a, status }));
  s.state.panes = s.state.panes.map((p) => ({ ...p, status }));
  return {
    ...s,
    exec(a, sim) {
      if (a.args[1] === "take") return ok(`took #${a.args[2]} as #1290\n`);
      return s.exec(a, sim);
    },
    async play(sim, View) {
      await sim.mount(View, {});
      await sim.advance(2000);
      await sim.click("p:1288");
      await sim.click("work-1288");
      await sim.advance(2000);
    },
  };
};

export default make("done");
