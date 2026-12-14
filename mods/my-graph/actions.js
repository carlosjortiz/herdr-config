// The git work behind the graph's menus: running a command so its failure reads well.

import { exec } from "herdr";

// Runs git and answers its output; throws git's own error line (the fatal or error one, else the
// last), without the hints around it. No editor ever opens: git takes the message it has.
export async function git(root, on, args, timeout = 120000) {
  const r = await exec("git", ["-c", "core.editor=true", ...args], { cwd: root, on, timeout });
  if (r.code === 0) return r.stdout;
  const lines = (r.stderr || r.stdout).trim().split(/\r?\n/);
  throw new Error(lines.filter((l) => /^(fatal|error):/.test(l)).pop() ?? lines.pop() ?? `git ${args[0]} failed`);
}
