#!/usr/bin/env node
// Make a git worktree the way Herdr's New worktree dialog (my-worktree) does,
// then open it as a space in the sidebar, nested under its repo.
//
//   node ~/.config/herdr-app/scripts/worktree.mjs <branch> [options]
//
//   --in repo|global|<folder>  where it goes (default repo):
//                              repo   <repo>/.worktrees/<branch>
//                              global <worktrees.directory>/<repo>/<branch> (settings.json, default ~/.herdr/worktrees)
//                              folder <folder>/<branch>
//   --repo <dir>               a folder inside the repo (default: the current folder)
//   --no-space                 only make the worktree
//   --focus                    show the new space (default: open it without switching to it)
//   --argv '["claude"]'        the space's first tab runs this program
//   --task "<message>"         and gets this first message
//
// Prints { path, branch, created, space } as JSON. A branch that exists is
// checked out; a new one starts from the repo folder's HEAD.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { slug, folderFor } from "../mods/my-worktree/paths.js";

const fail = (message) => {
  console.error(`worktree: ${message}`);
  process.exit(1);
};

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    in: { type: "string", default: "repo" },
    repo: { type: "string", default: process.cwd() },
    "no-space": { type: "boolean", default: false },
    focus: { type: "boolean", default: false },
    argv: { type: "string" },
    task: { type: "string" },
  },
});
const branch = positionals[0]?.trim();
if (!branch || positionals.length > 1) fail("give one branch name: worktree.mjs <branch> [--in repo|global|<folder>]");

const git = (args, cwd = opts.repo) => {
  try {
    return { ok: true, out: execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim() };
  } catch (error) {
    return { ok: false, out: String(error.stderr || error.message).trim() };
  }
};

const top = git(["rev-parse", "--show-toplevel"]);
if (!top.ok) fail(top.out);
const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
if (!common.ok) fail(common.out);
const main = common.out.endsWith("/.git") ? common.out.slice(0, -5) : common.out;
const parts = main.split("/"), bare = parts.at(-1) === ".bare";
const name = bare ? parts.at(-2) : parts.at(-1);
const root = bare ? parts.slice(0, -1).join("/") : main;

const settings = (() => {
  try { return JSON.parse(readFileSync(join(homedir(), ".config", "herdr-app", "settings.json"), "utf8")); } catch { return {}; }
})();
const place = opts.in === "repo" || opts.in === "global" ? opts.in : "custom";
let folder;
try {
  folder = folderFor(place, { root, name, global: settings?.worktrees?.directory, custom: opts.in, userHome: homedir() });
} catch (error) {
  fail(error.message);
}
const path = `${folder}/${slug(branch)}`;

if (place === "repo" && !git(["check-ignore", "-q", ".worktrees/x"], root).ok)
  console.error(`worktree: .worktrees/ isn't in ${name}'s .gitignore: its checkout will show it as untracked.`);

const exists = git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], main).ok;
const add = git(exists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, "HEAD"], top.out);
if (!add.ok) fail(add.out);

let space = null;
if (!opts["no-space"]) {
  const args = { folder: path, focus: opts.focus };
  if (opts.argv) {
    try { args.argv = JSON.parse(opts.argv); } catch { fail(`--argv must be a JSON list, like '["claude"]'.`); }
  }
  if (opts.task) args.task = opts.task;
  try {
    space = JSON.parse(execFileSync("herdr-app", ["do", "space.new", JSON.stringify(args)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })).space ?? null;
  } catch (error) {
    console.error(`worktree: made ${path}, but Herdr didn't open its space: ${String(error.stdout || error.stderr || error.message).trim()}`);
  }
}
console.log(JSON.stringify({ path, branch, created: !exists, space }, null, 2));
