// The Automations view: what runs by itself (`board automation`) and what each run answered. Shown by the
// layout's work-stack in place of the work area (my-brand's bolt), as the task board and the inbox are.
// It is a tray: the runs that wait for the person, those going on, what runs next, and what ran. See
// answer folds the tray to the left and gives the right to the answer alone, as Markdown; the facts, the
// buttons and the earlier runs unfold under the run on the left. my-brand's lib/automations.js starts
// the runs and counts those that wait; this view reads the board and changes it through that code.
// ↑↓ go through the answers; Esc closes the answer, then brings the work area back.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, TextView } from "gpui-base";
import { theme, run, layout, focused, openOverlay, checking, shared, setShared } from "herdr";

// The code several mods use lives in mods/my-brand/lib, which publishes it on this object: a mod can't
// import another mod's files. `rev` is set once it is there.
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

const WORK_STACK = "work-stack";
const LIST_W = 360;
const TEXT_W = 780;
const RANGES = [["day", "Today"], ["week", "Week"], ["all", "All"]];
const STATES = [["all", "All"], ["review", "To review"], ["need", "Need you"], ["failed", "Failed"], ["done", "Finished"], ["next", "Next"]];

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}
const viewShown = () => findNode(layout(), WORK_STACK)?.active === "automations";
const backToWork = () => run("layout.select", { stack: WORK_STACK, child: "work" });

// One fixed color per kind of fact, so each is told at a glance (the theme's terminal colors are too pale).
const HUE = { time: "#5b8def", after: "#9b7cf6", took: "#3fae6a", zen: "#d9649a", prompt: "#e3a14f", session: "#4fb3c9" };
const OWN = "mods/automations/icons", INBOX = "mods/inbox", CHROME = "mods/workspace-chrome";

// What a run says of itself: [key for the filter, words, the theme's color (or a fixed one), icon].
function stateOf(r) {
  if (r.outcome === "running") return ["running", "Running", "working", null];
  if (r.outcome === "skipped") return ["done", "Skipped", "muted", `${OWN}/skip.svg`];
  if (r.waits) {
    if (r.outcome === "need") return ["need", "Needs you", "working", `${INBOX}/user.svg`];
    if (r.outcome === "failed") return ["failed", "Failed", "blocked", `${INBOX}/circle-x.svg`];
    return ["review", "To review", "accent", `${INBOX}/message.svg`];
  }
  return r.reviewedAt ? ["done", "Reviewed", "green", `${INBOX}/circle-check.svg`] : ["done", "Silent", "muted", `${OWN}/bell-off.svg`];
}
// The same of an automation to come.
const nextState = (a) => (a.paused ? ["next", "Paused", "muted", "mods/space-anchor/icons/pause.svg"] : ["next", lib.automations.rule(a), HUE.time, `${INBOX}/clock.svg`]);
const tint = (t, name) => (name === "green" ? t.ansi10 || t.ansi2 : name.startsWith("#") ? name : t[name]);
const AFTER_ICON = { notify: "bell", wait: "hourglass", silent: "bell-off" };
// A prompt longer than this shows its start, and a way to the rest.
const PROMPT_SHOWN = 420;

// An answer's Markdown, cut at its Mermaid blocks: [{ text } | { diagram }].
export function pieces(markdown) {
  const out = [];
  let at = 0;
  for (const m of markdown.matchAll(/^```mermaid[^\n]*\n([\s\S]*?)^```[^\n]*$/gm)) {
    if (markdown.slice(at, m.index).trim()) out.push({ text: markdown.slice(at, m.index) });
    out.push({ diagram: m[1].trim() });
    at = m.index + m[0].length;
  }
  if (markdown.slice(at).trim()) out.push({ text: markdown.slice(at) });
  return out;
}

export default class Automations extends View {
  // The shared code (lib) comes with my-brand: a view made before it has loaded waits for it.
  init(_props, cx) {
    this.waiting = true;
    if (lib.rev) return this.setup(cx);
    cx.spawn(async (cx) => {
      while (!lib.rev) await cx.sleep(50);
      this.setup(cx);
      cx.notify();
    });
  }

