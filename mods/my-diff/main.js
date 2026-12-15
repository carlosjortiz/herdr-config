// A file's uncommitted changes, laid out like a JetBrains diff: the HEAD version on the left, the file
// as it is on the right, row against row. Where one side has no line the other gets a blank row, so
// one scroll moves both. Hunks can be picked for the next commit and reverted one at a time.
// The Changes panel opens it in a window (double-click a file) under a bar with the file's name,
// Keep (moves it to a tab) and ✕; in a tab the pane's header names it.
// Props: { root, on, hasHead, branch, path, files: [{ path, status, fresh, binary }], overlay? }.
// With commit: { hash, parent, short } it shows what that commit changed instead (the git graph opens
// it so): its first parent's version against the commit's, read only. With hash null it compares
// the commit in parent against the files as they are now (Show Diff with Local). With fill, it fills the dialog
// it opens in, which sets the size, instead of sizing itself.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list, VirtualListScrollHandle, Popover } from "gpui-base";
import { exec, readTextFile, watchFolder, theme, settings, props, run, closeOverlay, shared, setShared } from "herdr";

// The code several mods use lives in mods/my-brand/lib, which publishes it on this object: a mod can't
// import another mod's files. `rev` is set once it is there.
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie).
const READ = ["--literal-pathspecs", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const MAX_LINES = 20000;
const icon = (name) => `mods/my-diff/icons/${name}.svg`;
// The gutter's revert arrows and hunk box, in px.
const TOOL = 22, BOX = 20;
// The wave and the stripes are tiles laid side by side across each side (one drawing as wide as the
// whole side is not drawn from its left edge). Stripes repeat every HATCH px.
const WAVE = 480, STRIPES = 512, HATCH = 8;
// The height of the sideways scrollbar under the text.
const HBAR = 12;
// Lines an expand arrow shows each time.
const EXPAND = 10;

// The toolbar's choices, kept for every diff (shared, so a window and a tab agree).
const IGNORES = [
  ["none", "Do not ignore", []],
  ["eol", "Trim whitespaces", ["--ignore-space-at-eol"]],
  ["all", "Ignore whitespaces", ["-w"]],
  ["blank", "Ignore whitespaces and empty lines", ["-w", "--ignore-blank-lines"]],
];
const HIGHLIGHTS = [["words", "Highlight words"], ["lines", "Highlight lines"], ["chars", "Highlight characters"], ["none", "Do not highlight"]];
const PREFS = "my-diff.prefs";
// The window's size, as last left by its grip.
const SIZE = "my-diff.size";
const prefs = () => ({ view: "split", ignore: "none", highlight: "words", collapse: true, ...(shared(PREFS) ?? {}) });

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

// Text draws a tab as nothing: pad each to the next 4-column stop. Very long lines are cut.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));
const clean = (text) => {
  const line = untab((text ?? "").replace(/\r$/, ""));
  return line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line;
};
const linesOf = (text) => text == null ? null : text === "" ? [] : text.replace(/\n$/, "").split("\n").map(clean);

// The changed parts of two versions of a line, as runs of { text, hit } for each side: a longest
// common subsequence of words (or characters). Lines too long to compare are marked whole.
function wordRuns(a, b, chars) {
  const split = (s) => chars ? [...s] : s.match(/\w+|\s+|[^\w\s]/gu) ?? [];
  const x = split(a), y = split(b);
  if (x.length * y.length > 250000) return [[{ text: a, hit: true }], [{ text: b, hit: true }]];
  const w = y.length + 1, table = new Uint16Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      table[i * w + j] = x[i] === y[j] ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
    }
  }
  const left = [], right = [];
  const push = (runs, text, hit) => {
    const last = runs.at(-1);
    if (last && last.hit === hit) last.text += text;
    else runs.push({ text, hit });
  };
  let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { push(left, x[i++], false); push(right, y[j++], false); }
    else if (j < y.length && (i === x.length || table[i * w + j + 1] >= table[(i + 1) * w + j])) push(right, y[j++], true);
    else push(left, x[i++], true);
  }
  // Spaces between two changed words belong to the change, so it reads as one mark.
  const join = (runs) => {
    const out = [];
    runs.forEach((r, k) => {
      const hit = r.hit || (/^\s+$/.test(r.text) && runs[k - 1]?.hit && runs[k + 1]?.hit);
      push(out, r.text, Boolean(hit));
    });
    return out;
  };
  return [join(left), join(right)];
}

