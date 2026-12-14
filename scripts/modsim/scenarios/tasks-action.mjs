// tasks: "Done" on a To do item. `wait` places the click: by default its board command ends while a
// timed refresh is already reading the board. The item must leave the list; the metric is how long
// after the click it takes.
import { agent, ok, pane, program, space, tab } from "./lib.mjs";

const FOLDER = "D:\\personal\\herdr-config";
const BOARDS = "C:/Users/sim/.agent-board";
const board = {
  pending: [
    { id: "1288", title: "First thing for later", detail: "why", origin: { name: "s1", sessionId: "S1", cwd: FOLDER }, isOpen: false, createdAt: 1_699_999_000_000, place: { node: "n", name: "herdr-config" } },
    { id: "1289", title: "Second thing for later", detail: "why", origin: { name: "s1", sessionId: "S1", cwd: FOLDER }, isOpen: false, createdAt: 1_699_999_000_000, place: { node: "n", name: "herdr-config" } },
  ],
};

const view = (sim) => ({
  now: sim.now, scope: { node: "n" },
  current: { sessionId: "S1", name: "Session one", goal: "Goal", activity: { text: "editing" },
    groups: [{ id: "TA", goal: "Goal" }],
    tasks: [{ id: "TA1", group: "TA", title: "Step one", status: "in_progress", phase: "coding", startedAt: sim.now - 60000 }] },
  pending: board.pending.map((x) => ({ ...x })),
  sessions: [{ id: "S1", name: "Session one", running: { pid: 1 }, terminal: "t1", mtimeMs: sim.now, done: 0, total: 1 }],
});

export const make = (wait = 3300) => ({
  state: {
    spaces: [space("spA", 1, FOLDER, [tab("tb1", 1, { active: true })], { active: true })],
    panes: [pane("p1", "tb1", { terminal: "t1", cwd: FOLDER, status: "working", prog: program("claude", { agent: true }), focused: true })],
    agents: [agent("t1", "p1", "spA", "tb1", { status: "working" })],
    focused: { space: "spA", tab: "tb1", pane: "p1", terminal: "t1", shown: null, agent: null, cwd: FOLDER },
  },
  latency: (kind, a) => (kind === "exec" && a.command === "node" ? 800 : 50),
  exec(a, sim) {
    const [, cmd, id] = a.args;
    if (cmd === "view") return ok(view(sim));
    if (cmd === "resolve") {
      // board writes the file when it ends (the exec's latency), which wakes the folder watch.
      sim.addTimer(800, () => { board.pending = board.pending.filter((x) => x.id !== id); sim.fire(BOARDS, [`${BOARDS}/boards/S1.json`]); }, false);
      return ok(`resolved ${id}`);
    }
    return ok("");
  },
  async play(sim, View) {
    await sim.mount(View, {});
    await sim.advance(2000);
    sim.snapshot("loaded");
    await sim.click("p:1288");
    // The timed refresh starts at 6 s and reads the board for 800 ms; the click lands so that its
    // board command ends inside that read.
    await sim.advance(wait);
    await sim.click("done-1288");
    sim.metric("ms until the item leaves", await sim.until((text) => !text.includes("First thing for later")));
    await sim.advance(5000);
    sim.snapshot("settled");
  },
});

export default make();
