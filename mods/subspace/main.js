// Folder dialog for a subspace or a new space. props { parent } adds a subspace;
// props { space: "permanent" | "temporary" } makes a new space there instead (the
// + in the my-spaces header, through my-menu). A permanent space opens only inside
// the active workspace's folders; a temporary one anywhere, and the "Start at" chips
// jump to home or a workspace folder. The input is a folder path with
// completion: the list shows the folders of the typed path's last folder,
// filtered by what follows the last separator. Tab or Enter completes, Backspace
// right after a separator goes up a folder, Ctrl+Enter adds the typed folder when it
// exists (else the highlighted one) as a subspace of `parent`: a folder that
// already has a space moves that space under `parent`, any other gets a new
// space. Subspaces are kept in shared "subspaces" ({ child: parent }), which
// the my-spaces sidebar draws. props { pick: key, start? } only picks a folder:
// Ctrl+Enter puts it in shared `key` and closes (my-worktree's Custom folder).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, panes, exec, home, appHome, shared, setShared } from "herdr";

const SEP = /[\\/]/;
const LISTER = `${appHome().replace(/\//g, "\\")}\\mods\\subspace\\dirs.cmd`;

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// Windows folders compare without case, separator style or a trailing separator.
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

const asDir = (path) => `${expand(path).replace(/\//g, "\\").replace(/\\+$/, "")}\\`;
const within = (folder, root) => norm(folder) === norm(root) || norm(folder).startsWith(`${norm(root)}\\`);

// The active workspace's folders, picked as my-spaces does: the stored one, else the first.
function workspaceRoots() {
  const list = Array.isArray(shared("workspaces")) ? shared("workspaces") : [];
  const w = list.find((x) => x.id === shared("workspace.active")) ?? list[0];
  return (w?.roots ?? []).map(asDir);
}

export default class Subspace extends View {
  init(_props, cx) {
    this.cx = cx;
    this.listings = {}; // norm(dir) -> { entries: [{ name, git }] } | { error } | "loading"
    this.at = 0;
    this.error = "";
    this.busy = false;
    this.kind = props()?.space ?? null; // null: add a subspace
    this.pick = props()?.pick ?? null; // a shared key: only pick a folder
    this.roots = this.kind || this.pick ? workspaceRoots() : [];
    const parent = this.parent();
    const start = props()?.start ?? (parent ? place(parent, panes()) : this.roots[0] ?? home());
    this.text = start ? `${start.replace(/\//g, "\\").replace(/\\+$/, "")}\\` : "";
    this.input = InputState.new({ value: this.text, placeholder: "D:\\folder\\" });
    this.input.on("change", (_e, cx) => this.changed(cx));
    this.inputFocused = true;
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.input.focus();
    cx.timer.after(100, () => this.input.focus());
    this.list(split(this.text)[0], cx);
  }

  parent() {
    return spaces().find((s) => s.id === props()?.parent);
  }

  // A permanent space stays inside the workspace's folders (none set: anywhere).
  allowed(folder) {
    return this.kind !== "permanent" || !this.roots.length || this.roots.some((r) => within(folder, r));
  }

  // The "Start at" chips: [label, folder].
  starts() {
    const named = this.roots.map((r) => [r.replace(/\\+$/, "").split("\\").pop() || r, r]);
    return this.kind === "temporary" || this.pick ? [["~", asDir(home())], ...named] : this.kind === "permanent" ? named : [];
  }

  changed(cx) {
    this.text = this.input.value();
    this.at = 0;
    this.error = "";
    this.list(split(this.text)[0], cx);
    cx.notify();
  }