  setup(cx) {
    this.waiting = false;
    this.handle = cx.focus_handle();
    this.k = null; // what the board answered
    this.problem = "";
    this.range = "week";
    this.state = "all";
    this.ws = null; // a workspace's id, or null for every one
    this.reading = null; // the run whose answer shows on the right
    this.open = null; // the automation unfolded in the tray
    this.asking = null; // the automation whose Delete was pressed
    this.whole = null; // the automation whose long prompt shows whole
    this.shownAt = null;
    lib.spaces.look();
    if (checking()) return;
    cx.spawn((cx) => this.load(cx));
    cx.spawn((cx) => lib.automations.onChange(() => { cx.spawn((cx) => this.load(cx)); }));
    // Shown: take the keyboard and note where the focus is; going to another space, tab or pane while
    // it shows brings the work area back (as the Inbox does). "Today" and the times follow the clock.
    const focusAt = () => { const f = focused(); return `${f?.space ?? ""}|${f?.tab ?? ""}|${f?.pane ?? ""}`; };
    let minute = 0;
    cx.timer.every(300, () => {
      const shown = viewShown();
      if (shown && this.shownAt === null) {
        this.shownAt = focusAt();
        lib.spaces.look();
        cx.timer.after(0, () => this.handle.focus());
        cx.notify();
      } else if (!shown) this.shownAt = null;
      else if (focusAt() !== this.shownAt) backToWork();
      // A notification was clicked: its answer.
      const show = shown && shared("automations.show");
      if (show && this.k?.runs.some((r) => r.id === show)) { setShared("automations.show", null); this.read(show, cx); }
      const now = Math.floor(Date.now() / 60000);
      if (shown && now !== minute) { minute = now; cx.notify(); }
    });
  }

  async load(cx) {
    try {
      this.k = await lib.automations.read();
      this.problem = "";
    } catch (e) {
      this.problem = String(e?.message ?? e);
    }
    cx.notify();
    this.draw(cx);
  }

  // Draw the diagrams of the answer that shows, each put in place as it is ready.
  draw(cx) {
    const r = this.reading && this.k?.runs.find((x) => x.id === this.reading);
    for (const p of r?.result ? pieces(r.result) : []) if (p.diagram && !lib.automations.diagram(p.diagram)) cx.spawn(async (cx) => {
      await lib.automations.drawDiagram(p.diagram);
      cx.notify();
    });
  }

  // Change the board, then read it; what it refuses shows at the top.
  act(cx, ...args) {
    cx.spawn(async (cx) => {
      try {
        await lib.automations.change(...args);
      } catch (e) {
        this.problem = String(e?.message ?? e);
        return cx.notify();
      }
      await this.load(cx);
    });
  }

  // ---------- what shows ----------

  // Where an automation runs: its space's name and workspace, else its folder.
  placeOf(a) {
    const held = lib.spaces.allSpaces().filter((s) => !s.machine && s.folder && lib.spaces.under(a.cwd, s.folder)).sort((x, y) => y.folder.length - x.folder.length)[0];
    return { space: held?.name ?? a.cwd.split(/[\\/]/).filter(Boolean).pop(), ws: held ? lib.spaces.workspaceOf(held) : lib.spaces.rootedIn(a.cwd), id: held?.id ?? null };
  }

