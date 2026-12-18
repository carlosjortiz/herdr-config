// The sidebar's top bar: Herdr's brand bar (workspace-chrome's, which Herdr ships and rewrites) with three
// buttons left of the search that swap the work area: the layout's work-stack shows its "board" child
// (the global task board, space-anchor with props { global: true }), its "automations" child
// (mods/automations) or its "inbox" child (GitHub notifications, mods/inbox), and again shows "work".
// The automations' badge counts the runs that wait for the person; what starts them runs here too. The bell's badge counts every unread
// notification, whichever view the Inbox shows now. The inbox's poller runs here, since this bar always shows, and so do the tasks being started from New task (lib/launches.js). For the same reason this mod holds the code
// several mods use (lib/index.js).
import { View, div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, run, window, shared, setShared, layout } from "herdr";
import "./lib/index.js";
import { startInbox } from "./lib/poll.js";
import { startAutomations } from "./lib/automations.js";
import { startLaunches } from "./lib/launches.js";
import { isOut, next as nextBubble } from "./lib/bubble.js";
import { visible } from "./lib/inbox.js";

const WORK_STACK = "work-stack";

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

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

function unread() {
  return visible(shared("inbox.state")?.items ?? [], shared("inbox.read")).length;
}

export default class Brand extends View {
  init(_props, cx) {
    startInbox(cx);
    startAutomations(cx);
    startLaunches(cx);
    // Bubbles come out of the bell and the bolt one at a time.
    cx.timer.every(400, nextBubble);
  }

  button(id, label, action, tip, on = false) {
    const t = theme();
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(on ? t.accent : t.muted).when(on, (el) => el.bg(t.accent + "26"))
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(label);
  }

  badge(t, count) {
    return h_flex().absolute().top(-3).right(-5).h(15).min_w(15).px(3).items_center().justify_center()
      .rounded(8).bg(t.accent).text_color(t.accent_foreground).text_size(10).font_semibold().child(count > 99 ? "99+" : String(count));
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    const shown = find(layout(), WORK_STACK)?.active;
    const board = shown === "board", inbox = shown === "inbox", automations = shown === "automations";
    const waiting = shared("automations.waiting") ?? 0;
    const count = unread();
    // While a notification is out of a button (mods/inbox-alert), the button has no number: it is the
    // badge that fell.
    const out = isOut("inbox.alert"), outOfBolt = isOut("automations.alert");
    return h_flex().size_full().bg(t.chrome).pl(collapsed ? 6 : 14).pr(10).gap(4).items_center().text_size(13.5)
      .when(window()?.platform === "macos" && !window()?.fullscreen && !collapsed, (el) => el.pl(76))
      .when(!collapsed, (el) => el.child(h_flex().flex_1().gap(8).items_center().child(image("frame/welcome/herdr.png").size(20).rounded(5)).child(div().font_semibold().text_color(t.foreground).child("Herdr"))))
      .when(!collapsed, (el) => el.child(this.button("board", svg("mods/my-brand/board.svg").size(15),
        () => run("layout.select", { stack: WORK_STACK, child: board ? "work" : "board" }), board ? "Back to work (Esc)" : "All tasks", board)))
      .when(!collapsed, (el) => el.child(this.button("automations", svg("mods/automations/icons/zap.svg").size(15).when(outOfBolt, (s) => s.text_color(t.accent)),
        () => run("layout.select", { stack: WORK_STACK, child: automations ? "work" : "automations" }), automations ? "Back to work (Esc)" : "Automations", automations)
        .relative()
        .when(waiting > 0 && !outOfBolt, (b) => b.child(this.badge(t, waiting)))))
      .when(!collapsed, (el) => el.child(this.button("inbox", svg("mods/inbox/bell.svg").size(15).when(out, (s) => s.text_color(t.accent)),
        () => run("layout.select", { stack: WORK_STACK, child: inbox ? "work" : "inbox" }), inbox ? "Back to work (Esc)" : "Inbox", inbox)
        .relative()
        .when(count > 0 && !out, (b) => b.child(this.badge(t, count)))))
      .when(!collapsed, (el) => el.child(this.button("search", svg("mods/workspace-chrome/search.svg").size(15), () => run("mod.open", { name: "picker" }), "Search")))
      // On the macOS rail the traffic lights fill the row; the agents list's » unfolds it.
      .when(!(collapsed && window()?.platform === "macos"), (el) => el.child(this.button("sidebar-toggle", svg("mods/workspace-chrome/sidebar.svg").size(15), toggleSidebar, "Sidebar")));
  }
}
