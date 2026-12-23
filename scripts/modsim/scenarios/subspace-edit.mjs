// subspace as Edit space: a space's name and kind. Its recorded kind is the one picked, offered even
// where it wouldn't be suggested; Save renames it and writes its record with a new `at`, keeping its
// folder. A worktree's space shows its repo's kind as text, no chips, and Save leaves its record alone.
import { space, tab } from "./lib.mjs";

const shared = {
  workspaces: [{ id: "w1", name: "Biz", roots: ["d:\\biz"] }],
  "workspace.active": "w1",
  "space.kinds": {
    spD: { kind: "devspace", folder: "D:\\biz\\caos-devspace", at: 1 },
    spR: { kind: "workspace", folder: "D:\\biz\\caos-devspace\\repos\\caos", at: 1 },
    spW: { of: "spR", folder: "D:/biz/caos-devspace/repos/caos/.worktrees/feat", at: 1 },
  },
};

export default {
  state: {
    spaces: [
      space("spD", 1, "D:\\biz\\caos-devspace", [tab("t1", 1)], { name: "caos-devspace" }),
      space("spR", 2, "D:\\biz\\caos-devspace\\repos\\caos", [tab("t2", 1)], { name: "caos" }),
      space("spW", 3, "D:/biz/caos-devspace/repos/caos/.worktrees/feat", [tab("t3", 1)], { name: "feat" }),
    ],
    panes: [],
    shared,
  },
  async play(sim, View) {
    const check = (cond, what) => { if (!cond) sim.errors.push(`check failed: ${what}`); };
    const chips = () => [...JSON.stringify(sim.result().snapshots.at(-1).tree).matchAll(/"kind-([a-z]+)"/g)].map((m) => m[1]);
    await sim.mount(View, { edit: "spR", overlay: "ov1" });
    await sim.advance(500);
    sim.snapshot("edit caos");
    check(chips().join() === "code,test,docs,workspace,none", `inside a devspace: code, test, docs, and its recorded kind (${chips()})`);
    check(sim.view.kinds().kind === "workspace", "its recorded kind is the one picked");
    sim.view.nameInput.set_value("caos-app");
    await sim.click("kind-code");
    await sim.click("subspace-save");
    await sim.advance(100);
    const rename = sim.trace.find((e) => e.kind === "run" && e.command === "space.rename");
    check(rename?.args?.id === "spR" && rename.args.name === "caos-app", "Save renames it");
    const rec = sim.state.shared["space.kinds"].spR;
    check(rec.kind === "code" && rec.folder === "D:\\biz\\caos-devspace\\repos\\caos" && rec.at > 1, `Save writes its kind (${JSON.stringify(rec)})`);

    await sim.mount(View, { edit: "spW", overlay: "ov2" });
    await sim.advance(500);
    sim.snapshot("edit a worktree");
    const text = JSON.stringify(sim.result().snapshots.at(-1).tree);
    check(!chips().length && text.includes("takes the kind of caos"), "a worktree shows its repo's kind, no chips");
    await sim.click("subspace-save");
    await sim.advance(100);
    check(sim.state.shared["space.kinds"].spW.of === "spR" && sim.state.shared["space.kinds"].spW.at === 1, "Save leaves a worktree's record alone");
  },
};
