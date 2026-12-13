// The git work behind the graph's menus: running a command so its failure reads well, and what is
// in progress (a merge, rebase, cherry-pick or revert stopped on conflicts) with how to go on or back.

import { exec, readTextFile } from "herdr";

// Runs git and answers its output; throws git's own error line (the fatal or error one, else the
// last), without the hints around it. No editor ever opens: git takes the message it has.
export async function git(root, on, args, timeout = 120000) {
  const r = await exec("git", ["-c", "core.editor=true", ...args], { cwd: root, on, timeout });
  if (r.code === 0) return r.stdout;
  const lines = (r.stderr || r.stdout).trim().split(/\r?\n/);
  throw new Error(lines.filter((l) => /^(fatal|error):/.test(l)).pop() ?? lines.pop() ?? `git ${args[0]} failed`);
}

// What a stopped operation is called, the file git keeps while it lasts, and how to go on or back.
const OPS = [
  { kind: "rebase", file: "rebase-merge/head-name", name: "Rebase", next: ["rebase", "--continue"], back: ["rebase", "--abort"] },
  { kind: "rebase", file: "rebase-apply/head-name", name: "Rebase", next: ["rebase", "--continue"], back: ["rebase", "--abort"] },
  { kind: "merge", file: "MERGE_HEAD", name: "Merge", next: ["commit", "--no-edit"], back: ["merge", "--abort"] },
  { kind: "cherry-pick", file: "CHERRY_PICK_HEAD", name: "Cherry-pick", next: ["cherry-pick", "--continue"], back: ["cherry-pick", "--abort"] },
  { kind: "revert", file: "REVERT_HEAD", name: "Revert", next: ["revert", "--continue"], back: ["revert", "--abort"] },
];

// The operation stopped half way, if any: { kind, name, next, back, conflicts } (conflicts: the
// files still unmerged). Null when none is.
export async function ongoing(root, on) {
  const dir = await exec("git", ["rev-parse", "--absolute-git-dir"], { cwd: root, on });
  if (dir.code !== 0) return null;
  const gitDir = dir.stdout.trim();
  for (const op of OPS) {
    if (await readTextFile(`${gitDir}/${op.file}`, { on }).catch(() => null) === null) continue;
    const u = await exec("git", ["diff", "--name-only", "--diff-filter=U"], { cwd: root, on });
    return { ...op, conflicts: u.code === 0 ? u.stdout.split(/\r?\n/).filter(Boolean) : [] };
  }
  return null;
}
