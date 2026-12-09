// Generated from mods/subspace/folders.js by scripts/sync-folders.py: edit that file.
// A folder browser: a path input with completion, the folders walked through
// (each a way back) and the typed folder's folders, filtered by what follows
// its last separator. Tab or Enter completes, Up/Down choose, Backspace right
// after a separator goes up a folder. this.target() is the folder picked: the
// typed one when it exists, else the highlighted one.
// The subspace dialog and my-worktree use it: scripts/sync-folders.py copies
// this file and dirs.cmd into my-worktree, since a mod imports only its own files.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { exec, home, appHome } from "herdr";

const SEP = /[\\/]/;

// Windows folders compare without case, separator style or a trailing separator.
export const norm = (path) => (path ?? "").replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
export const expand = (text) => text.replace(/^~(?=[\\/]|$)/, home().replace(/\//g, "\\"));
export const asDir = (path) => `${expand(path).replace(/\//g, "\\").replace(/\\+$/, "")}\\`;
export const within = (folder, root) => norm(folder) === norm(root) || norm(folder).startsWith(`${norm(root)}\\`);

// "D:\a\b" -> ["D:\a\", "b"]: the folder being listed and the filter after it.
export function split(text) {
  const t = expand(text);
  let cut = -1;
  for (let i = 0; i < t.length; i++) if (SEP.test(t[i])) cut = i;
  return cut < 0 ? [null, t] : [t.slice(0, cut + 1).replace(/\//g, "\\"), t.slice(cut + 1)];
}

// "D:\a\b\" -> "D:\a\"; a drive root has no parent.
function up(dir) {
  const parts = dir.replace(/\\+$/, "").split("\\");
  return parts.length > 1 ? `${parts.slice(0, -1).join("\\")}\\` : null;
}

export class FolderBrowser {
  // mod: the mod whose dirs.cmd lists folders. allowed(folder): where it may go.
  // onChange(cx): after the typed path changes.
  constructor(cx, { mod, start, allowed = () => true, onChange = () => {} }) {
    this.cx = cx;
    this.lister = `${appHome().replace(/\//g, "\\")}\\mods\\${mod}\\dirs.cmd`;
    this.allowed = allowed;
    this.listings = {}; // norm(dir) -> { entries: [{ name, git }] } | { error } | "loading"
    this.at = 0;
    this.text = start ? asDir(start) : "";
    this.input = InputState.new({ value: this.text, placeholder: "D:\\folder\\" });
    this.input.on("change", (_e, cx) => { this.text = this.input.value(); this.at = 0; this.list(split(this.text)[0]); onChange(cx); cx.notify(); });
    this.focused = false;
    this.input.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
    this.list(split(this.text)[0]);
  }

  focus() {
    this.input.focus();
  }

  setText(text) {
    this.input.set_value(text);
    this.input.set_selected_range({ start: text.length, end: text.length });
    this.text = text;
    this.at = 0;
    this.list(split(text)[0]);
  }

  list(dir) {
    if (!dir || this.listings[norm(dir)]) return;
    const key = norm(dir);
    this.listings[key] = "loading";
    // A drive root keeps its separator ("D:" alone means that drive's current folder).
    const arg = /^[a-z]:\\$/i.test(dir) ? dir : dir.replace(/\\+$/, "");
    this.cx.spawn(async (cx) => {
      try {
        const r = await exec("cmd", ["/d", "/c", this.lister, arg]);
        this.listings[key] = r.code !== 0
          ? { error: "Can't open this folder." }
          : {
              entries: r.stdout.split(/\r?\n/).filter(Boolean)
                .map((line) => ({ name: line.slice(1), git: line[0] === "+" }))
                .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
            };
      } catch (error) {
        this.listings[key] = { error: String(error) };
      }
      cx.notify();
    });
  }

  listing() {
    const [dir] = split(this.text);
    return dir ? this.listings[norm(dir)] : undefined;
  }

  // The current folder's entries matching the filter: names that start with it first.
  shown() {
    const listing = this.listing();
    if (!listing?.entries) return [];
    const f = split(this.text)[1].toLowerCase();
    const hits = listing.entries.filter((e) => e.name.toLowerCase().includes(f));
    return [...hits.filter((e) => e.name.toLowerCase().startsWith(f)), ...hits.filter((e) => !e.name.toLowerCase().startsWith(f))];
  }

  target() {
    const [dir, filter] = split(this.text);
    if (!dir) return null;
    const listing = this.listings[norm(dir)];
    if (!filter) return listing?.entries ? dir : null;
    const exact = listing?.entries?.find((e) => e.name.toLowerCase() === filter.toLowerCase());
    const pick = exact ?? this.shown()[this.at];
    return pick ? `${dir}${pick.name}` : null;
  }

  // A key while the input has focus; true when the browser used it.
  key(e) {
    const rows = this.shown();
    if ((e.key === "down" || e.key === "up") && rows.length) this.at = (this.at + (e.key === "down" ? 1 : rows.length - 1)) % rows.length;
    else if (e.key === "tab" || e.key === "enter") {
      const pick = rows[this.at];
      if (pick) this.setText(`${split(this.text)[0]}${pick.name}\\`);
    } else if (e.key === "backspace" && SEP.test(this.text.slice(-1))) {
      const parent = up(split(this.text)[0]);
      if (!parent || !this.allowed(parent)) return false;
      this.setText(parent);
    } else return false;
    return true;
  }

  field(t) {
    return Input.new(this.input).h(32).px(10).items_center().rounded(6).border(1)
      .border_color(this.focused ? t.accent : t.input).bg(t.background).text_color(t.foreground);
  }

  // The folders walked through, each one a way back to it.
  crumbs(t) {
    const [dir] = split(this.text);
    const parts = (dir ?? "").replace(/\\+$/, "").split("\\").filter(Boolean);
    return h_flex().flex_wrap().gap(4).items_center().text_size(11.5).text_color(t.dim)
      .children(parts.flatMap((part, i) => {
        const path = `${parts.slice(0, i + 1).join("\\")}\\`;
        return [
          ...(i ? [div().child("\u203a")] : []),
          div().id(`crumb-${i}`).px(4).rounded(4)
            .text_color(i === parts.length - 1 ? t.foreground : t.dim)
            .when(this.allowed(path), (el) => el.cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => { this.setText(path); cx.notify(); }))
            .child(part),
        ];
      }));
  }

  // "Start at" chips: [label, folder].
  starts(t, chips) {
    return h_flex().gap(6).items_center().text_size(11.5)
      .child(div().text_color(t.dim).child("Start at"))
      .children(chips.map(([label, path], i) => h_flex().id(`start-${i}`).h(22).px(8).items_center().rounded(5)
        .border_1().border_color(t.border).text_color(t.muted).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(path)
        .on_click((_e, cx) => { this.setText(path); this.focus(); cx.notify(); })
        .child(label)));
  }

  // The folder list. mark(folder): an element after a row's name, or null.
  // height: a fixed height, for a dialog sized by its content; else it fills.
  rows(t, { mark = () => null, height } = {}) {
    const [dir] = split(this.text);
    const listing = this.listing();
    const rows = this.shown();
    const row = (entry, i) => {
      const on = i === this.at;
      const extra = mark(`${dir}${entry.name}`);
      return h_flex()
        .id(`dir-${i}`)
        .flex_none()
        .h(32)
        .px(10)
        .gap(8)
        .items_center()
        .rounded(7)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => { this.setText(`${dir}${entry.name}\\`); cx.notify(); })
        .child(svg(`mods/workspace-chrome/${entry.git ? "git-branch" : "folder"}.svg`).size(13).flex_none().text_color(entry.git ? t.accent : t.dim))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(entry.name))
        .when(Boolean(extra), (el) => el.child(extra));
    };
    const empty = !dir ? "Type a folder path, like D:\\ or ~\\."
      : listing === "loading" ? "\u2026"
      : listing?.error ? listing.error
      : "No matching folders.";
    return div()
      .relative()
      .when(height === undefined, (el) => el.flex_1().min_h(0))
      .when(height !== undefined, (el) => el.h(height).flex_none())
      .child(
        v_flex()
          .id("dir-list")
          .size_full()
          .overflow_y_scroll()
          .children(rows.map(row))
          .when(rows.length === 0, (el) => el.child(div().p(10).text_color(t.dim).child(empty))),
      )
      .child(Scrollbar.vertical("dir-list").absolute().inset_0());
  }
}
