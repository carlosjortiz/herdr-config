// space-anchor: shown, then hidden for a minute while its agent finishes (the board moves it to done),
// then shown again. `away` is how it hides: another tab of its space, or another space.
// What the anchor shows at each point, and what it ran.
import { agent, fixture, ok, pane, program, space, tab } from "./lib.mjs";

const FOLDER = "D:\\personal\\herdr-config";
const AGENTS = fixture("board-agents.json");
const VIEW = fixture("board-view.json");
let finishedAt = Infinity;

// The place's tasks: one in the backlog, scheduled to start by itself every day, and the agent's, in progress until it finishes (its pull request merged).
const tasks = (done) => [
  { id: "1289", title: "Pause with a reason", detail: null, stage: "backlog", stageAt: 1797000000000, doneAt: null, pause: null, issue: null, pr: null, branch: null, merged: null, session: null ,
    schedule: { at: 1797000000000 + 400 * 86400000, every: "day", model: "opus", where: "space" } },
  { id: "1290", title: "Task entity in board", detail: null, cwd: FOLDER,stage: done ? "done" : "progress", stageAt: 1797000000000, doneAt: done ? 1797001000000 : null, pause: null,
    issue: { number: 17, url: "https://github.com/o/r/issues/17" }, pr: done ? { number: 57, state: "MERGED", url: "https://github.com/o/r/pull/57" } : null, branch: "feat/17-board-tasks", merged: null,
    session: { id: "b3cbedd8-f143-44f0-a93e-db48b9480827", cwd: FOLDER, open: true, terminal: "t13f" } },
];

// `others`: more spaces, each with an anchor of its own (space-anchor-many mounts them hidden).
let others = 0;
function layout(anchorActive, status, spaceActive = true) {
  return {
    spaces: [
      space("spA", 1, FOLDER, [tab("tbAnchor", 1, { active: anchorActive, name: "⚓" }), tab("tbShell", 2, { active: !anchorActive })], { active: spaceActive, name: "herdr-config" }),
      space("spB", 2, "D:\\other", [tab("tbB", 1, { active: true })], { active: !spaceActive, name: "other" }),
      ...Array.from({ length: others }, (_, i) => space(`spX${i}`, 3 + i, `D:\\x${i}`, [tab(`tbX${i}`, 1, { active: true, name: "⚓" })], { name: `x${i}` })),
    ],
    panes: [
      pane("pAnchor", "tbAnchor", { mod: "space-anchor", focused: anchorActive }),
      pane("pAgent", "tbShell", { terminal: "t13f", cwd: FOLDER, status, prog: program("claude", { agent: true }), focused: !anchorActive }),
    ],
    agents: [agent("t13f", "pAgent", "spA", "tbShell", { status })],
    terminals: [{ address: "t13f", labels: {} }],
    focused: { space: "spA", tab: anchorActive ? "tbAnchor" : "tbShell", pane: anchorActive ? "pAnchor" : "pAgent", terminal: anchorActive ? null : "t13f", shown: null, agent: null },
  };
}

export const make = (away, extra = 0) => ((others = extra), {
  state: { ...layout(true, "working"), props: { space: "spA" } },
  latency: (kind, a) => (kind === "exec" && a.command === "node" ? 800 : 50),
  knownAgents: () => [{ ...program("claude", { agent: true }), run: ["claude"], installed: true }],
  exec(a, sim) {
    if (a.command === "git") {
      if (a.args.includes("--show-toplevel")) return ok("D:/personal/herdr-config\n");
      if (a.args.includes("--git-common-dir")) return ok("D:/personal/herdr-config/.git\n");
      return ok("main\n");
    }
    if (a.args[1] === "agents") {
      const done = sim.now >= finishedAt;
      const answer = (cwd) => (cwd === FOLDER
        ? { ...AGENTS, agents: AGENTS.agents.map((x) => ({ ...x, blocked: 0, task: { ...x.task, status: "in_progress" }, stage: done ? "done" : "progress", work: done ? null : "1290" })), tasks: tasks(done) }
        : { ...AGENTS, scope: { ...AGENTS.scope, node: cwd, roots: [cwd] }, agents: [], tasks: [] });
      const cwds = a.args.filter((_, i) => a.args[i - 1] === "--cwd");
      return ok(cwds.length > 1 ? { now: sim.now, places: Object.fromEntries(cwds.map((c) => [c, answer(c)])) } : answer(cwds[0]));
    }
    // A session closes every 20 s, so the Resume list changes while the anchor shows.
    if (a.args[1] === "view") {
      const closed = Math.floor((sim.now - 1_700_000_000_000) / 20000);
      return ok({ ...VIEW, sessions: VIEW.sessions.map((x, i) => (i < closed ? { ...x, running: null } : x)) });
    }
    return ok("");
  },
  async play(sim, View) {
    for (let i = 0; i < others; i++) await sim.mountHidden(View, { space: `spX${i}` });
    await sim.mount(View, { space: "spA" });
    await sim.advance(3000);
    sim.snapshot("shown");
    // Another tab takes the space, or another space takes the window: the anchor is hidden.
    const hidden = (status) => (away === "space" ? layout(true, status, false) : layout(false, status));
    sim.set(hidden("working"));
    sim.show(false);
    await sim.advance(30000);
    finishedAt = sim.now;
    sim.set(hidden("done"));
    await sim.advance(30000);
    // Back to the anchor tab.
    sim.set(layout(true, "done"));
    sim.show(true);
    sim.snapshot("back, at once");
    await sim.advance(1000);
    sim.snapshot("back, after 1 s");
    await sim.advance(20000);
    sim.snapshot("shown 20 s more");
  },
});

export default make("tab");
