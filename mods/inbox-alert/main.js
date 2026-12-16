// A new inbox notification, shown from the bell: the bell's badge drops off it, starts to widen a few
// px below the bell while it still falls, lands as a bar and opens both ways into the notification.
// When it closes it goes back the same way, and the badge is on the bell again. The poller in
// my-brand opens this as a frameless window that spans from the header to the notification, with
// props { items: [{ title, body }], badge: { x, y }, grow, card: { x, y, w, h } } in this window's px
// (badge: its centre; grow: the line where widening starts). While it is out, shared "inbox.alert"
// holds a recent time, and my-brand draws the bell without its number.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme, setShared, playSound } from "herdr";

const DOT = 15;
const HOLD = 8000;
const ROW = 50;
const OPEN = { name: "layout.select", args: { stack: "work-stack", child: "inbox" } };

// Each step: where the bubble goes, how long it takes, and whether it is the notification by then.
const IN = [["grow", 130, "ease-in"], ["bar", 240, "ease-out"], ["open", 200, "ease-out"]];
const OUT = [["bar", 160, "ease-in"], ["grow", 200, "ease-in"], ["badge", 110, "ease-out"]];

function box(at, p) {
  const { badge, card } = p;
  if (at === "open") return { left: card.x, top: card.y, width: card.w, height: card.h };
  if (at === "bar") return { left: card.x, top: card.y + (card.h - DOT) / 2, width: card.w, height: DOT };
  // Half the sideways way to the bell's middle is done by the line where it starts to widen.
  if (at === "grow") return { left: badge.x - 4 - DOT / 2, top: p.grow - DOT / 2, width: DOT, height: DOT };
  return { left: badge.x - DOT / 2, top: badge.y - DOT / 2, width: DOT, height: DOT };
}

export default class InboxAlert extends View {
  init(_props, cx) {
    this.p = props() ?? {};
    this.at = "badge";
    this.move = { duration: 1, easing: "linear" };
    if (!this.p.card) return;
    setShared("inbox.alert", Date.now());
    cx.spawn(async (cx) => {
      // One frame as the badge, so the first move has somewhere to start from.
      await cx.sleep(50);
      playSound("mods/inbox-alert/arrive.mp3");
      await this.play(IN, cx);
      for (let left = HOLD, beat = 0; left > 0 && !this.leaving; beat++) {
        await cx.sleep(200);
        if (!this.over) left -= 200;
        if (beat % 20 === 19) setShared("inbox.alert", Date.now());
      }
      await this.leave(cx);
    });
  }

  async play(steps, cx) {
    for (const [at, duration, easing] of steps) {
      this.at = at;
      this.move = { duration, easing };
      cx.notify();
      await cx.sleep(duration);
    }
  }

  async leave(cx) {
    if (this.left) return;
    this.left = true;
    setShared("inbox.alert", Date.now());
    await this.play(OUT, cx);
    setShared("inbox.alert", 0);
    playSound("mods/inbox-alert/return.mp3");
    closeOverlay(this.p.overlay);
  }

  render() {
    const t = theme(), p = this.p;
    if (!p.card) return div();
    const b = box(this.at, p), open = this.at === "open", move = this.move;
    const moving = (el) => el.transition("left", move).transition("top", move).transition("width", move).transition("height", move);
    const rows = (p.items ?? []).map((it, i) => h_flex().h(ROW).gap(12).items_center()
      .child(svg("mods/inbox/bell.svg").size(18).flex_none().text_color(i === 0 ? t.accent : t.muted))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().font_semibold().text_size(13).text_color(t.foreground).child(it.title ?? ""))
        .when(Boolean(it.body), (el) => el.child(div().truncate().text_size(12).text_color(t.muted).child(String(it.body).split("\n", 1)[0])))));
    // A press here must not drag the window, and a click anywhere on it goes to the Inbox, as the bell
    // under it would.
    return div().id("inbox-alert").relative().size_full()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(moving(div().id("inbox-alert-bubble").absolute().left(b.left).top(b.top).w(b.width).h(b.height))
        .rounded(open ? 10 : DOT / 2).overflow_hidden().bg(t.popover ?? t.raised).shadow_lg().cursor_pointer()
        .on_hover((on) => { this.over = on; })
        .on_click((_e, cx) => {
          run(OPEN.name, OPEN.args);
          this.leaving = true;
          cx.spawn((cx) => this.leave(cx));
        })
        // The notification stays where it will rest while the bubble around it moves and grows.
        .child(moving(v_flex().id("inbox-alert-rows").absolute().left(p.card.x - b.left).top(p.card.y - b.top).w(p.card.w).h(p.card.h))
          .px(16).py(8).opacity(open ? 1 : 0).transition("opacity", { duration: open ? 140 : 90, delay: open ? 60 : 0 })
          .children(rows))
        // The badge's colour over it all until it opens.
        .child(div().id("inbox-alert-tint").absolute().left(0).top(0).size_full().rounded(open ? 10 : DOT / 2).bg(t.accent)
          .opacity(open ? 0 : 1).transition("opacity", move)));
  }
}
