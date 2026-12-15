// my-updates: the agents at the right end of the status bar, and an agent's card. Every installed
// agent has its icon, one with an update a dot, and Claude Code what is left of its plan's limits;
// the card of an agent that is current says its version and each limit with its reset.
import { serialize } from "../runtime.mjs";

const NOW = 1_700_000_000_000;
const state = {
  status: { checkedAt: NOW, agents: {
    claude: { installed: "2.1.348", latest: "2.1.348", size: 1 }, agy: { installed: "1.5.29", latest: "1.5.31", size: 308200680 },
    pi: { installed: "1.10.0", latest: "1.10.0", size: null }, hyperframes: { installed: null, latest: "0.10.44", size: null },
  } },
  jobs: {}, live: [],
  limits: { claude: { five_hour: { used_percentage: 63, resets_at: NOW / 1000 + 4500 }, seven_day: { used_percentage: 91, resets_at: NOW / 1000 + 200000 } } },
};

export default {
  state: { props: {}, spaces: [], panes: [], agents: [], shared: { "updates.state": state } },
  exec: () => ({ code: 0, stdout: "", stderr: "" }),
  readTextFile: () => "",
  async play(sim, View) {
    const text = () => { sim.frame(true); return JSON.stringify(serialize(sim.tree)); };
    const check = (cond, msg) => { if (!cond) sim.errors.push(`check failed: ${msg}`); };
    await sim.mount(View, {});
    let bar = text();
    check(bar.includes("update-claude") && bar.includes("update-agy") && bar.includes("update-pi") && !bar.includes("update-hyperframes"), "an icon per installed agent, none for one not installed");
    check(bar.includes("5h 37%") && bar.includes("7d 9%"), "Claude Code's limits say what is left");
    sim.snapshot("bar");
    await sim.mount(View, { card: "claude" });
    let card = text();
    check(card.includes("Up to date") && card.includes("2.1.348") && !card.includes("updates-go"), "a current agent's card: its version, nothing to get");
    check(card.includes("5-hour limit") && card.includes("37 % left") && card.includes("resets in 1h 15m") && card.includes("Weekly limit") && card.includes("9 % left"), "each limit with what is left and its reset");
    sim.snapshot("card");
    await sim.mount(View, { card: "agy" });
    card = text();
    check(card.includes("Update available") && card.includes("updates-go") && !card.includes("limit"), "an agent with an update and no limits: the update alone");
  },
};