  // The tray's groups: [{ key, title, rows: [{ run?, auto }] }]. What waits for the person, or is going
  // on, shows whatever the range is: a range must not hide it.
  groups(now) {
    const { automations, runs } = this.k;
    const byId = new Map(automations.map((a) => [a.id, a]));
    const here = (a) => Boolean(a) && (!this.ws || this.placeOf(a).ws?.id === this.ws);
    const days = { day: 0, week: 6, all: Infinity }[this.range];
    const near = (at) => Math.abs(lib.automations.daysBetween(now, at)) <= days;
    const wants = (key) => this.state === "all" || this.state === key;
    const all = runs.filter((r) => here(byId.get(r.automationId)) && wants(stateOf(r)[0] === "running" ? "all" : stateOf(r)[0])).map((r) => ({ run: r, auto: byId.get(r.automationId) }));
    const next = this.state === "all" || this.state === "next"
      ? automations.filter((a) => here(a) && (a.paused || a.at) && (a.paused || near(a.at))).sort((a, b) => a.paused - b.paused || (a.at ?? 0) - (b.at ?? 0)).map((auto) => ({ auto })) : [];
    return [
      { key: "waits", title: "WAITING FOR YOU", rows: all.filter((x) => x.run.waits) },
      { key: "running", title: "RUNNING", rows: all.filter((x) => x.run.outcome === "running") },
      { key: "next", title: "NEXT", rows: next },
      { key: "ran", title: "RAN", rows: all.filter((x) => !x.run.waits && x.run.outcome !== "running" && near(x.run.startedAt)) },
    ].filter((g) => g.rows.length);
  }

  read(id, cx) {
    this.reading = id;
    this.open = null;
    this.asking = null;
    this.handle.focus();
    this.draw(cx);
    cx.notify();
  }

  // ↑↓: the answer before or after the one shown, in the tray's order.
  step(by, cx) {
    const ids = this.groups(Date.now()).flatMap((g) => g.rows.filter((x) => x.run).map((x) => x.run.id));
    const at = ids.indexOf(this.reading);
    if (ids.length) this.read(ids[(at + by + ids.length) % ids.length], cx);
  }

  // The run's session: where it is open, else resumed in a new tab of its space.
  openSession({ run: r, auto }) {
    if (r.terminal) return run("pane.focus", { terminal: r.terminal });
    const space = this.placeOf(auto).id;
    const name = auto.title.slice(0, 40);
    backToWork();
    if (space) run("space.select", { id: space });
    run("tab.new", { name, ...(space ? { space } : {}), mod: "session-loader", props: { agent: "claude", args: ["--resume", r.sessionId], folder: auto.cwd, name } });
  }

  dialog(automation) {
    openOverlay({ mod: "create-automation", kind: "dialog", modal: true, width: 680, props: automation ? { automation } : {} });
  }

  key(e, cx) {
    if (e.key === "escape") {
      if (this.asking) this.asking = null;
      else if (this.reading) this.reading = null;
      else if (this.open) this.open = null;
      else backToWork();
    } else if (this.reading && (e.key === "up" || e.key === "down")) return this.step(e.key === "up" ? -1 : 1, cx), cx.stop_propagation();
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  // ---------- drawing ----------

  button(t, id, label, action, { solid = false, bad = false, icon = null, color = null } = {}) {
    const ink = solid ? t.solid_foreground : bad ? t.blocked : t.foreground;
    return h_flex().id(id).h(28).px(11).gap(7).flex_none().items_center().rounded(7).border(1).text_size(12).font_medium().cursor_pointer()
      .border_color(solid ? t.solid : bad ? t.blocked + "66" : t.input).bg(solid ? t.solid : t.background).text_color(ink)
      .hover((s) => s.opacity(0.85)).on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .when(Boolean(icon), (el) => el.child(svg(icon).size(12).flex_none().text_color(color ?? ink))).child(label);
  }

  segments(t, id, list, now, pick) {
    return h_flex().flex_none().p(2).gap(2).rounded(8).bg(t.raised).children(list.map(([key, label]) => h_flex().id(`${id}-${key}`).h(26).px(10).items_center().rounded(6).text_size(12)
      .text_color(now === key ? t.foreground : t.muted).when(now === key, (el) => el.bg(t.selected)).cursor_pointer().hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { pick(key); cx.notify(); }).child(label)));
  }

