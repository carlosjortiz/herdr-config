// Reading a file as text and showing it as code: shared by the code and Markdown viewers.
// An editor made with a source is editable: Ctrl+S writes it back (save), and a reload
// keeps the same editor (carryEditor) so the cursor and scroll stay where they were.
import { Editor, EditorState } from "gpui-base";
import { readTextFile, writeTextFile, exec, theme, settings, window } from "herdr";
import { GONE, withoutBom, readFailure, tooLong, wholeLines } from "../text-file.js";
import { programs } from "../programs.js";
import { systemOf } from "../system.js";

const LIMIT = 400000;
const HEAD = 4 * 1024 * 1024; // more than LIMIT characters in any encoding; readTextFile stops at 1 MiB
const BOM = String.fromCharCode(0xfeff);

function checked(text) {
  if (text === null) throw new Error(GONE);
  if (text.includes("\0")) throw new Error("Binary file · no text preview");
  return withoutBom(text);
}

const failure = (e) => { throw new Error(readFailure(String(e?.message ?? e))); };

export async function readText(file, on) {
  return checked(await readTextFile(file, { on }).catch(failure));
}

/** The text and the file's exact content (`disk`), which a save must still find there. */
export async function readFull(file, on) {
  const disk = await readTextFile(file, { on }).catch(failure);
  return { text: checked(disk), disk };
}

/** For a view that can cut: a file over Herdr's read limit comes back as its head. Resolves { text, cut, disk }. */
export async function readLongText(file, on) {
  let long = false;
  const disk = await readTextFile(file, { on }).catch((e) => {
    if (tooLong(String(e?.message ?? e))) { long = true; return null; }
    failure(e);
  });
  if (!long) return { text: checked(disk), cut: false, disk };
  const r = await exec(...programs(systemOf(window()?.platform, on, settings()?.wsl)).head(file, HEAD), { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot read this file");
  return { text: checked(wholeLines(r.stdout)), cut: true, disk: null };
}

// Whether long lines wrap: the person's last choice, kept across restarts, for
// every editor made from then on.
const WRAP = "my-file-preview.wrap", wrapped = new WeakMap();
const wrapping = () => localStorage.getItem(WRAP) === "true";
export const wraps = (editor) => wrapped.get(editor) ?? false;

// The file behind an editable editor:
//   file      where it saves
//   disk      the file's content as last read or written: a save must still find it there
//   text      what the editor held then, so an edit that returns to it is clean again
//   bom, crlf how the file is written, kept on save
//   dirty     edits not saved yet
//   external  the file's new content when it changed on disk under unsaved edits
const docs = new WeakMap();
const NL = String.fromCharCode(10);
export const docOf = (editor) => (editor && docs.get(editor)) || null;

/** The UTF-16 range of line `line` (1-based) of `text`; past the end, its last line. */
function lineRange(text, line) {
  let start = 0;
  for (let n = 1; n < line; n++) {
    const next = text.indexOf(NL, start);
    if (next < 0) break;
    start = next + 1;
  }
  const end = text.indexOf(NL, start);
  return { start, end: end < 0 ? text.length : end };
}

/**
 * Selects line `line` (1-based) of `editor` and shows it in the top quarter of a view `height` px
 * tall. The editor scrolls only as far as a selection needs, so a line below the view would land
 * on its bottom row: a line further down is selected first, and the line itself a frame later.
 */
export function goToLine(editor, line, height, cx) {
  const text = editor.value(), rows = Math.max(1, Math.floor(height / ((settings().font_size ?? 13) * 1.65)));
  editor.set_selected_range(lineRange(text, line + rows - 1 - Math.floor(rows / 4)));
  cx.spawn(async (cx) => {
    await cx.sleep(30);
    editor.set_selected_range(lineRange(text, line));
    cx.notify();
  });
}

function track(doc, editor, disk) {
  Object.assign(doc, { disk, bom: disk.startsWith(BOM), crlf: disk.includes("\r\n"), text: editor.value(), dirty: false, external: null });
}

/** `source`: { file, disk } for an editable editor; none, or a text cut at LIMIT, is read-only. */
export function codeState(text, language, source = null) {
  const t = theme(), wrap = wrapping(), cut = text.length > LIMIT, editable = Boolean(source?.disk != null) && !cut;
  const editor = EditorState.new({ language, readonly: !editable, soft_wrap: wrap,
    value: cut ? text.slice(0, LIMIT) + "\n… (file truncated)" : text,
    font_family: settings().font_family, font_size: settings().font_size ?? 13,
    syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
  wrapped.set(editor, wrap);
  if (editable) {
    const doc = { file: source.file };
    track(doc, editor, source.disk);
    docs.set(editor, doc);
    editor.on("change", (_e, cx) => {
      const dirty = editor.value() !== doc.text;
      if (dirty !== doc.dirty) { doc.dirty = dirty; cx.notify(); }
    });
  }
  return editor;
}

/**
 * The editor of `previous` for the state a reload makes, or null when it had none that edits.
 * Clean, it takes the file's new text; with unsaved edits it keeps them and records the new
 * content as `external`. The preview hands it from `previous` to the new state.
 */
export function carryEditor(previous, text, disk) {
  const editor = previous?.editor, doc = docOf(editor);
  if (!doc || disk == null) return null;
  if (disk === doc.disk) doc.external = null;
  else if (doc.dirty) doc.external = disk;
  else { editor.set_value(text); track(doc, editor, disk); }
  return editor;
}

/** Writes the editor back. `over`: replace what changed on disk (doc.external) instead of refusing. */
export async function save(editor, over = false) {
  const doc = docOf(editor);
  if (!doc) return;
  const value = editor.value();
  const body = doc.crlf ? value.replace(/\r?\n/g, "\r\n") : value;
  const content = (doc.bom ? BOM : "") + body;
  await writeTextFile(doc.file, content, over && doc.external != null ? doc.external : doc.disk)
    .catch((e) => { throw new Error(/stale|changed|match/i.test(String(e?.message ?? e)) ? "The file changed on disk since it was opened" : String(e?.message ?? e)); });
  Object.assign(doc, { disk: content, text: value, dirty: editor.value() !== value, external: null });
}

/** Drops unsaved edits for the file's content on disk now. */
export function revert(editor) {
  const doc = docOf(editor);
  if (!doc) return;
  const disk = doc.external ?? doc.disk;
  editor.set_value(withoutBom(disk));
  track(doc, editor, disk);
}

/** Wrap on or off from now on, state.editor included, keeping its text and selection. */
export function toggleWrap(state) {
  const wrap = !wraps(state.editor);
  localStorage.setItem(WRAP, String(wrap));
  if (!state.editor) return;
  state.editor.set_soft_wrap(wrap);
  wrapped.set(state.editor, wrap);
}

export const codeView = (state) => Editor.new(state).flex_1().min_h(0);
