// A branch against its remote, shared by the Changes panel, the git graph (mods/my-graph), the tab bar
// (mods/my-tabs) and the Spaces sidebar (mods/my-spaces): where it stands (commits to pull and to
// push), its pull request, the remote actions, and their buttons; and an operation git stopped half
// way (a merge, rebase, cherry-pick or revert) with its bar.

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec, readTextFile, setShared } from "herdr";
import { prIcon, checksIcon, prWords } from "./github.js";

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

// The pull request of each repository's branch, as { pr, at }: `pr` is { number, url, state, checks }
// (see github.js) with the `issue` it closes ({ number, url } or null), null when the branch has none, and
// `at` when gh was last asked. Shared "prs.changed" tells a view that didn't ask that one changed.
export const prs = globalThis[Symbol.for("herdr.myChanges.prs")] ??= new Map();
export const prKey = (root, branch) => `${root}\n${branch}`;
export const prOf = (root, branch) => prs.get(prKey(root, branch))?.pr ?? null;

// A branch with no pull request yet, or one whose checks still run, is asked about again this soon, so
// a new one or their result shows up about when it comes; any other waits for the fetch's pace.
const PR_SOON = 30 * 1000;
export function prDue(root, branch) {
  const asked = prs.get(prKey(root, branch));
  return Date.now() - (asked?.at ?? 0) >= (asked?.pr && asked.pr.checks !== "pending" ? FETCH_EVERY : PR_SOON);
}

// Asks gh for the branch's pull request and keeps it in `prs`; whether it changed. When gh can't tell,
// the one known stays.
export async function askPr(root, on, branch) {
  const key = prKey(root, branch), known = prOf(root, branch);
  prs.set(key, { pr: known, at: Date.now() });
  const pr = await branchPr(root, on).catch(() => known);
  prs.set(key, { pr, at: Date.now() });
  const changed = JSON.stringify(pr) !== JSON.stringify(known);
  if (changed) setShared("prs.changed", Date.now());
  return changed;
}

async function branchPr(root, on) {
  const r = await exec("gh", ["pr", "view", "--json", "number,url,state,isDraft,statusCheckRollup,closingIssuesReferences"], { cwd: root, on, timeout: 30000 });
  if (r.code !== 0) {
    if (/no pull requests found/i.test(r.stderr)) return null;
    throw new Error(r.stderr.trim() || "gh could not read the pull request");
  }
  const { number, url, state, isDraft, statusCheckRollup, closingIssuesReferences: [closes] = [] } = JSON.parse(r.stdout);
  return { number, url, state: state === "OPEN" && isDraft ? "draft" : state.toLowerCase(), checks: rollup(statusCheckRollup),
    issue: closes ? { number: closes.number, url: closes.url } : null };
}

// One word for a pull request's checks, from gh's list: a check that ran again counts by its last run,
// and one failure is enough. Null with no checks.
const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const RUNNING = new Set(["PENDING", "EXPECTED"]);
export function rollup(list) {
  const last = new Map();
  for (const c of list ?? []) {
    const name = `${c.workflowName ?? ""}/${c.name ?? c.context}`, seen = last.get(name);
    if (!seen || Date.parse(c.startedAt) >= Date.parse(seen.startedAt)) last.set(name, c);
  }
  // A check run says whether it ended and how; a commit status only has its state.
  const ends = [...last.values()].map((c) => (c.status && c.status !== "COMPLETED" ? "PENDING" : c.conclusion || c.state));
  if (!ends.length) return null;
  if (ends.some((e) => !PASSED.has(e) && !RUNNING.has(e))) return "failure";
  return ends.some((e) => RUNNING.has(e)) ? "pending" : "success";
}

// A board task's pull request ({ number, url, state } with GitHub's own state) as the others here. The
// board knows no draft nor checks: those come from `prs` when a panel or the sidebar asked about it.
export function taskPr(pr) {
  const state = pr.state?.toLowerCase() ?? null;
  const known = state === "open" || !state ? [...prs.values()].find((e) => e.pr?.url === pr.url)?.pr : null;
  return known ?? { number: pr.number, url: pr.url, state, checks: null };
}

