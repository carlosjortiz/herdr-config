// my-spaces: space kinds (lib.spaces, shared "space.kinds"). A repo's space with a recorded kind shows its
// icon; its worktree's space gets a record pointing at it ({ of }) and the same kind; a plain folder with no
// record shows the mark that asks for a kind, and a temporary one doesn't. When the repo's space reopens
// with a new id, the worktree's record follows it. Its .git watch goes when its last space closes.
import { ok, pane, program, space, tab } from "./lib.mjs";

const MAIN = "D:/repo", TREE = "D:/repo/.worktrees/feat", GIT = "D:/repo/.git", PLAIN = "D:/notes", TEMP = "D:/scratch";

function git(args, cwd) {
  const has = (...w) => w.every((x) => args.includes(x));
  if (cwd === PLAIN || cwd === TEMP) return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
  if (has("--show-toplevel")) return ok(cwd + "\n");
  if (has("--git-common-dir")) return ok(GIT + "\n");
  if (has("symbolic-ref")) return ok(cwd === MAIN ? "refs/heads/main\n" : "refs/heads/feat\n");
  if (has("rev-list")) return ok("0\t0\n");
  if (has("worktree", "list")) return ok(`worktree ${MAIN}\nHEAD abc\nbranch refs/heads/main\n\nworktree ${TREE}\nHEAD def\nbranch refs/heads/feat\n\n`);
  return ok("");
}

const shell = program("pwsh", { shell: true });
export default {
  state: {
    spaces: [
      space("sp1", 1, MAIN, [tab("tb1", 1, { active: true })], { active: true, name: "repo" }),
      space("sp2", 2, TREE, [tab("tb2", 1, { active: true })], { name: "feat" }),
      space("sp3", 3, PLAIN, [tab("tb3", 1, { active: true })], { name: "notes" }),
      space("sp4", 4, TEMP, [tab("tb4", 1, { active: true })], { name: "scratch" }),
    ],
    panes: [
      pane("p1", "tb1", { terminal: "t1", cwd: MAIN, prog: shell, focused: true }),
      pane("p2", "tb2", { terminal: "t2", cwd: TREE, prog: shell }),
      pane("p3", "tb3", { terminal: "t3", cwd: PLAIN, prog: shell }),
      pane("p4", "tb4", { terminal: "t4", cwd: TEMP, prog: shell }),
    ],
    focused: { space: "sp1", tab: "tb1", pane: "p1", terminal: "t1", shown: null, agent: null, cwd: MAIN },
    shared: {
      "space.kinds": { sp1: { kind: "code", folder: "D:\\repo", at: 1 } },
      "space.temporary": { sp4: true },
    },
  },
  latency: (kind) => (kind === "exec" ? 120 : 20),
  hc: () => ok({ machines: [] }),
  exec(a) { return a.command === "git" ? git(a.args, a.cwd) : ok(""); },
  async play(sim, View) {
    const check = (cond, what) => { if (!cond) sim.errors.push(`check failed: ${what}`); };
    const tree = () => JSON.stringify(sim.result().snapshots.at(-1).tree);
    await sim.mount(View, {});
    await sim.advance(5000);
    sim.snapshot("loaded");
    const kinds = () => sim.state.shared["space.kinds"];
    check(kinds().sp2?.of === "sp1" && kinds().sp2.folder === TREE && kinds().sp2.at > 1, "the worktree's space points at its repo's");
    check(!kinds().sp3 && !kinds().sp4, "no record is made for a plain or temporary space");
    // A worktree's row draws its branch icon; its kind shows where the space is named (the agents list).
    const lib = globalThis[Symbol.for("herdr.lib.v1")];
    check(tree().includes("mods/my-spaces/icons/code.svg") && lib.spaces.kindOf("sp2", kinds()) === "code", "the repo shows its kind's icon and the worktree takes its kind");
    check(tree().includes("kind-ask-sp3"), "a space with no kind shows the mark");
    check(!tree().includes("kind-ask-sp1") && !tree().includes("kind-ask-sp2") && !tree().includes("kind-ask-sp4"), "only that space shows it");
    // The repo's space closes and opens again: a new id.
    sim.state.spaces = [space("sp5", 1, MAIN, [tab("tb5", 1, { active: true })], { active: true, name: "repo" }), ...sim.state.spaces.slice(1)];
    sim.state.panes = [pane("p5", "tb5", { terminal: "t5", cwd: MAIN, prog: shell, focused: true }), ...sim.state.panes.slice(1)];
    sim.dirty = true;
    await sim.advance(3000);
    sim.snapshot("repo reopened");
    check(kinds().sp2?.of === "sp5", "the worktree's record follows its repo's new space");
    check(tree().includes("kind-ask-sp5"), "the reopened repo, with no record yet, asks for its kind");
    // Its .git is watched once while a space shows it, and let go of when none does: a held watch keeps
    // the folder from being renamed.
    const held = () => sim.watches.filter((w) => w.dir === GIT && !w.done).length;
    check(held() === 1, `one watch on the repo while it is open (${held()})`);
    sim.state.spaces = sim.state.spaces.filter((s) => s.id !== "sp5" && s.id !== "sp2");
    sim.state.panes = sim.state.panes.filter((p) => p.pane !== "p5" && p.pane !== "p2");
    sim.dirty = true;
    await sim.advance(1000);
    check(held() === 0, `no watch on the repo once its spaces closed (${held()})`);
    sim.state.spaces = [...sim.state.spaces, space("sp6", 5, MAIN, [tab("tb6", 1)], { name: "repo" })];
    sim.state.panes = [...sim.state.panes, pane("p6", "tb6", { terminal: "t6", cwd: MAIN, prog: shell })];
    sim.dirty = true;
    await sim.advance(1000);
    check(held() === 1, `watched again when a space shows it again (${held()})`);
  },
};
