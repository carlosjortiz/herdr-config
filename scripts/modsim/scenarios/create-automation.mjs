// New automation: from the palette it starts at the focused space, daily at 09:00; the prompt takes lines
// with Shift+↵ and ↵ saves without its own break; a weekly one starts on its day; Where opens the tree of
// every workspace; another agent loses the model and takes its command line. { automation } edits it.
import { ok, space, tab } from "./lib.mjs";
import { serialize } from "../runtime.mjs";

const AGENTS = [{ key: "claude", name: "Claude Code", run: ["pwsh"], installed: true, agent: true, icon: "icons/claude.svg" }, { key: "pi", name: "Pi", run: ["pi"], installed: true, agent: true, icon: "icons/pi.svg" }];
export default {
  state: {
    props: {}, panes: [], agents: [], focused: { space: "sp1", tab: "t1", pane: null },
    spaces: [space("sp1", 1, "D:\\personal", [tab("t1", 1)], { name: "personal" }), space("sp2", 2, "D:\\businet\\pulso", [tab("t2", 1)], { name: "pulso-devspace" }), space("sp3", 3, "D:\\businet\\pulso\\repos\\web", [tab("t3", 1)], { name: "pulso-web" })],
    shared: { workspaces: [{ id: "w1", name: "personal", icon: "user", roots: ["D:\\personal"] }, { id: "w2", name: "businet", icon: "globe", roots: ["D:\\businet"] }], subspaces: { sp3: "sp2" }, "new-menu.agents": { "": AGENTS } },
  },
  exec: (a) => (a.args[0].endsWith("improve-prompt.mjs") ? (a.args[1].includes('"fail"') ? { code: 1, stdout: "", stderr: "no luck" } : ok(JSON.stringify({ text: "Better" }))) : a.args.includes("--new") ? ok(JSON.stringify({ made: { id: "20", title: "Named" } }) + "\n") : ok("")),
  async play(sim, View) {
    const text = () => { sim.frame(true); return JSON.stringify(serialize(sim.tree)); };
    const check = (cond, msg) => { if (!cond) sim.errors.push(`check failed: ${msg}`); };
    const type = async (input, value) => { sim.view[input].set_value(value); sim.view[input].emit("change", {}, sim.cx()); await sim.advance(10); };
    const saves = () => sim.trace.filter((e) => e.kind === "exec" && e.args.includes("--new")).map((e) => JSON.parse(e.args[e.args.indexOf("--new") + 1]));
    const now = new Date(sim.now);
    await sim.mount(View, { overlay: "ov1" });
    await sim.advance(200);
    sim.snapshot("open");
    check(text().includes('"personal"') && text().includes("First run:") && text().includes("every day"), "the focused space, daily");
    await sim.click("ca-save");
    check(text().includes("ca-problem") && !saves().length, "nothing to do: says so");
    await type("draft", "Sum up\nyesterday");
    await type("draft", "Sum up\nyest\nerday");
    sim.view.draft.emit("submit", {}, sim.cx());
    await sim.advance(100);
    const a = saves().at(-1);
    check(a.prompt === "Sum up\nyesterday" && a.every === "day" && a.cwd === "D:\\personal" && a.agent === "claude" && a.agentRun === null && a.silent === false && a.notify === true && a.keepOpen === false && new Date(a.at).getHours() === 9, "↵ saves with the lines as written; its session closes when done");
    check(sim.trace.some((e) => e.kind === "closeOverlay"), "and closes");

    await sim.mount(View, { overlay: "ov2" });
    await sim.advance(200);
    await type("draft", "Plan the week");
    await sim.click("ca-every-week");
    await sim.click(`ca-day-${(now.getDay() + 3) % 7}`);
    await type("whenInput", "08:30");
    await sim.click("ca-where");
    await type("find", "pulso-w");
    check(text().includes("ca-sp-sp3") && text().includes("ca-sp-sp2") && !text().includes("ca-sp-sp1"), "the filter keeps the match and its parent");
    sim.view.find.emit("submit", {}, sim.cx());
    await sim.advance(50);
    check(!text().includes("ca-tree") && text().includes("pulso-web"), "↵ picks the match");
    await sim.click("ca-agent-pi");
    await sim.click("ca-after-silent");
    await sim.click("ca-zen");
    check(!text().includes("ca-model-opus") && !text().includes("ca-keep-open"), "the models and the session's choice are Claude's");
    await sim.click("ca-save");
    await sim.advance(100);
    const b = saves().at(-1);
    check(b.every === "week" && new Date(b.at).getDay() === (now.getDay() + 3) % 7 && b.at > sim.now && b.cwd.endsWith("web") && b.agent === "pi" && b.agentRun[0] === "pi" && b.model === "" && b.silent && b.browser, "a weekly one, on its day, with what was picked");

    const automation = { id: "7", title: "Kept", prompt: "Old", cwd: "D:\\personal", at: new Date(now.getFullYear() + 1, 0, 5, 7, 15).getTime(), model: "opus", silent: false, notify: false, browser: false, paused: false };
    await sim.mount(View, { overlay: "ov3", automation });
    await sim.advance(200);
    check(text().includes("Edit automation") && sim.view.whenInput.value().endsWith("-01-05 07:15"), "one that runs once keeps its date");
    await sim.click("ca-save");
    await sim.advance(100);
    const c = saves().at(-1);
    check(c.id === "7" && c.title === "Kept" && c.at === automation.at && c.every === "once" && c.model === "opus" && !c.silent && c.notify === false, "saving it changes nothing it was not asked to");
    await sim.mount(View, { overlay: "ov5", automation });
    await sim.advance(200);
    await sim.click("ca-keep-open");
    check(text().includes("for you to go on with it"), "Stays open says what it does");
    await sim.click("ca-save");
    await sim.advance(100);
    check(saves().at(-1).keepOpen === true, "its session can stay open");

    // Improve: Claude gets the prompt with its schedule; a failure says so and leaves the text alone.
    await sim.mount(View, { overlay: "ov4" });
    await sim.advance(200);
    await type("draft", "resumen de ayer");
    await sim.click("improve");
    await sim.advance(1500);
    const ask = JSON.parse(sim.trace.filter((e) => e.kind === "exec" && e.args[0].endsWith("improve-prompt.mjs")).at(-1).args[1]);
    check(ask.kind === "automation" && ask.when === "Daily 09:00" && ask.folder === "D:\\personal" && sim.view.draft.value() === "Better", "the improved prompt is in the field");
    await type("draft", "fail");
    await sim.click("improve");
    await sim.advance(200);
    check(text().includes("It could not be improved: no luck") && sim.view.draft.value() === "fail", "a failure says why and keeps the text");
  },
};
