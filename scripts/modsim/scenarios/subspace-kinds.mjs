// subspace as the New space dialog: the kind chips. A workspace's root folder is that workspace, nothing to
// pick; a folder right below a root suggests devspace first; inside a recorded devspace only code, test and
// docs, a test name first; deeper elsewhere code first, unless the folder holds a devspace config. The kind
// clicked goes with the new space (space.new.pending); a temporary space shows no chips.
import { ok } from "./lib.mjs";

const shared = {
  workspaces: [{ id: "w1", name: "Biz", roots: ["d:\\biz"] }],
  "workspace.active": "w1",
  "space.kinds": { spC: { kind: "devspace", folder: "D:\\biz\\caos-devspace", at: 1 } },
};

export default {
  state: { spaces: [], panes: [], shared },
  exec: (a) => (a.command === "cmd" ? ok(["+caos-devspace", "-notes", "-qa-tests", "-group", "-proj"].join("\r\n")) : ok("")),
  readTextFile: ({ path }) => (/\\proj\\\.wade\\devspace\.config\.json$/i.test(path) ? "{}" : null),
  async play(sim, View) {
    const check = (cond, what) => { if (!cond) sim.errors.push(`check failed: ${what}`); };
    const chips = () => [...JSON.stringify(sim.result().snapshots.at(-1).tree).matchAll(/"kind-([a-z]+)"/g)].map((m) => m[1]);
    const at = async (path, label) => {
      sim.view.browser.setText(path);
      await sim.advance(800);
      sim.snapshot(label);
      return chips();
    };
    await sim.mount(View, { space: "permanent", overlay: "ov1" });
    await sim.advance(500);
    check((await at("D:\\biz\\", "a root")).join() === "workspace", "a workspace's root is that workspace alone");
    check((await at("D:\\biz\\notes", "below a root")).join() === "devspace,code,test,docs,none", "below a root: devspace first");
    check((await at("D:\\biz\\caos-devspace\\qa-tests", "in a devspace")).join() === "test,code,docs,none", "in a devspace: code, test, docs, a test name first");
    check((await at("D:\\biz\\group\\notes", "deeper")).join() === "code,devspace,test,docs,none", "deeper elsewhere: code first");
    check((await at("D:\\biz\\group\\proj", "a devspace config")).join() === "devspace,code,test,docs,none", "a devspace config puts devspace first");
    await at("D:\\biz\\notes", "below a root again");
    await sim.click("kind-docs");
    await sim.advance(100);
    await sim.click("subspace-add");
    await sim.advance(100);
    const pending = sim.state.shared["space.new.pending"];
    check(pending?.spaceKind === "docs" && pending.folder === "D:\\biz\\notes" && pending.kind === "permanent", `the clicked kind goes with the new space (${JSON.stringify(pending)})`);
  },
};