// The last thing a person wrote on a board task's pull request (a comment or a review), else on its issue:
// { from: "PR #252", who, at, text }, or null when nobody did. Bots don't count: their reviews say nothing
// of why it was closed. Throws when gh can't tell.
export async function lastComment(task) {
  const places = [task.pr && [`PR #${task.pr.number}`, task.pr.url], task.issue && [`issue #${task.issue.number}`, task.issue.url]].filter((p) => p?.[1]);
  if (!places.length) return null;
  const nodes = "(last: 20) { nodes { bodyText createdAt author { __typename login } } }";
  const query = `query { ${places.map(([, url], i) => `p${i}: resource(url: ${JSON.stringify(url)}) { ... on PullRequest { comments${nodes} reviews${nodes} } ... on Issue { comments${nodes} } }`).join(" ")} }`;
  const r = await exec("gh", ["api", "graphql", "-f", `query=${query}`], { timeout: 30000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "gh could not read the comments");
  const data = JSON.parse(r.stdout).data;
  for (const [i, [from]] of places.entries()) {
    const said = [...(data[`p${i}`]?.comments?.nodes ?? []), ...(data[`p${i}`]?.reviews?.nodes ?? [])]
      .filter((c) => c.bodyText.trim() && c.author?.__typename !== "Bot")
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
    if (said) return { from, who: said.author?.login ?? "ghost", at: Date.parse(said.createdAt), text: said.bodyText.trim() };
  }
  return null;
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

// Why an arrow shows red wherever it shows: the pull would conflict, or a pull must come before the push.
const blocked = (action, sync) => (action === "pull" ? sync.conflict : sync.behind > 0);

// An arrow and its count as a button, for the tab bar (my-tabs) and the Spaces sidebar (my-spaces):
// green, red when blocked or once its action failed (git's error is then its tooltip); the icon moves
// while the action runs. `run`: { action } while one runs, { action, error } after one failed. The
// caller sizes it, guards against a second run, and gives the hover color that suits what lies behind.
export function syncChip({ action, sync, run, size, hover, t, onAction }) {
  const count = action === "pull" ? sync.behind : sync.ahead;
  const error = run?.action === action ? run.error : null, idle = !run || Boolean(run.error);
  const why = blocked(action, sync) ? (action === "pull" ? " · the pull would conflict" : " · pull first") : "";
  const color = error || why ? t.ansi1 : t.ansi2;
  return h_flex().id("sync-" + action).flex_none().gap(3).items_center().text_color(color)
    .tooltip(error ?? `${REMOTE[action].name} ${count} ${count === 1 ? "commit" : "commits"}${why}`)
    .when(idle, (e) => e.cursor_pointer().hover((st) => st.bg(hover)))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onAction(action, cx); })
    .child(div().relative().flex_none()
      .when(!idle && run.action === action, (e) => e.loop(...REMOTE[action].motion))
      .child(svg(`mods/my-changes/icons/${action}.svg`).size(size).text_color(color)))
    .child(div().child(String(count)));
}

