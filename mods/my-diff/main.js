// A file's uncommitted changes. The Changes panel opens it in a window (double-click a file) under a
// bar with the file's name, Keep, which moves it to a tab, and ✕. In a tab the pane's header names it.
// The diff rows come from herdr's own changes mod.
// Props: { root, path, on, status, fresh, binary, hasHead, overlay? }.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { exec, readTextFile, theme, settings, props, run, closeOverlay } from "herdr";

// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie).
const READ = ["--literal-pathspecs", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const MAX_LINES = 20000;
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

// Keep room for spacing marks and give wide glyphs at least two columns.
function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

// Laid out for 11px text: 20px rows, 7px characters.
const rowHeight = (size) => Math.ceil(size * 1.8), charWidth = (size) => size * 0.64;

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// Numbers each diff line once, so a frame only draws the rows on screen.
function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

// The diff's lines: a file Git does not track yet is every line added.
async function diffLines({ root, path, on, status, fresh, binary, hasHead }) {
  if (fresh || (!hasHead && status === "A")) {
    const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
    if (text === null) return ["Cannot preview this file (binary, too large, or unreadable)"];
    if (text.includes("\0")) return ["Binary file · no text diff"];
    return [`@@ -0,0 +1,${countLines(text)} @@`, ...text.replace(/\n$/, "").split("\n").map((l) => "+" + l)];
  }
  const r = await exec("git", [...READ, "diff", ...(hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path], { cwd: root, on });
  if (r.code !== 0) throw new Error(r.stderr);
  const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
  return first < 0 ? [binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
}

export default class Diff extends View {
  init(_props, cx) {
    this.rows = []; this.longest = 0; this.gutterChars = 4; this.note = "Loading…";
    const p = props() ?? {};
    cx.spawn(async (cx) => {
      try {
        const lines = await diffLines(p);
        this.setLines(lines.slice(0, MAX_LINES).map((line) => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line));
        this.note = lines.length > MAX_LINES ? `Showing the first ${MAX_LINES.toLocaleString()} lines` : null;
      } catch (e) { this.note = `Cannot show this diff: ${e.message ?? e}`; }
      cx.notify();
    });
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    this.longest = Math.max(0, ...this.rows.map((row) => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map((row) => row.number ?? 0))).length);
  }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 2; }

  diffRow({ kind, number, text }, t, size) {
    const height = rowHeight(size);
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(height).flex_none().gap(10).when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(this.gutter(size)).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  // A bar button: a press on it must not start dragging the window.
  button(t, id, label, onClick) {
    return div().id(id).px(8).py(2).rounded(5).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(onClick)
      .child(label);
  }

  render() {
    const t = theme(), size = settings().font_size ?? 13;
    const { overlay, ...file } = props() ?? {};
    const name = (file.path ?? "").split("/").pop();
    return v_flex().size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(12)
      .when(Boolean(overlay), (e) => e.child(h_flex().h(32).flex_none().px(12).gap(8).items_center().bg(t.surface).border_b(1).border_color(t.border)
        .child(svg("mods/my-changes/icons/file.svg").size(14).flex_none().text_color(t.muted))
        .child(div().min_w(0).truncate().font_semibold().child(name))
        .child(div().flex_none().text_color(t.dim).child("git diff"))
        .child(div().flex_1())
        .child(this.button(t, "keep", "↗ keep", () => { run("tab.new", { mod: "my-diff", name, props: file }); closeOverlay(overlay); }))
        .child(this.button(t, "close", "✕", () => closeOverlay(overlay)))))
      // Only the bar drags the window: presses on the diff stay here.
      .child(div().id("diff-body").flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(div().id("diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(Math.max(300, this.longest * charWidth(size) + this.gutter(size) + 20)).h_full()
            .child(v_virtual_list("diff", this.rows.length, rowHeight(size), (i) => String(i),
              (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size))).size_full())))
        .child(Scrollbar.vertical("diff").viewport_from_layout().absolute().inset_0())
        .when(Boolean(this.note), (e) => e.child(div().absolute().bottom(6).left(12).text_size(11).text_color(t.dim).child(this.note))));
  }
}
