// my-tabs: the bar says what the place in view is about: its task, issue and pull request, each only where
// there is one, and the git graph in a repository. Another space's never show, nor does another branch's.
import { ok, pane, program, space, tab } from "./lib.mjs";

const MAIN = "D:/repo", TREE = "D:/repo/.worktrees/feat", PLAIN = "D:/notes";
const url = (kind, n) => `https://github.com/o/r/${kind}/${n}`;
const task = (id, stage, more) => ({ id, title: `Task ${id}`, stage, branch: null, issue: null, pr: null, session: null, ...more });
const session = (terminal, open = true) => ({ id: `s-${terminal}`, name: terminal, cwd: TREE, open, terminal });
const TASKS = [
  task("10", "review", { branch: "feat/12-x", issue: { number: 12, state: "OPEN", url: url("issues", 12) }, pr: { number: 57, state: "OPEN", url: url("pull", 57) }, session: session("t9", false) }),
  task("11", "review", { branch: "feat/other", issue: { number: 13, url: url("issues", 13) } }),
  task("14", "done", { branch: "main" }),
];
let tasks = TASKS;
const view = (active) => ({
  spaces: [
    space("sp1", 1, MAIN, [tab("a1", 1, { name: "⚓" }), tab("b1", 2, { active: true })], { active: active === "main", name: "repo" }),
    space("sp2", 2, TREE, [tab("a2", 1, { name: "⚓" }), tab("b2", 2, { active: true })], { active: active === "tree", name: "feat" }),
    space("sp3", 3, PLAIN, [tab("b3", 1, { active: true })], { active: active === "plain", name: "notes" }),
  ],
  panes: [["a1", "b1", "t1", MAIN], ["a2", "b2", "t2", TREE], [null, "b3", "t3", PLAIN]].flatMap(([a, b, t, cwd], i) => [
    ...(a ? [pane(`pa${i}`, a, { mod: "space-anchor" })] : []),
    pane(`pb${i}`, b, { terminal: t, cwd, prog: program("pwsh", { shell: true }), focused: b === { main: "b1", tree: "b2", plain: "b3" }[active] }),
  ]),
  focused: { space: "x", tab: "x", pane: { main: "pb0", tree: "pb1", plain: "pb2" }[active], terminal: null, shown: null, agent: null, cwd: null },
});
const totals = (root, branch) => ({ files: 0, add: 0, del: 0, ahead: 0, behind: 0, conflict: false, root, on: null, branch, isMain: branch === "main" });

export default {
  state: { ...view("tree"), layout: { type: "row", id: "root", children: [] }, shared: { "changes.totals": totals(TREE, "feat/12-x") } },
  exec(a) {
    if (a.command === "git") return a.cwd === PLAIN ? { code: 128, stdout: "", stderr: "fatal: not a git repository" } : ok(a.cwd + "\n");
    if (a.args[1] === "agents") return ok({ tasks });
    return ok("");
  },
  async play(sim, View) {
    const check = (what, good) => { if (!good) sim.errors.push(`check failed: ${what}`); };
    const has = (...ids) => ["about-task", "about-issue", "about-pr", "git-graph"].every((id) => Boolean(sim.findById(id)) === ids.includes(id));
    // The change is drawn, then what it asked for answers.
    const look = async (changes) => { sim.set(changes); await sim.advance(1000); await sim.advance(1000); };
    const last = (kind) => sim.trace.filter((e) => e.kind === kind).at(-1);
    await sim.mount(View, {});
    await sim.advance(1000);
    sim.snapshot("worktree");
    check("a worktree's task, issue, pull request and graph", has("about-task", "about-issue", "about-pr", "git-graph"));
    check("of its branch", ["#10", "#12", "#57"].every((x) => sim.text().includes(x)) && !sim.text().includes("#13"));
    await sim.click("about-pr");
    check("the pull request opens its page", last("open-url")?.url === url("pull", 57));
    await sim.click("about-issue");
    check("the issue opens its page", last("open-url")?.url === url("issues", 12));
    await sim.click("about-task");
    check("the task goes to the board", last("run")?.args?.id === "a2");
    await sim.click("git-graph");
    check("the graph opens on this repository", last("openOverlay")?.spec.mod === "my-graph" && last("openOverlay").spec.props.root === TREE);

    // The totals still say the worktree's branch just after the switch: nothing of it shows on main.
    await look(view("main"));
    check("another space's totals are not this one's", has("git-graph"));
    await look({ shared: { "changes.totals": totals(MAIN, "main") } });
    check("the main branch has no task of its own", has("git-graph"));

    // Agents at work in the space: one in another tab is the space's task; the one in focus wins over it.
    tasks = [...TASKS, task("20", "progress", { session: session("t1") })];
    await look(view("plain"));
    check("outside git there is nothing", has());
    await look(view("main"));
    check("the task a terminal of the space works on", has("about-task", "git-graph") && sim.text().includes("#20"));
  },
};
