// A lazy file browser for the focused pane's folder. Changed files, and the folders holding them,
// take their change's color, as in the Changes panel.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, focused, exec, watchFolder, theme, settings, window, props, run, shared, setShared, openOverlay, nextCommand, checking, notify, appHome } from "herdr";
import { OPEN, MOVED, previewId, shownIn, openCommand } from "./open-file.js";
import { copyFiles, pasteFiles, rename, reveal, openWithSystem, localWindows } from "./file-ops.js";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

// A file opens in a my-file-preview tab, which has no folder: while it has the focus the tree stays
// on the space's last terminal folder, not on the folder the space started in.
const lastRoot = new Map();
function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  let here = { cwd: pane?.cwd || f?.cwd, on, space: space?.id };
  if (here.cwd) { if (space) lastRoot.set(space.id, here); }
  else if (space) {
    const tabs = new Set(space.tabs.map(t => t.id));
    here = lastRoot.get(space.id) ?? { ...here, cwd: panes().find(p => p.terminal && p.cwd && tabs.has(p.tab))?.cwd || space.folder };
  }
  return here;
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
// Git gives `D:/repo`, a pane `d:\repo`: compare paths with forward slashes, and on Windows in any case.
const pathKey = (path) => { const p = path.replace(/\\/g, "/"); return window()?.platform === "windows" ? p.toLowerCase() : p; };
const PER_FOLDER = 500, TOTAL = 5000;
// my-menu's sizes, for the popup's height: its padding and border, a row, a line between groups.
const MENU_PAD = 12, MENU_ROW = 31, MENU_LINE = 9;
// The copy of the panel clicked or right-clicked last. Every shown copy gets the my-files.*
// commands of the menu and the keys; only this one acts on its selection.
const OWNER = "my-files.owner";
// The color of each kind of change, as in the Changes panel: new green, modified yellow, deleted
// red, a merge conflict purple.
const KIND = { A: (t) => t.ansi2, M: (t) => t.ansi3, D: (t) => t.ansi1, U: (t) => t.ansi5 };
// A folder holding several kinds of change shows the first of these.
const RANK = ["U", "D", "M", "A"];

// Every folder above a changed path, up to the repository's root, marked with the strongest change
// it holds.
function folderMarks(marks, root) {
  const out = {}, top = root.replace(/\/+$/, "");
  for (const [path, mark] of Object.entries(marks)) {
    for (let dir = path.slice(0, path.lastIndexOf("/")); dir.length > top.length; dir = dir.slice(0, dir.lastIndexOf("/"))) {
      const had = out[dir];
      if (had && RANK.indexOf(had) <= RANK.indexOf(mark)) break;
      out[dir] = mark;
    }
  }
  return out;
}

const LIST = appHome().replace(/[\\/]+$/, "") + "/mods/my-files/list.mjs";

