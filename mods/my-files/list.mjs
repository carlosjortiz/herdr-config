// node list.mjs <folder>: the Files panel's listing on Windows, as JSON [{ name, dir }], .git left out,
// at most 501 entries. A link is a folder only when its target is one, so a dangling link reads as a file.
// It replaced a PowerShell listing that spent about a second starting up (node: about 50 ms).
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const folder = process.argv[2];
const isFolder = (entry) => {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try { return statSync(join(folder, entry.name)).isDirectory(); } catch { return false; }
};
try {
  const out = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    out.push({ name: entry.name, dir: isFolder(entry) });
    if (out.length > 500) break;
  }
  process.stdout.write(JSON.stringify(out));
} catch (e) {
  process.stderr.write(e.code === "ENOENT" ? "No such folder" : e.code === "EACCES" || e.code === "EPERM" ? "Access denied" : String(e.message ?? e));
  process.exit(1);
}
