// Workspace dialog: props { ws? } edits that workspace, none makes a new one.
// Workspaces live in shared "workspaces" [{ id, name, icon, style, color, roots }]
// and are drawn and switched by the my-spaces sidebar. `icon` names an svg in
// ./icons; `style` "filled" draws it white on a `color` tile, "plain" draws it in
// `color` alone; the mark next to the name opens and closes the picker. Roots are
// folders, separated by ";": a space in one of them joins this workspace. The
// folder being typed (after the last ";") is completed from its parent's folders:
// Up/Down choose, Tab completes, Backspace right after a separator goes up a
// folder; Enter or Tab completes. Enter in the name field or Ctrl+Enter anywhere
// saves, Esc closes.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { props, closeOverlay, theme, shared, setShared, exec, home, appHome } from "herdr";

const list = () => (Array.isArray(shared("workspaces")) ? shared("workspaces") : []);

// The files in ./icons (a mod can't list a folder), in picker order.
const ICONS = [
  "house", "briefcase", "building", "user", "users", "brain", "code", "terminal", "git-branch",
  "server", "database", "cloud", "globe", "rocket", "bot", "package", "wrench", "settings",
  "flask", "book", "graduation", "shield", "target", "star", "heart", "zap", "flame",
  "leaf", "sun", "moon", "coffee", "music", "cart", "dollar", "folder", "layers",
];
// The sidebar's avatar colors (MARK in my-spaces); "neutral" follows the theme.
const COLORS = { ansi4: "#5b8def", ansi6: "#22a99a", ansi2: "#3fae6a", ansi3: "#e3814f", ansi1: "#d9649a", ansi5: "#8b7cf6", neutral: null };

// A workspace's mark, the same as the sidebar draws it (workspaceBadge() in my-spaces).
export function badge(w, size, t) {
  const tint = COLORS[w.color] ?? null;
  if (!/^[a-z0-9-]+$/.test(w.icon ?? "")) return div().text_size(size * 0.6).child(w.icon || [...(w.name || "?")][0].toUpperCase());
  const icon = svg(`mods/workspace/icons/${w.icon}.svg`);
  if (w.style === "plain") return icon.size(size * 0.7).text_color(tint ?? t.foreground);
  return h_flex().size(size).flex_none().rounded(Math.round(size * 0.28)).items_center().justify_center().bg(tint ?? t.raised)
    .child(icon.size(size * 0.6).text_color(tint ? "#ffffff" : t.foreground));
}

