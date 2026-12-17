// The Automations view on a board with a run of each kind: the tray's groups and filters; See answer
// folds the tray and shows the answer alone, its Mermaid block as a picture; Reviewed, Pause, Run now and
// Delete (asked once) write to the board; ↑↓ go through the answers, Esc closes, then leaves.
import { ok, space, tab } from "./lib.mjs";
import { serialize } from "../runtime.mjs";

const NOW = 1_700_000_000_000, HOUR = 3600000;
const ANSWER = "# Summary\n\nFour **tasks** closed.\n\n```mermaid\nflowchart LR\nA --> B\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |";
const auto = (id, over) => ({ id, title: `Job ${id}`, prompt: `Do job ${id}`, cwd: "D:\\personal", at: NOW + HOUR, every: "day", silent: false, browser: false, paused: false, createdAt: NOW, ...over });
const run = (id, automationId, over) => ({ id, automationId, dueAt: NOW - HOUR, startedAt: NOW - HOUR, endedAt: NOW - HOUR + 120000, outcome: "done", declared: true, silent: false, sessionId: `S${id}`, waits: false, open: false, terminal: null, lost: false, ...over });
const board = {
  now: NOW,
  automations: [auto("1", { title: "Yesterday's summary", every: "weekdays" }), auto("2", { title: "Cleanup", silent: true, cwd: "D:\\businet\\x" }), auto("3", { title: "Paused one", paused: true })],
  runs: [
    run("12", "1", { waits: true, result: ANSWER }), run("11", "2", { waits: true, outcome: "need", result: "Log in first.", terminal: "t9", open: true }),
    run("10", "1", { startedAt: NOW - 25 * HOUR, reviewedAt: NOW, result: "Nothing." }), run("9", "2", { silent: true, startedAt: NOW - 24 * 20 * HOUR, result: "Clean." }),
  ],
};

export default {
  state: {
    spaces: [space("sp1", 1, "D:\\personal", [tab("t1", 1)], { name: "personal" }), space("sp2", 2, "D:\\businet\\x", [tab("t2", 1)], { name: "x" })],
    panes: [], agents: [], focused: { space: "sp1", tab: "t1", pane: null },
    layout: { children: [{ id: "work-stack", active: "automations" }] },
    shared: { workspaces: [{ id: "w1", name: "personal", icon: "user", color: "ansi3", roots: ["D:\\personal"] }, { id: "w2", name: "businet", icon: "globe", color: "ansi6", roots: ["D:\\businet"] }] },
  },
  fetch: ({ url }) => (url.includes("/automations") ? board : undefined),
  exec: (a) => (a.args.some((x) => String(x).includes("mermaid.mjs")) ? ok(JSON.stringify({ file: "data/automations/diagrams/x.png", width: 300, height: 100 })) : ok("")),
  async play(sim, View) {
    const text = () => { sim.frame(true); return JSON.stringify(serialize(sim.tree)); };
    const check = (cond, msg) => { if (!cond) sim.errors.push(`check failed: ${msg}`); };
    const key = async (k) => { await sim.click("automations", "on_key_down", { key: k, modifiers: {} }); await sim.advance(50); };
    const wrote = (...args) => sim.trace.some((e) => e.kind === "exec" && args.every((x) => e.args.includes(x)));
    await sim.mount(View, {});
    const { firstLine } = globalThis[Symbol.for("herdr.lib.v1")].automations;
    check(firstLine("# Title\n\n- **Offers** ([#122](https://x/122)) in `my_file`") === "Offers (#122) in my_file", "an answer's first line has no Markdown left, links included");
    await sim.advance(600);
    sim.snapshot("tray");
    check(["WAITING FOR YOU · 2", "NEXT · 3", "RAN · 1"].every((x) => text().includes(x)), "the tray's groups; an old run waits outside the week");
    check(text().includes("2 waiting for you") && text().includes("Needs you") && text().includes("Weekdays") && text().includes("mods/workspace/icons/globe.svg"), "counts, states, rules and the workspaces' marks");
    await sim.click("au-range-all");
    check(text().includes("RAN · 2"), "All shows the old run");
    await sim.click("au-state-need");
    check(text().includes("WAITING FOR YOU · 1") && !text().includes("NEXT ·"), "a state narrows the tray");
    await sim.click("au-state-all");
    await sim.click("au-ws-w2");
    check(!text().includes("au-run-12") && text().includes("au-run-11"), "a workspace's mark narrows it to its own");
    await sim.click("au-ws-w2");

    await sim.click("au-read-12");
    await sim.advance(300);
    sim.snapshot("answer");
    check(text().includes("au-answer-12") && text().includes("# Summary") && !text().includes("au-read-"), "See answer folds the tray and shows the answer");
    check(text().includes("data/automations/diagrams/x.png") && !text().includes("flowchart LR\\nA") && text().includes("| 1 | 2 |"), "its diagram is a picture between two pieces of Markdown");
    check(text().includes("au-check-12") && text().includes("Do job 1") && text().includes("au-past-r12-10"), "the buttons, facts and other runs unfold on the left");
    await sim.click("au-check-12");
    await sim.advance(50);
    check(wrote("review", "12"), "Reviewed marks it on the board");
    await key("down");
    check(text().includes("au-answer-11") && text().includes("Reply"), "↓ goes to the next answer, which needs a reply");
    await sim.click("au-session-11");
    check(sim.trace.some((e) => e.kind === "run" && e.command === "pane.focus" && JSON.stringify(e).includes("t9")), "Reply goes to the open session");
    await key("escape");
    check(!text().includes("au-answer-") && text().includes("au-read-12"), "Esc closes the answer");

    // A click on a notification names its run: the view opens on it.
    sim.state.shared["automations.show"] = "10";
    await sim.advance(700);
    check(text().includes("au-answer-10") && !sim.state.shared["automations.show"], "a notification's click opens its answer, once");
    await key("escape");

    await sim.click("au-auto-1");
    await sim.click("au-pause-a1");
    await sim.click("au-run-a1");
    await sim.advance(50);
    check(wrote("pause", "1") && wrote("--run", "1"), "an automation to come unfolds, pauses and runs now");
    await sim.click("au-delete-a1");
    check(text().includes("can't be undone") && !wrote("delete", "1"), "Delete asks first");
    await sim.click("au-delete-now-a1");
    await sim.advance(50);
    check(wrote("delete", "1"), "then deletes");
    await sim.click("au-new");
    check(sim.trace.filter((e) => e.kind === "openOverlay").at(-1)?.spec.mod === "create-automation", "New automation opens its dialog");
    await key("escape");
    check(sim.trace.some((e) => e.kind === "run" && e.command === "layout.select" && JSON.stringify(e).includes('"work"')), "Esc goes back to work");
  },
};
