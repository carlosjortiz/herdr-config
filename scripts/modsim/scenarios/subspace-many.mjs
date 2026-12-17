// subspace as the New space dialog, with many spaces, panes and folders: a render must not walk every
// space and pane again for each folder (Herdr interrupts a render that takes too long). The folder a
// space's terminal is in now is marked "open"; the one it was made in, once it moved, is not.
import { ok, pane, space, tab } from "./lib.mjs";

const N = 60;
const names = Array.from({ length: N }, (_, i) => `repo${String(i).padStart(2, "0")}`);
const tabsOf = (i) => Array.from({ length: 4 }, (_, k) => tab(`tb${i}-${k}`, k + 1));

export default {
  state: {
    // The last space was made in repo59 and its terminal went to repo00; the others stand where they were made.
    spaces: names.slice(30).map((n, i) => space(`sp${i}`, i + 1, `D:\\code\\${n}`, tabsOf(i), { name: n })),
    panes: names.slice(30).flatMap((n, i) => tabsOf(i).map((c, k) => pane(`p${i}-${k}`, c.id, { terminal: `t${i}-${k}`, cwd: n === "repo59" ? "D:\\code\\repo00" : `D:\\code\\${n}` }))),
    shared: { workspaces: [{ id: "w1", name: "Code", roots: ["D:\\code"] }], "workspace.active": "w1" },
  },
  exec: (a) => (a.command === "cmd" ? ok(names.map((n) => `+${n}`).join("\r\n")) : ok("")),
  async play(sim, View) {
    await sim.mount(View, { space: "permanent", overlay: "ov1" });
    await sim.advance(500);
    sim.snapshot("listed");
    const marked = [...sim.text().matchAll(/(repo\d\d) \/ open/g)].map((m) => m[1]);
    if (marked.join() !== ["repo00", ...names.slice(30, 59)].join()) sim.errors.push(`check failed: marked open: ${marked}`);
    const started = performance.now();
    for (let i = 0; i < 20; i++) sim.text();
    sim.metric("ms per render", Math.round((performance.now() - started) / 2) / 10);
  },
};
