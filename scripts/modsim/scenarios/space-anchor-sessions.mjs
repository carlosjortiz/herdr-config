// space-anchor: the session search lists every agent's closed sessions, and a click on a Codex one
// resumes it with Codex (its own agent and arguments), not with Claude. The tab.new in the trace says how.
import { agent, fixture, ok, pane, program, space, tab } from "./lib.mjs";

const FOLDER = "D:\\personal\\herdr-config";
const AGENTS = fixture("board-agents.json");
const at = 1_700_000_000_000;
const SESSIONS = [
  { id: "c1", agent: "claude", resume: ["--resume", "c1"], name: "Claude work", startedAt: at - 9000, mtimeMs: at - 9000, running: null, done: 0, total: 0 },
  { id: "cx1", agent: "codex", resume: ["resume", "cx1"], name: "Codex work", startedAt: at - 5000, mtimeMs: at - 5000, running: null, done: 0, total: 0 },
  { id: "cp1", agent: "copilot", resume: ["--resume=cp1"], name: "Copilot work", startedAt: at - 7000, mtimeMs: at - 7000, running: { pid: 1, status: null }, done: 0, total: 0 },
];

export default {
  state: {
    spaces: [space("spA", 1, FOLDER, [tab("tbAnchor", 1, { active: true, name: "⚓" })], { active: true, name: "herdr-config" })],
    panes: [pane("pAnchor", "tbAnchor", { mod: "space-anchor", focused: true })],
    agents: [],
    terminals: [],
    focused: { space: "spA", tab: "tbAnchor", pane: "pAnchor", terminal: null, shown: null, agent: null },
    props: { space: "spA" },
  },
  knownAgents: () => [{ ...program("claude", { agent: true }), run: ["claude"], installed: true }, { ...program("codex", { agent: true }), run: ["codex"], installed: true }],
  exec(a) {
    if (a.command === "git") return ok(a.args.includes("--show-toplevel") ? "D:/personal/herdr-config\n" : a.args.includes("--git-common-dir") ? "D:/personal/herdr-config/.git\n" : "main\n");
    if (a.args[1] === "agents") return ok({ ...AGENTS, agents: [], tasks: [] });
    if (a.args[1] === "view") return ok({ now: at, scope: {}, current: null, pending: [], sessions: SESSIONS });
    return ok("");
  },
  async play(sim, View) {
    await sim.mount(View, { space: "spA" });
    await sim.advance(2000);
    await sim.click("anchor", "on_key_down", { key: "f" });
    await sim.advance(100);
    sim.snapshot("search open");
    await sim.click("anchor-session-cx1");
    sim.snapshot("after click");
  },
};