// The file's two versions and its hunks. Old lines come from HEAD, new lines from the file; either
// is null when it can't be read (a file over 1 MiB), and rows then use the diff's own lines.
// `live` is the file as Git sees it now, not as the panel saw it: a commit or an edit since then
// changes it, and a file with no changes left comes back `clean`.
async function loadFile({ root, on }, listed, ignore) {
  const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
  const head = await git(["rev-parse", "--short", "--verify", "-q", "HEAD"]);
  const hash = head.code === 0 ? head.stdout.trim() : null, hasHead = Boolean(hash);
  const status = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", listed.path]);
  if (status.code !== 0) throw new Error(status.stderr.trim() || "git status failed");
  const xy = status.stdout.slice(0, 2);
  if (!xy) return { hash, live: { ...listed, hasHead }, clean: true };
  const fresh = xy === "??", conflict = xy.includes("U") || xy === "AA" || xy === "DD";
  const file = { ...listed, hasHead, fresh, status: conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M" };
  return { ...await readDiff(git, root, on, file, hasHead, ignore), hash, live: file };
}

// A file as one commit changed it: its version in the commit's first parent against its version in
// the commit (a root commit: against nothing). `hash` names the parent, the left side.
async function loadCommitFile({ root, on, commit }, file, ignore) {
  const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
  const { hash, parent } = commit, base = { hash: parent ? parent.slice(0, 7) : "empty", live: file };
  const flags = ["--no-ext-diff", "--no-textconv", "--no-color", "-U1", ...ignore];
  const diff = await git(!hash ? ["diff", ...flags, parent, "--", file.path]
    : parent ? ["diff", ...flags, parent, hash, "--", file.path] : ["show", "--format=", ...flags, hash, "--", file.path]);
  if (diff.code !== 0) throw new Error(diff.stderr.trim() || "git diff failed");
  const { hunks } = lib.hunks.parseDiff(diff.stdout);
  if (!hunks.length) return { ...base, note: /^Binary files/m.test(diff.stdout) ? "Binary file changed" : "No text differences" };
  const show = async (rev) => {
    const r = await git(["show", `${rev}:${file.path}`]);
    return r.code === 0 ? linesOf(r.stdout) : null;
  };
  const [oldLines, newLines] = await Promise.all([
    file.status === "A" || !parent ? [] : show(parent),
    file.status === "D" ? [] : hash ? show(hash) : readTextFile(`${root}/${file.path}`, { on }).then(linesOf, () => null),
  ]);
  return { ...base, oldLines, newLines, hunks };
}

const sameDiff = (a, b) => Boolean(a) && JSON.stringify([a.hash, a.note, a.clean, a.live, a.hunks?.map((h) => [h.header, h.key]), a.newLines])
  === JSON.stringify([b.hash, b.note, b.clean, b.live, b.hunks?.map((h) => [h.header, h.key]), b.newLines]);

async function readDiff(git, root, on, file, hasHead, ignore) {
  const whole = file.fresh || (!hasHead && file.status === "A");
  const added = whole || file.status === "A";
  const newText = file.status === "D" ? "" : await readTextFile(`${root}/${file.path}`, { on }).catch(() => null);
  if (whole) {
    if (newText === null) return { note: "Cannot preview this file (binary, too large, or unreadable)" };
    if (newText.includes("\0")) return { note: "Binary file · no text diff" };
    const lines = linesOf(newText);
    return { oldLines: [], newLines: lines, hunks: [{ key: "all", oldStart: 0, oldCount: 0, newStart: 1, newCount: lines.length, lines: lines.map((l) => "+" + l) }] };
  }
  const shown = added ? null : await git(["show", `HEAD:${file.path}`]);
  const { hunks } = await lib.hunks.fileDiff({ root, on, path: file.path, ignore });
  if (!hunks.length) return { note: file.binary ? "Binary file changed" : "No text differences" };
  return { oldLines: added ? [] : shown?.code === 0 ? linesOf(shown.stdout) : null, newLines: linesOf(newText), hunks };
}

// The file as runs: unchanged lines between hunks (gaps, which fold), and inside a hunk the lines
// that stayed or a change (deleted lines against added lines). Each change is one "difference".
function buildOps({ oldLines, newLines, hunks }) {
  const ops = [];
  let o = 1, n = 1, blocks = 0;
  const gap = (count, before, after) => {
    if (count <= 0) return;
    const lines = [];
    for (let k = 0; k < count; k++) lines.push({ o: o + k, n: n + k });
    ops.push({ t: "gap", lines, before, after });
    o += count; n += count;
  };
  hunks.forEach((h, hunk) => {
    gap((h.oldCount ? h.oldStart : h.oldStart + 1) - o, hunk > 0, true);
    let dels = [], adds = [];
    const flush = () => {
      if (dels.length || adds.length) ops.push({ t: "change", dels, adds, hunk, block: blocks++ });
      dels = []; adds = [];
    };
    for (const line of h.lines) {
      const mark = line[0], text = clean(line.slice(1));
      if (mark === "-") dels.push({ n: o++, text });
      else if (mark === "+") adds.push({ n: n++, text });
      else if (mark === " ") {
        flush();
        ops.push({ t: "same", o, n, ot: oldLines?.[o - 1] ?? text, nt: newLines?.[n - 1] ?? text });
        o++; n++;
      }
    }
    flush();
  });
  gap((oldLines?.length ?? 0) - o + 1, hunks.length > 0, false);
  return { ops, blocks };
}

// Rows for the view. A side is { n, text } or null (a blank row); a unified row has one side and
// both numbers. Folded gaps keep two lines next to each change. Marks feed the overview strip.
const range = (from, to) => Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k);

function buildRows(ops, { oldLines, newLines }, { view, collapse, open }) {
  const rows = [], marks = [], hunkSeen = new Set();
  const same = (o, n, ot, nt) => view === "split"
    ? { left: { n: o, text: ot }, right: { n, text: nt } }
    : { old: o, new: n, text: nt, mark: " " };
  const gapRow = (l) => {
    const ot = oldLines?.[l.o - 1] ?? "";
    return same(l.o, l.n, ot, newLines?.[l.n - 1] ?? ot);
  };
  ops.forEach((op, i) => {
    if (op.t === "gap") {
      // A fold keeps two lines next to each change, and more as its arrows ask: ↓ on the last line
      // above it, ↑ on the first line below it. `open` holds { head, tail } extra lines, or all.
      const baseHead = op.before ? 2 : 0, baseTail = op.after ? 2 : 0, end = op.lines.length;
      const more = open.get(i);
      const head = baseHead + (more?.head ?? 0), tail = baseTail + (more?.tail ?? 0);
      const hidden = end - head - tail;
      const folded = collapse && !more?.all && hidden >= 3;
      const shown = folded ? [...range(0, head), null, ...range(end - tail, end)] : range(0, end);
      const out = shown.map((k) => {
        if (k === null) return { fold: i, count: hidden };
        const row = gapRow(op.lines[k]);
        if (folded && k === head - 1) row.down = i;
        if (folded && k === end - tail) row.up = i;
        row.opened = Boolean(collapse && more) && k >= baseHead && k < end - baseTail;
        return row;
      });
      // Lines an arrow (or a click on the fold) opened get a button that folds them again: on the
      // first and the last of them, where no arrow sits.
      const opened = out.filter((r) => r.opened);
      for (const [row, at] of [[opened[0], "start"], [opened.at(-1), "end"]]) {
        if (row && row.up === undefined && row.down === undefined && row.refold === undefined) row.refold = { gap: i, at };
      }
      rows.push(...out);
    } else if (op.t === "same") rows.push(same(op.o, op.n, op.ot, op.nt));
    else {
      const start = rows.length, kind = op.dels.length && op.adds.length ? "mod" : op.adds.length ? "add" : "del";
      const first = !hunkSeen.has(op.hunk);
      hunkSeen.add(op.hunk);
      const base = { change: kind, hunk: op.hunk, block: op.block };
      if (view === "split") {
        for (let k = 0; k < Math.max(op.dels.length, op.adds.length); k++) {
          rows.push({ ...base, left: op.dels[k] ?? null, right: op.adds[k] ?? null, pair: k < Math.min(op.dels.length, op.adds.length), first: first && k === 0 });
        }
      } else {
        op.dels.forEach((d, k) => rows.push({ ...base, old: d.n, new: null, text: d.text, mark: "-", twin: op.adds[k]?.text, first: first && k === 0 }));
        op.adds.forEach((a, k) => rows.push({ ...base, old: null, new: a.n, text: a.text, mark: "+", twin: op.dels[k]?.text, first: first && !op.dels.length && k === 0 }));
      }
      marks.push({ row: start, size: rows.length - start, kind, hunk: op.hunk });
    }
  });
  return { rows, marks };
}