  header(t) {
    const waits = this.k?.runs.filter((r) => r.waits).length ?? 0;
    const used = new Map((this.k?.automations ?? []).map((a) => this.placeOf(a).ws).filter(Boolean).map((w) => [w.id, w]));
    return v_flex().flex_none().gap(14)
      .child(h_flex().gap(12).items_center()
        .child(div().text_size(20).font_medium().text_color(t.foreground).child("Automations"))
        .child(div().text_size(12.5).text_color(t.muted).child(!this.k ? "" : waits ? `${waits} waiting for you` : "nothing waits for you"))
        .child(div().flex_1())
        .child(h_flex().id("au-new").h(30).px(12).gap(7).items_center().rounded(8).border(1).border_color(t.input).bg(t.raised).text_size(12.5).font_medium().text_color(t.foreground)
          .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.dialog()).child(svg("mods/workspace-chrome/plus.svg").size(12).flex_none().text_color(t.muted)).child("New automation"))
        .child(h_flex().gap(6).items_center().text_size(11.5).text_color(t.dim).child(div().px(5).rounded(4).border(1).border_color(t.border).child("Esc")).child(this.reading ? "close the answer" : "back to work")))
      .child(h_flex().gap(12).items_center().flex_wrap()
        .child(this.segments(t, "au-range", RANGES, this.range, (v) => { this.range = v; }))
        .child(this.segments(t, "au-state", STATES, this.state, (v) => { this.state = v; }))
        .child(div().flex_1())
        // The workspaces with automations, by the mark the sidebar gives them: one narrows to it, again shows all.
        .when(used.size > 1, (el) => el.child(h_flex().gap(4).items_center().children([...used.values()].map((w) => h_flex().id(`au-ws-${w.id}`).size(28).items_center().justify_center().rounded(7)
          .when(this.ws === w.id, (b) => b.bg(t.selected)).when(Boolean(this.ws) && this.ws !== w.id, (b) => b.opacity(0.5)).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(w.name)
          .on_click((_e, cx) => { this.ws = this.ws === w.id ? null : w.id; cx.notify(); }).child(lib.spaces.workspaceBadge(w, 20, t)))))))
      .when(Boolean(this.problem), (el) => el.child(div().id("au-problem").text_size(12).text_color(t.blocked).child(this.problem)));
  }

  // An icon on a square of its own color.
  mark(t, icon, color, size = 26) {
    return h_flex().size(size).flex_none().items_center().justify_center().rounded(Math.round(size * 0.27)).bg(color + "26")
      .child(icon ? svg(icon).size(Math.round(size * 0.54)).flex_none().text_color(color)
        : svg(`${CHROME}/spinner.svg`).size(Math.round(size * 0.5)).flex_none().text_color(color).spin(900));
  }

  // One fact: its mark, what it is, and under it what it says.
  tile(t, id, mark, label, value, more = "") {
    return h_flex().id(id).gap(10).px(10).py(8).items_center().rounded(9).border(1).border_color(t.border).bg(t.background)
      .child(mark)
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(10.5).text_color(t.dim).child(label))
        .child(div().truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(value))
        .when(Boolean(more), (el) => el.child(div().truncate().text_size(11.5).text_color(t.muted).child(more))));
  }

  tiles(t, { run: r, auto: a }, now) {
    const { space, ws, id } = this.placeOf(a);
    const held = id && lib.spaces.allSpaces().find((s) => s.id === id);
    const known = (shared("new-menu.agents")?.[""] ?? []).find((x) => x.key === (a.agent ?? "claude")) ?? { name: a.agent ?? "Claude Code", icon: a.agent ? null : "icons/claude.svg" };
    const boxed = (child) => h_flex().size(26).flex_none().items_center().justify_center().child(child);
    const logo = known.icon ? boxed(known.tint ? svg(known.icon).size(19).text_color(t.foreground) : image(known.icon).size(20)) : this.mark(t, "mods/workspace/icons/bot.svg", HUE.prompt);
    const after = lib.automations.afterOf(a), took = r ? lib.automations.took(r) : "";
    return [
      this.tile(t, "au-when", this.mark(t, `${INBOX}/clock.svg`, HUE.time), "When", lib.automations.rule(a), a.paused ? "Paused" : a.at ? `Next: ${lib.automations.whenText(a.at, now)}` : "It already ran"),
      this.tile(t, "au-where", held ? boxed(lib.spaces.spaceMark(held, 0, t)) : this.mark(t, "mods/workspace/icons/folder.svg", HUE.took), "Where", space, ws?.name ?? ""),
      this.tile(t, "au-agent", logo, "Agent", known.name, a.model ? `Model: ${a.model}` : "Its default model"),
      this.tile(t, "au-after", this.mark(t, `${OWN}/${AFTER_ICON[after]}.svg`, HUE.after), "After it runs", lib.automations.AFTER.find(([key]) => key === after)[1],
        { notify: "And waits for your check", wait: "Until you check it", silent: "Tells only if it fails or needs you" }[after]),
      took ? this.tile(t, "au-took", this.mark(t, `${OWN}/timer.svg`, HUE.took), "Took", took, `Ended ${lib.automations.clock(r.endedAt)}`) : null,
      a.keepOpen ? this.tile(t, "au-keep", this.mark(t, "mods/workspace/icons/terminal.svg", HUE.session), "Session", "Stays open", "To go on with the agent") : null,
      a.browser ? this.tile(t, "au-zen", this.mark(t, "mods/workspace/icons/globe.svg", HUE.zen), "Browser", "Uses Zen", "One at a time") : null,
    ].filter(Boolean);
  }

  // A box with a title and its icon: the prompt, the runs.
  box(t, icon, color, title, body) {
    return v_flex().gap(8).p(12).rounded(9).border(1).border_color(t.border).bg(t.background)
      .child(h_flex().gap(7).items_center().child(svg(icon).size(13).flex_none().text_color(color)).child(div().text_size(11.5).font_semibold().text_color(t.muted).child(title)))
      .child(body);
  }

  prompt(t, a) {
    const long = a.prompt.length > PROMPT_SHOWN, whole = !long || this.whole === a.id;
    return this.box(t, `${CHROME}/file-text.svg`, HUE.prompt, "What it does", v_flex().gap(6)
      .child(v_flex().gap(4).text_size(12.5).text_color(t.foreground).children((whole ? a.prompt : a.prompt.slice(0, PROMPT_SHOWN).trimEnd() + "…").split(/\r?\n/).map((l) => div().flex_none().min_h(8).child(l))))
      .when(long, (el) => el.child(div().id(`au-whole-${a.id}`).text_size(11.5).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8))
        .on_click((_e, cx) => { cx.stop_propagation(); this.whole = whole ? null : a.id; cx.notify(); }).child(whole ? "Show less" : "Show all"))));
  }

  // The automation's other runs, newest first: a click shows one's answer.
  past(t, { run: r, auto: a }, now) {
    const id = r ? `r${r.id}` : `a${a.id}`;
    const list = this.k.runs.filter((x) => x.automationId === a.id && x.id !== r?.id);
    if (!list.length) return null;
    return this.box(t, `${OWN}/history.svg`, HUE.time, `${r ? "Other runs" : "Its runs"} · ${list.length}`, v_flex().mx(-6).gap(1).children(list.slice(0, 6).map((x) => {
      const [, words, color, icon] = stateOf(x);
      return h_flex().id(`au-past-${id}-${x.id}`).h(30).px(6).gap(9).items_center().rounded(6).text_size(12).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("See its answer")
        .on_click((_e, cx) => { cx.stop_propagation(); this.read(x.id, cx); })
        .child(this.mark(t, icon, tint(t, color), 20))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(lib.automations.whenText(x.startedAt, now)))
        .child(div().flex_none().text_size(11.5).text_color(tint(t, color)).child(words))
        .child(svg(`${CHROME}/chevron-right.svg`).size(11).flex_none().text_color(t.dim));
    })));
  }

  // What can be done: to the run, when there is one, then to the automation.
  actions(t, x, narrow) {
    const { run: r, auto: a } = x;
    const id = r ? `r${r.id}` : `a${a.id}`;
    if (this.asking === a.id) return h_flex().gap(8).items_center().flex_wrap().p(10).rounded(9).bg(t.blocked + "1a")
      .child(svg(`${INBOX}/circle-x.svg`).size(14).flex_none().text_color(t.blocked))
      .child(div().flex_1().min_w(180).text_size(12).text_color(t.foreground).child("Delete it and the answers of all its runs? It can't be undone."))
      .child(this.button(t, `au-keep-${id}`, "Keep it", (cx) => { this.asking = null; cx.notify(); }))
      .child(this.button(t, `au-delete-now-${id}`, "Delete", (cx) => { this.asking = this.reading = this.open = null; this.act(cx, "delete", a.id); }, { bad: true, icon: "mods/my-menu/trash.svg" }));
    return h_flex().gap(6).items_center().flex_wrap()
      .when(Boolean(r?.waits), (el) => el.child(this.button(t, `au-check-${r.id}`, "Reviewed", (cx) => this.act(cx, "review", r.id), { solid: true, icon: `${INBOX}/check.svg` })))
      .when(Boolean(r?.reviewedAt), (el) => el.child(this.button(t, `au-undo-${r.id}`, "Not reviewed", (cx) => this.act(cx, "review", r.id, "--undo"), { icon: "mods/my-changes/icons/undo.svg" })))
      .when(Boolean(r?.sessionId), (el) => el.child(this.button(t, `au-session-${r.id}`, r.outcome === "need" && r.waits ? "Reply" : "Open session", () => this.openSession(x), { icon: `${CHROME}/terminal.svg`, color: HUE.took })))
      .child(this.button(t, `au-run-${id}`, "Run now", (cx) => cx.spawn(async () => { await lib.automations.runNow(a.id); }), { icon: "mods/space-anchor/icons/play.svg", color: HUE.took }))
      .child(this.button(t, `au-edit-${id}`, "Edit", () => this.dialog(a), { icon: `${OWN}/pencil.svg`, color: HUE.time }))
      .when(Boolean(a.at), (el) => el.child(this.button(t, `au-pause-${id}`, a.paused ? "Resume" : "Pause", (cx) => this.act(cx, a.paused ? "resume" : "pause", a.id),
        { icon: a.paused ? "mods/space-anchor/icons/play.svg" : "mods/space-anchor/icons/pause.svg", color: HUE.prompt })))
      // Away from the rest, so it is not pressed by mistake.
      .when(!narrow, (el) => el.child(div().flex_1()))
      .child(this.button(t, `au-delete-${id}`, "Delete", (cx) => { this.asking = a.id; cx.notify(); }, { bad: true, icon: "mods/my-menu/trash.svg" }));
  }

  // A note the run left: why it was skipped, or failed.
  note(t, r) {
    return r?.note ? h_flex().gap(8).px(10).py(7).items_start().rounded(8).bg(t.working + "1a").text_size(12).text_color(t.working)
      .child(svg(`${INBOX}/message.svg`).size(12).flex_none().mt(2)).child(div().flex_1().min_w(0).child(r.note)) : null;
  }

  // What a row unfolds: side by side with the whole width, one under the other when the tray is narrow.
  unfolded(t, x, now, narrow) {
    const past = this.past(t, x, now), note = this.note(t, x.run), tiles = this.tiles(t, x, now);
    if (narrow) return v_flex().px(10).pb(12).gap(10).child(this.actions(t, x, true)).children([note, v_flex().gap(6).children(tiles), this.prompt(t, x.auto), past].filter(Boolean));
    return v_flex().px(12).pb(14).gap(12).children([
      note,
      h_flex().gap(10).items_stretch().children(tiles.map((el) => el.flex_1().min_w(0))),
      h_flex().gap(10).items_stretch().child(this.prompt(t, x.auto).flex_1().min_w(0)).when(Boolean(past), (el) => el.child(past.w(360).flex_none())),
      this.actions(t, x, false),
    ].filter(Boolean));
  }

  // A row with the whole width: a run, or an automation to come. A click unfolds it.
  wideRow(t, x, now) {
    const { run: r, auto: a } = x;
    const key = r ? `run-${r.id}` : `auto-${a.id}`;
    const [, words, color, icon] = r ? stateOf(r) : nextState(a);
    const on = this.open === key;
    const { ws } = this.placeOf(a);
    const line = r ? r.note && !r.result ? r.note : lib.automations.firstLine(r.result) : lib.automations.firstLine(a.prompt);
    return v_flex().flex_none().rounded(10).border(1).border_color(on ? t.border : t.background).when(on, (el) => el.bg(t.raised))
      .child(h_flex().id(`au-${key}`).h(48).px(12).gap(12).items_center().rounded(10).cursor_pointer().when(!on, (el) => el.hover((s) => s.bg(t.raised)))
        .on_click((_e, cx) => { this.open = on ? null : key; this.asking = null; cx.notify(); })
        .child(this.mark(t, icon, tint(t, color)))
        .child(div().w(220).flex_none().truncate().text_size(13).font_semibold().text_color(t.foreground).child(a.title))
        .child(div().w(128).flex_none().truncate().text_size(12).text_color(t.muted).child(r ? lib.automations.whenText(r.startedAt, now) : a.paused ? "—" : lib.automations.whenText(a.at, now)))
        .child(div().w(150).flex_none().truncate().text_size(12).text_color(tint(t, color)).child(words))
        // Unfolded, the whole prompt is below.
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(on && !r ? "" : line))
        .when(Boolean(r?.result), (el) => el.child(this.button(t, `au-read-${r.id}`, "See answer", (cx) => this.read(r.id, cx), { icon: `${INBOX}/eye.svg`, color: HUE.time })))
        .when(Boolean(r?.waits) && !on, (el) => el.child(this.button(t, `au-check-row-${r.id}`, "Reviewed", (cx) => this.act(cx, "review", r.id), { icon: `${INBOX}/check.svg`, color: HUE.took })))
        .when(Boolean(ws), (el) => el.child(div().id(`au-${key}-ws`).flex_none().tooltip(ws.name).child(lib.spaces.workspaceBadge(ws, 18, t))))
        .child(svg(`${CHROME}/${on ? "chevron-down" : "chevron-right"}.svg`).size(12).flex_none().text_color(t.dim)))
      .when(on, (el) => el.child(this.unfolded(t, x, now, false)));
  }

  // The same row folded to the left. The run being read unfolds its buttons and facts.
  narrowRow(t, x, now) {
    const { run: r, auto: a } = x;
    const key = r ? `run-${r.id}` : `auto-${a.id}`;
    const [, words, color, icon] = r ? stateOf(r) : nextState(a);
    const on = r ? this.reading === r.id : this.open === key;
    return v_flex().flex_none().rounded(10).border(1).border_color(on ? t.border : t.background).when(on, (el) => el.bg(t.raised))
      .child(h_flex().id(`au-${key}`).px(10).py(8).gap(10).items_center().rounded(10).cursor_pointer().when(!on, (el) => el.hover((s) => s.bg(t.raised)))
        .on_click((_e, cx) => { if (r) return this.read(r.id, cx); this.open = on ? null : key; this.asking = null; cx.notify(); })
        .child(this.mark(t, icon, tint(t, color)))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(a.title))
          .child(h_flex().gap(6).text_size(11.5).text_color(t.muted).child(div().flex_none().child(r ? lib.automations.whenText(r.startedAt, now) : a.paused ? "—" : lib.automations.whenText(a.at, now)))
            .child(div().min_w(0).truncate().text_color(tint(t, color)).child(words)))))
      .when(on, (el) => el.child(this.unfolded(t, x, now, true)));
  }

  tray(t, groups, now, narrow) {
    const list = v_flex().id("au-tray").absolute().inset_0().overflow_y_scroll().gap(16).pr(10)
      .children(groups.map((g) => v_flex().flex_none().gap(3)
        .child(div().pb(3).px(2).text_size(11).font_semibold().text_color(t.dim).child(`${g.title} · ${g.rows.length}`))
        .children(g.rows.map((x) => (narrow ? this.narrowRow(t, x, now) : this.wideRow(t, x, now))))))
      .when(!groups.length, (el) => el.child(div().pt(60).text_center().text_size(13).text_color(t.dim)
        .child(!this.k ? "Reading the automations…" : this.k.automations.length ? "Nothing with these filters." : "No automations yet. New automation makes the first one.")));
    return div().relative().min_h(0).when(narrow, (el) => el.w(LIST_W).flex_none()).when(!narrow, (el) => el.flex_1().min_w(0))
      .child(list).child(Scrollbar.vertical("au-tray").absolute().inset_0());
  }

  // A diagram as a picture no wider than the text; while it is drawn, or when it can't be, its source.
  diagram(t, source, key) {
    const d = lib.automations.diagram(source);
    if (d?.file) {
      const w = Math.min(d.width, TEXT_W - 32);
      return h_flex().w_full().p(16).justify_center().rounded(8).border(1).border_color(t.border).bg(t.background).child(image(d.file).w(w).h(Math.round(d.height * (w / d.width))));
    }
    return v_flex().w_full().gap(6).child(div().text_size(11.5).text_color(t.dim).child(d?.error ? `This diagram could not be drawn: ${d.error}` : "Drawing the diagram…"))
      .child(TextView.markdown(`au-src-${key}`, "```\n" + source + "\n```").selectable(true));
  }

  answer(t, x) {
    const r = x?.run;
    const text = r?.result || (r?.outcome === "running" ? "*It is still running: its answer comes when it ends.*" : r?.note ? `*${r.note}*` : "*It left no answer.*");
    return v_flex().flex_1().min_w(0).min_h(0).rounded(10).border(1).border_color(t.border).bg(t.raised)
      .child(h_flex().flex_none().pt(10).px(12).justify_end()
        .child(div().id("au-close").size(26).flex().items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Close the answer (Esc)")
          .on_click((_e, cx) => { this.reading = null; this.asking = null; cx.notify(); }).child(svg("mods/workspace-chrome/x.svg").size(14).text_color(t.muted))))
      .child(div().relative().flex_1().min_h(0)
        .child(v_flex().id(`au-answer-${r?.id}`).absolute().inset_0().overflow_y_scroll().px(32).pb(40).items_center()
          .child(v_flex().w_full().max_w(TEXT_W).flex_none().gap(14).text_size(14.5).line_height(1.6).text_color(t.foreground)
            .children(pieces(text).map((p, i) => (p.diagram ? this.diagram(t, p.diagram, `${r.id}-${i}`) : TextView.markdown(`au-md-${r?.id}-${i}`, p.text).selectable(true))))))
        .child(Scrollbar.vertical(`au-answer-${r?.id}`).absolute().inset_0()));
  }

  render() {
    const t = theme();
    if (this.waiting) return div().size_full().bg(t.background);
    const now = Date.now();
    const groups = this.k ? this.groups(now) : [];
    // The run read stays on the right even when a filter, or its review, moves it out of sight.
    const run = this.reading && this.k?.runs.find((r) => r.id === this.reading);
    const reading = run ? { run, auto: this.k.automations.find((a) => a.id === run.automationId) } : null;
    return v_flex().id("automations").size_full().p(26).gap(16).bg(t.background).track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .child(this.header(t))
      .child(h_flex().flex_1().min_h(0).w_full().gap(16).items_stretch()
        .child(this.tray(t, groups, now, Boolean(reading)))
        .when(Boolean(reading), (el) => el.child(this.answer(t, reading))));
  }
}