  setText(text) {
    this.input.set_value(text);
    this.input.set_selected_range({ start: text.length, end: text.length });
    this.text = text;
    this.at = 0;
    this.error = "";
    this.list(split(text)[0], this.cx);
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

  // The current folder's entries matching the filter: names that start with it first.
  shown() {
    const [dir, filter] = split(this.text);
    const listing = dir && this.listings[norm(dir)];
    if (!listing?.entries) return [];
    const f = filter.toLowerCase();
    const hits = listing.entries.filter((e) => e.name.toLowerCase().includes(f));
    return [...hits.filter((e) => e.name.toLowerCase().startsWith(f)), ...hits.filter((e) => !e.name.toLowerCase().startsWith(f))];
  }

  // The space already in `folder`, if any.
  spaceAt(folder, ps) {
    const key = norm(folder);
    return spaces().find((s) => !s.machine && norm(place(s, ps)) === key);
  }

  // The folder Enter adds: the typed one when it exists, else the highlighted one.
  target() {
    const [dir, filter] = split(this.text);
    if (!dir) return null;
    const listing = this.listings[norm(dir)];
    if (!filter) return listing?.entries ? dir : null;
    const exact = listing?.entries?.find((e) => e.name.toLowerCase() === filter.toLowerCase());
    const pick = exact ?? this.shown()[this.at];
    return pick ? `${dir}${pick.name}` : null;
  }

  create(cx) {
    const folder = this.target();
    if (!folder) return this.fail("Pick an existing folder.", cx);
    if (!this.allowed(folder)) return this.fail(`A permanent space opens inside ${this.roots.join(" or ")}.`, cx);
    // space.new reports no id: my-tabs takes whichever space appears next as this kind.
    setShared("space.new.pending", { kind: this.kind, before: spaces().map((s) => s.id), at: Date.now() });
    run("space.new", { folder: folder.replace(/\\+$/, "") || folder });
    this.close();
  }

  choose(cx) {
    if (this.pick) {
      const folder = this.target();
      if (!folder) return this.fail("Pick an existing folder.", cx);
      setShared(this.pick, folder.replace(/\\+$/, "") || folder);
      return this.close();
    }
    if (this.kind) return this.create(cx);
    if (this.busy) return;
    const parent = this.parent();
    if (!parent) return this.fail("The space this was opened from is gone.", cx);
    const folder = this.target();
    if (!folder) return this.fail("Pick an existing folder.", cx);
    const ps = panes();
    const there = this.spaceAt(folder, ps);
    if (there) {
      if (there.id === parent.id) return this.fail("That is this space's own folder.", cx);
      // Moving an ancestor under its own descendant would make a loop.
      const subs = shared("subspaces") ?? {};
      for (let id = parent.id; id; id = subs[id]) if (id === there.id) return this.fail(`${there.name} already holds this space.`, cx);
      setShared("subspaces", { ...subs, [there.id]: parent.id });
      return this.close();
    }
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const before = new Set(spaces().map((s) => s.id));
      run("space.new", { folder: folder.replace(/\\+$/, "") || folder });
      // space.new reports no id: the new one is whichever wasn't there before.
      for (let n = 0; n < 50; n++) {
        const made = spaces().find((s) => !before.has(s.id));
        if (made) {
          setShared("subspaces", { ...(shared("subspaces") ?? {}), [made.id]: parent.id });
          return this.close();
        }
        await cx.sleep(100);
      }
      this.busy = false;
      this.fail("The space didn't appear.", cx);
    });
  }

  fail(message, cx) {
    this.error = message;
    cx.notify();
  }

  close() {
    closeOverlay(props().overlay);
  }

  key(e, cx) {
    const rows = this.shown();
    if (e.key === "escape") this.close();
    else if (e.key === "enter" && e.modifiers?.control) this.choose(cx);
    else if ((e.key === "down" || e.key === "up") && rows.length) this.at = (this.at + (e.key === "down" ? 1 : rows.length - 1)) % rows.length;
    else if (e.key === "tab" || e.key === "enter") {
      const pick = rows[this.at];
      if (pick) this.setText(`${split(this.text)[0]}${pick.name}\\`);
    } else if (e.key === "backspace" && SEP.test(this.text.slice(-1))) {
      const parent = up(split(this.text)[0]);
      if (!parent || !this.allowed(parent)) return;
      this.setText(parent);
    } else return;
    cx.stop_propagation();
    cx.notify();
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

  render() {
    const t = theme();
    const parent = this.parent();
    const [dir] = split(this.text);
    const listing = dir && this.listings[norm(dir)];
    const rows = this.shown();
    const ps = panes();
    const starts = this.starts();
    const pick = this.target() ?? dir;
    const outside = Boolean(pick) && !this.allowed(pick);
    const row = (entry, i) => {
      const on = i === this.at;
      const open = this.spaceAt(`${dir}${entry.name}`, ps);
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
        .when(Boolean(open), (el) => el.child(div().flex_none().text_size(11).text_color(t.accent).child("open")));
    };
    const empty = !dir ? "Type a folder path, like D:\\ or ~\\."
      : listing === "loading" ? "\u2026"
      : listing?.error ? listing.error
      : "No matching folders.";
    return v_flex()
      .id("subspace")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().gap(8).items_center()
        .child(svg(`mods/workspace-chrome/${this.pick ? "folder" : this.kind === "temporary" ? "clock" : this.kind ? "plus" : "layers"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground)
          .child(this.pick ? "Pick a folder" : this.kind ? `New ${this.kind} space` : `Add subspace to ${parent?.name ?? "\u2026"}`))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(listing?.entries ? `${rows.length} folders` : "")))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0)
          .child(Input.new(this.input).h(32).px(10).items_center().rounded(6).border(1).border_color(this.inputFocused ? t.accent : t.input).bg(t.background).text_color(t.foreground)))
        .child(h_flex().id("subspace-add").flex_none().h(32).px(14).items_center().rounded(6)
          .border_1().border_color(t.solid).bg(t.solid).text_color(t.solid_foreground)
          .text_size(12.5).font_medium()
          .when(this.busy || outside, (el) => el.opacity(0.6))
          .when(!this.busy && !outside, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)))
          .on_click((_e, cx) => this.choose(cx))
          .child(this.busy ? "…" : this.pick ? "Choose" : this.kind ? "Create" : "Add")))
      .when(starts.length > 0, (el) => el.child(h_flex().gap(6).items_center().text_size(11.5)
        .child(div().text_color(t.dim).child("Start at"))
        .children(starts.map(([label, path], i) => h_flex().id(`start-${i}`).h(22).px(8).items_center().rounded(5)
          .border_1().border_color(t.border).text_color(t.muted).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip(path)
          .on_click((_e, cx) => { this.setText(path); this.input.focus(); cx.notify(); })
          .child(label)))))
      .child(this.crumbs(t))
      .child(
        div()
          .relative()
          .flex_1()
          .min_h(0)
          .child(
            v_flex()
              .id("dir-list")
              .size_full()
              .overflow_y_scroll()
              .children(rows.map(row))
              .when(rows.length === 0, (el) => el.child(div().p(10).text_color(t.dim).child(empty))),
          )
          .child(Scrollbar.vertical("dir-list").absolute().inset_0()),
      )
      .when(Boolean(this.error || outside), (el) => el.child(div().text_size(12).text_color(t.blocked)
        .child(this.error || `Outside the workspace. A permanent space opens inside ${this.roots.join(" or ")}.`)))
      .child(h_flex().justify_end().text_size(11).text_color(t.dim)
        .child(`\u2191\u2193 choose \u00b7 tab/\u21b5 open folder \u00b7 ctrl+\u21b5 ${this.pick ? "choose" : this.kind ? "create" : "add"} \u00b7 esc close`));
  }
}
