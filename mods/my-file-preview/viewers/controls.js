// Header controls the viewers share.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme } from "herdr";
import { codeState, wraps, toggleWrap } from "./text.js";

/** Options side by side, one of them on: [[id, label, on, action]]. */
export function segmented(options) {
  const t = theme();
  return h_flex().flex_none().gap(2).p(1).rounded(5).border_1().border_color(t.border).text_size(11.5).children(options.map(([id, label, on, action]) =>
    div().id(`my-file-preview-${id}`).h(22).px(8).flex().items_center().rounded(4).cursor_pointer()
      .text_color(on ? t.foreground : t.muted).when(on, (e) => e.bg(t.selected)).hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { action(); cx.notify(); }).child(label)));
}

/** "Code | <view>": state.raw shows the file's source, made once into state.editor. */
export const rawToggle = (state, view, language) => segmented([
  ["raw", "Code", state.raw, () => { state.raw = true; if (!state.editor) state.editor = codeState(state.text, language, state.source); }],
  ["view", view, !state.raw, () => { state.raw = false; }],
]);

/** Wrap lines, for a view showing state.editor. */
export const wrapButton = (state) => iconButton("wrap", "wrap", wraps(state.editor) ? "Don't wrap long lines" : "Wrap long lines",
  wraps(state.editor), () => toggleWrap(state));

/** A 24px icon button from this mod's folder; `on` draws it pressed. */
export function iconButton(id, icon, tip, on, run) {
  const t = theme();
  return div().id(`my-file-preview-${id}`).size(24).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
    .text_color(on ? t.foreground : t.muted).when(on, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tip).on_click((_e, cx) => { run(); cx.notify(); }).child(svg(`mods/my-file-preview/${icon}.svg`).size(14));
}
