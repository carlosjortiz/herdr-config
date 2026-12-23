// space-anchor as the global board (props { global: true }) in the layout's work-stack: tasks of two
// workspaces, each card saying where it belongs, its space names going to that space; the filter; Esc back to work; and focusing
// another pane while it shows brings the work area back.
import { agent, ok, pane, program, space, tab } from "./lib.mjs";

const HERDR = "D:\\personal\\herdr-config";
const CAOS = "D:\\businet\\caos-devspace\\repos\\caos";
const stack = (active) => ({ id: "root", children: [{ id: "work-stack", type: "stack", active, children: [{ id: "work" }, { id: "board" }] }] });
const task = (id, title, stage, cwd, extra = {}) => ({ id, title, detail: null, stage, stageAt: 1_699_999_000_000, doneAt: null, pause: null, issue: null, pr: null,
  branch: null, merged: null, from: { name: "s", cwd, at: 1_699_999_000_000 }, cwd, session: null, ...extra });
const answer = {
  now: 1_700_000_000_000, scope: { level: "all", name: "All", node: "*", roots: [] },
  tasks: [
    task("1292", "Check why the sidebar panels got slower", "backlog", HERDR),
    task("1291", "Escáner e impresora de la oficina", "progress", CAOS, { pause: { reason: "Espera la decisión de Jev" } }),
  ],
  agents: [{ sessionId: "S9", terminal: "t2", cwd: CAOS, name: "Resumen de cambios", goal: "goal", stage: "done", activity: null, done: 1, total: 2, blocked: 0, task: null, work: null, updatedAt: 1 }],
};

export default {
  state: {
    props: { global: true },
    layout: stack("board"),
    spaces: [
      space("spH", 1, HERDR, [tab("tbH", 1, { active: true })], { active: true, name: "herdr-config" }),
      space("spC", 2, "D:\\businet\\caos-devspace", [tab("tbC", 1)], { name: "caos-devspace" }),
      space("spR", 3, CAOS, [tab("tbR", 1)], { name: "caos" }),
    ],
    panes: [
      pane("p1", "tbH", { terminal: "t1", cwd: HERDR, prog: program("claude", { agent: true }), focused: true }),
      pane("p2", "tbR", { terminal: "t2", cwd: CAOS, prog: program("claude", { agent: true }) }),
    ],
    agents: [agent("t2", "p2", "spR", "tbR", { status: "done" })],
    focused: { space: "spH", tab: "tbH", pane: "p1", terminal: "t1", shown: null, agent: null },
    shared: {
      subspaces: { spR: "spC" },
      "space.colors": { spH: "ansi4", spC: "ansi3" },
      "space.kinds": { spC: { kind: "devspace", folder: "D:\\businet\\caos-devspace", at: 1 } },
      // herdr-config joins personal by its root folder alone: the sidebar stores only menu picks.
      "space.workspace": { spC: { ws: "w2", manual: true } },
      workspaces: [
        { id: "w1", name: "personal", icon: "user", style: "filled", color: "ansi4", roots: ["D:\\personal"] },
        { id: "w2", name: "bussinet", icon: "briefcase", style: "plain", color: "ansi3", roots: ["D:\\businet"] },
      ],
    },
  },
  exec(a) {
    if (a.args[1] === "agents") return ok(answer);
    return ok("");
  },
  async play(sim, View) {
    await sim.mount(View, { global: true });
    await sim.advance(1500);
    sim.snapshot("shown");
    await sim.click("anchor-task-1291-space-spC");
    await sim.click("anchor-task-1291");
    sim.set({ ...sim.state, focused: { ...sim.state.focused, pane: "p2", space: "spR" } });
    await sim.advance(700);
  },
};
