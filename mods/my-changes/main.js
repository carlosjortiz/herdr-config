import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, InputState, Input, Scrollbar, Popover } from "gpui-base";
import { agents, appHome, spaces, panes, focused, exec, readTextFile, writeTextFile, watchFolder, theme, settings, window, props, shared, setShared, openOverlay } from "herdr";

// The code several mods use lives in mods/my-brand/lib, which publishes it on this object: a mod can't
// import another mod's files. `rev` is set once it is there.
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

// The `board` CLI knows which Claude Code session runs in a terminal and when it started.

// The agent you look at: the one in the focused pane, else the
// most recent one in the active tab, then in the space.
function agentTerminal() {
  const f = focused(), space = spaces().find((s) => s.active), list = agents();
  const here = f?.terminal ? list.find((a) => a.address === f.terminal) : null;
  if (here) return here.address;
  const mine = space ? list.filter((a) => a.space === space.id).sort((a, b) => (b.tab === f?.tab) - (a.tab === f?.tab) || b.seq - a.seq) : [];
  return mine[0]?.address ?? null;
}

// The commits on the current branch since that agent's session started, newest first.
// Returns { commits } or { note } when there is no session to measure from.
async function sessionCommits(cwd, root, on) {
  const terminal = agentTerminal();
  if (on || !terminal) return { commits: [], note: "Focus an agent pane to see its session's commits" };
  let d;
  try {
    d = await lib.board.boardRead("view", { cwd, terminal });
  } catch (e) {
    return { commits: [], note: String(e?.message ?? e) };
  }
  const startedAt = d.sessions?.find((s) => s.id === d.current?.sessionId)?.startedAt;
  if (!startedAt) return { commits: [], note: "No session found for this agent" };
  const since = new Date(startedAt).toISOString().slice(0, 19) + "Z";
  const log = await exec("git", [...READ, "log", "--format=%h%x00%s%x00%ct", "--since=" + since, "HEAD"], { cwd: root, on });
  if (log.code !== 0) return { commits: [], note: "No commits yet" };
  const commits = log.stdout.split("\n").filter(Boolean).map((line) => {
    const [hash, subject, time] = line.split("\0");
    return { hash, subject, at: Number(time) * 1000 };
  });
  return { commits, startedAt };
}

function age(ms) {
  if (ms < 60000) return "now";
  if (ms < 3600000) return Math.floor(ms / 60000) + "m";
  if (ms < 86400000) return Math.floor(ms / 3600000) + "h";
  return Math.floor(ms / 86400000) + "d";
}

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
// The icon color of each kind of change: new green, modified yellow, deleted red, a merge conflict purple.
// It depends only on the kind, never on the numbers.
const KIND = { A: (t) => t.ansi2, M: (t) => t.ansi3, D: (t) => t.ansi1, U: (t) => t.ansi5 };

// The entries of `git status --porcelain -z` output the panel shows, and their paths.
const shownEntries = (statusOut) => statusOut.split("\0").filter(Boolean).slice(0, 1000);
const changedPaths = (statusOut) => shownEntries(statusOut).map((entry) => entry.slice(3));

// The changed files of a repository from its `git status --porcelain -z` output, with their line counts.
async function changedFiles(root, on, statusOut) {
  const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
  const entries = statusOut.split("\0").filter(Boolean), shown = shownEntries(statusOut);
  const tracked = shown.some(entry => !entry.startsWith("??"));
  const hasHead = tracked && (await git(["rev-parse", "--verify", "HEAD"])).code === 0;
  const stats = {};
  const results = !tracked ? [] : hasHead ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])] : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
  for (const result of results) {
    if (result.code !== 0) throw new Error(result.stderr);
    for (const entry of result.stdout.split("\0")) {
      const [a, d, ...parts] = entry.split("\t");
      if (!parts.length) continue;
      const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0 };
      stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
    }
  }
  const files = [];
  for (const entry of shown) {
    const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
    const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
    const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
    const stat = stats[path] ?? { add: 0, del: 0 };
    files.push({ path, status: s, fresh, ...stat });
  }
  // Git does not diff a file it does not track yet: count its lines, the way Git counts a new file
  // (every line added). A binary or unreadable file gets no numbers.
  await Promise.all(files.filter((f) => f.fresh).map(async (f) => {
    const text = await readTextFile(`${root}/${f.path}`, { on }).catch(() => null);
    if (text === null || text.includes("\0")) { f.binary = true; return; }
    f.add = text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
  }));
  return { files, limited: entries.length > 1000, hasHead };
}

