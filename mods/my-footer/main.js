// The sidebar's footer: Settings on the left, Add machine on the right, icons only, both in
// Settings' tone. A dot on Settings means an update is ready. On the rail they stack, so the
// footer grows to hold both and shrinks back when the sidebar widens.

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

export default class Footer extends View {
  render() {
    const t = theme();
    const collapsed = narrow();
    const height = collapsed ? HEIGHT.rail : HEIGHT.row;
    if (find(layout(), "sidebar-footer")?.size?.px !== height) run("layout.resize", { id: "sidebar-footer", px: height });
    const { app, mode } = updates();
    const update = Boolean(app.ready || (app.available && !(mode === "auto" && app.downloading)));
    const button = (id, icon, tip, action) => div().id(id).relative().size(28).flex_none().flex().items_center().justify_center().rounded(8)
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip(tip)
      .on_click(action).child(svg(`mods/workspace-chrome/${icon}.svg`).size(14));
    return h_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).pt(4).pb(8).items_center().justify_between()
      .when(collapsed, (el) => el.flex_col().px(0).justify_start())
      .child(button("settings", "settings", "Settings", () => run("app.settings"))
        .when(update, (el) => el.child(div().absolute().top(5).right(5).size(6).rounded_full().bg(t.accent))))
      .child(button("machine", "plus", "Add machine", () => run("mod.open", { name: "machine-add" })));
  }
}
