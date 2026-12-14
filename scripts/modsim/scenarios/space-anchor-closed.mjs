// space-anchor: a task in progress whose session closed keeps its session row, marked closed, and a
// click on it resumes the session in a new tab of the space where it ran, then shows that space. The
// session search under the tiles drops its list down when opened, and a row resumes in this space.
import { ok } from "./lib.mjs";
import { make } from "./space-anchor.mjs";

const base = make("tab");
const closeSession = (answer) => ({
  ...answer,
  agents: [],
  tasks: (answer.tasks ?? []).map((x) => (x.id === "1290" ? { ...x, session: { ...x.session, open: false, terminal: null, name: "Board tasks" } } : x)),
});

export default {
  ...base,
  exec(a, sim) {
    const out = base.exec.call(this, a, sim);
    if (a.args?.[1] !== "agents" || !out?.stdout) return out;
    const answer = JSON.parse(out.stdout);
    return ok(answer.places ? { ...answer, places: Object.fromEntries(Object.entries(answer.places).map(([k, v]) => [k, closeSession(v)])) } : closeSession(answer));
  },
  async play(sim, View) {
    await sim.mount(View, { space: "spA" });
    await sim.advance(3000);
    sim.snapshot("closed session on its task");
    sim.trace.push({ t: sim.now, kind: "step", label: "click the closed session" });
    await sim.click("anchor-task-1290-closed");
    sim.trace.push({ t: sim.now, kind: "step", label: "open the search" });
    // The Popover owns the press; its on_open_change calls this.
    sim.view.setSearching(true, sim.cx());
    await sim.advance(500);
    sim.snapshot("search open");
    sim.trace.push({ t: sim.now, kind: "step", label: "resume the first session" });
    // The drop-down is the Popover's content, a prop rather than a child: look in props too.
    const find = (node, id) => {
      const n = node?.__node;
      if (!n) return null;
      if (n.id === id) return n;
      for (const c of [...n.children, ...n.props.flatMap(([, a]) => a)]) { const hit = find(c, id); if (hit) return hit; }
      return null;
    };
    sim.frame(true);
    const first = find(sim.tree, "anchor-sessions")?.children[0]?.__node;
    if (!first) sim.errors.push("the search shows no session");
    else {
      sim.current = null;
      await first.handlers.on_click({ modifiers: {} }, sim.cx());
      await sim.flush();
    }
    sim.snapshot("resumed");
  },
};
