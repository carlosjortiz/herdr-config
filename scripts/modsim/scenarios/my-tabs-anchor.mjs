// my-tabs: the anchor tab keeps its whole width. With Files open on a shell tab, picking the anchor tab
// closes the side panel but keeps Files as the space's choice; its Files button floats the panel as a
// popup instead of opening it; back on the shell tab, Files opens again.
import { pane, program, space, tab } from "./lib.mjs";

const FOLDER = "D:/repo";
const tabsOf = (active) => [tab("tbA", 1, { active: active === "tbA", name: "⚓" }), tab("tb2", 2, { active: active === "tb2" })];
const layoutWith = (hidden, active) => ({
  type: "row", id: "root", children: [
    { id: "tabs", type: "block", size: { px: 42 } },
    { id: "work-body", type: "row", padding: 8, children: [
      { id: "panel", type: "column", size: { px: 368 }, hidden, children: [{ id: "panel-body", type: "stack", active, children: [
        { id: "files", type: "block", content: { mod: "my-files" } },
        { id: "changes", type: "block", content: { mod: "my-changes" } },
      ] }] },
    ] },
    { id: "status", type: "block", size: { px: 28 } },
  ],
});

export default {
  state: {
    spaces: [space("sp1", 1, FOLDER, tabsOf("tb2"), { active: true })],
    panes: [
      pane("pA", "tbA", { mod: "space-anchor" }),
      pane("p2", "tb2", { terminal: "t2", cwd: FOLDER, prog: program("pwsh", { shell: true }), focused: true }),
    ],
    focused: { space: "sp1", tab: "tb2", pane: "p2", terminal: "t2", shown: null, agent: null, cwd: FOLDER },
    layout: layoutWith(false, "files"),
  },
  exec: (a) => ({ code: 0, stdout: a.args[1] === "agents" ? '{"tasks":[]}' : a.command === "git" ? FOLDER : "", stderr: "" }),
  onRun(command, args, sim) {
    const panel = sim.state.layout.children[1].children[0], body = panel.children[0];
    if (command === "layout.hide") panel.hidden = true;
    if (command === "layout.show") panel.hidden = false;
    if (command === "layout.select") body.active = args.child;
  },
  async play(sim, View) {
    const panel = () => sim.state.layout.children[1].children[0];
    const look = (name) => sim.metric(name, panel().hidden ? "closed" : panel().children[0].active);
    sim.storage.set("panels", JSON.stringify({ sp1: "files" }));
    await sim.mount(View, {});
    await sim.advance(500);
    look("shell tab");
    sim.set({ spaces: [space("sp1", 1, FOLDER, tabsOf("tbA"), { active: true })] });
    await sim.advance(1500);
    look("anchor tab");
    sim.metric("stored on anchor", sim.storage.get("panels"));
    await sim.click("panel-files");
    await sim.advance(100);
    look("anchor tab after Files");
    sim.set({ spaces: [space("sp1", 1, FOLDER, tabsOf("tb2"), { active: true })] });
    await sim.advance(1500);
    look("shell tab again");
  },
};