async function directory(path, on) {
  // Another Windows machine (no sh there), which may not have node.
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  // Here, node lists it (list.mjs): PowerShell spent about a second starting up for each folder.
  if (!on && window()?.platform === "windows" && !settings()?.wsl) {
    const r = await exec("node", [LIST, path]);
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    return JSON.parse(r.stdout || "[]");
  }
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.copy = Math.random().toString(36).slice(2);
    this.handle = cx.focus_handle();
    this.visible = [];
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {}; this.folderMarks = {};
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
    if (checking()) return;
    // The menu's items and the keys of keys.json's "mod:my-files" section.
    cx.spawn(async cx => {
      for (;;) {
        const c = await nextCommand();
        if (c === "refresh" && this.context) { this.context.catchUp = true; this.refresh(cx); }
        else if (c === "collapse") { this.folders.clear(); for (const path of [...this.entries.keys()]) if (path) this.entries.delete(path); }
        // While a name is edited, the keys belong to its text field.
        else if (shared(OWNER) === this.copy && !this.editing) this.command(c, cx);
        cx.notify();
      }
    });
  }

  // A path with the system's separator, for the clipboard and the system's tools: from the root, and
  // in full ("" is the root).
  rel(path) { return localWindows(this.on) ? path.replace(/\//g, "\\") : path; }
  abs(path) { return this.rel(path ? under(this.root, path) : this.root); }

  // The selected rows in the tree's order, and the one clicked last when it is selected.
  picked() { return this.visible.filter(row => this.selected.has(row.path)); }
  focusRow() { return this.selected.has(this.anchor) ? this.visible.find(row => row.path === this.anchor) : null; }

  // Paste goes into the selected folder, beside the selected file, or into the root.
  pasteFolder() {
    const row = this.focusRow();
    if (!row) return this.abs("");
    return this.abs(row.dir ? row.path : row.path.slice(0, Math.max(0, row.path.lastIndexOf("/"))));
  }

  // Runs one action on the selection, from the menu or a key.
  command(c, cx) {
    const on = this.on ?? null, picked = this.picked(), row = this.focusRow();
    const act = (fails, work) => cx.spawn(async cx => {
      try {
        await work();
        if (this.context) { this.context.catchUp = true; this.refresh(cx); }
      } catch (e) { notify({ title: fails, body: e?.message ?? String(e), level: "error" }); }
    });
    if (c === "copy" && picked.length) act("Cannot copy", () => copyFiles(picked.map(r => this.abs(r.path)), on));
    else if (c === "paste") act("Cannot paste", () => pasteFiles(this.pasteFolder(), on));
    else if (c === "rename" && row) this.startRename(row.path, row.dir, cx);
    else if (c === "delete" && picked.length) {
      const files = picked.map(r => this.abs(r.path));
      openOverlay({ mod: "my-file-ops", kind: "dialog", width: 440, height: 150, props: { action: "delete", files, on, name: files[0].split(/[\\/]/).pop() } });
    } else if (c === "reveal") act("Cannot show the file", () => reveal(row ? this.abs(row.path) : this.abs("")));
    else if (c === "system" && row && !row.dir) act("Cannot open the file", () => openWithSystem(this.abs(row.path)));
    else if (c === "select_all") this.selected = new Set(this.visible.map(r => r.path));
    else if (c === "clear") this.selected = new Set();
  }

  // As in Explorer: a click picks one row and Ctrl adds or removes one. Shift picks the rows from
  // the last click, and Ctrl+Shift adds them to the rows already picked. Shift keeps the last click.
  select(path, modifiers) {
    const add = modifiers.control || modifiers.platform;
    const at = modifiers.shift ? this.visible.findIndex(r => r.path === this.anchor) : -1, to = this.visible.findIndex(r => r.path === path);
    if (at >= 0 && to >= 0) {
      const range = this.visible.slice(Math.min(at, to), Math.max(at, to) + 1).map(r => r.path);
      this.selected = new Set(add ? [...this.selected, ...range] : range);
      return;
    }
    if (add && this.selected.has(path)) this.selected.delete(path);
    else if (add) this.selected.add(path);
    else this.selected = new Set([path]);
    this.anchor = path;
  }

  // This copy takes the keys and the menu's commands.
  own() {
    setShared(OWNER, this.copy);
    this.handle.focus();
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  listFolder(path, context) {
    const { on, cwd: root } = context;
    return directory(path ? under(root, path) : root, on);
  }

  async loadFolder(path, context) {
    this.placeFolder(path, context, await this.listFolder(path, context));
  }

  // Puts a folder's listing in the tree, within the entry budget the folders placed before it left.
  placeFolder(path, context, entries) {
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.folderMarks = {}; this.gitRoot = null; this.error = null; this.limited = false;
      this.selected = new Set(); this.anchor = null; this.editing = null;
      this.loading = false;
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        // Each listing starts a process, slow on a busy machine: every open folder is listed at once,
        // along with the Git root, and the listings go into the tree in the same order as before, so
        // the entry budget cuts the same folders.
        const paths = ["", ...this.folders];
        const listings = paths.map((path) => this.listFolder(path, context));
        listings.forEach((listing) => listing.catch(() => {}));
        const asked = exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        for (let i = 0; i < paths.length; i++) {
          if (!this.current(context)) return;
          this.placeFolder(paths[i], context, await listings[i]);
        }
        const top = await asked;
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing, gitRoot = null;
        if (top?.code === 0) {
          const root = gitRoot = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[pathKey(under(root, entry.slice(3)))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.gitRoot = gitRoot; this.folderMarks = gitRoot ? folderMarks(marks, pathKey(gitRoot)) : {}; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  // A file opens in my-file-preview: the pane already showing it, else a new tab.
  open(path, cx) {
    const file = under(this.root, path), on = this.on ?? null, id = previewId(file, on);
    const before = new Set(panes().map(p => p.pane)), pane = shownIn(shared(OPEN), shared(MOVED), file, on, before);
    if (pane) { run("pane.focus", { pane }); return; }
    run(...openCommand({ file, on }));
    // Remembers the new pane, so the next click on this file goes back to it.
    cx.spawn(async cx => {
      for (let i = 0; i < 20; i++) {
        const made = panes().find(p => p.mod === "my-file-preview" && !before.has(p.pane));
        if (made) {
          // Panes closed since then drop out.
          const alive = new Set(panes().map(p => p.pane));
          setShared(OPEN, { ...Object.fromEntries(Object.entries(shared(OPEN) ?? {}).filter(([, p]) => alive.has(p))), [id]: made.pane });
          return;
        }
        await cx.sleep(100);
      }
    });
  }

  // The right-click menu for `path`, relative to the root ("" is the root), shown by my-menu. Its
  // my-files.* items act on the selection, which a right-click on another row replaces.
  menu(path, dir) {
    const on = this.on ?? null, local = localWindows(on), top = !path;
    const sep = local ? "\\" : "/", file = this.abs(path), name = file.split(/[\\/]/).pop();
    const raw = top ? this.root : under(this.root, path);
    const text = (label, value) => [label, "clipboard.text", { text: value }];
    const picked = this.picked(), many = picked.length > 1;
    // New file and New folder ask for a name in my-file-ops.
    const dialog = (label, action) => [label, "file.dialog", { action, folder: file, on, sep }];
    // A changed file's diff, by its path in the repository.
    const unix = raw.replace(/\\/g, "/"), repo = this.gitRoot?.replace(/\/+$/, "");
    const changed = !dir && repo && this.marks[pathKey(raw)] && pathKey(unix).startsWith(pathKey(repo) + "/");
    const groups = many ? [
      [["Copy", "my-files.copy", {}]],
      [text("Copy paths", picked.map(r => this.abs(r.path)).join("\n")), text("Copy relative paths", picked.map(r => this.rel(r.path)).join("\n"))],
      [["Delete…", "my-files.delete", {}]],
    ] : [
      dir
        ? [dialog("New file…", "new-file"), dialog("New folder…", "new-folder"), ["Open terminal here", "tab.new", { mod: "session-loader", props: { folder: file } }]]
        : [["Open to the right", ...openCommand({ file: raw, on, mode: "split-right" })], ["Open below", ...openCommand({ file: raw, on, mode: "split-down" })],
          ...(changed ? [["Open diff", "file.diff", { root: repo, on, path: unix.slice(repo.length + 1) }]] : [])],
      [...(top ? [] : [["Copy", "my-files.copy", {}]]), ["Paste", "my-files.paste", {}]],
      [text("Copy path", file), ...(top ? [] : [text("Copy relative path", this.rel(path))]), ...(top || dir ? [] : [text("Copy name", name)])],
      local ? [["Reveal in Explorer", "my-files.reveal", {}], ...(dir ? [] : [["Open with system app", "my-files.system", {}]])] : [],
      top ? [["Refresh", "my-files.refresh", {}], ["Collapse all", "my-files.collapse", {}]] : [["Rename", "my-files.rename", {}], ["Delete…", "my-files.delete", {}]],
    ];
    // The first item of each group after the first draws a line above it.
    const shown = groups.filter(g => g.length), items = shown.flatMap((g, at) => g.map((it, i) => at && !i ? [...it, true] : it));
    openOverlay({ mod: "my-menu", kind: "popup", width: 230, height: MENU_PAD + items.length * MENU_ROW + (shown.length - 1) * MENU_LINE, props: { tab: "list", items } });
  }

  // The row's name becomes a text field: Enter renames, Esc or a click on another row cancels.
  startRename(path, dir, cx) {
    const name = path.split("/").pop(), input = InputState.new({ value: name });
    // The name without its extension is selected, as in Explorer.
    const dot = dir ? -1 : name.lastIndexOf(".");
    input.set_selected_range({ start: 0, end: dot > 0 ? dot : name.length });
    input.on("submit", (_e, cx) => this.finishRename(cx));
    this.editing = { path, input };
    input.focus();
    // The closing menu can take the focus back.
    cx.spawn(async cx => { await cx.sleep(150); if (this.editing?.input === input) input.focus(); });
  }

  finishRename(cx) {
    const edit = this.editing;
    if (!edit || edit.busy) return;
    const { path } = edit, old = path.split("/").pop(), name = edit.input.value().trim();
    if (!name || name === old) { this.editing = null; cx.notify(); return; }
    const renamed = path.slice(0, path.length - old.length) + name, context = this.context;
    edit.busy = true;
    cx.spawn(async cx => {
      try {
        await rename(this.abs(path), this.abs(renamed), this.on ?? null);
        if (this.context !== context) return;
        if (this.selected.delete(path)) this.selected.add(renamed);
        if (this.anchor === path) this.anchor = renamed;
        // Open folders inside a renamed folder stay open under its new name.
        for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
          this.folders.delete(folder);
          this.entries.delete(folder);
          this.folders.add(renamed + folder.slice(path.length));
        }
        if (this.editing === edit) this.editing = null;
        context.catchUp = true;
        this.refresh(cx);
      } catch (e) {
        edit.busy = false;
        notify({ title: "Cannot rename", body: e?.message ?? String(e), level: "error" });
      } finally { cx.notify(); }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // The tree's rows; `visible` gets each row's { path, dir } in the same order.
  rows(prefix, depth, out, t, visible) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), at = pathKey(under(this.root, path));
      const mark = entry.dir ? this.folderMarks[at] : this.marks[at], color = mark ? KIND[mark](t) : null;
      const editing = this.editing?.path === path;
      visible.push({ path, dir: entry.dir });
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .when(this.selected.has(path), el => el.bg(t.selected))
        // A click selects the row (Ctrl and Shift add to it, see select). A plain click also opens or
        // shuts a folder; a double-click opens a file, as in Changes.
        .on_click((e, cx) => {
          if (editing) return;
          this.editing = null;
          this.own();
          this.select(path, e.modifiers);
          const plain = !e.modifiers.control && !e.modifiers.platform && !e.modifiers.shift;
          if (plain && entry.dir) this.toggle(path, cx);
          else if (plain && e.click_count === 2) this.open(path, cx);
          cx.notify();
        })
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          this.editing = null;
          if (!this.selected.has(path)) this.select(path, {});
          this.anchor = path;
          this.own();
          this.menu(path, entry.dir);
          cx.notify();
        })
        .child(entry.dir ? svg(`mods/my-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/my-files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(color ?? t.muted))
        .child(editing
          ? div().flex_1().min_w(0)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_key_down((e, cx) => { if (e.key === "escape") { this.editing = null; cx.stop_propagation(); cx.notify(); } })
            .child(Input.new(this.editing.input).h(24).px(5).rounded(5).border_1().border_color(t.accent).bg(t.background).text_size(13).text_color(t.foreground))
          : div().flex_1().min_w(0).truncate().when(Boolean(color), el => el.text_color(color)).child(entry.name))
        .when(Boolean(mark) && !entry.dir, el => el.child(div().text_size(11).text_color(color).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t, visible);
    }
    return out;
  }

  // Floated over the anchor tab (my-tabs), tell it when the popup closed.
  close() { if (props()?.overlay) globalThis[Symbol.for("herdr.floatPanel.closed.v1")]?.set(props().overlay, Date.now()); }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    const bare = props()?.bare === true;
    const visible = [], rows = this.rows("", 0, [], t, visible);
    // Rows that left the tree (deleted, or in a folder that shut) leave the selection too.
    const shownPaths = new Set(visible.map(r => r.path));
    this.visible = visible;
    for (const path of this.selected) if (!shownPaths.has(path)) this.selected.delete(path);
    return v_flex().id("files").track_focus(this.handle).size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.root?.split(/[\\/]/).pop() ?? "")))
      .child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6)
        .on_mouse_down("right", (_e, cx) => {
          if (!this.root) return;
          this.selected = new Set();
          this.own();
          this.menu("", true);
          cx.notify();
        })
        .children(rows)
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total"))));
  }
}
