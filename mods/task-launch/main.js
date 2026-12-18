// A task being started from the New task dialog. On ↵ the dialog closes and its card flies from the
// middle of the window to under the bell of my-brand's bar; there it shows only the task and the step
// scripts/create-task.mjs is on, until the session is up, and then it goes. The cards of tasks started
// one after another stack down from the bell. A branch that exists asks there whether to open a worktree
// on it; a worktree that has the branch already, or a failure, says so there until it is closed.
//
// Two windows. create-task opens this mod with props { fly: true, args, log, title, stage, dialog: { w, h } }
// as a frameless window over the whole app, which draws the flight from where the dialog was and then
// opens the card itself (props { run }) where it rests. A card whose height changes opens again with the
// new one. The run's state lives in a map on globalThis, not in a view, so it outlasts its windows. The
// script itself is run by the card's window, which stays open while it runs: an exec started from a
// window that closes never settles. Its end is also read from the log, the script's own record of it.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, openOverlay, theme, exec, readTextFile, notify, settings, checking } from "herdr";

const CARD_W = 340, CARD_H = 62, STACK_GAP = 8;
const FLIGHT = 480;
// A session that opened shows as done this long before its card goes.
const HOLD_DONE = 1600;
const POLL_MS = 150;
// A card's window marks its run as seen at each look; one not seen this long is gone.
const STALE = 5000;
const OUTPUT_LINES = 6, LINE_H = 15;

const memo = globalThis[Symbol.for("herdr.task-launch.v1")] ??= { runs: {} };
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

const lines = (text) => String(text ?? "").split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const ends = (e) => e.done || e.error || e.ask || e.exists;
const output = (r) => String(r.result?.error?.output ?? "").split(/\r?\n/).filter((l) => l.trim()).slice(-OUTPUT_LINES);

function height(r) {
  if (r.phase === "ask" || r.phase === "exists") return 128;
  if (r.phase === "error") return 112 + output(r).length * LINE_H;
  return CARD_H;
}
// What decides a card's window: a done card keeps the running one's.
const shape = (r) => `${r.phase === "done" ? "running" : r.phase}:${height(r)}`;

// The first place in the stack no card holds. A run whose card stopped looking at it (its window closed
// by a layout switch, or a reload) gives its place up.
function freeSlot() {
  for (const r of Object.values(memo.runs)) if (Date.now() - (r.seen ?? 0) > STALE) delete memo.runs[r.id];
  const used = new Set(Object.values(memo.runs).map((r) => r.slot));
  let slot = 0;
  while (used.has(slot)) slot++;
  return slot;
}

// Where a card rests, in script px: under the bell, below the cards with a lower slot; with the sidebar
// folded to its rail, at the top beside it.
function place(r) {
  const at = lib.bubble?.under("inbox", CARD_W) ?? { x: 56, y: 8 };
  return { x: at.x, y: at.y + r.slot * (CARD_H + STACK_GAP) };
}

// A run starting (again): the card's window runs the script once it shows.
function begin(r) {
  Object.assign(r, { phase: "running", label: "Starting…", since: Date.now(), seen: Date.now(), result: null, started: false, skip: null });
}

function finish(r, last) {
  if (r.phase !== "running") return;
  r.result = last;
  r.phase = last.done ? "done" : last.ask ? "ask" : last.exists ? "exists" : "error";
  if (last.done?.warnings?.length) notify({ title: "Task started, with warnings", body: last.done.warnings.join("\n"), level: "warning", timeout: 12000 });
}

// What this attempt wrote to the log: a run again with --existing appends to the same log.
async function logged(r) {
  try {
    const all = lines(await readTextFile(r.log));
    r.skip ??= all.length;
    return all.slice(r.skip);
  } catch {
    r.skip ??= 0;
    return [];
  }
}

