// my-spaces: two spaces in one repo (its main checkout and a linked worktree). Git writes its index
// (an agent's git status), then a commit moves the branch ahead of its upstream. The sidebar must show
// the new ahead count; the metric is how many git reads each event cost. Watch paths come as Windows
// gives them, in the long \\?\ form (seen in a dump of real watch results).
import { ok, pane, program, space, tab } from "./lib.mjs";

const MAIN = "D:/repo", TREE = "D:/repo/.worktrees/feat", GIT = "D:/repo/.git";
let ahead = 0;

function git(args, cwd) {
  const has = (...w) => w.every((x) => args.includes(x));
  if (has("--show-toplevel")) return ok(cwd + "\n");
  if (has("--git-common-dir")) return ok(GIT + "\n");
  if (has("symbolic-ref")) return ok(cwd === MAIN ? "refs/heads/main\n" : "refs/heads/feat\n");
  if (has("rev-list")) return ok(`${cwd === MAIN ? ahead : 0}\t0\n`);
  if (has("worktree", "list")) return ok(`worktree ${MAIN}\nHEAD abc\nbranch refs/heads/main\n\nworktree ${TREE}\nHEAD def\nbranch refs/heads/feat\n\n`);
  return ok("");
}

export default {
  state: {
    spaces: [
      space("sp1", 1, MAIN, [tab("tb1", 1, { active: true })], { active: true, name: "repo" }),
      space("sp2", 2, TREE, [tab("tb2", 1, { active: true })], { name: "feat" }),
    ],
    panes: [
      pane("p1", "tb1", { terminal: "t1", cwd: MAIN, prog: program("pwsh", { shell: true }), focused: true }),
      pane("p2", "tb2", { terminal: "t2", cwd: TREE, prog: program("pwsh", { shell: true }) }),
    ],
    focused: { space: "sp1", tab: "tb1", pane: "p1", terminal: "t1", shown: null, agent: null, cwd: MAIN },
  },
  latency: (kind) => (kind === "exec" ? 120 : 20),
  hc: () => ok({ machines: [] }),
  exec(a) { return a.command === "git" ? git(a.args, a.cwd) : ok(""); },
  async play(sim, View) {
    await sim.mount(View, {});
    await sim.advance(5000);
    sim.snapshot("loaded");
    const reads = () => sim.trace.filter((e) => e.kind === "exec" && e.command === "git").length;
    let before = reads();
    sim.fire(GIT, ["\\\\?\\D:\\repo\\.git\\index"]);
    await sim.advance(3000);
    sim.metric("git reads after an index write", reads() - before);
    sim.snapshot("after an index write");
    before = reads();
    ahead = 1;
    sim.fire(GIT, ["\\\\?\\D:\\repo\\.git\\refs\\heads\\main", "\\\\?\\D:\\repo\\.git\\logs\\HEAD", "\\\\?\\D:\\repo\\.git\\index"]);
    await sim.advance(3000);
    sim.metric("git reads after a commit", reads() - before);
    sim.snapshot("after a commit");
  },
};
