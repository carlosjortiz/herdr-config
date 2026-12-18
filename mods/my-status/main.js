// The status bar: Herdr's workspace-status, which Herdr ships and rewrites, cut in two so the
// installed agents (my-updates) stand between its halves. The layout's status row holds this mod
// twice: the machine, branch and agents on the left, in a block as wide as what it says, and with
// props { part: "hint" } the palette hint at the right end, in a block that takes the width of its text.
// Left of the hint, the tasks being started from New task (shared "launches", lib/launches.js): one shows
// its title, several how many run, with dots that spin while any runs; a click opens their cards above.

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, props, layout, shared } from "herdr";

const HINT = "status-hint", INFO = "status-info";
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
// The bar's text: about 6.5 px a character; a task's title is cut at this many.
const CHAR = 6.5, TITLE = 36;
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

export default class WorkspaceStatus extends View {
  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const key = formatShortcut(b?.keys, window()?.platform === "macos");
    return key ? `${key}  commands` : "commands";
  }

  // The tasks being started: what the bar says of them, and its width in px. Null when there are none.
  tasks(t) {
    const runs = shared("launches") ?? [];
    if (!runs.length) return null;
    const running = runs.some((r) => r.phase === "running");
    const waiting = runs.filter((r) => ["ask", "exists", "error"].includes(r.phase));
    const failed = waiting.some((r) => r.phase === "error");
    const cut = (s) => ([...s].length > TITLE ? [...s].slice(0, TITLE - 1).join("") + "…" : s);
    const text = runs.length === 1 ? cut(runs[0].title ?? "New task")
      : `${runs.length} tasks${running ? " running" : ""}${waiting.length ? ` · ${waiting.length} need${waiting.length === 1 ? "s" : ""} you` : ""}`;
    const mark = running ? div().w(10).flex_none().text_color(t.accent).frames(SPINNER, 90)
      : waiting.length ? svg("mods/session-loader/error.svg").size(12).flex_none().text_color(failed ? t.blocked : t.working)
      : svg("mods/my-toast/check.svg").size(12).flex_none().text_color(t.done);
    const el = h_flex().id("launches").flex_none().h(20).px(6).mr(10).gap(6).items_center().rounded(5).whitespace_nowrap()
      .text_color(!running && waiting.length ? (failed ? t.blocked : t.working) : t.muted)
      .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", () => { this.press = Date.now(); })
      .on_click(() => lib.launches?.toggleList(this.press ?? Date.now()))
      .child(mark).child(text);
    return { el, width: Math.ceil([...text].length * CHAR) + 12 + 6 + 12 + 10 };
  }

  render() {
    const t = theme();
    const bar = () => h_flex().size_full().items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted);
    if (props()?.part === "hint") {
      // No text is measured here: about 6.5 px a character at this size, the right padding and a gap.
      const hint = this.hint(t), tasks = this.tasks(t), width = Math.ceil([...hint].length * CHAR) + 14 + 8 + (tasks?.width ?? 0);
      if (find(layout(), HINT)?.size?.px !== width) run("layout.resize", { id: HINT, px: width });
      return bar().pr(14).justify_end().overflow_hidden()
        .when(Boolean(tasks), (el) => el.child(tasks.el))
        .child(div().id("palette").flex_none().whitespace_nowrap().text_color(t.dim).on_click(() => run("app.palette")).child(hint));
    }
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    // The block takes the width of what it says, so the agents' block starts right after it.
    return bar().overflow_hidden().child(h_flex().id("status-info-text").flex_none().h_full().pl(14).pr(8).gap(16).items_center().whitespace_nowrap()
      .on_size_change((size) => {
        const width = Math.ceil(size.width);
        if (find(layout(), INFO)?.size?.px !== width) run("layout.resize", { id: INFO, px: width });
      })
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`)))));
  }
}
