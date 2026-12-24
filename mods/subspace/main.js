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
// props { edit } edits that space instead: its name, its kind (a worktree's comes from its repo) and its
// folder. A new folder moves the space in place (scripts/space-folder.mjs: same id, tabs and terminals),
// and its idle shells cd there; a worktree's or another machine's space keeps its folder.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, panes, home, shared, setShared, readTextFile, writeTextFile, exec, appHome, notify } from "herdr";

// A place says what it is in its own .space/config.json: { "kind": "workspace" | "devspace" | ... }.
const placeFile = (folder) => `${folder.replace(/\\+$/, "")}\\.space\\config.json`;
const kindIn = (text) => {
  try {
    const kind = JSON.parse(text)?.kind;
    return typeof kind === "string" ? kind : null;
  } catch {
    return null;
  }
};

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
    // movable: its folder can change here (null while git says whether it is a worktree).
    this.edit = edited ? { id: edited.id, folder: rec?.folder ?? edited.folder, of: rec?.of ?? null, machine: edited.machine ?? null, movable: rec?.of || edited.machine ? false : null } : null;
    if (this.edit?.movable === null) cx.spawn(async (cx) => {
      const ask = (arg) => exec("git", ["rev-parse", "--path-format=absolute", arg], { cwd: this.edit.folder }).catch(() => null);
      const [top, common] = await Promise.all([ask("--show-toplevel"), ask("--git-common-dir")]);
      const linked = top?.code === 0 && common?.code === 0 && common.stdout.trim() !== `${top.stdout.trim()}/.git`;
      this.edit.movable = !linked;
      if (linked) this.edit.linked = true;
      cx.notify();
    });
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
    const config = this.configs[lib.folders.norm(folder)];
    const list = lib.spaces.suggestKinds(folder, { config: config === "asking" ? false : config ?? false });
    // An edited space's kind stays offered even where it wouldn't be suggested.
    if (this.edit && this.picked !== undefined && !list.includes(this.picked)) list.splice(list.length - 1, 0, this.picked);
    return { list, kind: list.includes(this.picked) ? this.picked : list[0] };
  }

  // The folder the kinds are for: the one picked (an edited space that can't move: its own).
  kindFolder() {
    return this.edit && !this.edit.movable ? this.edit.folder : this.browser.target() ?? this.edit?.folder;
  }

  // A devspace's config (the create-devspace skill seeds it) puts devspace first: read once per folder.
  askConfig(cx) {
    const folder = this.kind !== "temporary" && this.kindFolder();
    const key = folder && lib.folders.norm(folder);
    if (!key || key in this.configs) return;
    this.configs[key] = "asking";
    cx.spawn(async (cx) => {
      const text = await readTextFile(placeFile(folder)).catch(() => null);
      // The file's own kind when it names one (it is the source for a workspace or a devspace), else
      // true: a config with no kind is a devspace's, as before.
      this.configs[key] = text === null ? false : kindIn(text) ?? true;
      cx.notify();
    });
  }

  // Records space `s`'s kind, picked here.
  record(s, kind, folder) {
    if (kind === undefined) return;
    const at = (folder ?? s.folder).replace(/\\+$/, "");
    lib.spaces.setRecord(s.id, { kind, folder: at, machine: s.machine });
    if (!s.machine) this.declare(at, kind);
  }

  // Keeps the folder's own .space/config.json in step with the kind picked: that file is what agents,
  // the task board and the git hooks read. Only a file that already exists is updated; making one is the
  // create-devspace skill's job.
  declare(folder, kind) {
    const file = placeFile(folder);
    readTextFile(file).then((text) => {
      let config;
      try { config = JSON.parse(text); } catch { return; }
      if (!config || typeof config !== "object" || config.kind === kind) return;
      if (kind === null) delete config.kind;
      else config = { kind, ...config, kind };
      return writeTextFile(file, `${JSON.stringify(config, null, 2)}\n`, text);
    }).catch(() => {});
  }

  // A permanent space stays inside the workspace's folders (none set: anywhere).
  allowed(folder) {
    return this.edit || this.kind !== "permanent" || !this.roots.length || this.roots.some((r) => lib.folders.within(folder, r));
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

  // Saves the edited space: its folder first (nothing else is saved if that fails), then its name (empty:
  // automatic again) and its record, kind and folder in one write.
  save(cx) {
    if (this.busy) return;
    const s = spaces().find((x) => x.id === this.edit.id);
    if (!s) return this.fail("This space is gone.", cx);
    // The folder field still on its own folder (one gone, or not listed yet) is no move.
    const [typed, filter] = lib.folders.split(this.browser.text);
    const stays = !filter && lib.folders.norm(typed) === lib.folders.norm(this.edit.folder);
    const picked = this.edit.movable && !stays ? this.browser.target() : null;
    if (this.edit.movable && !stays && !picked) return this.fail("Pick an existing folder.", cx);
    const folder = picked ? picked.replace(/\\+$/, "") || picked : this.edit.folder;
    const finish = (moved) => {
      const name = this.nameInput.value().trim();
      if (name !== (s.named ? s.name : "")) run("space.rename", { id: s.id, name });
      const { kind } = this.kinds();
      const rec = lib.spaces.records()[s.id];
      if (kind !== undefined && (!rec || rec.kind !== kind || moved)) this.record(s, kind, folder);
      this.close();
    };
    if (!picked || lib.folders.norm(folder) === lib.folders.norm(this.edit.folder)) return finish(false);
    this.busy = true;
    this.error = "";
    cx?.notify();
    cx.spawn(async (cx) => {
      const r = await exec("node", [`${appHome()}/scripts/space-folder.mjs`, s.id, folder, "--cd"], { timeout: 60000 })
        .catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
      let out = null;
      try { out = JSON.parse(r.stdout.trim().split("\n").pop()); } catch {}
      this.busy = false;
      if (!out?.ok) return this.fail(out?.error ?? (r.stderr.trim() || "Couldn't move the space."), cx);
      const left = out.skipped?.length ?? 0;
      notify({ title: `${s.name} moved`, body: `Now in ${folder}.${left ? ` ${left} terminal${left > 1 ? "s" : ""} busy or not at a prompt stayed where ${left > 1 ? "they were" : "it was"}.` : ""}`, level: "info", timeout: 5000 });
      finish(true);
    });
  }

  choose(cx) {
    if (this.edit) return this.save(cx);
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
    // Editing, Enter saves unless the folder field has the keyboard (there it opens a folder).
    else if (e.key === "enter" && (e.modifiers?.control || (this.edit && !this.browser.focused))) this.choose(cx);
    else if ((this.edit && !this.browser.focused) || !this.browser.key(e)) return;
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
      .child(this.folderRow(t, label))
      .child(h_flex().gap(8).items_center().child(label("Kind"))
        .child(this.edit.of
          ? div().text_color(t.muted).text_size(12).child(`A worktree: takes the kind of ${parent?.name ?? "its repo's space"}.`)
          : this.kindChips(t, { bare: true })))
      .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .child(div().flex_1())
      .child(h_flex().gap(8).items_center().justify_end()
        .child(div().flex_1().text_size(11).text_color(t.dim).child(this.edit.movable ? "ctrl+↵ save · ↵ open folder · esc close" : "↵ save · esc close"))
        .child(h_flex().id("subspace-save").flex_none().h(30).px(14).items_center().rounded(6)
          .border_1().border_color(t.solid).bg(t.solid).text_color(t.solid_foreground).text_size(12.5).font_medium()
          .when(this.busy, (el) => el.opacity(0.6))
          .when(!this.busy, (el) => el.cursor_pointer().hover((st) => st.opacity(0.88)))
          .on_click((_e, cx) => this.save(cx))
          .child(this.busy ? "Moving…" : "Save")));
  }

  // The folder: the folder browser where it can change, else the folder and why it stays.
  folderRow(t, label) {
    const why = this.edit.of || this.edit.linked ? "A worktree stays where git made it."
      : this.edit.machine ? "On another machine: its folder can't change here."
      : this.edit.movable === null ? "…" : null;
    if (!this.edit.movable) return h_flex().gap(8).items_center().child(label("Folder"))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().truncate().text_color(t.muted).child(this.edit.folder))
        .when(Boolean(why), (el) => el.child(div().text_size(11).text_color(t.dim).child(why))));
    return h_flex().gap(8).items_start().child(div().pt(8).child(label("Folder")))
      .child(v_flex().flex_1().min_w(0).gap(6)
        .child(this.browser.field(t))
        .child(this.browser.crumbs(t))
        .child(this.browser.rows(t, { height: 150 })));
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
