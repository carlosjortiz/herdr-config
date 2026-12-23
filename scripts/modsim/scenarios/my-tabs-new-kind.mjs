// my-tabs: a space made from the New space dialog takes the kind picked there. The dialog leaves
// { kind, spaceKind, folder, before } in "space.new.pending"; the next space that appears is that one, and
// its record goes to "space.kinds". A temporary space (no spaceKind) gets no record.
import { pane, program, space, tab } from "./lib.mjs";

const OLD = "D:/repo", NEW = "D:\\biz\\notes";
const shell = program("pwsh", { shell: true });

export default {
  state: {
    machines: [{ name: null, layout: "ready" }],
    spaces: [space("sp1", 1, OLD, [tab("tbA", 1, { active: true, name: "⚓" })], { active: true })],
    panes: [pane("pA", "tbA", { mod: "space-anchor" })],
    focused: { space: "sp1", tab: "tbA", pane: "pA", terminal: null, shown: null, agent: null, cwd: OLD },
    shared: { "space.new.pending": { kind: "permanent", spaceKind: "docs", folder: NEW, before: ["sp1"], at: 1700000000000 } },
  },
  exec: (a) => ({ code: 0, stdout: a.args?.[1] === "agents" ? '{"tasks":[]}' : "", stderr: "" }),
  async play(sim, View) {
    const check = (cond, what) => { if (!cond) sim.errors.push(`check failed: ${what}`); };
    await sim.mount(View, {});
    await sim.advance(1500);
    sim.state.spaces = [...sim.state.spaces, space("sp2", 2, NEW, [tab("tb2", 1, { active: true })])];
    sim.state.panes = [...sim.state.panes, pane("p2", "tb2", { terminal: "t2", cwd: NEW, prog: shell })];
    sim.dirty = true;
    await sim.advance(2500);
    const rec = sim.state.shared["space.kinds"]?.sp2;
    check(rec?.kind === "docs" && rec.folder === NEW && rec.at > 0 && !("machine" in rec), `the new space has its record (${JSON.stringify(rec)})`);
    check(!sim.state.shared["space.new.pending"], "the pending space is taken");
    // A temporary one: no record.
    sim.state.shared["space.new.pending"] = { kind: "temporary", before: ["sp1", "sp2"], at: Date.now() };
    sim.state.spaces = [...sim.state.spaces, space("sp3", 3, "D:\\scratch", [tab("tb3", 1, { active: true })])];
    sim.state.panes = [...sim.state.panes, pane("p3", "tb3", { terminal: "t3", cwd: "D:\\scratch", prog: shell })];
    sim.dirty = true;
    await sim.advance(2500);
    check(!sim.state.shared["space.kinds"]?.sp3, "a temporary space gets no record");
    check(sim.state.shared["space.temporary"]?.sp3 === true, "and is marked temporary");
  },
};
