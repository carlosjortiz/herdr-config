// Folder dialog for a subspace or a new space. props { parent } adds a subspace;
// props { space: "permanent" | "temporary" } makes a new space there instead (the
// + in the my-spaces header, through my-menu). A permanent space opens only inside
// the active workspace's folders; a temporary one anywhere, and the "Start at" chips
// jump to home or a workspace folder. The folder browser (folders.js) completes the
// typed path; Ctrl+Enter adds the typed folder when it exists (else the highlighted
// one) as a subspace of `parent`: a folder that already has a space moves that
// space under `parent`, any other gets a new space. Subspaces are kept in shared
// "subspaces" ({ child: parent }), which the my-spaces sidebar draws.
// A permanent space and a subspace get their kind here (lib.spaces): the chips under the list offer the
// kinds that fit the folder, the suggested one picked; a workspace's root folder is that workspace, with
// nothing to pick. A temporary space has no kind.
// props { edit } edits that space instead: its name and its kind (a worktree's comes from its repo).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, panes, home, shared, setShared, readTextFile } from "herdr";

// The code several mods use lives in mods/my-brand/lib, which publishes it on this object: a mod can't
// import another mod's files. `rev` is set once it is there.
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// This computer's spaces by the folder each is in now (the first in a folder), from one pass over the
// panes: a render asks about every folder listed, and walking spaces and panes for each ran out of time.
function spacesByFolder() {
  const owner = new Map();
  const all = spaces().filter((s) => !s.machine);
  for (const s of all) for (const c of s.tabs ?? []) owner.set(c.id, s.id);
  const live = new Map();
  for (const p of panes()) {
    const id = p.cwd ? owner.get(p.tab) : null;
    if (id && !live.has(id)) live.set(id, p.cwd);
  }
  const found = new Map();
  for (const s of all) {
    const key = lib.folders.norm(live.get(s.id) || s.folder);
    if (!found.has(key)) found.set(key, s);
  }
  return found;
}

// The active workspace's folders, picked as my-spaces does: the stored one, else the first.
function workspaceRoots() {
  const list = Array.isArray(shared("workspaces")) ? shared("workspaces") : [];
  const w = list.find((x) => x.id === shared("workspace.active")) ?? list[0];
  return (w?.roots ?? []).map(lib.folders.asDir);
}

export default class Subspace extends View {
  // The shared code (lib) comes with my-brand: a view made before it has loaded waits for it.
  init(props, cx) {
    if (lib.rev) return this.setup(props, cx);
    this.waiting = true;
    cx.spawn(async (cx) => {
      while (!lib.rev) await cx.sleep(50);
      await this.setup(props, cx);
      this.waiting = false;
      cx.notify();
    });
  }

  setup(_props, cx) {
    this.error = "";
    this.busy = false;
    this.kind = props()?.space ?? null; // null: add a subspace
    this.roots = this.kind ? workspaceRoots() : [];
    const parent = this.parent();
    // Editing: the space, its record's folder (else where it was made) and its kind as recorded.
    const edited = spaces().find((s) => s.id === props()?.edit);
    const rec = edited && lib.spaces.records()[edited.id];
    this.edit = edited ? { id: edited.id, folder: rec?.folder ?? edited.folder, of: rec?.of ?? null } : null;
    if (this.edit) {
      this.nameInput = InputState.new({ value: edited.named ? edited.name : "", placeholder: edited.named ? "" : `${edited.name} (automatic)` });
      this.nameFocused = false;
      this.nameInput.on("focus", (_e, cx) => { this.nameFocused = true; cx.notify(); });
      this.nameInput.on("blur", (_e, cx) => { this.nameFocused = false; cx.notify(); });
    }
    const start = this.edit ? this.edit.folder : parent ? place(parent, panes()) : this.roots[0] ?? home();
    this.browser = new lib.folders.FolderBrowser(cx, { start, allowed: (folder) => this.allowed(folder), onChange: () => { this.error = ""; } });
    this.picked = rec && !rec.of ? lib.spaces.kindOf(edited.id) : undefined; // the kind chip clicked (null: none), else the suggested one
    this.configs = {}; // norm(folder) -> it holds a devspace config (true/false), "asking" meanwhile
    cx.timer.every(200, (cx) => this.askConfig(cx));
    this.handle = cx.focus_handle();
    this.handle.focus();
    const field = this.edit ? this.nameInput : this.browser;
    field.focus();
    cx.timer.after(100, () => field.focus());
  }

  parent() {
    return spaces().find((s) => s.id === props()?.parent);
  }

