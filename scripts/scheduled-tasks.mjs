#!/usr/bin/env node
// Start the backlog tasks whose schedule is due (`board schedule`), each with the agent, model and
// place its schedule names. my-brand runs this when its look at the board finds one due, so a task
// starts while herdr is open, and one that came due while it was closed starts when it opens.
//
//   node ~/.config/herdr-app/scripts/scheduled-tasks.mjs [--dry-run]
//
// For each due task: `board fire` takes it out of its schedule (a repeating task stays, with its next
// time, and a copy starts), so a second run at the same moment finds nothing; then create-task.mjs
// starts what was fired, in the background. A start that fails leaves the fired task in the backlog,
// to start by hand: it is not tried again.
//
// Prints one JSON object per line:
//   { due: { task, title, at } }                  with --dry-run, and nothing changes
//   { started: { task, from, title, path } }      `from`: the scheduled task (itself, or the one it repeats)
//   { failed: { task, from, title, output } }
// and appends the same lines, dated, to data/scheduled-tasks/log.txt.

import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BOARD = "D:/personal/agent-plugins/board/board.mjs";
const BOARD_SESSION = "herdr-scheduler";
const LOG = join(HERE, "..", "data", "scheduled-tasks", "log.txt");

const node = (args, cwd) => execFileSync(process.execPath, args, { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "pipe"] });
const events = (text) => String(text ?? "").split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

function emit(event) {
  const line = JSON.stringify(event);
  process.stdout.write(line + "\n");
  try {
    mkdirSync(dirname(LOG), { recursive: true });
    appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

// Run create-task.mjs for a fired task and give its last event: { done } or what stopped it.
function start(id, task) {
  const args = [join(HERE, "create-task.mjs"), "--task", id, "--folder", task.cwd, "--background"];
  const where = task.schedule.where ?? "worktree";
  if (where === "worktree" && !task.schedule.repo) {
    // The folder's only repository; with several, the schedule has to name one.
    const repos = events(node([join(HERE, "create-task.mjs"), "--repos", "--folder", task.cwd])).find((e) => e.repos)?.repos ?? [];
    if (repos.length !== 1) return { error: { output: repos.length ? `${task.cwd} has ${repos.length} repositories: the schedule has to name one` : `${task.cwd} has no git repository: schedule it to run in the space` } };
    args.push("--repo", repos[0].path);
  }
  let out;
  try {
    out = node(args, task.cwd);
  } catch (error) {
    out = String(error.stdout || "") || JSON.stringify({ error: { output: String(error.stderr || error.message) } });
  }
  return events(out).findLast((e) => e.done || e.error || e.ask || e.exists) ?? { error: { output: "create-task printed no result" } };
}

function main() {
  const dry = process.argv.includes("--dry-run");
  const now = Date.now();
  const due = JSON.parse(node([BOARD, "agents", "--cwd", "*"])).tasks
    .filter((t) => t.stage === "backlog" && t.schedule && t.schedule.at <= now)
    .sort((a, b) => a.schedule.at - b.schedule.at);
  for (const task of due) {
    if (dry) {
      emit({ due: { task: task.id, title: task.title, at: task.schedule.at } });
      continue;
    }
    let fired;
    try {
      fired = /fired #\d+ as #(\d+)/.exec(node([BOARD, "fire", task.id, "--session", BOARD_SESSION], task.cwd))?.[1];
    } catch {
      continue; // another run fired it, or it is no longer due
    }
    if (!fired) continue;
    const base = { task: fired, from: task.id, title: task.title };
    let last;
    try {
      last = start(fired, task);
    } catch (error) {
      last = { error: { output: String(error.stderr || error.message) } };
    }
    if (last.done) emit({ started: { ...base, path: last.done.path } });
    else emit({ failed: { ...base, output: last.error ? [last.error.label, last.error.output].filter(Boolean).join(" ") : last.ask ? `the branch ${last.ask.branch} exists already` : `a worktree already has ${last.exists.branch}` } });
  }
}

main();
