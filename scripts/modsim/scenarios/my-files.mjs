// my-files: the tree with three folders opened, then a file appears in the last one and the folder
// watch fires. Metrics: how long each folder takes to open, and the new file to show.
import { ok, pane, program, space, tab } from "./lib.mjs";

const ROOT = "D:/repo";
const tree = {
  "D:/repo": [["src", true], ["docs", true], ["lib", true], ["README.md", false]],
  "D:/repo/src": [["a.txt", false], ["b.txt", false]],
  "D:/repo/docs": [["guide.md", false]],
  "D:/repo/lib": [["x.js", false]],
};

// Windows PowerShell is the slowest program to start here (measured live: 0.6-1 s per folder); node
// lists one in about 50 ms (list.mjs, measured live).
const latency = (kind, a) => (kind !== "exec" ? 20 : a.command === "powershell" ? 700 : a.command === "node" ? 50 : 120);
const listing = (path) => {
  const entries = tree[path];
  return entries ? ok(entries.map(([name, dir]) => ({ name, dir }))) : { code: 1, stdout: "", stderr: `no folder ${path}` };
};

export default {
  state: {
    spaces: [space("spA", 1, ROOT, [tab("tb1", 1, { active: true })], { active: true })],
    panes: [pane("p1", "tb1", { terminal: "t1", cwd: ROOT, prog: program("pwsh", { shell: true }), focused: true })],
    focused: { space: "spA", tab: "tb1", pane: "p1", terminal: "t1", shown: null, agent: null, cwd: ROOT },
  },
  latency,
  exec(a) {
    if (a.command === "node" && a.args[0].endsWith("list.mjs")) return listing(a.args[1]);
    if (a.command === "powershell") {
      const script = a.args[a.args.length - 1];
      return listing(script.slice(script.lastIndexOf(" '") + 2, -1));
    }
    if (a.command === "git" && a.args.includes("--show-toplevel")) return ok(ROOT + "\n");
    if (a.command === "git" && a.args.includes("status")) return ok(" M src/a.txt\0");
    return ok("");
  },
  async play(sim, View) {
    await sim.mount(View, {});
    sim.metric("ms until the root shows", await sim.until((text) => text.includes("README.md")));
    const opened = [];
    for (const [folder, child] of [["src", "b.txt"], ["docs", "guide.md"], ["lib", "x.js"]]) {
      await sim.click(`file-${folder}`);
      opened.push(await sim.until((text) => text.includes(child)));
    }
    sim.metric("ms each folder takes to open", opened.join(", "));
    await sim.advance(12000);
    sim.snapshot("three folders open");
    tree["D:/repo/lib"].push(["y.js", false]);
    sim.fire(ROOT, [`${ROOT}/lib/y.js`]);
    sim.metric("ms until a new file shows", await sim.until((text) => text.includes("y.js")));
    await sim.advance(12000);
    sim.snapshot("after the change");
  },
};