// A repository's line totals, for the picker.
async function repoTotals(root, on) {
  const status = await exec("git", [...READ, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
  if (status.code !== 0) return null;
  const { files } = await changedFiles(root, on, status.stdout);
  return { add: files.reduce((n, f) => n + f.add, 0), del: files.reduce((n, f) => n + f.del, 0) };
}

// Finds the repositories the picker offers: see repos.mjs.
const REPOS = appHome().replace(/[\\/]+$/, "") + "/mods/my-changes/repos.mjs";
// Asks Claude for the commit message of the picks, which it reads from PICKS (message.mjs).
const MESSAGE = appHome().replace(/[\\/]+$/, "") + "/mods/my-changes/message.mjs";
const PICKS = appHome().replace(/[\\/]+$/, "") + "/data/my-changes/message-picks.json";
// How the generated message shows: the cover's rows fade out one after another, `step` ms apart.
const REVEAL = { rows: 4, step: 140, fade: 320 };

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];

export default class Changes extends View {
  // The shared code (lib) comes with my-brand: a view made before it has loaded waits for it.
  init(props, cx) {
    if (lib.rev) return this.setup(props, cx);
    this.waiting = true;
    cx.spawn(async (cx) => {
      while (!lib.rev) await cx.sleep(50);
      await this.setup(props, cx);
      this.waiting = false;
      cx.notify();
    });
  }

  setup(_props, cx) {
    // The ticked files and picked hunks are shared (hunks.js), so the diff window ticks the same boxes.
    this.branch = null; this.sync = null; this.op = null; this.picking = false; this.repoTotals = new Map();
    // Folders whose files are hidden: a click on a folder's row folds or unfolds it.
    this.folded = new Set();
    // The file row under the pointer: its discard button shows.
    this.hovered = null;
    this.files = []; this.commits = []; this.commitsNote = null; this.message = ""; this.handle = cx.focus_handle();
    // The commit message: several lines. Amend is a tick box beside the buttons (only shown for now).
    this.input = TextareaState.new({ placeholder: "Commit message", rows: 4 });
    this.amend = false;
    // The branch picker's search: typing filters the branches, Enter picks the highlighted row.
    this.branching = false; this.branches = null; this.branchQuery = ""; this.branchAt = 0;
    this.branchInput = InputState.new({ placeholder: "Find or create a branch" });
    this.branchInput.on("change", (_e, cx) => { this.branchQuery = this.branchInput.value(); this.branchAt = 0; cx.notify(); });
    this.branchInput.on("submit", (_e, cx) => this.switchBranch(this.branchRows()[this.branchAt], cx));
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    // Enter only breaks the line. Ctrl+Enter commits.
    this.input.on("submit", (e, cx) => { if (e.secondary) this.commit(cx); });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  // The changes of the repository you look at, its commits to push and to pull, and where it is (so
  // the tab bar can pull and push it), for the Changes button and the chips beside it in the tab bar
  // (my-tabs). Null outside a repository. Set only when they change, since setting re-renders every mod.
  shareTotals(files) {
    const totals = files ? {
      files: files.length, add: files.reduce((n, f) => n + f.add, 0), del: files.reduce((n, f) => n + f.del, 0),
      ahead: this.sync?.ahead ?? 0, behind: this.sync?.behind ?? 0, conflict: Boolean(this.sync?.conflict),
      root: this.root, on: this.on ?? null, branch: this.branch,
    } : null;
    if (JSON.stringify(totals) !== JSON.stringify(shared("changes.totals") ?? null)) setShared("changes.totals", totals);
  }

  refreshIfDue(cx) {
    // The panel can be hidden behind another one: follow the focus here too, so the totals stay current.
    if (key() !== this.context?.key) { this.refresh(cx); return; }
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (this.loading || this.busy) return;
    const now = Date.now();
    // What the folder watch saw shows even while the window is in the background (a commit made
    // from another window); the timed poll waits for the window.
    if (context.dirtyAt && now >= context.watchAt) this.refresh(cx, false, true);
    else if (active && (context.catchUp || now >= context.pollAt)) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  // One visit to a folder: results from an earlier visit to the same folder are stale too.
  current(context) {
    return this.context === context && key() === context.key;
  }

  refresh(cx, force = false, background = false) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.context?.watch?.pending?.cancel();
      this.context = { key: next, on, dirtyAt: 0 }; this.root = null; this.files = []; this.commits = []; this.commitsNote = null; this.branch = null; this.sync = null; this.op = null;
      this.message = ""; this.input.set_value(""); this.error = null; this.note = null; this.limited = false;
      this.loading = false; this.hovered = null;
    }
    // A load left behind in another folder (a slow git, a read that never ends) must not hold this one.
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading || this.busy) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting || background,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        // The repositories the picker offers, found once per folder: the folder's own one is picked first.
        if (!context.repos) {
          const found = on ? null : await exec("node", [REPOS, cwd], { timeout: 20000 }).catch(() => null);
          let data = found?.code === 0 ? JSON.parse(found.stdout) : null;
          if (!data?.current) {
            const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
            const path = top.code === 0 ? top.stdout.trim() : null;
            data = { current: path, repos: path ? [{ path, name: path.split(/[\\/]/).pop() }] : [] };
          }
          if (!this.current(context)) return;
          context.repos = data.repos; context.repo = data.current;
        }
        if (!context.repo) { this.root = null; this.files = []; this.error = "Not a git repository"; this.shareTotals(null); return; }
        const root = context.repo;
        this.watch(root, context, cx);
        // Each Git or board read starts a process, slow on a busy machine: the reads that don't wait
        // on each other run at once, and the panel still updates once, when all have answered.
        const [head, scan] = await Promise.all([
          exec("git", [...READ, "symbolic-ref", "--short", "-q", "HEAD"], { cwd: root, on }),
          repoStatus(root, on, request, cx, () => this.context === context),
        ]);
        const branch = head.code === 0 ? head.stdout.trim() : "detached HEAD";
        if (!scan || !this.current(context)) return;
        const { status, started, pollAt, watchAt } = scan;
        context.lastStatus = started;
        context.pollAt = pollAt;
        context.watchAt = watchAt;
        // A failed scan still answers the edit that asked for it: retrying at once would spin.
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (scan.error) throw scan.error;
        if (status.code !== 0) throw new Error(status.stderr);
        if (request.urgent && request.after > started) context.catchUp = true;
        const [{ files, limited, hasHead }, session, sync, last, op] = await Promise.all([
          changedFiles(root, on, status.stdout),
          sessionCommits(cwd, root, on).catch((e) => ({ commits: [], note: String(e?.message ?? e) })),
          head.code === 0 ? lib.remote.branchSync(root, on, branch, changedPaths(status.stdout)).catch(() => null) : null,
          exec("git", [...READ, "log", "-1", "--format=%B"], { cwd: root, on }),
          lib.remote.ongoing(root, on).catch(() => null),
        ]);
        if (!this.current(context)) return;
        this.commits = session.commits; this.commitsNote = session.note ?? null;
        this.branch = branch; this.sync = sync; this.op = op; this.lastMessage = last.code === 0 ? last.stdout.trim() : null;
        lib.hunks.keepPicks(root, new Set(files.map((f) => f.path)));
        this.root = root; this.on = on; this.hasHead = hasHead; this.files = files; this.limited = limited; this.error = null;
        this.shareTotals(files);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
      const repo = this.root, machine = this.on, onBranch = this.branch;
      const asked = lib.remote.prs.get(lib.remote.prKey(repo, onBranch));
      if (this.current(context) && repo && this.sync?.upstream && !this.sync.isMain && Date.now() - (asked?.at ?? 0) >= lib.remote.FETCH_EVERY) {
        lib.remote.prs.set(lib.remote.prKey(repo, onBranch), { url: asked?.url ?? null, at: Date.now() });
        const url = await lib.remote.branchPr(repo, machine).catch(() => null);
        lib.remote.prs.set(lib.remote.prKey(repo, onBranch), { url, at: Date.now() });
        if (url !== (asked?.url ?? null) && this.current(context) && this.root === repo) cx.notify();
      }
      if (!this.current(context) || !repo || !this.sync || Date.now() - (lib.remote.fetchedAt.get(repo) ?? 0) < lib.remote.FETCH_EVERY) return;
      lib.remote.fetchedAt.set(repo, Date.now());
      const fetched = await exec("git", ["-c", "credential.interactive=never", "fetch", "--quiet", "--no-tags"], { cwd: repo, on: machine, timeout: 60000 }).catch(() => null);
      if (fetched?.code !== 0 || !this.current(context) || this.root !== repo) return;
      const fresh = await lib.remote.branchSync(repo, machine, onBranch, this.files.map((f) => f.path)).catch(() => null);
      if (fresh && this.current(context) && this.root === repo) { this.sync = fresh; this.shareTotals(this.files); cx.notify(); }
    });
  }

  // A remote action (remote.js): one runs at a time, and the panel reloads when it ends.
  remote(action, cx) {
    if (!this.root || this.syncing || this.busy) return;
    const root = this.root, on = this.on, context = this.context, branch = this.branch;
    this.syncing = action; this.note = null;
    cx.spawn(async (cx) => {
      try { await lib.remote.runRemote(action, { root, on, branch }); }
      catch (e) { if (this.current(context)) this.note = `${lib.remote.REMOTE[action].name} failed: ${e.message ?? e}`; }
      finally { this.syncing = null; this.refresh(cx, true); cx.notify(); }
    });
    cx.notify();
  }

  // Continue or abort the merge, rebase, cherry-pick or revert git stopped half way (remote.js).
  // Abort asks on the button itself: its first press turns it into "Confirm abort" for a few seconds.
  opAction(which, cx) {
    const op = this.op;
    if (!op || !this.root || this.busy) return;
    if (which === "back" && !this.abortArmed) {
      this.abortArmed = true;
      cx.timer.after(4000, (cx) => { this.abortArmed = false; cx.notify(); });
      cx.notify();
      return;
    }
    const root = this.root, on = this.on, context = this.context;
    this.abortArmed = false; this.busy = true; this.note = null;
    cx.spawn(async (cx) => {
      const r = await exec("git", ["-c", "core.editor=true", ...(which === "next" ? op.next : op.back)], { cwd: root, on, timeout: 120000 });
      if (r.code !== 0 && this.current(context)) {
        const lines = (r.stderr || r.stdout).trim().split(/\r?\n/);
        this.note = `${op.name} ${which === "next" ? "continue" : "abort"} failed: ${lines.filter((l) => /^(fatal|error):/.test(l)).pop() ?? lines.pop()}`;
      }
      this.busy = false;
      this.refresh(cx, true);
      cx.notify();
    });
    cx.notify();
  }

  // Amend needs a last commit that is not on the remote yet: rewriting a pushed one needs a force push.
  canAmend() {
    return this.lastMessage != null && !(this.sync?.upstream && this.sync.ahead === 0);
  }

  canCommit() {
    const amend = this.amend && this.canAmend();
    return Boolean(this.message.trim() && this.root && !this.busy && !this.syncing && !this.loading && (this.files.length > 0 || amend));
  }

  // Ticking Amend brings the last commit's message to edit, as Zed does; unticking takes it away
  // again while it is unchanged.
  toggleAmend(cx) {
    if (!this.canAmend()) return;
    this.amend = !this.amend;
    const last = this.lastMessage ?? "";
    if (this.amend && !this.message.trim()) { this.message = last; this.input.set_value(last); }
    else if (!this.amend && this.message === last) { this.message = ""; this.input.set_value(""); }
    cx.notify();
  }

  // Commit takes the ticked files and the picked hunks, or every change when nothing is picked. Amend
  // rewrites the last commit with the message and the picks (none: the message only). The picks are
  // the stage: everything else leaves the index first, so nothing staged elsewhere slips in.
  commit(cx) {
    if (!this.canCommit() || this.context?.key !== key()) return;
    const root = this.root, on = this.on, context = this.context, message = this.message.trim();
    const amend = this.amend && this.canAmend(), hasCommit = this.lastMessage != null;
    const picks = lib.hunks.picksOf(root);
    const paths = this.files.filter((f) => picks[f.path] === true).map((f) => f.path);
    const parts = this.files.filter((f) => lib.hunks.pickState(picks[f.path]) === "some").map((f) => [f.path, picks[f.path]]);
    // `busy` holds the panel during any git action; only this one says "Committing…" on the button.
    this.busy = true; this.committing = true; this.note = null;
    cx.spawn(async (cx) => {
      const git = async (args) => {
        const r = await exec("git", ["--literal-pathspecs", ...args], { cwd: root, on });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
      };
      try {
        if (paths.length || parts.length || amend) { if (hasCommit) await git(["reset", "-q"]); }
        else await git(["add", "-A"]);
        // A command line holds about 32,000 characters on Windows: add the paths in batches.
        for (let i = 0, size = 0, batch = []; i <= paths.length; i++) {
          if (i === paths.length || size + paths[i].length > 8000) {
            if (batch.length) await git(["add", "-A", "--", ...batch]);
            batch = []; size = 0;
          }
          if (i < paths.length) { batch.push(paths[i]); size += paths[i].length + 3; }
        }
        for (const [path, keys] of parts) {
          if (await lib.hunks.applyHunks(root, path, keys) < keys.length) throw new Error(`${path} changed after its hunks were picked: pick them again`);
        }
        await git(["commit", ...(amend ? ["--amend"] : []), "-m", message]);
        if (this.current(context)) { this.message = ""; this.input.set_value(""); this.amend = false; lib.hunks.setPicks(root, {}); }
      } catch (e) { if (this.current(context)) this.note = `${amend ? "Amend" : "Commit"} failed: ${e.message ?? e}`; }
      finally { this.busy = false; this.committing = false; this.refresh(cx, true); cx.notify(); }
    });
    cx.notify();
  }

  // Claude can write the message while there are changes, on this machine (it reads the repository here).
  canGenerate() {
    return Boolean(this.root && !this.on && this.files.length > 0 && !this.generating && !this.busy && !this.syncing && !this.loading);
  }

  // Asks Claude for the message of what Commit would take (the ticked files and picked hunks, or every
  // change), written as the workspace's commit skill says, and puts it in the box. Nothing is committed.
  generate(cx) {
    if (!this.canGenerate() || this.context?.key !== key()) return;
    const root = this.root, context = this.context, { cwd } = location();
    const picks = lib.hunks.picksOf(root);
    const paths = this.files.filter((f) => picks[f.path] === true).map((f) => f.path);
    const parts = this.files.filter((f) => lib.hunks.pickState(picks[f.path]) === "some").map((f) => [f.path, picks[f.path]]);
    this.generating = true; this.note = null;
    cx.spawn(async (cx) => {
      try {
        const patches = [];
        for (const [path, keys] of parts) {
          const { head, hunks } = await lib.hunks.fileDiff({ root, on: null, path });
          const picked = hunks.filter((h) => keys.includes(h.key));
          if (picked.length) patches.push([...head, ...picked.flatMap((h) => [h.header, ...h.lines])].join("\n") + "\n");
        }
        await writeTextFile(PICKS, JSON.stringify({ paths, patches }), await readTextFile(PICKS));
        const r = await exec("node", [MESSAGE, cwd || root, root, PICKS], { timeout: 180000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().slice(0, 300));
        const { message } = JSON.parse(r.stdout);
        if (this.current(context)) { this.message = message; this.input.set_value(message); this.revealing = true; }
      } catch (e) { if (this.current(context)) this.note = `Generate failed: ${e.message ?? e}`; }
      finally { this.generating = false; cx.notify(); }
      // The message shows line by line (render fades the cover's rows out in turn), then the cover goes.
      if (this.revealing) { await cx.sleep(REVEAL.rows * REVEAL.step + REVEAL.fade); this.revealing = false; cx.notify(); }
    });
    cx.notify();
  }

  // Discards on one click, and can't be undone. A file goes back to HEAD, or away when HEAD lacks
  // it; "all" goes back to HEAD and removes the untracked files, but never the ignored ones or
  // nested repositories (no -x, no -ff). HEAD is read here:
  // this.hasHead is false whenever every change is untracked, and rm -r . would then delete tracked files.
  discard(target, cx) {
    if (!this.root || this.busy || this.syncing || this.loading || this.context?.key !== key()) return;
    const root = this.root, on = this.on, context = this.context;
    this.busy = true; this.note = null;
    cx.spawn(async (cx) => {
      const git = async (args) => {
        const r = await exec("git", ["--literal-pathspecs", ...args], { cwd: root, on });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
      };
      const ok = async (args) => (await exec("git", [...READ, ...args], { cwd: root, on })).code === 0;
      try {
        const hasHead = await ok(["rev-parse", "--verify", "-q", "HEAD"]);
        if (target === "all") {
          await git(hasHead ? ["reset", "--hard", "-q"] : ["rm", "-r", "-f", "-q", "--ignore-unmatch", "--", "."]);
          await git(["clean", "-fd", "-q"]);
        } else if (hasHead && await ok(["cat-file", "-e", "HEAD:" + target.path])) {
          await git(["restore", "--source=HEAD", "--staged", "--worktree", "--", target.path]);
        } else {
          await git(["rm", "-f", "-q", "--ignore-unmatch", "--", target.path]);
          await git(["clean", "-f", "-q", "--", target.path]);
        }
      } catch (e) { if (this.current(context)) this.note = `Discard failed: ${e.message ?? e}`; }
      finally { this.busy = false; this.refresh(cx, true); cx.notify(); }
    });
    cx.notify();
  }

  // A tick box: ticked, unticked, or "some" (a dash) for the header's box when only part is ticked.
  checkbox(id, state, onClick, t) {
    const on = state !== false;
    return div().id(id).w(16).h(16).flex_none().flex().items_center().justify_center().rounded(4).border_1()
      .border_color(on ? t.accent : t.dim).when(on, (e) => e.bg(t.accent)).cursor_pointer()
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .when(on, (e) => e.child(svg(state === "some" ? "mods/my-changes/icons/minus.svg" : "mods/my-changes/icons/check.svg").size(12).text_color(t.solid_foreground ?? t.background)));
  }

  // The discard button of the header, or of a file row (a trash can for a new file). A row's button
  // always takes its place, so the line counts stay put, and draws its icon only under the pointer.
  discardButton(target, t) {
    const all = target === "all", fresh = !all && target.status === "A", shown = all || this.hovered === target.path;
    return div().id(all ? "discard-all" : "discard-" + target.path).w(20).h(20).flex_none().flex().items_center().justify_center().rounded(5)
      .cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(all ? "Discard all changes" : fresh ? "Delete file" : "Discard changes")
      .on_click((_e, cx) => { cx.stop_propagation(); this.discard(target, cx); })
      .when(shown, (e) => e.child(svg(`mods/my-changes/icons/${fresh ? "trash" : "undo"}.svg`).size(13)));
  }

  // A double-click on a file opens its diff in a window over the app, as a peek does; its Keep moves
  // the diff to a tab. One window: opening another file replaces it, where it was.
  openDiff(f) {
    openOverlay({
      // No size: the diff sets its own, which its grip changes.
      kind: "window", key: "my-diff", mod: "my-diff",
      props: {
        root: this.root, on: this.on, hasHead: Boolean(this.hasHead), branch: this.branch, path: f.path,
        // The panel's files in its order, for the window's previous and next file.
        files: this.files.map((g) => ({ path: g.path, status: g.status, fresh: Boolean(g.fresh), binary: Boolean(g.binary) })),
      },
    });
  }

  // A ticked file unticks. An unticked file, or one with some hunks picked, ticks whole.
  toggleFile(path, cx) {
    const picks = { ...picksOf(this.root) };
    if (picks[path] === true) delete picks[path];
    else picks[path] = true;
    lib.hunks.setPicks(this.root, picks);
    cx.notify();
  }

  // Show another repository: start over on it, keeping the folder and the repositories found there.
  pickRepo(path, cx) {
    this.picking = false;
    const old = this.context;
    if (!old || old.repo === path) { cx.notify(); return; }
    old.watch?.pending?.cancel();
    this.context = { key: old.key, on: old.on, dirtyAt: 0, repos: old.repos, repo: path };
    this.root = null; this.files = []; this.commits = []; this.commitsNote = null; this.branch = null; this.sync = null; this.op = null;
    this.error = null; this.note = null; this.limited = false; this.loading = false; this.hovered = null;
    this.refresh(cx, true);
    cx.notify();
  }

  // The line totals of every repository in the picker, read each time it opens.
  loadRepoTotals(cx) {
    const context = this.context;
    for (const r of context?.repos ?? []) cx.spawn(async (cx) => {
      const totals = await repoTotals(r.path, context.on).catch(() => null);
      if (this.context !== context) return;
      this.repoTotals.set(r.path, totals);
      cx.notify();
    });
  }

  // The repository's name: a press opens the list of repositories below it.
  repoPicker(t) {
    const repos = this.context?.repos ?? [], current = this.context?.repo;
    const name = repos.find((r) => r.path === current)?.name ?? (current ?? "").split(/[\\/]/).pop();
    const dupes = new Set(repos.map((r) => r.name).filter((n, i, all) => all.indexOf(n) !== i));
    const outer = repos[0]?.path ?? "";
    const row = (r) => {
      const on = r.path === current, totals = this.repoTotals.get(r.path);
      const where = dupes.has(r.name) && r.path !== outer ? r.path.slice(outer.length + 1).split("/").slice(0, -1).join("/") : "";
      return h_flex().id("repo-" + r.path).h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer()
        .when(on, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.pickRepo(r.path, cx))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(r.name))
        .when(Boolean(where), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(where)))
        .when(Boolean(totals?.add), (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${totals.add}`)))
        .when(Boolean(totals?.del), (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${totals.del}`)))
        .child(div().w(14).flex_none().when(on, (e) => e.child(svg("mods/my-changes/icons/check.svg").size(13).text_color(t.accent))));
    };
    const label = div().min_w(0).truncate().text_color(t.muted).child(name || "Changes");
    if (!repos.length) return label;
    return Popover.new("repo-picker").open(Boolean(this.picking))
      .on_open_change((open, cx) => { this.picking = open; if (open) this.loadRepoTotals(cx); cx.notify(); })
      .trigger(h_flex().id("repo-trigger").min_w(0).h(26).px(3).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
        .child(label))
      .content(v_flex().w(280).mt(4).p(4).gap(1).rounded(8).bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
        .children(repos.map(row)));
  }

  // The branches to switch to, newest commit first: the local ones, then the remote ones with no
  // local branch of that name. Read each time the branch picker opens.
  loadBranches(cx) {
    const root = this.root, on = this.on;
    if (!root) return;
    this.branches = null;
    cx.spawn(async (cx) => {
      const r = await exec("git", [...READ, "for-each-ref", "--sort=-committerdate", "--format=%(refname)", "refs/heads", "refs/remotes"], { cwd: root, on });
      if (this.root !== root) return;
      const refs = r.code === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
      const local = refs.filter((ref) => ref.startsWith("refs/heads/")).map((ref) => ({ name: ref.slice(11) }));
      const names = new Set(local.map((b) => b.name));
      const remote = refs.filter((ref) => ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD")).flatMap((ref) => {
        const [remote, ...rest] = ref.slice(13).split("/"), name = rest.join("/");
        if (names.has(name)) return [];
        names.add(name);
        return [{ name, remote }];
      });
      this.branches = [...local, ...remote];
      cx.notify();
    });
  }

  // The rows the branch picker shows for what is typed: matching branches, then a row that creates
  // the typed name when no branch has it exactly.
  branchRows() {
    const query = this.branchQuery.trim(), q = query.toLowerCase();
    const rows = (this.branches ?? []).filter((b) => b.name.toLowerCase().includes(q)).map((b) => ({ ...b, create: false }));
    if (query && !rows.some((b) => b.name === query)) rows.push({ name: query, create: true });
    return rows;
  }

  // Switch to a branch (a remote one gets a local branch that tracks it), or create one from HEAD.
  // Uncommitted changes come along; git refuses when they would be overwritten, and says why.
  switchBranch(row, cx) {
    if (!row || !this.root || this.busy || this.syncing) return;
    const root = this.root, on = this.on, context = this.context;
    this.branching = false; this.busy = true; this.note = null;
    const args = row.create ? ["switch", "-c", row.name] : row.remote ? ["switch", "-c", row.name, "--track", `${row.remote}/${row.name}`] : ["switch", row.name];
    cx.spawn(async (cx) => {
      const r = await exec("git", args, { cwd: root, on, timeout: 60000 });
      if (r.code !== 0 && this.current(context)) {
        const lines = (r.stderr || r.stdout).trim().split(/\r?\n/);
        this.note = `Switch failed: ${lines.filter((l) => /^(fatal|error):/.test(l)).pop() ?? lines.pop()}`;
      }
      this.busy = false;
      this.refresh(cx, true);
      cx.notify();
    });
    cx.notify();
  }

  fitBranch(part, cx) {
    this.fit = { row: 0, repo: 0, ...this.fit, ...part };
    const repo = (this.context?.repos?.length ?? 0) > 1 ? this.fit.repo : 0;
    const max = Math.floor(this.fit.row * 0.55 - repo);
    if (max === this.branchMax) return;
    this.branchMax = max;
    cx.notify();
  }

  // The branch's name: a press opens a search over the branches, which switches to the one picked
  // or creates the typed one. ↑/↓ move, Enter picks.
  branchPicker(t) {
    const label = h_flex().min_w(0).gap(4).items_center().text_color(t.muted)
      .when(Boolean(this.branch), (e) => e.child(svg("mods/my-changes/icons/git-branch.svg").size(13).flex_none()))
      .child(div().min_w(0).truncate().child(this.branch ?? "Changes"));
    if (!this.root) return label;
    const rows = this.branchRows(), at = Math.min(this.branchAt, rows.length - 1);
    const row = (b, i) => h_flex().id("branch-" + (b.create ? "+" : "") + b.name).h(28).flex_none().px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .when(i === at, (e) => e.bg(t.hover)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.switchBranch(b, cx))
      .child(svg(b.create ? "mods/workspace-chrome/plus.svg" : "mods/my-changes/icons/git-branch.svg").size(13).flex_none().text_color(t.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(b.create ? `Create branch "${b.name}"` : b.name))
      .when(Boolean(b.remote), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(b.remote)))
      .child(div().w(14).flex_none().when(!b.create && b.name === this.branch, (e) => e.child(svg("mods/my-changes/icons/check.svg").size(13).text_color(t.accent))));
    return Popover.new("branch-picker").open(Boolean(this.branching))
      .on_open_change((open, cx) => {
        this.branching = open;
        if (open) { this.branchQuery = ""; this.branchAt = 0; this.branchInput.set_value(""); this.loadBranches(cx); this.branchInput.focus(); }
        cx.notify();
      })
      .trigger(h_flex().id("branch-trigger").min_w(0).when(this.branchMax > 0, (e) => e.max_w(this.branchMax)).h(26).px(3).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
        .child(label))
      .content(v_flex().id("branch-list").w(300).mt(4).p(4).gap(4).rounded(8).bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
        .on_key_down((e, cx) => {
          const step = e.key === "down" ? 1 : e.key === "up" ? -1 : 0;
          if (!step || !rows.length) return;
          this.branchAt = (at + step + rows.length) % rows.length;
          cx.stop_propagation(); cx.notify();
        })
        .child(Input.new(this.branchInput).h(30).px(8).items_center().rounded(6).border(1).border_color(t.accent).bg(t.background).text_size(12.5))
        .child(v_flex().id("branch-rows").max_h(320).overflow_y_scroll().gap(1)
          .children(rows.map(row))
          .when(!rows.length, (e) => e.child(div().px(8).py(6).text_size(11.5).text_color(t.dim).child(this.branches ? "No branches" : "Loading branches…")))));
  }

  // Tick or untick every file of a folder: untick them all when all are ticked, else tick them all.
  toggleFolder(paths, cx) {
    const picks = { ...picksOf(this.root) }, all = paths.every((path) => picks[path] === true);
    for (const path of paths) all ? delete picks[path] : picks[path] = true;
    lib.hunks.setPicks(this.root, picks);
    cx.notify();
  }

  toggleAll(cx) {
    const picks = lib.hunks.picksOf(this.root), all = this.files.every((f) => picks[f.path] === true);
    lib.hunks.setPicks(this.root, all ? {} : Object.fromEntries(this.files.map((f) => [f.path, true])));
    cx.notify();
  }

  // Pull, push, publish and PR (remote.js).
  syncButtons(t) {
    return lib.remote.syncButtons({
      sync: this.sync, pr: lib.remote.prs.get(lib.remote.prKey(this.root, this.branch))?.url, syncing: this.syncing, busy: this.busy, t,
      icon: (name) => `mods/my-changes/icons/${name}.svg`, onAction: (action, cx) => this.remote(action, cx),
    });
  }

  // Floated over the anchor tab (my-tabs), tell it when the popup closed.
  close() { if (props()?.overlay) globalThis[Symbol.for("herdr.floatPanel.closed.v1")]?.set(props().overlay, Date.now()); }

  render(cx) {
    if (this.waiting) return div();
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme(), add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const enabled = this.canCommit(), canAmend = this.canAmend(), amend = this.amend && canAmend, canGenerate = this.canGenerate();
    const bare = props()?.bare === true;
    const picks = lib.hunks.picksOf(this.root), state = (paths) => {
      const whole = paths.filter((path) => picks[path] === true).length;
      return whole === paths.length ? true : whole === 0 && !paths.some((path) => lib.hunks.pickState(picks[path])) ? false : "some";
    };
    const ticked = this.files.filter((f) => lib.hunks.pickState(picks[f.path])).length;
    // The changed files by folder, folders in path order; files at the root sit under the repository's name.
    const byFolder = new Map();
    for (const f of this.files) {
      const folder = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "";
      byFolder.set(folder, [...(byFolder.get(folder) ?? []), f]);
    }
    const folders = [...byFolder].sort(([a], [b]) => a.localeCompare(b));
    const rootName = (this.root ?? "").split(/[\\/]/).pop() || "/";
    // Two cards: the changes take 60% of the height, the session's commits 40%.
    const card = (grow) => v_flex().flex_basis(0).flex_grow(grow).min_h(0).overflow_hidden()
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border));
    return v_flex().id("changes").size_full().min_h(0).gap(8).text_color(t.foreground).text_size(13)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      })
      .child(card(6)
      .child(h_flex().id("changes-head").h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        // With repositories inside, the repository (its picker) / the branch; with none, the branch alone.
        // A long branch name is cut so the two take at most 55% of the row. A Popover isn't an element
        // that shrinks, so the row and the repository part are measured and the branch gets the rest.
        .on_size_change((size, cx) => this.fitBranch({ row: size.width / (settings().zoom || 1) - 28 }, cx))
        .child(h_flex().min_w(0).gap(4).items_center()
          .when((this.context?.repos?.length ?? 0) > 1, (e) => e.child(h_flex().id("repo-part").flex_none().gap(4).items_center()
            .on_size_change((size, cx) => this.fitBranch({ repo: size.width / (settings().zoom || 1) + 4 }, cx))
            .child(this.repoPicker(t)).child(div().flex_none().text_color(t.dim).child("/"))))
          .child(this.branchPicker(t)))
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${this.files.length} files`))
        .child(div().flex_1()).child(div().text_size(11).text_color(t.ansi2).child(`+${add}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${del}`))
        .when(this.files.length > 0, (e) => e.child(this.discardButton("all", t)).child(this.checkbox("check-all", state(this.files.map((f) => f.path)), (cx) => this.toggleAll(cx), t))))
      // A merge, rebase, cherry-pick or revert stopped half way: what it is, Continue and Abort.
      .when(Boolean(this.op), (e) => e.child(lib.remote.opBar({ op: this.op, t, onContinue: (cx) => this.opAction("next", cx),
        onAbort: (cx) => this.opAction("back", cx), abortLabel: this.abortArmed ? "Confirm abort" : "Abort" })))
      // overflow_y_scrollbar() wraps the list, so its flex sizing never reached the panel's layout.
      .child(div().flex_1().min_h(44).relative()
        .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().p(6).children(folders.flatMap(([folder, files]) => {
        const paths = files.map((f) => f.path);
        const folded = this.folded.has(folder);
        const head = h_flex().id(`folder-${folder}`).h(28).flex_none().px(8).gap(6).items_center().rounded(7)
          .cursor_pointer().hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => { folded ? this.folded.delete(folder) : this.folded.add(folder); cx.notify(); })
          .child(svg(`mods/my-changes/icons/chevron-${folded ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
          .child(svg("mods/my-changes/icons/folder.svg").size(14).flex_none().text_color(t.dim))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(folder || rootName))
          // Folded, the folder says how many files it holds.
          .when(folded, (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(String(files.length))))
          .child(this.checkbox(`check-folder-${folder}`, state(paths), (cx) => this.toggleFolder(paths, cx), t));
        if (folded) return [head];
        return [head, ...files.map((f) => h_flex().id(`change-${f.path}`).h(28).flex_none().pl(46).pr(8).gap(8).items_center().rounded(7)
          .hover((st) => st.bg(t.hover)).on_click((e) => { if (e.click_count === 2) this.openDiff(f); })
          .on_hover((on, cx) => {
            if (on) this.hovered = f.path;
            else if (this.hovered === f.path) this.hovered = null;
            cx.notify();
          })
          .child(svg("mods/my-changes/icons/file.svg").size(14).flex_none().text_color(KIND[f.status](t)))
          .child(div().flex_1().min_w(0).truncate().when(f.status === "D", (e) => e.text_color(t.dim).line_through()).child(f.path.split("/").pop()))
          .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`))).when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)))
          .child(this.discardButton(f, t))
          .child(this.checkbox(`check-${f.path}`, lib.hunks.pickState(picks[f.path]), (cx) => this.toggleFile(f.path, cx), t)))];
      })).when(!this.files.length, (e) => e.child(div().p(8).text_color(t.dim).child(this.error || (this.loading ? "Loading changes…" : this.root ? "No uncommitted changes" : "No folder")))))
        .child(Scrollbar.vertical("changes-list").absolute().inset_0()))
      .when(this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files")))
      .when(Boolean(this.note), (e) => e.child(div().px(10).pb(8).text_size(11).text_color(t.ansi1).child(this.note)))
      // The commit area, as in Zed: a lighter band under the line, with the message on several lines,
      // then Amend and the Commit button.
      .child(v_flex().flex_none().border_t(1).border_color(t.border).bg(t.raised).when(!bare, (e) => e.rounded_b(9))
        .child(div().id("commit-message").relative().px(6).pt(6).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Textarea.new(this.input).w_full().text_size(12.5).text_color(t.foreground))
          // While Claude writes, lines that pulse stand where the message will land, over what the box held.
          // Each sits on a row of the cover; once the message is in, the rows fade out from the top down.
          .when(Boolean(this.generating || this.revealing), (e) => e.child(v_flex().id("generating").absolute().inset_0().cursor_default()
            .children([["w_3_5", 1100], ["w_5_6", 1400], ["w_3_4", 1700], ["w_2_5", 2000]].map(([width, period], i) =>
              h_flex().id(`generating-row-${i}`).flex_1().px(14).items_center().bg(t.raised)
                .opacity(this.revealing ? 0 : 1).transition("opacity", { duration: REVEAL.fade, delay: i * REVEAL.step, easing: "ease-out" })
                .child(div()[width]().h(8).flex_none().rounded(4).bg(t.border).loop("opacity", { from: 0.35, to: 1, period })))))))
        .child(h_flex().px(10).pt(4).pb(10).gap(6).items_center()
          .child(h_flex().id("amend").gap(6).items_center().when(canAmend, (e) => e.cursor_pointer()).on_click((_e, cx) => this.toggleAmend(cx))
            .child(this.checkbox("amend-box", amend, (cx) => this.toggleAmend(cx), t))
            .child(div().text_size(12).text_color(canAmend ? t.muted : t.dim).child("Amend")))
          .child(div().flex_1())
          // Claude writes the message of what Commit would take; it lands in the box above.
          // While it writes, the icon's star, cross and dot twinkle, each at its own pace.
          .child(div().id("generate").size(28).flex_none().flex().items_center().justify_center().rounded(7)
            .text_color(this.generating ? t.ansi5 : canGenerate ? t.muted : t.dim).tooltip("Write the commit message with Claude")
            .when(canGenerate, (e) => e.cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground)))
            .on_click((_e, cx) => this.generate(cx))
            .when(!this.generating, (e) => e.child(svg("mods/my-changes/icons/sparkles.svg").size(14).flex_none()))
            .when(Boolean(this.generating), (e) => e.child(div().size(14).flex_none().relative().children(
              [["star", 1300], ["plus", 800], ["dot", 1800]].map(([part, period]) => div().absolute().inset_0().loop("opacity", { from: 0.12, to: 1, period })
                .child(svg(`mods/my-changes/icons/sparkles-${part}.svg`).size(14)))))))
          .child(div().id("commit").h(28).px(12).flex().items_center().rounded(7).bg(enabled ? t.solid : t.background).text_color(enabled ? t.solid_foreground : t.dim).text_size(12)
            .when(enabled, (e) => e.cursor_pointer()).on_click((_e, cx) => this.commit(cx))
            .child(this.committing ? (amend ? "Amending…" : "Committing…") : amend ? "Amend" : this.files.length && !ticked ? "Commit all" : "Commit")))))
      // The commits made on this branch during the session you look at, one under the other.
      .child(card(4)
        .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
          .when(bare, el => el.text_size(12.5))
          .when(!bare, el => el.border_b(1).border_color(t.border))
          .child(svg("mods/my-changes/icons/git-commit.svg").size(14).flex_none().text_color(t.muted))
          .child((bare ? div().font_medium() : div().font_semibold()).child("Commits"))
          .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(String(this.commits.length)))
          .child(div().text_size(11).text_color(t.dim).child("this session"))
          .child(div().flex_1())
          // Pull, Push and PR show only when there is something to do.
          .child(this.syncButtons(t))
          // The history of every branch as a graph (my-graph), in a dialog that can become a window:
          // only once the repository has a commit.
          .when(Boolean(this.root) && this.lastMessage != null, (e) => e.child(div().id("git-graph").size(26).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
            .text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground))
            .tooltip("Git graph")
            .on_click(() => { if (this.root) openOverlay({ kind: "dialog", mod: "my-graph", width: 0.9, height: 0.85, props: { root: this.root, on: this.on, mode: "dialog" } }); })
            .child(svg("mods/my-changes/icons/git-graph.svg").size(14)))))
        .child(div().flex_1().min_h(0).relative()
          .child(v_flex().id("session-commits").absolute().inset_0().overflow_y_scroll().p(6)
            .children(this.commits.map((c) => h_flex().id("commit-" + c.hash).h(26).flex_none().px(8).gap(8).items_center().rounded(7)
              .child(div().flex_none().font_family(settings().font_family ?? "JetBrains Mono").text_size(11).text_color(t.dim).child(c.hash))
              .child(div().flex_1().min_w(0).truncate().text_size(12).child(c.subject))
              .child(div().flex_none().text_size(10.5).text_color(t.dim).child(age(Date.now() - c.at)))))
            .when(!this.commits.length, (e) => e.child(div().px(8).py(6).text_size(11.5).text_color(t.dim).child(this.commitsNote || (this.root ? "No commits in this session yet" : this.error || "No folder")))))
          .child(Scrollbar.vertical("session-commits").absolute().inset_0())));
  }
}
