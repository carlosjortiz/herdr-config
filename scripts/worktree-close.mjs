#!/usr/bin/env node
// Close a worktree whose pull request merged: end its space in Herdr, then remove the checkout.
// The board runs it (config.json's onMerged in ~/.agent-board) when a task taken in a linked
// worktree reaches done by its merged pull request, and again every minute while it exits 1.
//
//   node ~/.config/herdr-app/scripts/worktree-close.mjs <folder> [--branch <b>] [--head <sha>] [--task <id>] [--pr <n>]
//
// worktree-sweep.mjs runs the same once a day over every worktree open in Herdr.
// Exit 0: removed, or nothing for it to do (no such folder, the main checkout, a locked worktree,
// another branch checked out there since, commits made after the merged pull request's --head). Exit 1: left as it is for now, try again:
//   - uncommitted changes, or commits that are on no remote (in a submodule too);
//   - an agent of its space is at work;
//   - a terminal of another space stands in the folder;
//   - git could not remove it.
// The branch is kept. What it did, and why it waits, goes to data/worktree-close/log.txt.

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const norm = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

// What closing the worktree at `path` means for Herdr's terminals ({ address, cwd, state, parent,
// labels, status } each, finished ones too): the spaces to close, the live terminals that end with
// them, those of them at work (`busy`; an agent whose main thread is free only reports its
// sub-agents), and the live terminals of other spaces standing in it (`foreign`).
// A space is the worktree's when every live pane terminal of it stands in the worktree; Herdr ends
// the terminals of a space that isn't shown, so with none live its finished ones say. `known` is the
// ids of the spaces that exist (finished terminals outlive theirs); null: any. A space Herdr hasn't
// shown since it started has no terminal at all: the folder it was made in says (`folders`,
// [{ id, folder }]; null: unknown).
export function decide(path, terminals, known = null, folders = null) {
  const root = norm(path);
  const within = (p) => norm(p) === root || norm(p).startsWith(root + "/");
  const inside = (t) => within(t.cwd);
  const live = terminals.filter((t) => t.state === "live");
  const byAddress = new Map(live.map((t) => [t.address, t]));
  const spaceOf = (t) => {
    for (let at = t, hops = 0; at && hops < 32; at = byAddress.get(at.parent), hops++) {
      if (at.labels?.["herdr.space"]) return at.labels["herdr.space"];
    }
    return null;
  };
  const panes = terminals.filter((t) => t.labels?.["herdr.space"] && (!known || known.includes(t.labels["herdr.space"])));
  const spaces = [...new Set(panes.filter(inside).map((t) => t.labels["herdr.space"]))].filter((id) => {
    const mine = panes.filter((t) => t.labels["herdr.space"] === id);
    const now = mine.filter((t) => t.state === "live");
    return (now.length ? now : mine).every(inside);
  });
  const withPanes = new Set(panes.map((t) => t.labels["herdr.space"]));
  for (const s of folders ?? []) {
    if (!withPanes.has(s.id) && !spaces.includes(s.id) && (!known || known.includes(s.id)) && s.folder && within(s.folder)) spaces.push(s.id);
  }
  const ends = live.filter((t) => spaces.includes(spaceOf(t)));
  const busy = ends.filter((t) => t.status?.state === "working" && t.labels?.main !== "free");
  const foreign = live.filter((t) => inside(t) && !spaces.includes(spaceOf(t)));
  const addresses = (list) => list.map((t) => t.address);
  return { spaces, ends: addresses(ends), busy: addresses(busy), foreign: addresses(foreign) };
}

export const run = (cmd, args, cwd) => {
  try {
    return { ok: true, out: execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout: 30_000 }).trim() };
  } catch (error) {
    return { ok: false, out: String(error.stderr || error.stdout || error.message).trim() };
  }
};
export const git = (cwd, ...args) => run("git", ["--no-optional-locks", ...args], cwd);

export function terminals(all = true) {
  const list = run("hc", ["ls", "--json", ...(all ? ["--all"] : [])]);
  if (!list.ok) return null;
  return JSON.parse(list.out).terminals.map((t) => {
    const one = run("hc", ["get", t.address, "--json"]);
    return one.ok ? JSON.parse(one.out) : null;
  }).filter((t) => t && !t.error);
}

// Why a checkout can't go yet: changes not committed, or commits on no remote. "" when it can.
function unsaved(dir, name) {
  const status = git(dir, "-c", "core.fsmonitor=false", "status", "--porcelain");
  if (!status.ok) return `git status failed in ${name}: ${status.out}`;
  if (status.out) return `${name} has uncommitted changes`;
  const ahead = () => git(dir, "rev-list", "--count", "HEAD", "--not", "--remotes");
  let count = ahead();
  if (count.ok && count.out !== "0") {
    git(dir, "fetch", "--quiet", "--all", "--prune");
    count = ahead();
  }
  if (!count.ok) return `git rev-list failed in ${name}: ${count.out}`;
  return count.out === "0" ? "" : `${name} has ${count.out} commit(s) that are on no remote`;
}

// The ids of the spaces Herdr has now; null when it can't be read.
export function knownSpaces() {
  try { return Object.keys(JSON.parse(readFileSync(join(homedir(), ".config", "herdr-app", "view.json"), "utf8")).spaces); } catch { return null; }
}

