// A view made before my-brand has loaded the shared code (lib) draws nothing and fails nothing; once the
// code is there it sets up and draws. Every mod that uses lib waits the same way.
import base from "./my-tabs-anchor.mjs";

export default {
  ...base,
  lib: false,
  async play(sim, View) {
    await sim.mount(View, {});
    await sim.advance(500);
    sim.metric("drawn without lib", Boolean(sim.findById("panel-files")));
    await sim.loadLib();
    await sim.advance(500);
    sim.metric("drawn with lib", Boolean(sim.findById("panel-files")));
  },
};
