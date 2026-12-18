// The tasks being started from the New task dialog, on screen; lib/launches.js (run by my-brand) does the
// work and publishes them in shared "launches", and the status bar shows them beside "commands" (my-status).
//
// With props { fly: true, run, dialog: { w, h } }: a frameless window over the whole app, opened by
// create-task as it closes. Its card flies from where the dialog was down into the status bar's item,
// fading as it shrinks, and the window closes.
// With props { list: true }: the popup a click on the bar's item opens above it, one card per task: its
// title, where it starts in the New task dialog's chips with no label (the workspace › the space) and
// the step under way, with the dots spinning; or what an ending that needs the person says, with its buttons. lib.launches places it and
// opens it again when its height changes.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, theme, shared, settings, checking } from "herdr";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const FLIGHT = 520;

const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};
const L = () => lib.launches;

export default class TaskLaunch extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (!p.fly || checking()) return;
    this.r = L()?.get(p.run);
    let view = { width: 1600, height: 900 };
    try { view = globalThis.window.viewport_size(); } catch {}
    const { w, h } = p.dialog ?? { w: 680, h: 360 };
    const zoom = settings().zoom ?? 1;
    this.box = { x: (view.width / zoom - w) / 2, y: (view.height / zoom - h) / 2, w, h };
    this.fade = 1;
    this.move = { duration: 1, easing: "linear" };
    cx.spawn(async (cx) => {
      // One frame where the dialog was, so the flight has somewhere to start from.
      await cx.sleep(40);
      this.box = L()?.barItem() ?? this.box;
      this.fade = 0;
      this.move = { duration: FLIGHT, easing: "ease-in-out" };
      cx.notify();
      await cx.sleep(FLIGHT + 40);
      closeOverlay(props().overlay);
    });
  }

  close() {
    if (props()?.list) L()?.listClosed(props().overlay);
  }

  button(t, id, label, primary, action) {
    return h_flex().id(id).h(26).px(10).flex_none().items_center().rounded(6).border(1).text_size(12)
      .border_color(primary ? t.accent : t.border).bg(primary ? t.accent : t.raised).text_color(primary ? t.accent_foreground : t.foreground)
      .cursor_pointer().hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover)))
      .on_click((_e, cx) => { action(cx); cx.notify(); })
      .child(label);
  }

  // One task: its title, its space, and the step under way or how it ended.
  card(t, r) {
    const running = r.phase === "running", done = r.phase === "done", failed = r.phase === "error";
    const result = r.result ?? {};
    const status = running ? r.label
      : done ? (r.stage === "backlog" ? "Added to the backlog" : "Session open")
      : r.phase === "ask" ? `The branch ${result.ask.branch} exists`
      : r.phase === "exists" ? `A worktree already has ${result.exists.branch}`
      : `Failed: ${result.error?.label ?? "?"}`;
    const tone = done ? t.done : failed ? t.blocked : running ? t.muted : t.working;
    const mark = running ? div().w(14).flex_none().text_size(13).text_color(t.accent).frames(SPINNER, 90)
      : done ? svg("mods/my-toast/check.svg").size(14).flex_none().text_color(t.done)
      : svg("mods/session-loader/error.svg").size(14).flex_none().text_color(tone);
    const { ws, space } = r;
    const id = r.id;
    const close = () => this.button(t, `close-${id}`, "Close", false, () => L().drop(id));
    const actions = (list) => h_flex().justify_end().gap(8).children(list);
    let body = null;
    if (r.phase === "ask")
      body = v_flex().gap(10)
        .child(div().text_size(12).text_color(t.muted).child("Open a worktree on it? No new branch, nothing reset."))
        .child(actions([close(), this.button(t, `open-${id}`, "Open worktree", true, () => L().retry(id))]));
    else if (r.phase === "exists")
      body = v_flex().gap(10)
        .child(v_flex().text_size(12)
          .child(div().truncate().text_color(t.dim).tooltip(result.exists.path).child(result.exists.path))
          .child(div().text_color(t.muted).child("Nothing was changed.")))
        .child(actions([close()]));
    else if (failed)
      body = v_flex().gap(10)
        .child(v_flex().p(8).rounded(6).bg(t.background).text_size(11).text_color(t.muted)
          .children(L().output(r).map((l) => div().h(L().LINE_H).truncate().child(l))))
        .child(actions([
          this.button(t, `copy-${id}`, this.copied === id ? "Copied" : "Copy", false, (cx) => {
            cx.write_to_clipboard([status, ...String(result.error?.output ?? "").split(/\r?\n/)].join("\n"));
            this.copied = id;
          }),
          close(),
        ]));
    return v_flex().id(`task-${id}`).w(L()?.CARD_W ?? 340).flex_none().px(14).py(12).gap(6).rounded(10).border(1).border_color(t.border).bg(t.popover ?? t.raised)
      .child(div().h(18).truncate().text_size(13).font_semibold().text_color(t.foreground).child(r.title ?? "New task"))
      .child(h_flex().h(28).gap(8).items_center().min_w(0)
        .when(Boolean(ws), (el) => el.child(lib.spaces.chip(t, { id: `ws-${id}`, value: ws.name, mark: lib.spaces.workspaceBadge(ws, 18, t) }))
          .when(Boolean(space), (el) => el.child(svg("mods/workspace-chrome/chevron-right.svg").size(16).flex_none().text_color(t.muted))))
        .when(Boolean(space), (el) => el.child(lib.spaces.chip(t, { id: `space-${id}`, value: space.path ?? space.name, extra: space.branch ? `· ${space.branch}` : "",
          mark: space.id ? lib.spaces.spaceMark(space, space.depth ?? 0, t) : null, fit: true }))))
      .child(h_flex().h(16).gap(7).items_center().text_size(12)
        .child(mark)
        .child(div().flex_1().min_w(0).truncate().text_color(tone).child(status)))
      .when(Boolean(body), (el) => el.child(div().pt(4).child(body)));
  }

  render() {
    const t = theme(), p = props() ?? {};
    if (!lib.launches) return div();
    if (p.fly) {
      const r = this.r, b = this.box, move = this.move;
      if (!r) return div();
      // The card keeps its size, top left, while the box around it shrinks into the bar's item.
      return div().id("task-launch").relative().size_full()
        .child(div().id("task-launch-flight").absolute().left(b.x).top(b.y).w(b.w).h(b.h).rounded(10).overflow_hidden().shadow_lg()
          .bg(t.popover ?? t.raised).border(1).border_color(t.border)
          .transition("left", move).transition("top", move).transition("width", move).transition("height", move)
          .child(div().opacity(this.fade).transition("opacity", move).child(this.card(t, r))));
    }
    const runs = shared("launches") ?? [];
    return v_flex().id("task-launch-list").size_full().p(L().PAD).gap(L().GAP).justify_end()
      .children(runs.map((r) => this.card(t, r)));
  }
}
