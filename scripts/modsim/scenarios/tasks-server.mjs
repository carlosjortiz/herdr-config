// tasks with `board serve` up: the panel reads the board over HTTP, never through node, and the
// server's long poll (/wait) brings a change in as soon as a board command writes it.
import { make as base } from "./tasks-action.mjs";

const s = base();
let version = 1;
let wake = null;

export default {
  ...s,
  fetch({ url }, sim) {
    const u = new URL(url);
    if (u.pathname === "/view") return JSON.parse(s.exec({ args: [null, "view"] }, sim).stdout);
    if (u.pathname === "/wait") {
      if (Number(u.searchParams.get("since")) !== version) return { version };
      return new Promise((resolve) => { wake = resolve; });
    }
    return undefined;
  },
  exec(a, sim) {
    if (a.args[1] === "resolve") {
      // The command's write ends with the exec (tasks-action changes the board then); the server sees
      // it and answers the waiting poll.
      const out = s.exec(a, sim);
      sim.addTimer(800, () => { version++; wake?.({ version }); wake = null; }, false);
      return out;
    }
    return s.exec(a, sim);
  },
  async play(sim, View) {
    await sim.mount(View, {});
    await sim.advance(2000);
    sim.snapshot("loaded");
    await sim.click("p:1288");
    await sim.click("done-1288");
    sim.metric("ms until the item leaves", await sim.until((text) => !text.includes("First thing for later")));
    sim.metric("node reads", sim.trace.filter((e) => e.kind === "exec" && e.args?.[1] === "view").length);
  },
};
