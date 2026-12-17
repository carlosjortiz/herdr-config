// The button that rewrites a prompt with Claude (scripts/improve-prompt.mjs), for the dialogs that ask
// for one: New task and New automation, as lib.improve. It looks and moves as the Changes panel's
// commit-message button does: sparkles that twinkle while Claude writes, with pulsing lines over the
// field that then fade out row by row over the new text. Undo brings back what the person wrote.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, appHome } from "herdr";

// Kept in step with REVEAL and the "generate" button in my-changes.
const REVEAL = { step: 140, fade: 320 };
const ROWS = [["w_3_5", 1100], ["w_5_6", 1400], ["w_3_4", 1700], ["w_2_5", 2000]];
const ICONS = "mods/my-changes/icons";

// One per dialog. `put(text)` writes the field; `rows`: how many lines cover it.
export class Improver {
  constructor(put) {
    this.put = put;
    this.busy = false;
    this.revealing = false;
    this.before = null; // what the person wrote, once it was rewritten
    this.problem = "";
  }

  // `ask`: { text, kind, folder, when? }. The answer is dropped when the dialog closed meanwhile.
  start(cx, ask) {
    if (this.busy || !ask.text.trim()) return;
    this.busy = true;
    this.problem = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [`${appHome()}/scripts/improve-prompt.mjs`, JSON.stringify(ask)], { timeout: 150000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Claude did not answer").trim());
        const { text } = JSON.parse(r.stdout);
        // Improved twice, Undo still goes back to the person's own words.
        this.before ??= ask.text;
        this.put(text);
        this.revealing = true;
      } catch (e) {
        this.problem = `It could not be improved: ${e?.message ?? e}`;
      }
      this.busy = false;
      cx.notify();
      if (!this.revealing) return;
      await cx.sleep(ROWS.length * REVEAL.step + REVEAL.fade);
      this.revealing = false;
      cx.notify();
    });
  }

  undo(cx) {
    if (this.before === null || this.busy) return;
    const text = this.before;
    this.before = null;
    this.put(text);
    cx.notify();
  }

  // The sparkles, and Undo once there is something to bring back.
  button(t, can, press) {
    const on = can && !this.busy;
    return h_flex().flex_none().gap(8).items_center()
      .when(this.before !== null && !this.busy, (el) => el.child(div().id("improve-undo").text_size(11.5).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .tooltip("Back to what you wrote").on_click((_e, cx) => this.undo(cx)).child("Undo")))
      .child(h_flex().id("improve").h(24).px(7).gap(6).items_center().rounded(6).text_size(11.5).tooltip("Improve the prompt with Claude (Alt+I)")
        .text_color(this.busy ? t.ansi5 : can ? t.muted : t.dim)
        .when(on, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .on_click((_e, cx) => { if (on) press(cx); })
        .when(!this.busy, (el) => el.child(svg(`${ICONS}/sparkles.svg`).size(13).flex_none()))
        .when(this.busy, (el) => el.child(div().size(13).flex_none().relative().children([["star", 1300], ["plus", 800], ["dot", 1800]].map(([part, period]) =>
          div().absolute().inset_0().loop("opacity", { from: 0.12, to: 1, period }).child(svg(`${ICONS}/sparkles-${part}.svg`).size(13))))))
        .child(this.busy ? "Improving…" : "Improve"));
  }

  // What covers the field meanwhile; null when nothing does. The field's box is `relative`.
  cover(t, rows = ROWS.length) {
    if (!this.busy && !this.revealing) return null;
    return v_flex().id("improving").absolute().top(1).left(1).right(1).bottom(1).rounded(7).overflow_hidden().cursor_default().children(ROWS.slice(0, rows).map(([width, period], i) =>
      h_flex().id(`improving-row-${i}`).flex_1().px(14).items_center().bg(t.background)
        .opacity(this.revealing ? 0 : 1).transition("opacity", { duration: REVEAL.fade, delay: i * REVEAL.step, easing: "ease-out" })
        .child(div()[width]().h(8).flex_none().rounded(4).bg(t.border).loop("opacity", { from: 0.35, to: 1, period }))));
  }
}
