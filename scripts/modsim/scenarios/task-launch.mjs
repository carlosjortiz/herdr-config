// task-launch and lib/launches.js against a fake create-task.mjs. lib.launches.start() takes a run and
// the loop (my-brand's in the app, started here) runs the script, follows the last steps this attempt
// wrote to the log, and publishes the runs in shared "launches"; a done run goes after a moment. The
// flight window flies the dialog's card into the status bar's item and closes. The list that a click on
// that item opens sits above it at the bottom right, one card per run: title, space, step; it opens
// again when its height changes. A branch that exists asks, and Open worktree runs again with
// --existing; a failure shows its output and stays until Close.
import { ok } from "./lib.mjs";

const line = (o) => JSON.stringify(o) + "\n";
const DONE = { done: { task: "880", title: "T", branch: "b", path: "p", space: "sp9", warnings: [] } };
let answer = DONE;
// The log as the script writes it: what an earlier run left, then each run's steps once it starts.
let log = line({ step: "config", label: "From an earlier run…" });
const STEPS = [line({ step: "config", label: "Reading settings…" }), line({ step: "worktree", label: "Creating the worktree…" })].join("");
const SPEC = { args: ["create-task.mjs", "--issue", "7", "--log", "C:/log.jsonl"], log: "C:/log.jsonl", title: "#7 Fix the total", stage: "todo",
  ws: { id: "w1", name: "personal", icon: "user", style: "filled", color: "ansi3" }, space: { id: "spS", name: "sandbox", depth: 0, path: "sandbox", branch: "main" } };
// The fake window: 1600×900, a status bar of 28 whose last block (the hint) is 110 wide.
const W = 1600, H = 900;

export default {
  state: {
    layout: { id: "root", children: [{ id: "status", size: { px: 28 }, children: [{ id: "status-hint", size: { px: 110 } }] }] },
  },
  exec() {
    log += STEPS;
    return ok(STEPS + line(answer));
  },
  readTextFile() {
    return log;
  },
  // The script takes a while, as the real one does, so the loop follows its log meanwhile.
  latency(kind) {
    return kind === "exec" ? 2000 : 50;
  },
  async play(sim, View) {
    const check = (cond, msg) => { if (!cond) sim.errors.push(`check failed: ${msg}`); };
    const L = globalThis[Symbol.for("herdr.lib.v1")].launches;
    const opened = () => sim.trace.filter((e) => e.kind === "openOverlay").map((e) => e.spec);
    const closed = () => sim.trace.filter((e) => e.kind === "closeOverlay").map((e) => e.id);
    const runs = () => sim.trace.filter((e) => e.kind === "exec");
    const shown = () => sim.state.shared.launches ?? [];
    L.startLaunches(sim.cx());

    // 1. The flight: the card from the dialog's place into the bar's item; then its window closes.
    const id = L.start(SPEC);
    await sim.mount(View, { fly: true, run: id, dialog: { w: 680, h: 400 }, overlay: "fly1" });
    sim.snapshot("taking off");
    check(sim.text().includes("#7 Fix the total") && sim.text().includes("personal / › / S / sandbox / · main") && !sim.text().includes("Workspace") && sim.text().includes("Starting…"),
      `the card: title, the dialog's chips with no label, workspace › space, step (${sim.text()})`);
    const bar = L.barItem();
    check(bar.x === W - 110 + 4 && bar.y === H - 28 + 4, `the bar's item is left of the hint (${JSON.stringify(bar)})`);
    await sim.advance(700);
    check(closed().includes("fly1"), "the flight's window closes once it lands");

    // 2. The loop runs the script and follows this attempt's steps; done, the run goes after a moment.
    check(runs().length === 1 && JSON.stringify(runs()[0].args) === JSON.stringify(SPEC.args), "the loop runs the script with the dialog's arguments");
    check(shown()[0]?.label === "Creating the worktree…", `the bar gets the last step this run logged (${shown()[0]?.label})`);
    check(await sim.until(() => shown()[0]?.phase === "done", 3000) !== null, "done");
    await sim.advance(3000);
    check(shown().length === 0, "and it goes");

    // 3. The list: a click on the bar's item opens it above, at the bottom right; one card per run.
    answer = { ask: { branch: "feat/7-x" } };
    const a = L.start(SPEC), b = L.start({ ...SPEC, title: "#8 Other", space: { id: "spD", name: "space-dev", depth: 1, path: "dev › space-dev", branch: null } });
    await sim.advance(600);
    L.toggleList(sim.now);
    let list = opened().at(-1);
    const height = 2 * 8 + 98 * 2 + 8;
    check(list.kind === "popup" && list.props.list && list.width === 436 && list.height === height, `a popup, 436 wide, as tall as its cards (${list.height})`);
    check(list.at.x === W - 436 - 6 && list.at.y === H - 28 - height - 2, `at the bottom right, over the bar (${JSON.stringify(list.at)})`);
    await sim.mount(View, { list: true, overlay: `ov${sim.overlay}` });
    sim.snapshot("list");
    let text = sim.text();
    check(text.includes("#7 Fix the total") && text.includes("#8 Other") && text.includes("dev › space-dev") && text.includes("Creating the worktree…"), "each card: its title, space and step");

    // 4. The branch exists: the list opens again, taller; Open worktree runs again with --existing.
    await sim.advance(1900);
    list = opened().at(-1);
    check(list.height === height + 64 * 2, `ask makes the list taller (${list.height})`);
    await sim.mount(View, { list: true, overlay: `ov${sim.overlay}` });
    check(sim.text().includes("The branch feat/7-x exists") && sim.text().includes("Open worktree"), "it names the branch and offers a worktree");
    answer = DONE;
    await sim.click(`open-${a}`);
    await sim.advance(300);
    check(runs().at(-1).args.includes("--existing") && shown().find((r) => r.id === a)?.phase === "running", "Open worktree runs again with --existing");

    // 5. Close drops a run. A failure shows its output and stays until Close; the list goes with the last run.
    await sim.mount(View, { list: true, overlay: `ov${sim.overlay}` });
    await sim.click(`close-${b}`);
    check(!shown().some((r) => r.id === b), "Close drops the run");
    await sim.advance(5000);
    answer = { error: { step: "read", label: "Reading the issue…", output: "one\ntwo\ngh: TLS handshake timeout" } };
    const c = L.start(SPEC);
    await sim.advance(2500);
    L.toggleList(sim.now + 1000);
    await sim.mount(View, { list: true, overlay: `ov${sim.overlay}` });
    text = sim.text();
    check(text.includes("Failed: Reading the issue…") && text.includes("gh: TLS handshake timeout"), "a failure shows its step and output");
    check(opened().at(-1).height === 2 * 8 + 98 + 62 + 3 * 15, `its card grows for the output's lines (${opened().at(-1).height})`);
    await sim.advance(5000);
    check(shown().some((r) => r.id === c), "and stays");
    const list5 = `ov${sim.overlay}`;
    await sim.click(`close-${c}`);
    await sim.advance(300);
    check(!shown().length && closed().includes(list5), "until Close; the list goes with the last run");
  },
};
