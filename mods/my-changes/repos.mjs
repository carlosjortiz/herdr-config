// The repositories around a folder, for the changes panel's repository picker.
// Usage: node repos.mjs <folder>
// Prints { current, repos: [{ path, name }] }: `current` is the folder's own repository, and `repos`
// is that repository (or its devspace, when it sits in <devspace>/repos/), then every repository
// inside it, ignored or not.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const DEPTH = 4;
const SKIP = new Set(["node_modules", "target", "dist", "build", "vendor"]);

function toplevel(dir) {
  try {
    return path.resolve(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
  } catch {
    return null;
  }
}

// Repositories under `dir`, depth first, sorted by path. Hidden folders (.git, .orca worktrees) are skipped.
function nested(dir, depth, out) {
  if (depth > DEPTH) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries.filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name)).sort((a, b) => a.name.localeCompare(b.name))) {
    const child = path.join(dir, e.name);
    if (fs.existsSync(path.join(child, ".git"))) out.push(child);
    nested(child, depth + 1, out);
  }
  return out;
}

const current = toplevel(process.argv[2] ?? process.cwd());
if (!current) {
  process.stdout.write(JSON.stringify({ current: null, repos: [] }));
} else {
  // A code repository lives in <devspace>/repos/<name>: start from the devspace then, so its siblings show.
  const parent = path.basename(path.dirname(current)) === "repos" ? toplevel(path.dirname(path.dirname(current))) : null;
  const outer = parent ?? current;
  const repos = [outer, ...nested(outer, 1, [])].map((p) => ({ path: p.replaceAll("\\", "/"), name: path.basename(p) }));
  process.stdout.write(JSON.stringify({ current: current.replaceAll("\\", "/"), repos }));
}
