#!/usr/bin/env node
// Once a day (the scheduled task "herdr worktree sweep", 18:00): look at every worktree of the
// repositories open in Herdr (a space stands in the repository or in one of its worktrees), and
// close those whose pull request merged, as worktree-close.mjs does: end the space, remove the
// checkout, keep the branch. A worktree with no pull request is left alone. Then close the spaces
// whose folder is gone (a worktree removed by hand or by another tool leaves its space behind).
//
//   node ~/.config/herdr-app/scripts/worktree-sweep.mjs [--dry-run]
//
// --dry-run only says what it found. Each line: the worktree, its pull request, what happened.
// What it closes, and why one waits, goes to data/worktree-close/log.txt; the lines of the last
// run to data/worktree-close/sweep.txt (the scheduled task has no console).

import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closeWorktree, git, knownSpaces, run, spaceFolders, terminals } from "./worktree-close.mjs";

// The folders the pane terminals of Herdr's spaces stand in (finished ones too: Herdr ends the
// terminals of a space that isn't shown), each once. `known`: the ids of the spaces that exist; null: any.
// `folders` ([{ id, folder }]): where each space was made, for the spaces with no terminal yet.
export function openFolders(all, known = null, folders = null) {
  const seen = new Map();
  for (const t of all) {
    const space = t.labels?.["herdr.space"];
    if (!space || !t.cwd || (known && !known.includes(space))) continue;
    const key = String(t.cwd).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    if (!seen.has(key)) seen.set(key, t.cwd);
  }
  for (const s of folders ?? []) {
    if (!s.folder || (known && !known.includes(s.id))) continue;
    const key = String(s.folder).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    if (!seen.has(key)) seen.set(key, s.folder);
  }
  return [...seen.values()];
}

// The spaces left behind by a folder that is gone: on this computer, made in a folder that no longer
// exists while its drive does (a drive that isn't plugged in says nothing), and with no live terminal.
export function orphans(folders, all, known = null, exists = existsSync) {
  const live = new Set(all.filter((t) => t.state === "live").map((t) => t.labels?.["herdr.space"]));
  return (folders ?? []).filter((s) => s.folder && !s.machine && (!known || known.includes(s.id)) && !live.has(s.id)
    && !exists(s.folder) && exists(parse(s.folder).root));
}

// Every linked worktree of the repositories holding `folders`, with a space or without:
// [{ top, branch }], each once. Not a main checkout, not a detached HEAD, not a bare one.
function worktrees(folders) {
  const repos = new Set(), found = [];
  for (const folder of folders) {
    const common = git(folder, "rev-parse", "--path-format=absolute", "--git-common-dir");
    if (!common.ok || repos.has(common.out.toLowerCase())) continue;
    repos.add(common.out.toLowerCase());
    const list = git(folder, "-c", "core.quotePath=false", "worktree", "list", "--porcelain");
    if (!list.ok) continue;
    for (const record of list.out.split(/\n\n+/).slice(1)) {
      const field = (name) => record.split("\n").find((line) => line.startsWith(name + " "))?.slice(name.length + 1);
      const top = field("worktree"), branch = field("branch")?.replace(/^refs\/heads\//, "");
      if (top && branch) found.push({ top, branch });
    }
  }
  return found;
}

function main() {
  const dry = process.argv.includes("--dry-run");
  const lines = [`${new Date().toISOString()}${dry ? " (dry run)" : ""}`];
  const say = (line) => {
    lines.push(line);
    console.log(line);
  };
  const all = terminals();
  if (!all) say("hc did not list the terminals");
  for (const { top, branch } of all ? worktrees(openFolders(all, knownSpaces(), spaceFolders())) : []) {
    const asked = run("gh", ["pr", "list", "--head", branch, "--state", "all", "--limit", "1", "--json", "number,state,headRefOid"], top);
    let pr = null;
    try { pr = asked.ok ? JSON.parse(asked.out)[0] ?? null : null; } catch {}
    const name = `${top} [${branch}]`;
    if (!asked.ok) say(`${name}: gh could not say (${asked.out.split("\n")[0]})`);
    else if (!pr) say(`${name}: no pull request`);
    else if (pr.state !== "MERGED") say(`${name}: PR #${pr.number} ${pr.state.toLowerCase()}`);
    else if (dry) say(`${name}: PR #${pr.number} merged, would close`);
    else say(`${name}: PR #${pr.number} merged, ${closeWorktree(top, { branch, head: pr.headRefOid, pr: String(pr.number) }).message}`);
  }
  const data = join(homedir(), ".config", "herdr-app", "data", "worktree-close");
  mkdirSync(data, { recursive: true });
  // After the worktrees: the spaces they closed are gone from the list by now.
  for (const s of all ? orphans(spaceFolders(), terminals() ?? all, knownSpaces()) : []) {
    const name = `space ${s.name || s.id} (${s.folder})`;
    if (dry) { say(`${name}: its folder is gone, would close`); continue; }
    const closed = run("herdr-app", ["do", "space.close", "--id", s.id, "--confirmed", "true"]);
    const result = closed.ok ? "its folder is gone, closed" : `its folder is gone, Herdr did not close it: ${closed.out.split("\n")[0]}`;
    say(`${name}: ${result}`);
    appendFileSync(join(data, "log.txt"), `${new Date().toISOString()} ${name}: ${result}\n`);
  }
  writeFileSync(join(data, "sweep.txt"), lines.join("\n") + "\n");
  process.exit(all ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
