// The sidebar's footer: Settings on the left, Add machine on the right, icons only, both in
// Settings' tone; on hover each slides its label out. A dot on Settings means an update is
// ready. On the rail they stack, so the footer grows to hold both and shrinks back when the
// sidebar widens.

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, run, updates, layout } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

const HEIGHT = { row: 41, rail: 69 };
// Each button's width with its label out; the label slides in from the icon's side.
const OPEN = { settings: 90, machine: 118 };

export default class Footer extends View {
  init() {
    this.hovered = null;
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    const height = collapsed ? HEIGHT.rail : HEIGHT.row;
    if (find(layout(), "sidebar-footer")?.size?.px !== height) run("layout.resize", { id: "sidebar-footer", px: height });
    const { app, mode } = updates();
    const update = Boolean(app.ready || (app.available && !(mode === "auto" && app.downloading)));
    // Settings opens to the right and Add machine to the left: the icon stays put, the label
    // comes out of it. On the rail there's no room, so a tooltip names them instead.
    const button = (id, icon, label, action, extra = (el) => el) => {
      const open = !collapsed && this.hovered === id;
      return h_flex().id(id).h(28).w(open ? OPEN[id] : 28).flex_none().items_center().rounded(8).overflow_hidden()
        .transition("width", { duration: 180, easing: "ease-out" })
        .when(id === "machine", (el) => el.flex_row_reverse())
        .when(open, (el) => el.bg(t.hover))
        .text_color(open ? t.foreground : t.muted).cursor_pointer()
        .when(collapsed, (el) => el.tooltip(label).hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .on_hover((on, cx) => {
          if (on) this.hovered = id;
          else if (this.hovered === id) this.hovered = null;
          cx.notify();
        })
        .on_click(action)
        .child(extra(div().relative().size(28).flex_none().flex().items_center().justify_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(14))))
        .child(div().flex_none().whitespace_nowrap().text_size(13).opacity(open ? 1 : 0)
          .transition("opacity", { duration: 180, easing: "ease-out" }).child(label));
    };
    return h_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).pt(4).pb(8).items_center().justify_between()
      .when(collapsed, (el) => el.flex_col().px(0).justify_start())
      .child(button("settings", "settings", "Settings", () => run("app.settings"),
        (el) => el.when(update, (el) => el.child(div().absolute().top(5).right(5).size(6).rounded_full().bg(t.accent)))))
      .child(button("machine", "plus", "Add machine", () => run("mod.open", { name: "machine-add" })));
  }
}