  // The kinds that fit the folder picked, and the one that goes: the chip clicked, else the first.
  kinds(folder = this.kindFolder()) {
    if (this.kind === "temporary" || this.edit?.of || !folder) return { list: [], kind: undefined };
    const list = lib.spaces.suggestKinds(folder, { config: this.configs[lib.folders.norm(folder)] === true });
    // An edited space's kind stays offered even where it wouldn't be suggested.
    if (this.edit && this.picked !== undefined && !list.includes(this.picked)) list.splice(list.length - 1, 0, this.picked);
    return { list, kind: list.includes(this.picked) ? this.picked : list[0] };
  }

  // The folder the kinds are for: the edited space's, else the one picked.
  kindFolder() {
    return this.edit ? this.edit.folder : this.browser.target();
  }

  // A devspace's config (the create-devspace skill seeds it) puts devspace first: read once per folder.
  askConfig(cx) {
    const folder = this.kind !== "temporary" && this.kindFolder();
    const key = folder && lib.folders.norm(folder);
    if (!key || key in this.configs) return;
    this.configs[key] = "asking";
    cx.spawn(async (cx) => {
      const text = await readTextFile(`${folder.replace(/\\+$/, "")}\\.wade\\devspace.config.json`).catch(() => null);
      this.configs[key] = text !== null;
      cx.notify();
    });
  }

  // Records space `s`'s kind, picked here.
  record(s, kind, folder) {
    if (kind !== undefined) lib.spaces.setRecord(s.id, { kind, folder: (folder ?? s.folder).replace(/\\+$/, ""), machine: s.machine });
  }

  // A permanent space stays inside the workspace's folders (none set: anywhere).
  allowed(folder) {
    return this.kind !== "permanent" || !this.roots.length || this.roots.some((r) => lib.folders.within(folder, r));
  }

  // The "Start at" chips: [label, folder].
  starts() {
    const named = this.roots.map((r) => [r.replace(/\\+$/, "").split("\\").pop() || r, r]);
    return this.kind === "temporary" ? [["~", lib.folders.asDir(home())], ...named] : this.kind === "permanent" ? named : [];
  }

  create(cx) {
    const folder = this.browser.target();
    if (!folder) return this.fail("Pick an existing folder.", cx);
    if (!this.allowed(folder)) return this.fail(`A permanent space opens inside ${this.roots.join(" or ")}.`, cx);
    // space.new reports no id: my-tabs takes whichever space appears next as this kind, and records
    // its space kind (spaceKind, undefined: none asked).
    const { kind } = this.kinds(folder);
    setShared("space.new.pending", { kind: this.kind, spaceKind: kind, folder: folder.replace(/\\+$/, "") || folder, before: spaces().map((s) => s.id), at: Date.now() });
    run("space.new", { folder: folder.replace(/\\+$/, "") || folder });
    this.close();
  }

  // Saves the edited space: its name (empty: automatic again) and its kind.
  save() {
    const s = spaces().find((x) => x.id === this.edit.id);
    if (!s) return this.fail("This space is gone.");
    const name = this.nameInput.value().trim();
    if (name !== (s.named ? s.name : "")) run("space.rename", { id: s.id, name });
    const { kind } = this.kinds();
    const rec = lib.spaces.records()[s.id];
    if (kind !== undefined && (!rec || rec.kind !== kind)) this.record(s, kind, this.edit.folder);
    this.close();
  }

