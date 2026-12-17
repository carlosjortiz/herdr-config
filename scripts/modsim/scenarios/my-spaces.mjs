// my-spaces: two spaces in one repo (its main checkout and a linked worktree). Git writes its index
// (an agent's git status), then a commit moves the branch ahead of its upstream. The sidebar must show
// the new ahead count; the metric is how many git reads each event cost. Watch paths come as Windows
// gives them, in the long \\?\ form (seen in a dump of real watch results). Last, the worktree's branch
// gets a pull request: its number must show on that row only, with its state's icon and one for checks
// that failed or still run, and stay when gh then fails.
import { ok, pane, program, space, tab } from "./lib.mjs";

const MAIN = "D:/repo", TREE = "D:/repo/.worktrees/feat", GIT = "D:/repo/.git";
let ahead = 0, pr = "none";
const run = (name, startedAt, conclusion) => ({ name, workflowName: "CI", startedAt, status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion: conclusion ?? "" });
const pull = (state, statusCheckRollup = [], isDraft = false) => ok({ number: 57, url: "https://github.com/owner/repo/pull/57", state, isDraft, statusCheckRollup });
const PR = {
  none: { code: 1, stdout: "", stderr: "no pull requests found for branch \"feat\"" },
  // The test failed, then passed when it ran again.
  open: pull("OPEN", [run("test", "2026-01-01T10:00:00Z", "FAILURE"), run("test", "2026-01-01T11:00:00Z", "SUCCESS"), { context: "deploy", state: "SUCCESS" }]),
  running: pull("OPEN", [run("test", "2026-01-01T10:00:00Z", "SUCCESS"), run("lint", "2026-01-01T10:00:00Z")]),
  failing: pull("OPEN", [run("test", "2026-01-01T10:00:00Z", "FAILURE"), run("lint", "2026-01-01T10:00:00Z")]),
  draft: pull("OPEN", [], true),
  merged: pull("MERGED", [run("test", "2026-01-01T10:00:00Z", "FAILURE")]),
  closed: pull("CLOSED"),
  down: { code: 1, stdout: "", stderr: "error connecting to api.github.com" },
};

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
  exec(a) { return a.command === "git" ? git(a.args, a.cwd) : a.command === "gh" ? PR[pr] : ok(""); },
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
    // The last answer is made old instead of waiting: here the view redraws every 16 ms, so minutes are slow.
    const lookAgain = async () => {
      for (const asked of globalThis[Symbol.for("herdr.myChanges.prs")].values()) asked.at = 0;
      sim.fire(GIT, ["\\\\?\\D:\\repo\\.git\\refs\\heads\\feat"]);
      await sim.advance(3000);
    };
    const icons = { open: ["pr"], running: ["pr", "clock"], failing: ["pr", "circle-x"], draft: ["draft"], closed: ["pr-closed"], merged: ["merge"] };
    for (const [state, want] of Object.entries(icons)) {
      pr = state;
      await lookAgain();
      sim.snapshot(`pull request ${state}`);
      const tree = JSON.stringify(sim.result().snapshots.at(-1).tree);
      const got = [...tree.matchAll(/mods\/inbox\/([a-z-]+)\.svg/g)].map((m) => m[1]);
      if (got.join() !== want.join()) sim.errors.push(`check failed: ${state} shows ${want}, not ${got}`);
      if (tree.split('"#57"').length !== 2) sim.errors.push(`check failed: ${state} shows #57 on one row`);
    }
    pr = "down";
    await lookAgain();
    sim.metric("gh reads", sim.trace.filter((e) => e.kind === "exec" && e.command === "gh").length);
    sim.snapshot("gh can't answer");
    if (!JSON.stringify(sim.result().snapshots.at(-1).tree).includes('"#57"')) sim.errors.push("check failed: gh failing keeps the number");
  },
};