// The spaces Herdr has, each with the folder it was made in: [{ id, name, folder, machine }] (machine:
// set when it lives on another computer); null when it can't be read.
export function spaceFolders() {
  try {
    const file = join(process.env.LOCALAPPDATA ?? "", "herdr-core", "default", "docs.json");
    return JSON.parse(readFileSync(file, "utf8"))["herdr-app"].value.spaces.map(({ id, name, folder, machine }) => ({ id, name, folder, machine: machine ?? null }));
  } catch { return null; }
}

class Ended {
  constructor(code, message) { Object.assign(this, { code, message }); }
}

// Close the worktree holding `given`: { code, message }, code as this script exits. `opts.branch`:
// the branch it must still be on. `opts.head`: the commit of its merged pull request, which must
// hold every commit of the worktree. `opts.pr` is for the log.
export function closeWorktree(given, opts = {}) {
  try {
    return closing(given, opts);
  } catch (ended) {
    if (ended instanceof Ended) return { code: ended.code, message: ended.message };
    throw ended;
  }
}

function closing(given, opts) {
  const data = join(homedir(), ".config", "herdr-app", "data", "worktree-close");
  const stateFile = join(data, "state.json");
  const what = `${given}${opts.pr ? ` (PR #${opts.pr})` : ""}`;
  // One line per change of answer, not one per minute of waiting.
  const end = (code, message) => {
    let state = {};
    try { state = JSON.parse(readFileSync(stateFile, "utf8")); } catch {}
    if (state[norm(given)] !== message) {
      mkdirSync(data, { recursive: true });
      appendFileSync(join(data, "log.txt"), `${new Date().toISOString()} ${what}: ${message}\n`);
      if (code === 0) delete state[norm(given)];
      else state[norm(given)] = message;
      writeFileSync(stateFile, JSON.stringify(state));
    }
    throw new Ended(code, message);
  };

  if (!existsSync(given)) end(0, "no such folder, nothing to close");
  const top = git(given, "rev-parse", "--show-toplevel");
  if (!top.ok) end(0, "not a git checkout, nothing to close");
  const gitDir = git(top.out, "rev-parse", "--path-format=absolute", "--git-dir");
  const common = git(top.out, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (!gitDir.ok || !common.ok) end(1, `git rev-parse failed: ${gitDir.out || common.out}`);
  if (gitDir.out === common.out) end(0, "the repository's main checkout, left alone");
  const mainCheckout = resolve(common.out, "..");

  const branch = git(top.out, "rev-parse", "--abbrev-ref", "HEAD").out;
  if (opts.branch && branch !== opts.branch) end(0, `now on ${branch}, not ${opts.branch}: left alone`);
  const record = git(mainCheckout, "-c", "core.quotePath=false", "worktree", "list", "--porcelain").out
    .split(/\n\n+/).map((r) => r.split("\n")).find(([first]) => norm(first.replace(/^worktree /, "")) === norm(top.out));
  if (record?.some((field) => field === "locked" || field.startsWith("locked "))) end(0, "the worktree is locked, left alone");

  const head = git(top.out, "rev-parse", "HEAD").out;
  if (opts.head && head !== opts.head && !git(top.out, "merge-base", "--is-ancestor", head, opts.head).ok)
    end(0, `${branch} went on after its pull request merged: left alone`);

  const dirty = unsaved(top.out, "the worktree");
  if (dirty) end(1, dirty);
  const subs = git(top.out, "submodule", "foreach", "--quiet", "--recursive", "echo $displaypath");
  const submodules = subs.ok && subs.out ? subs.out.split("\n").map((s) => s.trim()).filter(Boolean) : [];
  for (const sub of submodules) {
    const why = unsaved(join(top.out, sub), `submodule ${sub}`);
    if (why) end(1, why);
  }

  const all = terminals();
  if (!all) end(1, "hc did not list the terminals");
  const plan = decide(top.out, all, knownSpaces(), spaceFolders());
  if (plan.busy.length) end(1, `an agent is at work there (${plan.busy.join(", ")})`);
  if (plan.foreign.length) end(1, `a terminal of another space stands in it (${plan.foreign.join(", ")})`);

  for (const id of plan.spaces) {
    const closed = run("herdr-app", ["do", "space.close", "--id", id, "--confirmed", "true"]);
    if (!closed.ok && !/no space/.test(closed.out)) end(1, `Herdr did not close space ${id}: ${closed.out}`);
  }
  // Closing a space queues the kills: wait for its programs to let go of the folder.
  const until = Date.now() + 15_000;
  const alive = () => (terminals(false) ?? []).some((t) => t.state === "live" && plan.ends.includes(t.address));
  while (plan.ends.length && alive()) {
    if (Date.now() > until) end(1, "the space's terminals haven't stopped yet");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  }

  // git refuses a worktree with submodules unless forced; they were checked above.
  const removed = git(mainCheckout, "worktree", "remove", ...(submodules.length ? ["--force"] : []), top.out);
  if (!removed.ok) end(1, `git worktree remove failed: ${removed.out}`);
  end(0, `removed${plan.spaces.length ? `, with its space` : ""}; branch ${branch} kept`);
}

function main() {
  const { values: opts, positionals } = parseArgs({
    allowPositionals: true,
    options: { branch: { type: "string" }, task: { type: "string" }, pr: { type: "string" }, head: { type: "string" } },
  });
  if (!positionals[0]) {
    console.error("worktree-close: give the worktree's folder.");
    process.exit(2);
  }
  const { code, message } = closeWorktree(positionals[0], opts);
  console.log(message);
  process.exit(code);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
