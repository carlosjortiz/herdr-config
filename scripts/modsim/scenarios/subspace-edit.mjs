// subspace as Edit space: a space's name, kind and folder. Its recorded kind is the one picked, offered even
// where it wouldn't be suggested; Save renames it and writes its record with a new `at`. A new folder runs
// scripts/space-folder.mjs (--cd) first: on success the record takes the new folder in the same write; on
// failure the error shows and nothing else is saved. A worktree's space (by its record, or by git) and
// another machine's keep their folder; a worktree shows its repo's kind as text.
import { ok, space, tab } from "./lib.mjs";

const DEV = "D:\\biz\\caos-devspace", REPO = `${DEV}\\repos\\caos`, OTHER = "D:\\biz\\other", LINKED = "D:\\biz\\x\\.worktrees\\f";
let moveAnswer = { ok: true, from: REPO, folder: OTHER, version: 9, moved: ["t1"], skipped: [{ t: "t2", why: "an agent" }] };

const shared = {
  workspaces: [{ id: "w1", name: "Biz", roots: ["d:\\biz"] }],
  "workspace.active": "w1",
  "space.kinds": {
    spD: { kind: "devspace", folder: DEV, at: 1 },
    spR: { kind: "workspace", folder: REPO, at: 1 },
    spW: { of: "spR", folder: "D:/biz/caos-devspace/repos/caos/.worktrees/feat", at: 1 },
  },
};

function git(args, cwd) {
  const top = cwd.replace(/\\/g, "/");
  if (args.includes("--show-toplevel")) return ok(`${top}\n`);
  if (args.includes("--git-common-dir")) return ok(cwd === LINKED ? "D:/biz/x/.git\n" : `${top}/.git\n`);
  return ok("");
}

export default {
  state: {
    spaces: [
      space("spD", 1, DEV, [tab("t1", 1)], { name: "caos-devspace" }),
      space("spR", 2, REPO, [tab("t2", 1)], { name: "caos" }),
      space("spW", 3, "D:/biz/caos-devspace/repos/caos/.worktrees/feat", [tab("t3", 1)], { name: "feat" }),
      space("spL", 4, LINKED, [tab("t4", 1)], { name: "f" }),
      space("spM", 5, "/home/me/app", [tab("t5", 1)], { name: "app", machine: "vps" }),
    ],
    panes: [],
    shared,
  },
  exec(a) {
    if (a.command === "git") return git(a.args, a.cwd);
    if (a.command === "cmd") return ok(["-other", "-repos", "+caos"].join("\r\n"));
    if (a.command === "node") return { code: moveAnswer.ok ? 0 : 1, stdout: `${JSON.stringify(moveAnswer)}\n`, stderr: "" };
    return ok("");
  },
  async play(sim, View) {
    const check = (cond, what) => { if (!cond) sim.errors.push(`check failed: ${what}`); };
    const text = () => JSON.stringify(sim.result().snapshots.at(-1).tree);
    const chips = () => [...text().matchAll(/"kind-([a-z]+)"/g)].map((m) => m[1]);
    const moves = () => sim.trace.filter((e) => e.kind === "exec" && e.command === "node");
    const renames = () => sim.trace.filter((e) => e.kind === "run" && e.command === "space.rename");
    const kinds = () => sim.state.shared["space.kinds"];

    // Name and kind, the folder left as it is: no move.
    await sim.mount(View, { edit: "spR", overlay: "ov1" });
    await sim.advance(800);
    sim.snapshot("edit caos");
    check(chips().join() === "code,test,docs,workspace,none", `inside a devspace: code, test, docs, and its recorded kind (${chips()})`);
    check(sim.view.kinds().kind === "workspace", "its recorded kind is the one picked");
    check(text().includes('"subspace-save"') && sim.view.edit.movable === true, "a main checkout's folder can change");
    sim.view.nameInput.set_value("caos-app");
    await sim.click("kind-code");
    await sim.click("subspace-save");
    await sim.advance(200);
    check(renames().at(-1)?.args?.name === "caos-app", "Save renames it");
    check(!moves().length, "an unchanged folder runs no move");
    check(kinds().spR.kind === "code" && kinds().spR.folder === REPO && kinds().spR.at > 1, `Save writes its kind (${JSON.stringify(kinds().spR)})`);

    // A new folder: the move runs first, then the record takes it.
    await sim.mount(View, { edit: "spR", overlay: "ov2" });
    await sim.advance(800);
    sim.view.browser.setText(`${OTHER}\\`);
    await sim.advance(800);
    await sim.click("subspace-save");
    await sim.advance(500);
    const move = moves().at(-1);
    check(move && move.args.slice(1).join("|") === `spR|${OTHER}|--cd` && /scripts\/space-folder\.mjs$/.test(move.args[0]), `the move runs with --cd (${JSON.stringify(move?.args)})`);
    check(kinds().spR.folder === OTHER && kinds().spR.kind === "code", `the record takes the new folder (${JSON.stringify(kinds().spR)})`);
    check(sim.trace.some((e) => e.kind === "closeOverlay" && e.id === "ov2"), "it closes once moved");

    // A failed move: its error shows, nothing else is saved.
    moveAnswer = { ok: false, error: "This space is in Herdr's layout more than once." };
    const before = JSON.stringify(kinds().spR), renamed = renames().length;
    await sim.mount(View, { edit: "spR", overlay: "ov3" });
    await sim.advance(800);
    sim.view.nameInput.set_value("nope");
    sim.view.browser.setText(`${DEV}\\`);
    await sim.advance(800);
    await sim.click("subspace-save");
    await sim.advance(500);
    sim.snapshot("move failed");
    check(text().includes("more than once"), "the move's error shows in the dialog");
    check(JSON.stringify(kinds().spR) === before && renames().length === renamed, "a failed move saves nothing else");

    // A worktree, by its record: its repo's kind as text, no chips, no folder browser; Save leaves it alone.
    await sim.mount(View, { edit: "spW", overlay: "ov4" });
    await sim.advance(500);
    sim.snapshot("edit a worktree");
    check(!chips().length && text().includes("takes the kind of caos") && text().includes("A worktree stays where git made it"), "a worktree shows its repo's kind and keeps its folder");
    const moved = moves().length;
    await sim.click("subspace-save");
    await sim.advance(200);
    check(kinds().spW.of === "spR" && kinds().spW.at === 1 && moves().length === moved, "Save leaves a worktree's record and folder alone");

    // A worktree git knows (no record yet) and another machine's space keep their folder too.
    await sim.mount(View, { edit: "spL", overlay: "ov5" });
    await sim.advance(800);
    sim.snapshot("edit a linked checkout");
    check(sim.view.edit.movable === false && text().includes("A worktree stays where git made it"), "git's worktree keeps its folder");
    await sim.mount(View, { edit: "spM", overlay: "ov6" });
    await sim.advance(500);
    sim.snapshot("edit a remote space");
    check(sim.view.edit.movable === false && text().includes("another machine"), "another machine's space keeps its folder");
  },
};