// Folder completion, as in the subspace dialog (whose lister it shares).
const SEP = /[\\/]/;
const LISTER = `${appHome().replace(/\//g, "\\")}\\mods\\subspace\\dirs.cmd`;
const norm = (path) => (path ?? "").replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
const expand = (text) => text.replace(/^~(?=[\\/]|$)/, home().replace(/\//g, "\\"));
// "D:\a\b" -> ["D:\a\", "b"]: the folder being listed and the filter after it.
function split(text) {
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

export default class Workspace extends View {
  init(_props, cx) {
    const w = list().find((x) => x.id === props()?.ws);
    this.editing = w ?? null;
    this.icon = ICONS.includes(w?.icon) ? w.icon : "house";
    this.style = w?.style === "plain" ? "plain" : "filled";
    this.color = w?.color in COLORS ? w.color : "ansi4";
    this.picking = false;
    this.error = "";
    this.focused = "name";
    this.listings = {}; // norm(dir) -> { entries: [{ name, git }] } | { error } | "loading"
    this.at = 0;
    const field = (key, value, placeholder) => {
      const state = InputState.new({ value, placeholder });
      state.on("change", (_e, cx) => {
        this.error = "";
        if (key === "roots") { this.at = 0; this.list(split(this.part().path)[0], cx); }
        cx.notify();
      });
      // In the folders field Enter completes (see key()); Ctrl+Enter saves anywhere.
      if (key !== "roots") state.on("submit", (_e, cx) => this.save(cx));
      state.on("focus", (_e, cx) => {
        this.focused = key;
        if (key === "roots") this.list(split(this.part().path)[0], cx);
        cx.notify();
      });
      return state;
    };
    this.name = field("name", w?.name ?? "", "Personal");
    this.roots = field("roots", (w?.roots ?? []).join("; "), "D:\\personal; D:\\other");
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.name.focus();
    cx.timer.after(100, () => this.name.focus());
  }

  // The roots text split around the folder being typed: everything up to the
  // last ";" (kept as is) and the path after it.
  part() {
    const text = this.roots.value();
    const cut = text.lastIndexOf(";") + 1;
    const rest = text.slice(cut);
    const lead = rest.match(/^\s*/)[0];
    return { head: text.slice(0, cut) + lead, path: rest.slice(lead.length) };
  }

  setPath(path, cx) {
    const text = `${this.part().head}${path}`;
    this.roots.set_value(text);
    this.roots.set_selected_range({ start: text.length, end: text.length });
    this.at = 0;
    this.list(split(path)[0], cx);
  }

  list(dir, cx) {
    if (!dir || this.listings[norm(dir)]) return;
    const key = norm(dir);
    this.listings[key] = "loading";
    // A drive root keeps its separator ("D:" alone means that drive's current folder).
    const arg = /^[a-z]:\\$/i.test(dir) ? dir : dir.replace(/\\+$/, "");
    cx.spawn(async (cx) => {
      try {
        const r = await exec("cmd", ["/d", "/c", LISTER, arg]);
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

  // The typed folder's parent's folders matching what follows its last separator.
  suggestions() {
    const [dir, filter] = split(this.part().path);
    const listing = dir && this.listings[norm(dir)];
    if (!listing?.entries) return [];
    const f = filter.toLowerCase();
    const hits = listing.entries.filter((e) => e.name.toLowerCase().includes(f));
    return [...hits.filter((e) => e.name.toLowerCase().startsWith(f)), ...hits.filter((e) => !e.name.toLowerCase().startsWith(f))];
  }

  key(e, cx) {
    if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); return; }
    if (e.key === "enter" && e.modifiers?.control) { cx.stop_propagation(); this.save(cx); return; }
    if (this.focused !== "roots") return;
    const rows = this.suggestions();
    const path = this.part().path;
    if ((e.key === "down" || e.key === "up") && rows.length) this.at = (this.at + (e.key === "down" ? 1 : rows.length - 1)) % rows.length;
    else if ((e.key === "tab" || e.key === "enter") && rows[this.at]) this.setPath(`${split(path)[0]}${rows[this.at].name}\\`, cx);
    else if (e.key === "backspace" && SEP.test(path.slice(-1)) && up(split(path)[0])) this.setPath(up(split(path)[0]), cx);
    // With nothing to complete, Enter and Tab still stay here: no save, no focus jump.
    else if (e.key !== "enter" && e.key !== "tab") return;
    cx.stop_propagation();
    cx.notify();
  }

  save(cx) {
    const name = this.name.value().trim();
    if (!name) { this.error = "Give it a name."; return cx.notify(); }
    const roots = this.roots.value().split(";").map((r) => r.trim().replace(/[\\/]+$/, "") || r.trim()).filter(Boolean);
    const look = { name, icon: this.icon, style: this.style, color: this.color, roots };
    const all = list();
    if (this.editing) {
      setShared("workspaces", all.map((w) => (w.id === this.editing.id ? { ...w, ...look } : w)));
    } else {
      const id = `ws${Date.now().toString(36)}`;
      setShared("workspaces", [...all, { id, ...look }]);
      setShared("workspace.active", id);
    }
    closeOverlay(props().overlay);
  }

  render() {
    const t = theme();
    const label = (text) => div().pt(14).pb(6).text_size(11.5).text_color(t.dim).child(text);
    const input = (state, key) => Input.new(state).h(32).px(10).items_center().rounded(6).border(1)
      .border_color(this.focused === key ? t.accent : t.input).bg(t.background).text_color(t.foreground);
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);
    const look = (icon) => ({ icon, style: this.style, color: this.color, name: "" });
    const pick = (id, on, action) => h_flex().id(id).flex_none().items_center().justify_center().rounded(7).cursor_pointer()
      .border_1().border_color(on ? t.accent : "#00000000")
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { action(); cx.notify(); });
    const segment = (value, text) => pick(`style-${value}`, this.style === value, () => { this.style = value; })
      .h(28).px(10).text_size(12).text_color(this.style === value ? t.foreground : t.muted).child(text);
    const swatch = (key) => pick(`color-${key}`, this.color === key, () => { this.color = key; }).size(26)
      .child(div().size(14).rounded(7).bg(COLORS[key] ?? t.raised).border_1().border_color(COLORS[key] ? "#00000000" : t.border));
    const picker = v_flex()
      .child(h_flex().pt(12).flex_wrap().gap(2)
        .children(ICONS.map((icon) => pick(`icon-${icon}`, this.icon === icon, () => { this.icon = icon; }).size(34)
          .child(badge(look(icon), 22, t)))))
      .child(h_flex().gap(16).items_end()
        .child(v_flex().flex_none().child(label("Style"))
          .child(h_flex().gap(2).child(segment("filled", "With background")).child(segment("plain", "Without"))))
        .child(v_flex().flex_1().min_w(0).child(label("Color"))
          .child(h_flex().flex_wrap().gap(2).children(Object.keys(COLORS).map(swatch)))));
    const [dir] = split(this.part().path);
    const rows = this.focused === "roots" ? this.suggestions() : [];
    const suggestion = (entry, i) => h_flex().id(`dir-${i}`).flex_none().h(28).px(10).gap(8).items_center().rounded(6).cursor_pointer()
      .when(i === this.at, (el) => el.bg(t.selected))
      .when(i !== this.at, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.setPath(`${dir}${entry.name}\\`, cx); this.roots.focus(); cx.notify(); })
      .child(svg(`mods/workspace-chrome/${entry.git ? "git-branch" : "folder"}.svg`).size(13).flex_none().text_color(entry.git ? t.accent : t.dim))
      .child(div().flex_1().min_w(0).truncate().child(entry.name));
    return v_flex().id("workspace").track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full().p(18).bg(t.popover).text_size(13).text_color(t.foreground)
      .child(div().font_semibold().child(this.editing ? `Edit ${this.editing.name}` : "New workspace"))
      .child(label("Name"))
      .child(h_flex().gap(10).items_center()
        .child(h_flex().id("icon-toggle").size(32).flex_none().items_center().justify_center().rounded(7).cursor_pointer()
          .when(this.picking, (el) => el.bg(t.selected))
          .when(!this.picking, (el) => el.hover((s) => s.bg(t.hover)))
          .tooltip(this.picking ? "Hide icons" : "Change icon")
          .on_click((_e, cx) => { this.picking = !this.picking; cx.notify(); })
          .child(badge(look(this.icon), 26, t)))
        .child(div().flex_1().min_w(0).child(input(this.name, "name"))))
      .when(this.picking, (el) => el.child(picker))
      .child(label("Folders whose spaces join it (separated by ;)"))
      .child(input(this.roots, "roots"))
      .child(div().relative().flex_1().min_h(180).mt(4)
        .child(v_flex().id("dir-list").size_full().overflow_y_scroll().children(rows.map(suggestion)))
        .child(Scrollbar.vertical("dir-list").absolute().inset_0()))
      .when(Boolean(this.error), (el) => el.child(div().pb(8).text_size(12).text_color(t.blocked).child(this.error)))
      .child(h_flex().pt(8).gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim)
          .child(this.focused === "roots" ? "\u2191\u2193 choose \u00b7 tab/\u21b5 open folder \u00b7 ; next \u00b7 ctrl+\u21b5 save" : ""))
        .child(button("workspace-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
        .child(button("workspace-save", this.editing ? "Save" : "Create", true, (_e, cx) => this.save(cx))));
  }
}
