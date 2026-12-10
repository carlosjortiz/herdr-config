// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "pane" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, terminals, props, run, theme, home, layout, spaces, shared } from "herdr";

// Claude Code reports working while only its in-process sub-agents run. Its Stop hook labels the
// terminal main=free (scripts/claude-main.mjs): that reads done, then idle once my-agents has
// listed it in shared "main.seen". Kept in step with mainFree in my-agents.
const mainFree = () => {
  const seen = new Set(shared("main.seen") ?? []);
  return new Map(terminals().filter((x) => x.labels?.main === "free").map((x) => [x.address, seen.has(x.address) ? "idle" : "done"]));
};

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

// A mod pane is titled with its mod's name. These mods are titled with their tab's name instead (a
// diff's tab is its file), and say what they are where a terminal shows its folder.
const MOD_KINDS = { "my-diff": "git diff" };

// A my-file-preview pane is titled with its file, then its folder and size. The opener (my-files)
// records which pane shows which file; the preview, what it moved to after a link and its size.
function previewTitle(pane) {
  const open = shared("my-file-preview.open") ?? {}, moved = shared("my-file-preview.moved") ?? {};
  const id = Object.keys(open).find((k) => open[k] === pane);
  if (!id) return null;
  const file = (moved[id] ?? id.slice(id.indexOf(":") + 1)).replace(/[\\/]+/g, "\\"), cut = file.lastIndexOf("\\");
  const info = (shared("my-file-preview.info") ?? {})[id] ?? {};
  return { name: `${info.dirty ? "● " : ""}${file.slice(cut + 1)}`, detail: [file.slice(0, cut), size(info.bytes)].filter(Boolean).join("  ") };
}

function size(bytes) {
  if (typeof bytes !== "number") return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb < 1024 ? `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB` : `${(kb / 1024).toFixed(1)} MB`;
}

export default class Pane extends View {
  init() { this.hovered = false; }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${icon}.svg`).size(14));
  }

  render(cx) {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const kind = MOD_KINDS[p.mod] ?? null;
    const tabName = kind || p.mod === "my-file-preview" ? spaces().flatMap((s) => s.tabs).find((c) => c.id === p.tab)?.name : null;
    const preview = p.mod === "my-file-preview" ? previewTitle(p.pane) : null;
    const name = preview?.name || p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || tabName || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = (p.status === "working" && mainFree().get(p.terminal)) || p.status;
    const pane = p.pane;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().truncate().text_color(t.dim).child(preview?.detail ?? kind ?? folder(p.cwd)))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        // The anchor pane keeps its space open (see space-anchor): it has no close button.
        .when(p.mod !== "space-anchor", el => el.child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane }))));
  }
}
