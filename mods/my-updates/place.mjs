// Putting a downloaded program in its place, for the agents that come as a zip with one .exe in it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// Windows' own tar reads zips, whatever the file is called. Git Bash's, which may come first in PATH, doesn't.
const TAR = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");

// Take `name` out of `zip` into `folder`, emptied first; returns where it is.
export function unpack(zip, name, folder) {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const r = spawnSync(TAR, ["-xf", zip, "-C", folder, name], { encoding: "utf8", windowsHide: true });
  const file = join(folder, name);
  if (r.status !== 0 || !existsSync(file)) throw new Error(`could not unpack ${name}: ${(r.stderr || r.error?.message || "").trim()}`);
  return file;
}

// Put `fresh` where `exe` is, or will be. Windows lets a running program be renamed, not replaced: the
// old one steps aside under a name of its own, and goes now or, still running, at a later update.
export function swapIn(exe, fresh) {
  const folder = dirname(exe), aside = `${basename(exe)}.old.`;
  mkdirSync(folder, { recursive: true });
  const old = existsSync(exe) ? join(folder, `${aside}${Date.now()}`) : null;
  if (old) renameSync(exe, old);
  try { renameSync(fresh, exe); } catch (error) {
    if (old) renameSync(old, exe);
    throw error;
  }
  for (const name of readdirSync(folder)) {
    if (name.startsWith(aside)) try { rmSync(join(folder, name), { force: true }); } catch {}
  }
}
