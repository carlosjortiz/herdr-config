// Generated from mods/my-changes/hunks.js by scripts/sync-hunks.py: edit that file.
// A file's diff against HEAD in hunks, and the picks the Changes panel commits: whole files ticked
// in the panel, or some hunks of a file picked in the diff window (mods/my-diff).

import { exec, readTextFile, writeTextFile, appHome, shared, setShared } from "herdr";

// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie).
const READ = ["--literal-pathspecs", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];

// A hunk is named by its lines, not by where it starts, so the name holds while lines above it change.
function hunkKey(lines) {
  let hash = 0x811c9dc5;
  for (const line of lines) {
    for (let i = 0; i < line.length; i++) hash = Math.imul(hash ^ line.charCodeAt(i), 0x01000193);
    hash = Math.imul(hash ^ 10, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

// `git diff` text of one file: the header lines, then hunks of
// { key, header, lines, oldStart, oldCount, newStart, newCount } with lines still prefixed.
export function parseDiff(text) {
  const all = text.split("\n");
  if (all.at(-1) === "") all.pop();
  const head = [], hunks = [], seen = new Map();
  let hunk = null;
  for (const line of all) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (m) {
      hunk = { header: line, lines: [], oldStart: +m[1], oldCount: m[2] === undefined ? 1 : +m[2], newStart: +m[3], newCount: m[4] === undefined ? 1 : +m[4] };
      hunks.push(hunk);
    } else if (hunk) hunk.lines.push(line);
    else head.push(line);
  }
  for (const h of hunks) {
    const key = hunkKey(h.lines), n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    h.key = n ? `${key}.${n}` : key;
  }
  return { head, hunks };
}

// The file's diff against HEAD. `ignore` holds whitespace flags (-w, --ignore-space-at-eol, ...).
// One line of context keeps nearby changes in separate hunks; the window and the commit must agree
// on it, since a hunk's name comes from its lines.
export async function fileDiff({ root, on, path, ignore = [] }) {
  const args = [...READ, "diff", "HEAD", "--no-ext-diff", "--no-textconv", "--no-color", "-U1", ...ignore, "--", path];
  const r = await exec("git", args, { cwd: root, on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "git diff failed");
  return parseDiff(r.stdout);
}

// Whether hunks of this file can be picked and reverted one by one: a tracked text file changed in
// place, on this machine (patches are written to a local file).
export const splittable = (file) => file.status === "M" && file.hasHead && !file.binary && !file.fresh && !file.on;

// Applies the hunks named by `keys` from the file's current diff: to the index (stage), or reversed
// to the file itself (revert). Returns how many hunks it applied.
export async function applyHunks(root, path, keys, { revert = false } = {}) {
  const { head, hunks } = await fileDiff({ root, on: null, path });
  const picked = hunks.filter((h) => keys.includes(h.key));
  if (!picked.length) return 0;
  const patch = [...head, ...picked.flatMap((h) => [h.header, ...h.lines])].join("\n") + "\n";
  const file = `${appHome()}/data/my-changes/hunks.patch`;
  await writeTextFile(file, patch, await readTextFile(file));
  try {
    const r = await exec("git", ["apply", revert ? "-R" : "--cached", "--whitespace=nowarn", file], { cwd: root });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
  } finally {
    // Leave the file small: the next write compares against what it holds.
    await writeTextFile(file, "", patch).catch(() => {});
  }
  return picked.length;
}

// What the panel commits: { [path]: true } for a ticked file, { [path]: [key, …] } for picked hunks.
// Shared, so the diff window ticks the same boxes. Picks belong to one repository at a time.
const PICKS = "my-changes.picks";

// Whether picks made for this repository would keep the panel's: false while it shows another one.
export function ownsPicks(root) {
  const picks = shared(PICKS);
  return !picks || picks.root === root;
}

export function picksOf(root) {
  const picks = shared(PICKS);
  return picks && picks.root === root ? picks.files : {};
}

export function setPicks(root, files) {
  setShared(PICKS, { root, files });
}

// Drops the picks of files that are no longer changed, and every pick of another repository.
export function keepPicks(root, paths) {
  const picks = shared(PICKS), files = picks?.root === root ? picks.files : {};
  const kept = Object.fromEntries(Object.entries(files).filter(([path]) => paths.has(path)));
  if (picks?.root !== root || Object.keys(kept).length !== Object.keys(files).length) setPicks(root, kept);
}

// The box of a file: ticked, unticked, or "some" when only some hunks are picked.
export function pickState(pick) {
  return pick === true ? true : Array.isArray(pick) && pick.length ? "some" : false;
}
