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
    const opened = () => sim.trace.filter((e) => JSON.stringify(e).includes("openOverlay"));
    globalThis.window = { ...globalThis.window, viewport_size: () => ({ width: 1400, height: 900 }) };
    const at = { position: { x: 300, y: 5 }, local_position: { x: 10, y: 5 }, bounds: { x: 290, y: 0, width: 60, height: 22 } };
    const press = async (id) => { await sim.click(id, "on_mouse_down", at); await sim.click(id); };
    check(!sim.findById("update-claude").handlers.on_hover && !sim.findById("update-claude").handlers.on_mouse_move, "the pointer over an icon opens nothing");
    await press("update-claude");
    check(opened().length === 1 && JSON.stringify(opened()[0]).includes('"popup"') && JSON.stringify(opened()[0]).includes('"card":"claude"'), "a click on an icon opens its card");
    await press("update-claude");
    check(opened().length === 1 && JSON.stringify(sim.trace).includes("closeOverlay"), "a second click closes it");
    await press("update-agy");
    check(opened().length === 2, "a click on another icon opens that one's card");
    // A press on the icon of the open card closes the popup (its copy's close) before the click lands.
    const barProps = sim.state.props;
    sim.state.props = { card: "agy", overlay: `ov${sim.overlay}` };
    View.prototype.close();
    sim.state.props = barProps;
    await press("update-agy");
    check(opened().length === 2, "the click whose press closed the card doesn't open it again");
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
    // GitHub Copilot, not installed: its icon is in the bar and its card installs it.
    sim.state.shared["updates.state"] = { ...state, status: { ...state.status, agents: { ...state.status.agents, copilot: { installed: null, latest: "1.0.129", size: 160369635 } } } };
    await sim.mount(View, {});
    check(text().includes("update-copilot"), "an agent to install has its icon");
    await sim.mount(View, { card: "copilot" });
    card = text();
    check(card.includes("Not installed") && card.includes("1.0.129") && card.includes("153 MB") && card.includes("updates-go") && !card.includes("arrow-right"), "its card: the version to install alone");
    sim.snapshot("install");
    // While it downloads: a ring with the percent where Update was, the megabytes under it, no bar.
    sim.state.shared["updates.state"] = { ...state, live: ["update-agy"], jobs: { agy: { state: "downloading", at: NOW, from: "1.5.29", to: "1.5.31", percent: 42, downloaded: 129 * 1024 * 1024, total: 294 * 1024 * 1024 } } };
    await sim.mount(View, { card: "agy" });
    card = text();
    check(card.includes("Downloading") && card.includes("42%") && card.includes("129 MB of 294 MB") && !card.includes("updates-go") && !card.includes("1.5.31"), "a download: its ring with the percent and the megabytes under it, no versions");
    sim.snapshot("downloading");
    sim.state.shared["updates.state"].jobs.agy = { ...sim.state.shared["updates.state"].jobs.agy, state: "installing" };
    await sim.mount(View, { card: "agy" });
    check(text().includes("100%") && text().includes("Installing"), "installing: the ring full");
  },
};
