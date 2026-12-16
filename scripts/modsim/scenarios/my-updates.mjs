// my-updates: the agents at the right end of the status bar, and an agent's card. Every installed
// agent has its icon, one with an update a dot, and Claude Code what is used of its plan's limits;
// the card of an agent that is current says its version and each limit with its reset. HyperFrames
// counts credits, and an agent whose limits could not be read says why in its card.
import { serialize } from "../runtime.mjs";

const NOW = 1_700_000_000_000;
const state = {
  status: { checkedAt: NOW, agents: {
    claude: { installed: "2.1.348", latest: "2.1.348", size: 1 }, agy: { installed: "1.5.29", latest: "1.5.31", size: 308200680 },
    pi: { installed: "1.10.0", latest: "1.10.0", size: null }, hyperframes: { installed: "0.10.44", latest: "0.10.44", size: null },
    codex: { installed: "0.177.4", latest: "0.177.4", size: null },
  } },
  jobs: {}, live: [],
  why: { codex: "its sign-in was refused: run `codex login` again" },
  limits: { hyperframes: { credits: 4867 }, claude: { five_hour: { used_percentage: 63, resets_at: NOW / 1000 + 4500 }, seven_day: { used_percentage: 91, resets_at: NOW / 1000 + 200000 }, scoped: [{ key: "fable", name: "Fable", used_percentage: 65, resets_at: NOW / 1000 + 200000 }] } },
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
    check(bar.includes("update-claude") && bar.includes("update-agy") && bar.includes("update-pi") && bar.includes("update-codex") && bar.includes("update-hyperframes"), "an icon per installed agent");
    check(bar.includes("4,867 cr left"), "HyperFrames' credits in the bar");
    check(bar.includes("5h 63%") && bar.includes("7d 91%") && !bar.includes("Fable"), "the bar: Claude Code's 5-hour limit, its weekly one once over half is used, never one model's");
    sim.snapshot("bar");
    await sim.mount(View, { card: "claude" });
    let card = text();
    check(card.includes("Up to date") && card.includes("2.1.348") && !card.includes("updates-go"), "a current agent's card: its version, nothing to get");
    check(card.includes("5-hour limit") && card.includes("63 % used") && card.includes("resets in 1h 15m") && card.includes("Weekly limit") && card.includes("91 % used") && card.includes("Fable weekly limit") && card.includes("65 % used"), "each limit with what is used and its reset");
    sim.snapshot("card");
    await sim.mount(View, { card: "hyperframes" });
    check(text().includes("Credits") && text().includes("4,867 left"), "credits in the card");
    await sim.mount(View, { card: "codex" });
    check(text().includes("Limits: its sign-in was refused"), "an agent whose limits could not be read says why");
    await sim.mount(View, { card: "agy" });
    card = text();
    check(card.includes("Update available") && card.includes("updates-go") && !card.includes("imit"), "an agent with an update and no limits: the update alone");
  },
};
