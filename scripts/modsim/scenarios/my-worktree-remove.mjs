// my-worktree: Remove asks with buttons as well as keys. Cancel only closes; Remove waits for the repo to
// be read, then removes the checkout and closes. The main checkout offers nothing but Close.
import { ok, space, tab } from "./lib.mjs";

const MAIN = "D:/repo", TREE = "D:/repo/.worktrees/feat";
function git(args, cwd) {
  const has = (...w) => w.every((x) => args.includes(x));
  if (has("worktree", "list")) return ok(`worktree ${MAIN}\nHEAD abc\nbranch refs/heads/main\n\nworktree ${TREE}\nHEAD def\nbranch refs/heads/feat\n\n`);
  if (has("rev-parse")) return ok(args.filter((a) => a.startsWith("--")).flatMap((a) => (a === "--show-toplevel" ? [cwd] : a === "--git-common-dir" ? [`${MAIN}/.git`] : a === "--absolute-git-dir" || a === "--git-dir" ? [cwd === MAIN ? `${MAIN}/.git` : `${MAIN}/.git/worktrees/feat`] : [])).join("\n") + "\n");
  return ok("");
}

export default {
  state: { spaces: [space("sp1", 1, MAIN, [tab("tb1", 1)], { name: "repo" }), space("sp2", 2, TREE, [tab("tb2", 1)], { name: "feat" })], panes: [], terminals: [] },
  latency: () => 100,
  exec(a) { return a.command === "git" ? git(a.args.includes("-C") ? a.args.slice(2) : a.args, a.cwd ?? a.args[a.args.indexOf("-C") + 1]) : ok(""); },
  async play(sim, View) {
    const check = (what, good) => { if (!good) sim.errors.push(`check failed: ${what}`); };
    const count = (kind) => sim.trace.filter((e) => e.kind === kind).length;
    const removed = () => sim.trace.filter((e) => e.kind === "exec" && e.args.includes("remove")).length;
    const open = async (id) => { await sim.mount(View, { space: id, action: "remove", overlay: `ov-${id}` }); };
    await open("sp2");
    sim.snapshot("loading");
    await sim.advance(3000);
    sim.snapshot("asks");
    await sim.click("wt-cancel");
    check("Cancel closes and removes nothing", count("closeOverlay") === 1 && removed() === 0);
    await open("sp2");
    await sim.advance(3000);
    await sim.click("wt-remove");
    await sim.advance(3000);
    check("Remove removes the checkout once and closes", removed() === 1 && count("closeOverlay") === 2);
    await open("sp1");
    await sim.advance(3000);
    sim.snapshot("main checkout");
    const tree = JSON.stringify(sim.result().snapshots.at(-1).tree);
    check("the main checkout only closes", tree.includes('"Close"') && !tree.includes("wt-remove"));
  },
};
