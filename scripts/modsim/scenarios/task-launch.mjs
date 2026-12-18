// task-launch (a task being started, out of the New task dialog) against a fake create-task.mjs: the
// window over the app flies the card from the dialog's place to under the bell, then opens the card's
// own window there and closes; the card runs the script, shows the last step this run wrote to the log
// and goes once the session is up. A branch that exists asks, and Open worktree runs again with --existing in a taller
// card; a worktree that has the branch, and a failure with its output, stay until Close. Two runs at
// once stack down from the bell; with the sidebar on its rail the card goes beside it.
import { ok } from "./lib.mjs";

const line = (o) => JSON.stringify(o) + "\n";
const DONE = { done: { task: "880", title: "T", branch: "b", path: "p", space: "sp9", warnings: [] } };
let answer = DONE;
// The log as the script writes it: what an earlier run left, then this run's steps once it starts.
let log = line({ step: "config", label: "From an earlier run…" });
const STEPS = [line({ step: "config", label: "Reading settings…" }), line({ step: "worktree", label: "Creating the worktree…" })].join("");
// The bell: the sidebar's right edge less the row's padding, two buttons and a half.
const SIDEBAR = 268, HEAD = 40, BELL_X = SIDEBAR - (10 + 2 * 30 + 13);
const ARGS = ["C:/Users/sim/.config/herdr-app/scripts/create-task.mjs", "--repo", "D:/r", "--issue", "7", "--log", "C:/log.jsonl"];
const FLY = { fly: true, args: ARGS, log: "C:/log.jsonl", title: "#7 Fix the total", stage: "todo", dialog: { w: 680, h: 400 } };

export default {
  state: {
    layout: { id: "root", children: [{ id: "sidebar", size: { px: SIDEBAR }, children: [{ id: "brand", size: { px: HEAD } }] }] },
  },
  exec() {
    log += STEPS;
    return ok(STEPS + line(answer));
  },
  readTextFile() {
    return log;
  },
  // The script takes a while, as the real one does, so the card polls its log meanwhile.
  latency(kind) {
    return kind === "exec" ? 2000 : 50;
  },
  async play(sim, View) {
    const check = (cond, msg) => { if (!cond) sim.errors.push(`check failed: ${msg}`); };
    const opened = () => sim.trace.filter((e) => e.kind === "openOverlay").map((e) => e.spec);
    const closed = () => sim.trace.filter((e) => e.kind === "closeOverlay").map((e) => e.id);
    const runs = () => sim.trace.filter((e) => e.kind === "exec");
    // Fly one run in, and show its card: the props the flight opened it with, and the id it got.
    const fly = async (props = FLY, overlay = "fly1") => {
      const before = opened().length;
      await sim.mount(View, { ...props, overlay });
      await sim.advance(20);
      sim.snapshot("taking off");
      await sim.advance(700);
      const card = opened().slice(before).find((o) => o.props?.run);
      check(closed().includes(overlay), "the flight's window closes once the card is out");
      await sim.mount(View, { ...card.props, overlay: `ov${sim.overlay}` });
      await sim.advance(200);
      return card;
    };

    // 1. The flight, then the card under the bell with the step under way; done, it goes.
    let card = await fly();
    check(runs().length === 1 && JSON.stringify(runs()[0].args) === JSON.stringify(ARGS), "the run starts with the dialog's arguments");
    check(card.kind === "window" && card.frame === "none" && card.width === 340 && card.height === 62, "a card window, 340 wide");
    check(card.at.x === BELL_X - 170 && card.at.y === HEAD + 6, `under the bell (${JSON.stringify(card.at)})`);
    await sim.advance(300);
    sim.snapshot("running");
    let text = sim.text();
    check(text.includes("#7 Fix the total") && text.includes("Creating the worktree…") && !text.includes("From an earlier run"), "the card shows the task and the last step this run logged");
    check(await sim.until((t) => t.includes("Session open"), 3000) !== null, "done: the session is open");
    await sim.advance(2200);
    check(closed().includes(`ov${sim.overlay}`), "and the card goes");

    // 2. The branch exists: a taller card asks; Open worktree runs again with --existing; done, it goes.
    answer = { ask: { branch: "feat/7-x" } };
    card = await fly(FLY, "fly2");
    await sim.advance(2500);
    const asked = opened().at(-1);
    check(asked.props.run === card.props.run && asked.height > card.height && asked.at.y === card.at.y, "ask opens the card again, taller, in its place");
    await sim.mount(View, { ...asked.props, overlay: `ov${sim.overlay}` });
    sim.snapshot("ask");
    check(sim.text().includes("The branch feat/7-x exists") && sim.text().includes("Open worktree"), "it names the branch and offers a worktree");
    answer = DONE;
    await sim.click("task-launch-open");
    await sim.advance(300);
    check(opened().at(-1).height === 62, "back to the running card");
    await sim.mount(View, { ...opened().at(-1).props, overlay: `ov${sim.overlay}` });
    await sim.advance(300);
    check(runs().at(-1).args.includes("--existing"), "which runs again with --existing");
    check(sim.text().includes("Creating the worktree…"), "and shows its steps");
    check(await sim.until((t) => t.includes("Session open"), 3000) !== null, "and then it opens the session");

    // 3. A failure stays, with its output, until Close.
    answer = { error: { step: "read", label: "Reading the issue…", output: "one\ntwo\ngh: TLS handshake timeout" } };
    await fly(FLY, "fly3");
    await sim.advance(2500);
    const failed = opened().at(-1);
    check(failed.height === 112 + 3 * 15, `the card grows for the output's lines (${failed.height})`);
    await sim.mount(View, { ...failed.props, overlay: `ov${sim.overlay}` });
    sim.snapshot("failed");
    text = sim.text();
    check(text.includes("Failed: Reading the issue…") && text.includes("gh: TLS handshake timeout"), "a failure shows its step and output");
    await sim.advance(5000);
    check(!closed().includes(`ov${sim.overlay}`), "and stays");
    await sim.click("task-launch-close");
    check(closed().includes(`ov${sim.overlay}`), "until Close");

    // 4. Two at once stack down from the bell: the second rests under the first.
    answer = DONE;
    const first = await fly(FLY, "fly4");
    const second = await fly({ ...FLY, title: "#8 Other" }, "fly5");
    check(second.at.y === first.at.y + 62 + 8 && second.at.x === first.at.x, `the second under the first (${first.at.y} → ${second.at.y})`);
    await sim.advance(6000);

    // 5. The sidebar on its rail: no bell, the card at the top beside it.
    // Only one card view is mounted at a time here, so the first of case 4 stopped being looked at: its
    // place is free again, and the next card takes the first one.
    sim.set({ layout: { id: "root", children: [{ id: "sidebar", size: { px: 44 }, children: [{ id: "brand", size: { px: HEAD } }] }] } });
    const railed = await fly(FLY, "fly6");
    check(railed.at.x === 56 && railed.at.y === 8, `beside the rail (${JSON.stringify(railed.at)})`);
    await sim.advance(5000);
  },
};
