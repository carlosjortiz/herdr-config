// my-tabs: the Tasks panel belongs to a Claude session. With Tasks open on a Claude tab, picking a shell
// tab closes the panel and drops the Tasks button; coming back to the Claude tab opens Tasks again.
import { pane, program, space, tab } from "./lib.mjs";

const FOLDER = "D:/repo";
const tabsOf = (active) => [tab("tb1", 1, { active: active === "tb1" }), tab("tb2", 2, { active: active === "tb2" })];
const layoutWith = (hidden, active) => ({ type: "row", id: "root", children: [{ id: "panel", type: "column", hidden, children: [{ id: "panel-body", type: "stack", active, children: [] }] }] });

export default {
  state: {
    spaces: [space("sp1", 1, FOLDER, tabsOf("tb1"), { active: true })],
    panes: [
      pane("p1", "tb1", { terminal: "t1", cwd: FOLDER, prog: program("claude", { agent: true }), focused: true }),
      pane("p2", "tb2", { terminal: "t2", cwd: FOLDER, prog: program("pwsh", { shell: true }) }),
    ],
    focused: { space: "sp1", tab: "tb1", pane: "p1", terminal: "t1", shown: null, agent: null, cwd: FOLDER },
    layout: layoutWith(false, "tasks"),
  },
  onRun(command, args, sim) {
    const panel = sim.state.layout.children[0], body = panel.children[0];
    if (command === "layout.hide") panel.hidden = true;
    if (command === "layout.show") panel.hidden = false;
    if (command === "layout.select") body.active = args.child;
  },
  async play(sim, View) {
    const panel = () => sim.state.layout.children[0];
    const look = (name) => sim.metric(name, `${panel().hidden ? "closed" : panel().children[0].active}, Tasks button ${sim.text().includes("Tasks") ? "shown" : "gone"}`);
    sim.storage.set("panels", JSON.stringify({ sp1: "tasks" }));
    await sim.mount(View, {});
    await sim.advance(500);
    look("claude tab");
    sim.set({ spaces: [space("sp1", 1, FOLDER, tabsOf("tb2"), { active: true })] });
    await sim.advance(1500);
    look("shell tab");
    sim.set({ spaces: [space("sp1", 1, FOLDER, tabsOf("tb1"), { active: true })] });
    await sim.advance(1500);
    look("claude tab again");
    sim.metric("stored", sim.storage.get("panels"));
  },
};