// The buttons, shown only when there is something to do: pull when the remote has commits you lack,
// push when you have commits it lacks (publish when the branch has no upstream yet), and its PR once
// it has one, by the icon of its state and of checks that failed or still run. The arrows take the
// colors of the chips in the tab bar and the Spaces sidebar. `icon(name)` is the path of an icon in the
// calling mod's folder: pull, push.
export function syncButtons({ sync, pr, syncing, busy, icon, t, onAction }) {
  const idle = !syncing && !busy;
  const button = (action, mark, label) => h_flex().id("remote-" + action).h(24).px(6).gap(3).flex_none().items_center().rounded(6)
    .text_size(11.5).text_color(syncing === action ? t.foreground : t.muted)
    .when(idle, (e) => e.cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground)))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => onAction(action, cx))
    .child(div().relative().flex_none()
      .when(syncing === action, (e) => e.loop(...REMOTE[action].motion))
      .child(mark))
    .child(div().child(label));
  const arrow = (name, color) => svg(icon(name)).size(13).when(Boolean(color), (e) => e.text_color(color));
  const checks = pr ? checksIcon(pr, 12) : null;
  return h_flex().flex_none().gap(2).items_center()
    .when(Boolean(sync?.behind), (e) => e.child(button("pull", arrow("pull", blocked("pull", sync) ? t.ansi1 : t.ansi2), String(sync.behind))))
    .when(Boolean(sync?.ahead), (e) => e.child(button("push", arrow("push", blocked("push", sync) ? t.ansi1 : t.ansi2), String(sync.ahead))))
    .when(Boolean(sync && !sync.upstream && !sync.isMain), (e) => e.child(button("publish", arrow("push"), "Publish")))
    .when(Boolean(sync?.upstream && !sync.isMain && pr), (e) => e.child(button("pr", prIcon(pr, 13), "PR")
      .tooltip(`${prWords(pr)} · open in the browser`).when(Boolean(checks), (b) => b.child(checks))));
}

// What a stopped operation is called, the file git keeps while it lasts, and how to go on or back.
const OPS = [
  { kind: "rebase", file: "rebase-merge/head-name", name: "Rebase", next: ["rebase", "--continue"], back: ["rebase", "--abort"] },
  { kind: "rebase", file: "rebase-apply/head-name", name: "Rebase", next: ["rebase", "--continue"], back: ["rebase", "--abort"] },
  { kind: "merge", file: "MERGE_HEAD", name: "Merge", next: ["commit", "--no-edit"], back: ["merge", "--abort"] },
  { kind: "cherry-pick", file: "CHERRY_PICK_HEAD", name: "Cherry-pick", next: ["cherry-pick", "--continue"], back: ["cherry-pick", "--abort"] },
  { kind: "revert", file: "REVERT_HEAD", name: "Revert", next: ["revert", "--continue"], back: ["revert", "--abort"] },
];

// The operation stopped half way, if any: { kind, name, next, back, conflicts } (next and back: the
// git arguments that go on and abort; conflicts: the files still unmerged). Null when none is.
export async function ongoing(root, on) {
  const dir = await exec("git", ["rev-parse", "--absolute-git-dir"], { cwd: root, on });
  if (dir.code !== 0) return null;
  const gitDir = dir.stdout.trim();
  for (const op of OPS) {
    if (await readTextFile(`${gitDir}/${op.file}`, { on }).catch(() => null) === null) continue;
    const u = await exec("git", [...READ, "diff", "--name-only", "--diff-filter=U"], { cwd: root, on });
    return { ...op, conflicts: u.code === 0 ? u.stdout.split(/\r?\n/).filter(Boolean) : [] };
  }
  return null;
}

// The bar of a stopped operation: what it is, its conflicts, Continue (once none is left) and
// Abort. `abortLabel` lets a caller ask before aborting by changing the button's word.
export function opBar({ op, t, onContinue, onAbort, abortLabel = "Abort" }) {
  const n = op.conflicts.length;
  const button = (id, label, enabled, color, onClick) => div().id(id).flex_none().px(8).py(2).rounded(5).text_size(12)
    .text_color(enabled ? color ?? t.foreground : t.dim)
    .when(enabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(onClick))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .child(label);
  return h_flex().min_h(34).flex_none().px(12).py(4).gap(8).items_center().bg(`${t.ansi3}1f`).border_b(1).border_color(t.border).text_size(12.5)
    .child(div().flex_none().font_semibold().child(`${op.name} in progress`))
    .child(div().min_w(0).flex_1().truncate().text_color(n ? t.ansi1 : t.muted)
      .child(n ? `${n} conflicted ${n === 1 ? "file" : "files"}: ${op.conflicts.join(", ")}` : "No conflicts left"))
    .child(button("op-continue", "Continue", !n, null, (_e, cx) => onContinue(cx)))
    .child(button("op-abort", abortLabel, true, abortLabel === "Abort" ? null : t.ansi1, (_e, cx) => onAbort(cx)));
}