export default class Diff extends View {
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
    const p = props() ?? {};
    this.files = p.files?.length ? p.files : [{ path: p.path, status: p.status, fresh: p.fresh, binary: p.binary }];
    this.index = Math.max(0, this.files.findIndex((f) => f.path === p.path));
    this.scroll = VirtualListScrollHandle.new();
    this.size = { w: 1100, h: 720, ...(shared(SIZE) ?? {}) };
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.menu = null; this.scrollX = 0; this.bodyWidth = 0; this.gutterChars = 3; this.rows = []; this.marks = []; this.stripHeight = 0; this.cursor = -1; this.confirm = null; this.note = null;
    this.load(cx);
    this.follow(cx);
  }

  file() { return { ...this.files[this.index], root: props()?.root, on: props()?.on, hasHead: props()?.hasHead, ...this.data?.live }; }

  // Reads the file again: on opening, on another file, on another whitespace choice, after a revert.
  // A quiet read (Git or the file changed) keeps the view as it is unless the diff itself changed.
  load(cx, quiet = false) {
    const p = props() ?? {}, file = this.files[this.index], ignore = IGNORES.find(([k]) => k === prefs().ignore)?.[2] ?? [];
    const loading = this.loading = {};
    if (!quiet) { this.data = null; this.note = "Loading…"; this.open = new Map(); this.cursor = -1; this.confirm = null; }
    cx.spawn(async (cx) => {
      try {
        const data = p.commit ? await loadCommitFile(p, file, ignore) : await loadFile(p, file, ignore);
        if (this.loading !== loading || (quiet && sameDiff(this.data, data))) return;
        if (quiet) { this.open = new Map(); this.cursor = -1; this.confirm = null; }
        this.data = data; this.note = data.note ?? null;
        if (data.hunks) {
          const { ops, blocks } = buildOps(data);
          this.ops = ops; this.blocks = blocks;
          this.longest = Math.max(0, ...ops.flatMap((op) => op.t === "change" ? [...op.dels, ...op.adds].map((l) => displayColumns(l.text)) : op.t === "same" ? [displayColumns(op.nt)] : []),
            ...(data.oldLines ?? []).slice(0, MAX_LINES).map(displayColumns));
          this.dropStalePicks(data.hunks);
        }
        this.layout();
      } catch (e) { if (this.loading === loading && (!quiet || !this.data)) this.note = `Cannot show this diff: ${e.message ?? e}`; }
      cx.notify();
    });
    cx.notify();
  }

  // A commit, a stage, a revert or an edit elsewhere changes what this diff shows: read again when
  // the file or Git's folder changes, and every 10 s for what the watch can't see (another machine,
  // a worktree whose Git folder lies outside the repository).
  follow(cx) {
    const { root, on, commit } = props() ?? {};
    // A commit never changes.
    if (!root || commit) return;
    cx.timer.every(10000, (cx) => this.load(cx, true));
    if (on) return;
    // Windows reports `\\?\D:\…` paths: compare them with forward slashes, no prefix, any case.
    const norm = (path) => path.replace(/\\/g, "/").replace(/^\/\/\?\//, "").replace(/\/+$/, "").toLowerCase();
    const top = norm(root), git = `${top}/.git/`;
    cx.spawn(async (cx) => {
      for (;;) {
        const paths = (await watchFolder(root)).map(norm), mine = norm(`${root}/${this.files[this.index].path}`);
        if (!paths.length) { await cx.sleep(1000); continue; }
        if (!paths.some((x) => x === top || x === mine || (x.startsWith(git) && !x.startsWith(`${git}objects/`)))) continue;
        // A commit writes several files: read once they settle.
        await cx.sleep(300);
        this.load(cx, true);
      }
    });
  }

  // Rows from the runs, again after a toolbar choice or an opened fold.
  layout() {
    if (!this.data?.hunks) { this.rows = []; this.marks = []; return; }
    const { rows, marks } = buildRows(this.ops, this.data, { ...prefs(), open: this.open });
    this.rows = rows.slice(0, MAX_LINES); this.marks = marks;
    const top = Math.max(0, ...this.rows.map((r) => Math.max(r.left?.n ?? 0, r.right?.n ?? 0, r.old ?? 0, r.new ?? 0)));
    this.gutterChars = Math.max(3, String(top).length);
  }

  setPref(key, value, cx) {
    const before = prefs();
    setShared(PREFS, { ...before, [key]: value });
    // Folding or unfolding everything starts over: lines opened by hand fold again too.
    if (key === "collapse") this.open = new Map();
    if (key === "ignore") this.load(cx);
    else { this.layout(); cx.notify(); }
  }

  // ── Picks: whole file or some hunks, shared with the Changes panel ──

  // A commit's diff is read only: nothing to pick or revert.
  canPick() { return !props()?.commit && lib.hunks.ownsPicks(props()?.root); }
  canSplit() { return this.canPick() && lib.hunks.splittable(this.file()) && prefs().ignore === "none" && Boolean(this.data?.hunks); }
  pick() { return lib.hunks.picksOf(props()?.root)[this.files[this.index].path]; }

  // Hunks picked before the file changed no longer match a hunk: forget them.
  dropStalePicks(hunks) {
    const pick = this.pick();
    if (!Array.isArray(pick) || !this.canSplit()) return;
    const keys = new Set(hunks.map((h) => h.key)), kept = pick.filter((k) => keys.has(k));
    if (kept.length !== pick.length) this.writePick(kept.length ? kept : undefined);
  }

  writePick(value) {
    const root = props()?.root, picks = { ...picksOf(root) }, path = this.files[this.index].path;
    if (value === undefined) delete picks[path];
    else picks[path] = value;
    lib.hunks.setPicks(root, picks);
  }

  toggleFile(cx) {
    if (!this.canPick()) return;
    this.writePick(this.pick() === true ? undefined : true);
    cx.notify();
  }

  hunkPicked(hunk) {
    const pick = this.pick();
    return pick === true || (Array.isArray(pick) && pick.includes(this.data.hunks[hunk].key));
  }

  // A file whose every hunk is picked is a ticked file; none picked, an unticked one.
  toggleHunk(hunk, cx) {
    const keys = this.data.hunks.map((h) => h.key), pick = this.pick();
    const set = new Set(pick === true ? keys : Array.isArray(pick) ? pick : []);
    const key = keys[hunk];
    set.has(key) ? set.delete(key) : set.add(key);
    this.writePick(set.size === keys.length ? true : set.size ? [...set] : undefined);
    cx.notify();
  }

  revert(hunk, cx) {
    const key = this.data.hunks[hunk].key, root = props()?.root, path = this.files[this.index].path;
    this.confirm = null; this.note = "Reverting…";
    cx.spawn(async (cx) => {
      try {
        if (!await lib.hunks.applyHunks(root, path, [key], { revert: true })) throw new Error("the file changed: look again");
        const pick = this.pick();
        if (Array.isArray(pick)) this.writePick(pick.filter((k) => k !== key).length ? pick.filter((k) => k !== key) : undefined);
        else if (pick === true) this.writePick(this.data.hunks.length > 1 ? this.data.hunks.map((h) => h.key).filter((k) => k !== key) : undefined);
        this.load(cx);
      } catch (e) { this.note = `Revert failed: ${e.message ?? e}`; cx.notify(); }
    });
    cx.notify();
  }

  // The grip's drag: the window follows the pointer, within a sensible size.
  resize(m, cx) {
    const r = this.resizing;
    if (!r) return;
    if (m.pressed_button !== "left") { this.resizing = null; setShared(SIZE, this.size); return; }
    const zoom = settings().zoom || 1;
    this.size = { w: Math.max(520, Math.round(r.w + (m.position.x - r.x) / zoom)), h: Math.max(320, Math.round(r.h + (m.position.y - r.y) / zoom)) };
    cx.notify();
  }

  // ── Moving around ──

  goBlock(step, cx) {
    if (!this.marks?.length) return;
    this.cursor = Math.min(this.marks.length - 1, Math.max(0, this.cursor + step));
    this.scroll.scroll_to_item(this.marks[this.cursor].row, "center");
    cx.notify();
  }

  goFile(step, cx) {
    const next = this.index + step;
    if (next < 0 || next >= this.files.length) return;
    this.index = next; this.scrollX = 0;
    this.load(cx);
  }

  // Sideways: a horizontal wheel (or Shift with the wheel) moves both sides together.
  pan(e, cx) {
    const dx = Math.abs(e.delta.x) > Math.abs(e.delta.y) ? e.delta.x : e.modifiers?.shift ? e.delta.y : 0;
    if (!dx) return;
    this.scrollX = Math.min(this.maxPan(settings().font_size ?? 13), Math.max(0, this.scrollX - dx));
    cx.stop_propagation();
    cx.notify();
  }

  // How far the text can move sideways: the longest line against a side's width.
  maxPan(size) { return Math.max(0, (this.longest ?? 0) * charWidth(size) + 40 - (this.halfWidth ?? 300)); }

  // The bar under a side's text, for a mouse with no sideways wheel: drag its thumb, or press the
  // bar beside it to move a page. Both sides move together, so both bars show the same place.
  panBar(t, size, side) {
    const width = Math.max(0, Math.floor(this.halfWidth ?? 0)), max = this.maxPan(size);
    const thumb = Math.min(width, Math.max(32, Math.round(width * width / (width + max)))), room = Math.max(1, width - thumb);
    const left = Math.round(Math.min(1, this.scrollX / max) * room), lit = Boolean(this.panDrag);
    return div().id(`pan-${side}`).w(width).h_full().flex_none().relative()
      .on_mouse_down("left", (e, cx) => {
        const x = (e.local_position?.x ?? (e.bounds ? e.position.x - e.bounds.x : 0)) / (settings().zoom || 1);
        const page = Math.max(40, width - 40) * (x < left ? -1 : 1);
        this.scrollX = Math.min(max, Math.max(0, this.scrollX + page));
        cx.stop_propagation(); cx.notify();
      })
      .child(div().id(`pan-thumb-${side}`).absolute().top(3).bottom(3).left(left).w(thumb).rounded(4)
        .bg(t.muted.slice(0, 7) + (lit ? "aa" : "55")).hover((s) => s.bg(t.muted.slice(0, 7) + "aa"))
        .on_mouse_down("left", (e, cx) => { this.panDrag = { x: e.position.x, from: this.scrollX, scale: max / room }; cx.stop_propagation(); cx.notify(); }));
  }

  dragPan(m, cx) {
    const d = this.panDrag;
    if (!d) return;
    if (m.pressed_button !== "left") { this.panDrag = null; cx.notify(); return; }
    const moved = (m.position.x - d.x) / (settings().zoom || 1) * d.scale;
    this.scrollX = Math.min(this.maxPan(settings().font_size ?? 13), Math.max(0, d.from + moved));
    cx.notify();
  }

  // ── Drawing ──

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 4; }

  // The column of numbers and tools, left to right, and where its tools sit. Side by side: the old
  // number by its text, the arrows and the box in the middle, the new number by its text. Unified:
  // arrows and box, then both numbers by the text.
  gutterLayout(size, view = prefs().view) {
    const g = this.gutter(size), pad = 3, gap = 4;
    if (view === "split") {
      const tool = 1 + pad + g + gap;
      return { width: tool + TOOL + gap + BOX + gap + g + pad + 1, tool, box: tool + TOOL + gap };
    }
    return { width: pad + TOOL + gap + BOX + gap + g + gap + g + pad + 1, tool: pad, box: pad + TOOL + gap };
  }

  // Zed's diff colors (measured from its One Dark): the old side red, the new side green. A changed
  // line gets a faint tint, its changed words a dark solid color, its number the bright color, and a
  // bar on its edge by the gutter marks it at a glance.
  colors() {
    return {
      del: { line: "#F1463A21", hit: "#6B0E1C", text: "#F1463A", bar: "#F1463AE6", mark: "#F1463A" },
      add: { line: "#73C99120", hit: "#2B5936", text: "#73C991", bar: "#73C991E6", mark: "#73C991" },
    };
  }

  // A line's text, its changed words marked when the toolbar asks for it.
  lineText(text, runs, hit) {
    const body = runs && hit
      ? h_flex().flex_none().children(runs.map((r) => div().flex_none().when(r.hit, (e) => e.bg(hit).rounded(2)).child(r.text)))
      : div().flex_none().child(text || " ");
    return h_flex().h_full().flex_none().items_center().pl(8).ml(-this.scrollX).child(body);
  }

  // Word runs are worked out the first time a row is drawn, and again when the choice changes.
  runs(row, highlight) {
    if (highlight !== "words" && highlight !== "chars") return null;
    if (row.runsFor !== highlight) {
      const chars = highlight === "chars";
      row.runsFor = highlight;
      if (row.pair) row.runs = wordRuns(row.left.text, row.right.text, chars);
      else if (row.twin !== undefined) row.runs = row.mark === "-" ? wordRuns(row.text, row.twin, chars)[0] : wordRuns(row.twin, row.text, chars)[1];
      else row.runs = null;
    }
    return row.runs;
  }

  // The revert arrows and the checkbox of a hunk, on its first changed row. A virtual list's rows
  // can't hold handlers: rowClick finds which one a click hit.
  hunkTools(row, t) {
    const split = this.canSplit() && row.first;
    const tool = split ? "revert" : row.up !== undefined ? "expand-up" : row.down !== undefined ? "expand-down" : row.refold ? "fold" : null;
    // Lit on hover: a pill behind it and the accent color.
    const revert = div().w(TOOL).h_full().flex_none().flex().items_center().justify_center()
      .when(Boolean(tool), (e) => e.child(div().id(`tool-${row.hunk ?? row.up ?? row.down ?? row.refold?.gap}`).w(TOOL).h(TOOL - 2).flex().items_center().justify_center()
        .rounded(5).cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.accent))
        .child(svg(icon(tool)).size(tool === "revert" ? 16 : 14))));
    const box = div().w(BOX).h_full().flex_none().flex().items_center().justify_center()
      .when(split, (e) => e.cursor_pointer().child(this.checkbox(`pick-${row.hunk}`, this.hunkPicked(row.hunk), null, t)));
    return [revert, box];
  }

  // A click on a row: a fold opens whole; ↑ and ↓ show more of it; in a hunk's first row, the arrows
  // ask to revert it and the box picks it. Where the press landed (pressX, across the body) says which.
  rowClick(index, cx) {
    const row = this.rows[index];
    if (!row) return;
    if (row.fold !== undefined) { this.open.set(row.fold, { all: true }); this.layout(); cx.notify(); return; }
    if (this.pressX == null) return;
    const size = settings().font_size ?? 13, at = this.gutterLayout(size);
    const x = this.pressX - (prefs().view === "split" ? this.halfWidth : 0);
    const onTool = x >= at.tool - 2 && x < at.tool + TOOL + 2, onBox = x >= at.box - 2 && x < at.box + BOX + 2;
    if (row.refold && onTool) {
      const before = this.rows.length, top = Math.floor(this.scroll.offset().y / rowHeight(size));
      this.open.delete(row.refold.gap);
      this.layout();
      // Folding from the last opened line takes lines from above it: keep the fold where it was.
      if (row.refold.at === "end") this.scroll.scroll_to_item(Math.max(0, top - (before - this.rows.length)), "top");
      cx.notify();
      return;
    }
    const gap = row.up ?? row.down;
    if (gap !== undefined && !(row.first && this.canSplit())) {
      if (!onTool) return;
      const more = this.open.get(gap) ?? { head: 0, tail: 0 }, before = this.rows.length;
      const top = Math.floor(this.scroll.offset().y / rowHeight(size));
      this.open.set(gap, row.up !== undefined ? { ...more, tail: more.tail + EXPAND } : { ...more, head: more.head + EXPAND });
      this.layout();
      // Lines shown above keep the row you clicked where it was.
      if (row.up !== undefined) this.scroll.scroll_to_item(top + this.rows.length - before, "top");
      cx.notify();
      return;
    }
    if (!row.first || !this.canSplit()) return;
    if (onTool) { this.confirm = row.hunk; cx.notify(); }
    else if (onBox) this.toggleHunk(row.hunk, cx);
  }

  // A line number, against its text's side; a changed line's number sits on its side's color.
  num(n, c, t, size, start = false) {
    return div().w(this.gutter(size)).h_full().flex_none().flex().items_center()
      .when(start, (e) => e.justify_start().pl(3)).when(!start, (e) => e.justify_end().pr(3))
      .text_color(c ? c.text : t.dim).when(Boolean(c), (e) => e.bg(c.line))
      .child(n == null ? "" : String(n));
  }

  splitRow(row, t, size, highlight, index) {
    const height = rowHeight(size), { del, add } = this.colors(), runs = row.pair ? this.runs(row, highlight) : null;
    // A side of a changed row is tinted, with its bar on the edge by the gutter. A side with no line
    // (the other side added or deleted lines) is striped.
    const side = (s, i, c) => {
      const lit = Boolean(row.change && s), bar = div().w(3).h_full().flex_none().bg(c.bar);
      return h_flex().flex_1().min_w(0).h_full().overflow_hidden()
        .when(lit && highlight !== "none", (e) => e.bg(c.line))
        .when(lit && i === 1, (e) => e.child(bar))
        .child(div().flex_1().min_w(0).h_full().overflow_hidden()
          .when(Boolean(s), (e) => e.child(this.lineText(s.text, runs?.[i], c.hit)))
          .when(!s && Boolean(row.change), (e) => e.child(this.hatch(index, t, size))))
        .when(lit && i === 0, (e) => e.child(bar));
    };
    const [revert, box] = this.hunkTools(row, t);
    return h_flex().w(this.bodyWidth).h(height).flex_none()
      .child(side(row.left, 0, del))
      .child(h_flex().w(this.gutterLayout(size, "split").width).h_full().flex_none().gap(4).items_center().px(3).bg(t.surface)
        .border_l(1).border_r(1).border_color(t.border)
        .child(this.num(row.left?.n, row.change && row.left ? del : null, t, size, true))
        .child(revert).child(box)
        .child(this.num(row.right?.n, row.change && row.right ? add : null, t, size)))
      .child(side(row.right, 1, add));
  }

  unifiedRow(row, t, size, highlight) {
    const height = rowHeight(size), { del, add } = this.colors(), c = row.mark === "-" ? del : row.mark === "+" ? add : null;
    const runs = row.twin !== undefined ? this.runs(row, highlight) : null;
    const [revert, box] = this.hunkTools(row, t);
    return h_flex().w(this.bodyWidth).h(height).flex_none()
      .child(h_flex().w(this.gutterLayout(size, "unified").width).h_full().flex_none().gap(4).items_center().px(3).bg(t.surface)
        .border_r(1).border_color(t.border)
        .child(revert).child(box)
        .child(this.num(row.old, row.mark === "-" ? del : null, t, size))
        .child(this.num(row.new, row.mark === "+" ? add : null, t, size)))
      .child(h_flex().flex_1().min_w(0).h_full().overflow_hidden().when(Boolean(c) && highlight !== "none", (e) => e.bg(c.line))
        .when(Boolean(c), (e) => e.child(div().w(3).h_full().flex_none().bg(c.bar)))
        .child(div().flex_1().min_w(0).h_full().overflow_hidden().child(this.lineText(row.text, runs, c?.hit))));
  }

  // Enough tiles of this width to cross a side.
  tiles(width) { return Array.from({ length: Math.ceil((this.halfWidth || 2000) / width) + 1 }, (_, k) => k); }

  // Hidden lines: a wavy line across each side, as JetBrains draws them, and how many in the
  // gutter. A click shows them all.
  foldRow(row, t, size) {
    const wave = () => h_flex().flex_1().min_w(0).h_full().items_center().overflow_hidden().px(8)
      .children(this.tiles(WAVE).map(() => svg(icon("wave")).w(WAVE).h(8).flex_none()));
    const gutter = h_flex().w(this.gutterLayout(size).width).h_full().flex_none().justify_center().items_center()
      .bg(t.surface).border_r(1).border_color(t.border).when(prefs().view === "split", (e) => e.border_l(1))
      .text_size(11).child(`${row.count} lines`);
    return h_flex().id(`fold-${row.fold}`).w(this.bodyWidth).h(rowHeight(size)).flex_none().cursor_pointer()
      .text_color(t.dim).hover((s) => s.text_color(t.muted))
      .when(prefs().view === "split", (e) => e.child(wave()).child(gutter).child(wave()))
      .when(prefs().view !== "split", (e) => e.child(gutter).child(wave()));
  }

  // A side with no line, because the other side added or deleted lines there: diagonal stripes, as
  // Zed draws them. Each row shifts the drawing by its place, so the stripes run on from row to row.
  hatch(index, t, size) {
    const shift = (index * rowHeight(size)) % HATCH;
    return h_flex().size_full().overflow_hidden().text_color(t.border).child(div().w(0).flex_none().ml(-shift))
      .children(this.tiles(STRIPES).map(() => svg(icon("hatch")).w(STRIPES).h(64).flex_none()));
  }

  // A tick box: ticked, unticked, or "some" (a dash) when only some hunks are picked.
  checkbox(id, state, onClick, t) {
    const on = state !== false;
    return div().id(id).w(14).h(14).flex_none().flex().items_center().justify_center().rounded(3).border_1()
      .border_color(on ? t.accent : t.dim).when(on, (e) => e.bg(t.accent)).cursor_pointer()
      // Lit on hover: the accent edge, and a tint inside.
      .hover((s) => on ? s.opacity(0.8) : s.border_color(t.accent).bg(t.accent + "40"))
      .when(Boolean(onClick), (e) => e.on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }))
      .when(on, (e) => e.child(svg(icon(state === "some" ? "minus" : "check")).size(11).text_color(t.solid_foreground ?? t.background)));
  }

  tool(t, id, name, enabled, onClick) {
    return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(5)
      .text_color(enabled ? t.muted : t.dim + "80")
      .when(enabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => onClick(cx)))
      .child(svg(icon(name)).size(14));
  }

  // Unified or side by side, as two icons like Zed's: the one in use is lit.
  viewToggle(t, view) {
    const one = (id) => div().id(`view-${id}`).size(22).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
      .text_color(view === id ? t.accent : t.dim).when(view === id, (e) => e.bg(t.selected))
      .hover((s) => s.text_color(view === id ? t.accent : t.foreground))
      .on_click((_e, cx) => this.setPref("view", id, cx))
      .child(svg(icon(`view-${id}`)).size(14));
    return h_flex().flex_none().gap(2).p(1).rounded(5).border_1().border_color(t.border).child(one("unified")).child(one("split"));
  }

  dropdown(t, id, options, value) {
    const label = options.find(([k]) => k === value)?.[1] ?? options[0][1];
    return Popover.new(`menu-${id}`).open(this.menu === id)
      .on_open_change((open, cx) => { this.menu = open ? id : null; cx.notify(); })
      .trigger(h_flex().id(`trigger-${id}`).h(24).px(8).gap(6).flex_none().items_center().rounded(5).border_1().border_color(t.border)
        .bg(t.background).text_size(11.5).cursor_pointer().hover((s) => s.bg(t.hover))
        .child(div().child(label)).child(svg(icon("chevron-down")).size(12).text_color(t.muted)))
      .content(v_flex().w(250).mt(4).p(4).gap(1).rounded(8).bg(t.popover ?? t.background).border_1().border_color(t.border).text_color(t.foreground)
        .children(options.map(([k, name]) => h_flex().id(`${id}-${k}`).h(26).px(8).gap(8).items_center().rounded(6).cursor_pointer()
          .when(k === value, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.menu = null; this.setPref(id, k, cx); })
          .child(div().w(14).flex_none().when(k === value, (e) => e.child(svg(icon("check")).size(12).text_color(t.accent))))
          .child(div().text_size(12).child(name)))));
  }

  // A bar button: a press on it must not start dragging the window.
  button(t, id, label, onClick) {
    return div().id(id).px(8).py(2).rounded(5).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(onClick)
      .child(label);
  }

  render(cx) {
    if (this.waiting) return div();
    const t = theme(), size = settings().font_size ?? 13, mono = settings().font_family ?? "JetBrains Mono";
    const { overlay, ...p } = props() ?? {};
    const { view, ignore, highlight, collapse } = prefs();
    const file = this.files[this.index], name = (file.path ?? "").split("/").pop();
    const split = view === "split", rows = this.rows ?? [], marks = this.marks ?? [];
    const picked = this.data?.hunks ? marks.filter((m) => this.hunkPicked(m.hunk)).length : 0;
    const stop = (e) => e.on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    const pickBox = this.canPick()
      ? this.checkbox("pick-file", lib.hunks.pickState(this.pick()), (cx) => this.toggleFile(cx), t)
      : null;
    const gutterWidth = this.gutterLayout(size).width;

    return v_flex().id("diff").min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(12)
      .when(!overlay || Boolean(p.fill), (e) => e.size_full())
      // In a window the diff sets its own size (the window fits it), so the grip can resize it, and a
      // press outside closes it.
      .when(Boolean(overlay), (e) => e.when(!p.fill, (e) => e.w(this.size.w).h(this.size.h))
        .on_mouse_down_out(() => { if (!this.resizing) closeOverlay(overlay); })
        .on_window_mouse_move((m, cx) => this.resize(m, cx))
        .on_window_mouse_up("left", () => { if (this.resizing) { this.resizing = null; setShared(SIZE, this.size); } }))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && overlay) { closeOverlay(overlay); cx.stop_propagation(); }
        else if (e.key === "f7") { this.goBlock(e.modifiers?.shift ? -1 : 1, cx); cx.stop_propagation(); }
      })
      // The window's own bar: the only part that drags it.
      .when(Boolean(overlay), (e) => e.child(h_flex().h(32).flex_none().px(12).gap(8).items_center().bg(t.surface).border_b(1).border_color(t.border)
        .child(svg(icon("file")).size(14).flex_none().text_color(t.muted))
        .child(div().min_w(0).truncate().font_semibold().child(name))
        .child(div().flex_none().text_color(t.dim).when(Boolean(p.commit), (e) => e.font_family(mono)).child(p.commit ? p.commit.short : "git diff"))
        .child(div().flex_1())
        .child(this.button(t, "keep", "↗ keep", () => { run("tab.new", { mod: "my-diff", name, props: { ...p, path: file.path } }); closeOverlay(overlay); }))
        .child(this.button(t, "close", "✕", () => closeOverlay(overlay)))))
      // The toolbar, as in JetBrains: differences, edit, files, then the view's choices.
      .child(stop(h_flex().id("toolbar").h(36).flex_none().px(8).gap(2).items_center().border_b(1).border_color(t.border)
        .child(this.tool(t, "prev-diff", "arrow-up", marks.length > 0 && this.cursor > 0, (cx) => this.goBlock(-1, cx)))
        .child(this.tool(t, "next-diff", "arrow-down", marks.length > 0 && this.cursor < marks.length - 1, (cx) => this.goBlock(1, cx)))
        // Will open the file for editing once the Files panel's behaviour is settled.
        .child(this.tool(t, "edit", "pencil", true, () => {}))
        .child(div().w(1).h(16).mx(4).bg(t.border))
        .child(this.tool(t, "prev-file", "arrow-left", this.index > 0, (cx) => this.goFile(-1, cx)))
        .child(this.tool(t, "next-file", "arrow-right", this.index < this.files.length - 1, (cx) => this.goFile(1, cx)))
        .child(div().w(1).h(16).mx(4).bg(t.border))
        .child(h_flex().gap(6).items_center()
          .child(this.viewToggle(t, view))
          .child(this.dropdown(t, "ignore", IGNORES, ignore))
          .child(this.dropdown(t, "highlight", HIGHLIGHTS, highlight)))
        .child(div().w(4))
        .child(this.tool(t, "collapse", collapse ? "unfold" : "fold", true, (cx) => this.setPref("collapse", !collapse, cx)))
        .child(div().flex_1())
        .child(div().flex_none().text_size(11.5).text_color(t.muted)
          .child(`${marks.length} ${marks.length === 1 ? "difference" : "differences"}${p.commit ? "" : `, ${picked} included`}`))))
      // Which version each side shows.
      .child(stop(h_flex().id("sides").h(28).flex_none().gap(0).items_center().text_size(11.5).border_b(1).border_color(t.border).bg(t.surface)
        .child(h_flex().flex_1().min_w(0).px(10).gap(6).items_center()
          .child(svg(icon("lock")).size(12).flex_none().text_color(t.dim))
          .child(div().flex_none().font_family(mono).text_color(t.foreground).child(this.data?.hash ?? "HEAD"))
          .child(div().min_w(0).truncate().text_color(t.muted).child(file.path ?? "")))
        .when(split, (e) => e.child(div().w(gutterWidth).flex_none()))
        .child(h_flex().when(split, (e) => e.flex_1()).when(!split, (e) => e.flex_none()).min_w(0).px(10).gap(8).items_center()
          .when(Boolean(pickBox), (e) => e.child(pickBox))
          .child(div().text_color(t.muted).when(Boolean(p.commit), (e) => e.font_family(mono).text_color(t.foreground)).child(p.commit ? p.commit.short : "Current version")))
        // Over the overview strip.
        .child(div().w(12).flex_none())))
      // The rows, one scroll for both sides, and the overview of where the differences are.
      .child(h_flex().id("diff-area").flex_1().min_h(0).relative()
        .child(v_flex().id("diff-body").flex_1().min_w(0).h_full().relative().font_family(mono).text_size(size)
          .on_mouse_down("left", (e, cx) => {
            const x = e.local_position?.x ?? (e.bounds ? e.position.x - e.bounds.x : null);
            this.pressX = x === null ? null : x / (settings().zoom || 1);
            cx.stop_propagation();
          })
          .on_scroll_wheel((e, cx) => this.pan(e, cx))
          .on_window_mouse_move((m, cx) => this.dragPan(m, cx))
          .on_window_mouse_up("left", () => { this.panDrag = null; })
          // A virtual list takes its width from a row, so rows get the body's width as a number.
          .on_size_change((s, cx) => {
            const width = Math.floor(s.width / (settings().zoom || 1));
            this.halfWidth = split ? (width - gutterWidth) / 2 : width - gutterWidth;
            if (width !== this.bodyWidth) { this.bodyWidth = width; cx.notify(); }
          })
          .child(v_virtual_list("diff-rows", rows.length, rowHeight(size), (i) => String(i),
            (range) => rows.slice(range.start, range.end).map((row, k) => row.fold !== undefined ? this.foldRow(row, t, size)
              : split ? this.splitRow(row, t, size, highlight, range.start + k) : this.unifiedRow(row, t, size, highlight)))
            .on_item_click((key, cx) => this.rowClick(Number(key), cx))
            .track_scroll(this.scroll).w_full().flex_1().min_h(0))
          .when(this.maxPan(size) > 0, (e) => e.child(h_flex().h(HBAR).w_full().flex_none()
            .when(split, (e) => e.child(this.panBar(t, size, "left")))
            .child(div().w(gutterWidth).h_full().flex_none().bg(t.surface).border_r(1).border_color(t.border).when(split, (e) => e.border_l(1)))
            .child(this.panBar(t, size, "right"))))
          .child(Scrollbar.vertical("diff-rows").viewport_from_layout().absolute().inset_0())
          .when(this.confirm !== null, (e) => e.child(h_flex().absolute().top(8).left(0).right(0).justify_center()
            .child(h_flex().px(12).py(6).gap(10).items_center().rounded(8).bg(t.popover ?? t.raised).border_1().border_color(t.border).text_size(12)
              .child(div().child("Revert this change to the HEAD version?"))
              .child(this.button(t, "revert-yes", "Revert", (_e, cx) => this.revert(this.confirm, cx)))
              .child(this.button(t, "revert-no", "Cancel", (_e, cx) => { this.confirm = null; cx.notify(); })))))
          .when(Boolean(this.note), (e) => e.child(div().absolute().bottom(6).left(12).text_size(11).text_color(t.dim).child(this.note))))
        .child(div().id("overview").w(12).h_full().flex_none().relative().bg(t.surface).border_l(1).border_color(t.border)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_size_change((s) => { const h = s.height / (settings().zoom || 1); if (Math.abs(h - this.stripHeight) > 1) { this.stripHeight = h; } })
          // A changed block shows half red, half green.
          .children(rows.length && this.stripHeight ? marks.map((m, i) => h_flex().id(`mark-${i}`).absolute().left(2).right(2).gap(1)
            .top(Math.floor(m.row / rows.length * this.stripHeight)).h(Math.max(3, Math.round(m.size / rows.length * this.stripHeight)))
            .cursor_pointer().on_click((_e, cx) => { this.cursor = i; this.scroll.scroll_to_item(m.row, "center"); cx.notify(); })
            .children((m.kind === "mod" ? ["del", "add"] : [m.kind]).map((k) => div().flex_1().h_full().rounded(1).bg(this.colors()[k].mark)))) : []))
        // Committed or reverted since it opened: the file is the HEAD version again.
        .when(Boolean(this.data?.clean), (e) => e.child(v_flex().absolute().inset_0().items_center().justify_center().gap(6).bg(t.background)
          .child(svg(icon("check")).size(28).text_color(this.colors().add.mark))
          .child(div().text_size(14).font_semibold().child("No changes"))
          .child(div().text_color(t.muted).child(`${file.path} matches HEAD${this.data.hash ? ` (${this.data.hash})` : ""}. Nothing left to commit here.`)))))
      // The branch, bottom right.
      .child(stop(h_flex().id("footer").h(24).flex_none().px(10).gap(6).items_center().justify_end().border_t(1).border_color(t.border)
        .text_size(11).text_color(t.muted)
        .when(Boolean(p.branch), (e) => e.child(svg(icon("git-branch")).size(12)).child(div().child(p.branch)))
        .when(Boolean(overlay) && !p.fill, (e) => e.child(div().id("grip").size(16).flex_none().mr(-6).flex().items_center().justify_center()
          .cursor_nwse_resize().text_color(t.dim).hover((s) => s.text_color(t.foreground))
          .on_mouse_down("left", (m, cx) => { this.resizing = { x: m.position.x, y: m.position.y, ...this.size }; cx.stop_propagation(); })
          .child(svg(icon("grip")).size(12))))));
  }
}
