// Generated from mods/my-changes/remote.js by scripts/sync-remote.py: edit that file.
// A branch against its remote, shared by the Changes panel and the git graph (mods/my-graph): where it
// stands (commits to pull and to push), its pull request, the remote actions, and their buttons.

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec } from "herdr";

// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie).
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];

// Where the branch stands against its remote, from what git already knows (no fetch): the commits
// to push (ahead) and to pull (behind), whether it has an upstream, and whether it is the main branch.
// With commits to pull, also whether the pull would conflict: an uncommitted file (in dirty, the
// repo-relative paths) that the remote also changed, or, when both sides have commits, a merge that
// conflicts (git merge-tree exits 1, and touches neither the work tree nor the index).
export async function branchSync(root, on, branch, dirty = []) {
  const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
  const main = await git(["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]);
  const name = main.code === 0 ? main.stdout.trim().replace(/^origin\//, "") : null;
  const isMain = name ? branch === name : branch === "main" || branch === "master";
  const counts = await git(["rev-list", "--left-right", "--count", "HEAD...@{u}"]);
  if (counts.code !== 0) return { upstream: false, ahead: 0, behind: 0, conflict: false, isMain };
  const [ahead, behind] = counts.stdout.trim().split(/\s+/).map(Number);
  let conflict = false;
  if (behind > 0 && dirty.length > 0) {
    const theirs = await git(["diff", "--name-only", "HEAD...@{u}"]);
    const changed = new Set(theirs.code === 0 ? theirs.stdout.split("\n").filter(Boolean) : []);
    conflict = dirty.some((path) => changed.has(path));
  }
  if (!conflict && behind > 0 && ahead > 0) {
    conflict = (await git(["merge-tree", "--write-tree", "--name-only", "--no-messages", "HEAD", "@{u}"])).code === 1;
  }
  return { upstream: true, ahead, behind, conflict, isMain };
}

// When each repository last fetched, so the pull count learns about new commits on the remote.
// Kept across panels and folder changes: one quiet fetch per repository every five minutes.
export const fetchedAt = globalThis[Symbol.for("herdr.myChanges.fetchedAt")] ??= new Map();
export const FETCH_EVERY = 5 * 60 * 1000;

// The pull request of each repository's branch, asked of gh at the fetch's pace and at once on a branch
// not asked yet: { url, at }, url null when the branch has none (or gh can't tell).
export const prs = globalThis[Symbol.for("herdr.myChanges.prs")] ??= new Map();
export const prKey = (root, branch) => `${root}\n${branch}`;
export async function branchPr(root, on) {
  const r = await exec("gh", ["pr", "view", "--json", "url"], { cwd: root, on, timeout: 30000 });
  return r.code === 0 ? JSON.parse(r.stdout).url ?? null : null;
}

// The remote actions: how the icon moves while one runs (the arrow goes the way the commits travel;
// the PR icon, with no way to go, pulses), and the name in an error.
export const REMOTE = {
  pull: { motion: ["top", { from: -2, to: 2, period: 700 }], name: "Pull" },
  push: { motion: ["top", { from: 2, to: -2, period: 700 }], name: "Push" },
  publish: { motion: ["top", { from: 2, to: -2, period: 700 }], name: "Publish" },
  pr: { motion: ["opacity", { from: 0.3, to: 1, period: 900 }], name: "PR" },
};

// Pull (fast-forward only: a branch that went its own way fails and says so), push, publish the
// branch to its remote, or open its PR in the browser. Throws with git's own error line.
export async function runRemote(action, { root, on, branch }) {
  const run = async (command, args, timeout = 120000) => {
    const r = await exec(command, args, { cwd: root, on, timeout });
    if (r.code === 0) return r;
    // Git adds hints around the error: keep the fatal or error line, else the last one.
    const lines = (r.stderr || r.stdout).trim().split(/\r?\n/);
    throw new Error(lines.filter((l) => /^(fatal|error):/.test(l)).pop() ?? lines.pop());
  };
  if (action === "pull") await run("git", ["pull", "--ff-only"]);
  else if (action === "push") await run("git", ["push"]);
  else if (action === "publish") {
    const remotes = (await run("git", ["remote"])).stdout.split(/\r?\n/).filter(Boolean);
    const name = remotes.includes("origin") ? "origin" : remotes[0];
    if (!name) throw new Error("this repository has no remote");
    await run("git", ["push", "-u", name, branch]);
  } else if (action === "pr") await run("gh", ["pr", "view", "--web"], 30000);
  if (action !== "pr") fetchedAt.set(root, Date.now());
}

// The buttons, shown only when there is something to do: pull when the remote has commits you lack,
// push when you have commits it lacks (publish when the branch has no upstream yet), and its PR once
// it has one. The arrows take the colors of the Changes button in the tab bar (my-tabs): pull is red
// when it would conflict, push is red while a pull must come first.
// `icon(name)` is the path of an icon in the calling mod's folder: pull, push, pull-request.
export function syncButtons({ sync, pr, syncing, busy, icon, t, onAction }) {
  const idle = !syncing && !busy;
  const button = (action, iconName, label, color) => h_flex().id("remote-" + action).h(24).px(6).gap(3).flex_none().items_center().rounded(6)
    .text_size(11.5).text_color(syncing === action ? t.foreground : t.muted)
    .when(idle, (e) => e.cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground)))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => onAction(action, cx))
    .child(div().relative().flex_none()
      .when(syncing === action, (e) => e.loop(...REMOTE[action].motion))
      .child(svg(icon(iconName)).size(13).when(Boolean(color), (e) => e.text_color(color))))
    .child(div().child(label));
  return h_flex().flex_none().gap(2).items_center()
    .when(Boolean(sync?.behind), (e) => e.child(button("pull", "pull", String(sync.behind), sync.conflict ? t.ansi1 : t.ansi2)))
    .when(Boolean(sync?.ahead), (e) => e.child(button("push", "push", String(sync.ahead), sync.behind ? t.ansi1 : t.ansi2)))
    .when(Boolean(sync && !sync.upstream && !sync.isMain), (e) => e.child(button("publish", "push", "Publish")))
    .when(Boolean(sync?.upstream && !sync.isMain && pr), (e) => e.child(button("pr", "pull-request", "PR")));
}
