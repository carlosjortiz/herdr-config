// The global board with many spaces and tasks, each task in a folder of its own: a render must not
// compare each card's folder with every space's (Herdr interrupts a render that takes too long).
// A folder goes to the deepest space that holds it, never to one whose name only starts the same.
import { ok, pane, space, tab } from "./lib.mjs";

const N = 60;
const names = Array.from({ length: N }, (_, i) => `repo${i}`);
const layout = { id: "root", children: [{ id: "work-stack", type: "stack", active: "board", children: [{ id: "work" }, { id: "board" }] }] };
const task = (id, cwd) => ({ id, title: `Task ${id}`, detail: null, stage: "backlog", stageAt: 1_699_999_000_000, doneAt: null, pause: null, issue: null, pr: null,
  branch: null, merged: null, cwd, session: null });
const tasks = [
  ...Array.from({ length: 120 }, (_, i) => task(`${i}`, `D:\\code\\repo${i % N}\\src\\part${i}`)),
  task("deep", "D:/Code/repo1/packages/inner/src/"),
  task("tree", "D:\\code\\repo2\\.worktrees\\fix\\src"),
  task("alike", "D:\\code\\repo10x"),
  task("none", "E:\\elsewhere"),
];

export default {
  state: {
    props: { global: true },
    layout,
    spaces: [
      ...names.map((n, i) => space(`sp${i}`, i + 1, `D:\\code\\${n}`, [tab(`tb${i}`, 1)], { name: n, active: i === 0 })),
      space("spInner", 98, "D:\\code\\repo1\\packages\\inner", [tab("tbInner", 1)], { name: "inner" }),
      space("spTree", 99, "D:\\code\\repo2\\.worktrees\\fix", [tab("tbTree", 1)], { name: "fix" }),
    ],
    panes: names.map((n, i) => pane(`p${i}`, `tb${i}`, { terminal: `t${i}`, cwd: `D:\\code\\${n}` })),
    agents: [],
    focused: { space: "sp0", tab: "tb0", pane: "p0", terminal: "t0", shown: null, agent: null },
    shared: { workspaces: [{ id: "w1", name: "Code", icon: "user", color: "ansi4", roots: ["D:\\code"] }] },
  },
  exec: (a) => ok(a.args[1] === "agents" ? { now: 1_700_000_000_000, scope: { level: "all", name: "All", node: "*", roots: [] }, tasks, agents: [] } : ""),
  async play(sim, View) {
    await sim.mount(View, { global: true });
    await sim.advance(1500);
    sim.snapshot("shown");
    const text = sim.text();
    for (const want of [/#deep \/ › \/ inner/, /#tree \/ › \/ repo2 \/ › \/ fix/, /#alike \/ › \/ D:\\code\\repo10x/, /#none \/ › \/ E:\\elsewhere/]) {
      if (!want.test(text)) sim.errors.push(`check failed: ${want}`);
    }
    const replace = RegExp.prototype[Symbol.replace];
    let count = 0;
    RegExp.prototype[Symbol.replace] = function (...a) { count++; return replace.apply(this, a); };
    sim.text();
    RegExp.prototype[Symbol.replace] = replace;
    sim.metric("regex replaces per render", count);
    if (count > 2000) sim.errors.push(`check failed: ${count} regex replaces in one render`);
    const started = performance.now();
    for (let i = 0; i < 20; i++) sim.text();
    sim.metric("ms per render", Math.round((performance.now() - started) / 2) / 10);
  },
};
