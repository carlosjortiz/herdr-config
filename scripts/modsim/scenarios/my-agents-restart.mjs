// my-agents after a restart: t1 was marked later and t2 was done. Their terminals are gone at first,
// come back, and their resumed agents start up working before they rest. Both must read as before;
// then answering t1 clears its mark, and looking at t2 and away again makes it idle.
import { agent, pane, program, space, tab } from "./lib.mjs";

const term = (address) => ({ address, state: "live", labels: {} });
const claude = (address, status, more = {}) => ({ ...agent(address, "p" + address, "sp1", "tb" + address, { status }), ...more });
const all = (s1, s2, more = {}) => ({ agents: [claude("t1", s1), claude("t2", s2, more), claude("t3", "idle")] });

export default {
  state: {
    spaces: [space("sp1", 1, "D:/repo", [tab("tbt1", 1, { active: true }), tab("tbt2", 2), tab("tbt3", 3)], { active: true, name: "repo" })],
    panes: ["t1", "t2", "t3"].map((t) => pane("p" + t, "tb" + t, { terminal: t, status: "idle", prog: program("claude", { agent: true }) })),
    terminals: [term("t9")],
    agents: [],
    shared: { "agents.view": "agents" },
  },
  hc: () => ({ code: 1, stdout: "", stderr: "" }),
  async play(sim, View) {
    sim.storage.set("flagged", '["t1"]');
    sim.storage.set("done", '["t2"]');
    const kept = () => `flagged=${sim.storage.get("flagged")} done=${sim.storage.get("done")}`;
    const step = async (label, changes, ms) => {
      if (changes) sim.set(changes);
      await sim.advance(ms);
      sim.metric(label, kept() + " | " + sim.text());
    };
    await sim.mount(View, {});
    await step("1 terminals gone", null, 5000);
    await step("2 back, starting up working", { terminals: ["t1", "t2", "t3", "t9"].map(term), ...all("working", "working") }, 5000);
    await step("3 at rest", all("idle", "idle"), 1000);
    await step("4 rested 40 s", null, 40000);
    await step("5 t1 answered", all("working", "idle"), 1000);
    await step("6 t2 looked at", all("working", "idle", { focused: true }), 1000);
    await step("7 looked away", all("working", "idle"), 1000);
  },
};
