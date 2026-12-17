// my-changes on a published feature branch: the PR button shows only while gh says the branch has a
// pull request. MODSIM_PR=none plays the same branch with no pull request.
import { ok, pane, space, tab } from "./lib.mjs";

const ROOT = "D:/repo";
const URL = "https://github.com/owner/repo/pull/7";
const fail = { code: 1, stdout: "", stderr: "no pull requests found for branch \"feat/x\"" };

function git(args) {
  const has = (...words) => words.every((w) => args.includes(w));
  if (has("symbolic-ref", "refs/remotes/origin/HEAD")) return ok("origin/main\n");
  if (has("symbolic-ref", "HEAD")) return ok("feat/x\n");
  if (has("rev-parse", "--show-toplevel")) return ok(ROOT + "\n");
  if (has("rev-parse", "--verify")) return ok("abc\n");
  if (has("rev-list", "--count")) return ok("0\t0\n");
  if (has("log", "-1")) return ok("last message\n");
  return ok("");
}

export default {
  state: {
    spaces: [space("spA", 1, ROOT, [tab("tb1", 1, { active: true })], { active: true })],
    panes: [pane("p1", "tb1", { terminal: "t1", cwd: ROOT, focused: true })],
    agents: [],
    focused: { space: "spA", tab: "tb1", pane: "p1", terminal: "t1", shown: null, agent: null, cwd: ROOT },
  },
  exec(a) {
    if (a.command === "git") return git(a.args);
    if (a.command === "gh" && a.args[0] === "pr" && a.args[1] === "view") return process.env.MODSIM_PR === "none" ? fail : ok({ number: 7, url: URL, state: "OPEN", isDraft: false, statusCheckRollup: [] });
    if (a.command === "node" && a.args[0].endsWith("repos.mjs")) return ok({ current: ROOT, repos: [{ path: ROOT, name: "repo" }] });
    return ok("");
  },
  async play(sim, View) {
    await sim.mount(View, {});
    await sim.advance(3000);
    sim.snapshot("loaded");
  },
};