async function run(r) {
  await logged(r);
  let events;
  try {
    const out = await exec("node", r.args, { timeout: 600000 });
    events = lines(out.stdout);
    if (!events.some(ends)) events.push({ error: { label: r.label, output: out.stderr || out.stdout || `exit ${out.code}` } });
  } catch (error) {
    events = [{ error: { label: r.label, output: String(error) } }];
  }
  finish(r, events.filter(ends).at(-1));
}

function openCard(r) {
  const zoom = settings().zoom ?? 1, at = place(r), old = r.card;
  r.shape = shape(r);
  r.card = openOverlay({ mod: "task-launch", kind: "window", frame: "none", width: CARD_W, height: height(r), at: { x: at.x * zoom, y: at.y * zoom }, props: { run: r.id } });
  if (old) closeOverlay(old);
}

function drop(r) {
  if (memo.runs[r.id] === r) delete memo.runs[r.id];
  if (r.card) closeOverlay(r.card);
}

export default class TaskLaunch extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (checking()) return;
    if (p.fly) this.fly(p, cx);
    else this.watch(cx);
  }

  // Start the run, then move the card from the dialog's place to its own and hand over to the card's window.
  fly(p, cx) {
    const r = { id: `run-${Date.now()}`, args: p.args, log: p.log, title: p.title, stage: p.stage, slot: freeSlot() };
    memo.runs[r.id] = r;
    begin(r);
    this.r = r;
    let view = { width: 1600, height: 900 };
    try { view = globalThis.window.viewport_size(); } catch {}
    const zoom = settings().zoom ?? 1, wide = view.width / zoom, high = view.height / zoom;
    const { w, h } = p.dialog ?? { w: 680, h: 360 };
    const at = place(r);
    this.to = { x: at.x, y: at.y, w: CARD_W, h: CARD_H };
    this.box = { x: (wide - w) / 2, y: (high - h) / 2, w, h };
    this.move = { duration: 1, easing: "linear" };
    cx.spawn(async (cx) => {
      // One frame where the dialog was, so the flight has somewhere to start from.
      await cx.sleep(40);
      this.box = this.to;
      this.move = { duration: FLIGHT, easing: "ease-in-out" };
      cx.notify();
      await cx.sleep(FLIGHT + 20);
      openCard(r);
      await cx.sleep(80);
      closeOverlay(props().overlay);
    });
  }

  // The card's window: follow the run's log, open again when its height changes, and go once the session is up.
  watch(cx) {
    this.r = memo.runs[props()?.run];
    const r = this.r;
    if (!r) return;
    cx.spawn(async (cx) => {
      let said = "";
      for (;;) {
        await cx.sleep(POLL_MS);
        if (memo.runs[r.id] !== r || r.card !== props().overlay) return;
        r.seen = Date.now();
        if (r.phase === "running" && !r.started) {
          r.started = true;
          cx.spawn(() => run(r));
        }
        if (r.phase === "running") {
          const events = await logged(r);
          const steps = events.filter((e) => e.label && e.step), end = events.filter(ends).at(-1);
          if (steps.length && r.phase === "running") r.label = steps.at(-1).label;
          if (end) finish(r, end);
        }
        if (shape(r) !== r.shape) return openCard(r);
        if (r.phase === "done" && !this.leaving) {
          this.leaving = true;
          cx.spawn(async (cx) => {
            await cx.sleep(HOLD_DONE);
            this.gone = true;
            cx.notify();
            await cx.sleep(240);
            drop(r);
          });
        }
        const now = `${r.phase}|${r.label}|${Math.floor((Date.now() - r.since) / 1000)}`;
        if (now !== said) { said = now; cx.notify(); }
      }
    });
  }

  button(t, id, label, primary, action) {
    return h_flex().id(id).h(26).px(10).flex_none().items_center().rounded(6).border(1).text_size(12)
      .border_color(primary ? t.accent : t.border).bg(primary ? t.accent : t.raised).text_color(primary ? t.accent_foreground : t.foreground)
      .cursor_pointer().hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { action(cx); cx.notify(); })
      .child(label);
  }

  // The task and what is being done for it; under it, what an ending that needs the person says.
  content(t, r) {
    const running = r.phase === "running", done = r.phase === "done", failed = r.phase === "error";
    const result = r.result ?? {};
    const status = running ? r.label
      : done ? (r.stage === "backlog" ? "Added to the backlog" : "Session open")
      : r.phase === "ask" ? `The branch ${result.ask.branch} exists`
      : r.phase === "exists" ? `A worktree already has ${result.exists.branch}`
      : `Failed: ${result.error?.label ?? "?"}`;
    const tone = done ? t.done : failed ? t.blocked : running ? t.muted : t.working;
    const icon = running ? svg("mods/workspace-chrome/spinner.svg").size(16).flex_none().text_color(t.accent).spin(900)
      : done ? svg("mods/my-toast/check.svg").size(16).flex_none().text_color(t.done)
      : svg("mods/session-loader/error.svg").size(16).flex_none().text_color(tone);
    const seconds = Math.floor((Date.now() - (r.since ?? Date.now())) / 1000);
    const head = h_flex().h(CARD_H - 24).flex_none().gap(11).items_center()
      .child(icon)
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().truncate().text_size(13).font_semibold().text_color(t.foreground).child(r.title ?? "New task"))
        .child(h_flex().gap(8).items_center().text_size(12)
          .child(div().flex_1().min_w(0).truncate().text_color(tone).child(status))
          .when(running, (el) => el.child(div().flex_none().text_color(t.dim).child(`${seconds} s`)))));
    const close = () => this.button(t, "task-launch-close", "Close", false, () => drop(r));
    const actions = (list) => h_flex().justify_end().gap(8).children(list);
    let body = null;
    if (r.phase === "ask")
      body = v_flex().gap(10)
        .child(div().text_size(12).text_color(t.muted).child("Open a worktree on it? No new branch, nothing reset."))
        .child(actions([close(), this.button(t, "task-launch-open", "Open worktree", true, () => { r.args = [...r.args, "--existing"]; begin(r); })]));
    else if (r.phase === "exists")
      body = v_flex().gap(10)
        .child(v_flex().text_size(12)
          .child(div().truncate().text_color(t.dim).tooltip(result.exists.path).child(result.exists.path))
          .child(div().text_color(t.muted).child("Nothing was changed.")))
        .child(actions([close()]));
    else if (failed)
      body = v_flex().gap(10)
        .child(v_flex().p(8).rounded(6).bg(t.background).text_size(11).text_color(t.muted)
          .children(output(r).map((l) => div().h(LINE_H).truncate().child(l))))
        .child(actions([
          this.button(t, "task-launch-copy", this.copied ? "Copied" : "Copy", false, (cx) => {
            cx.write_to_clipboard([status, ...String(result.error?.output ?? "").split(/\r?\n/)].join("\n"));
            this.copied = true;
          }),
          close(),
        ]));
    return v_flex().px(14).py(12).gap(2).child(head).when(Boolean(body), (el) => el.child(body));
  }

  render() {
    const t = theme(), r = this.r;
    if (!r) return div();
    const card = (el) => el.rounded(10).border(1).border_color(t.border).bg(t.popover ?? t.raised).overflow_hidden();
    if (props()?.fly) {
      const b = this.box, move = this.move;
      // The card's content stays its own size, top left, while the box around it shrinks onto it.
      return div().id("task-launch").relative().size_full()
        .child(card(div().id("task-launch-flight").absolute().left(b.x).top(b.y).w(b.w).h(b.h)).shadow_lg()
          .transition("left", move).transition("top", move).transition("width", move).transition("height", move)
          .child(div().w(CARD_W).child(this.content(t, r))));
    }
    // A press on the card must not drag its window.
    return card(div().id("task-launch-card").size_full())
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .opacity(this.gone ? 0 : 1).transition("opacity", { duration: 220, easing: "ease-in" })
      .child(this.content(t, r));
  }
}