  choose(cx) {
    if (this.edit) return this.save();
    if (this.kind) return this.create(cx);
    if (this.busy) return;
    const parent = this.parent();
    if (!parent) return this.fail("The space this was opened from is gone.", cx);
    const folder = this.browser.target();
    if (!folder) return this.fail("Pick an existing folder.", cx);
    const there = spacesByFolder().get(lib.folders.norm(folder));
    if (there) {
      if (there.id === parent.id) return this.fail("That is this space's own folder.", cx);
      // Moving an ancestor under its own descendant would make a loop.
      const subs = shared("subspaces") ?? {};
      for (let id = parent.id; id; id = subs[id]) if (id === there.id) return this.fail(`${there.name} already holds this space.`, cx);
      setShared("subspaces", { ...subs, [there.id]: parent.id });
      // A space that already has a kind keeps it.
      if (!lib.spaces.decided(there.id)) this.record(there, this.kinds(folder).kind, folder);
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
          this.record(made, this.kinds(folder).kind, folder);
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
    cx?.notify();
  }

  close() {
    closeOverlay(props().overlay);
  }

  key(e, cx) {
    if (e.key === "escape") this.close();
    else if (e.key === "enter" && (e.modifiers?.control || this.edit)) this.choose(cx);
    else if (this.edit || !this.browser.key(e)) return;
    this.error = "";
    cx.stop_propagation();
    cx.notify();
  }

  // The kind chips: one per kind that fits, the one that goes highlighted; a workspace root shows its
  // kind alone.
  kindChips(t, { bare = false } = {}) {
    const { list, kind } = this.kinds();
    if (!list.length) return div();
    const folder = this.kindFolder();
    const chip = (k) => {
      const on = k === kind, icon = lib.spaces.kindIcon(k, folder);
      return h_flex().id(`kind-${k ?? "none"}`).h(24).px(8).gap(6).items_center().rounded(6).border_1()
        .border_color(on ? t.accent : t.border).text_color(on ? t.foreground : t.muted)
        .when(on, (el) => el.bg(t.selected))
        .when(list.length > 1, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.picked = k; (this.edit ? this.nameInput : this.browser).focus(); cx.notify(); }))
        .when(Boolean(icon), (el) => el.child(svg(icon).size(12)))
        .child(k ? `${k[0].toUpperCase()}${k.slice(1)}` : "None");
    };
    return h_flex().gap(6).items_center().flex_wrap().text_size(11.5)
      .when(!bare, (el) => el.child(div().text_color(t.dim).child("Kind")))
      .children(list.map(chip));
  }

  // Edit space: name, kind, folder.
  renderEdit(t) {
    const s = spaces().find((x) => x.id === this.edit.id);
    const parent = this.edit.of && spaces().find((x) => x.id === this.edit.of);
    const label = (text) => div().w(56).flex_none().text_color(t.dim).text_size(12).child(text);
    return v_flex()
      .id("subspace")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(16)
      .gap(12)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().gap(8).items_center()
        .child(svg("mods/workspace-chrome/square-pen.svg").size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(`Edit ${s?.name ?? "space"}`)))
      .child(h_flex().gap(8).items_center().child(label("Name"))
        .child(div().flex_1().min_w(0).child(Input.new(this.nameInput).h(32).px(10).items_center().rounded(6).border(1)
          .border_color(this.nameFocused ? t.accent : t.input).bg(t.background).text_color(t.foreground))))
      .child(h_flex().gap(8).items_center().child(label("Folder"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(this.edit.folder)))
      .child(h_flex().gap(8).items_center().child(label("Kind"))
        .child(this.edit.of
          ? div().text_color(t.muted).text_size(12).child(`A worktree: takes the kind of ${parent?.name ?? "its repo's space"}.`)
          : this.kindChips(t, { bare: true })))
      .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .child(div().flex_1())
      .child(h_flex().gap(8).items_center().justify_end()
        .child(div().flex_1().text_size(11).text_color(t.dim).child("↵ save · esc close"))
        .child(h_flex().id("subspace-save").flex_none().h(30).px(14).items_center().rounded(6)
          .border_1().border_color(t.solid).bg(t.solid).text_color(t.solid_foreground).text_size(12.5).font_medium()
          .cursor_pointer().hover((st) => st.opacity(0.88))
          .on_click(() => this.save())
          .child("Save")));
  }

  render(cx) {
    if (this.waiting) return div();
    if (this.edit) return this.renderEdit(theme());
    const t = theme();
    const b = this.browser;
    const parent = this.parent();
    const listing = b.listing();
    const starts = this.starts();
    const pick = b.target() ?? lib.folders.split(b.text)[0];
    const outside = Boolean(pick) && !this.allowed(pick);
    const taken = spacesByFolder();
    const open = (folder) => taken.has(lib.folders.norm(folder)) ? div().flex_none().text_size(11).text_color(t.accent).child("open") : null;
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
        .child(svg(`mods/workspace-chrome/${this.kind === "temporary" ? "clock" : this.kind ? "plus" : "layers"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground)
          .child(this.kind ? `New ${this.kind} space` : `Add subspace to ${parent?.name ?? "…"}`))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(listing?.entries ? `${b.shown().length} folders` : "")))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).child(b.field(t)))
        .child(h_flex().id("subspace-add").flex_none().h(32).px(14).items_center().rounded(6)
          .border_1().border_color(t.solid).bg(t.solid).text_color(t.solid_foreground)
          .text_size(12.5).font_medium()
          .when(this.busy || outside, (el) => el.opacity(0.6))
          .when(!this.busy && !outside, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)))
          .on_click((_e, cx) => this.choose(cx))
          .child(this.busy ? "…" : this.kind ? "Create" : "Add")))
      .when(starts.length > 0, (el) => el.child(b.starts(t, starts)))
      .child(b.crumbs(t))
      .child(b.rows(t, { mark: open }))
      .child(this.kindChips(t))
      .when(Boolean(this.error || outside), (el) => el.child(div().text_size(12).text_color(t.blocked)
        .child(this.error || `Outside the workspace. A permanent space opens inside ${this.roots.join(" or ")}.`)))
      .child(h_flex().justify_end().text_size(11).text_color(t.dim)
        .child(`↑↓ choose · tab/↵ open folder · ctrl+↵ ${this.kind ? "create" : "add"} · esc close`));
  }
}
