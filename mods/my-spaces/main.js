// Workspace spaces: stable colored avatars, worktrees under their checkout,
// subspaces (added from a space's menu through the subspace dialog, kept in
// shared "subspaces") under their parent,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now: its branch where unusual, then its uncommitted files (a click opens
// Changes), its commits to pull and to push (a click runs them) and, on a worktree, its pull
// request's number (a click opens it). Agent state lives in the agents list, not here. Click to
// switch, right-click for its menu, drag to reorder.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { spaces, machines, panes, agents, terminals, run, openOverlay, exec, hc, theme, shared, setShared, watchFolder, window, layout } from "herdr";

// The code several mods use lives in mods/my-brand/lib, which publishes it on this object: a mod can't
// import another mod's files. `rev` is set once it is there.
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

// Claude Code reports working while only its in-process sub-agents run. Its Stop hook labels the
// terminal main=free (scripts/claude-main.mjs): that reads done, then idle once my-agents has
// listed it in shared "main.seen". Kept in step with mainFree in my-agents.
const mainFree = () => {
  const seen = new Set(shared("main.seen") ?? []);
  return new Map(terminals().filter((x) => x.labels?.main === "free").map((x) => [x.address, seen.has(x.address) ? "idle" : "done"]));
};
const URGENCY = { blocked: 4, done: 3, working: 2, idle: 1 };
// A working tab's or space's status again, as the core ranks it, from its agents' corrected ones.
function settled(status, mine) {
  if (status !== "working") return status;
  const free = mainFree();
  return agents().filter(mine).map((a) => (a.status === "working" && free.get(a.address)) || a.status)
    .reduce((top, s) => (URGENCY[s] > (URGENCY[top] ?? 0) ? s : top), null) ?? status;
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = ({ tree }) => (tree ? 28 : 30);
const RAIL_CELL = 32;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// The files under a repo's git folder that can move what a place shows: its branch (HEAD), ahead and
// behind (refs, packed-refs, the upstream in config) and the worktree list. The index, objects and
// logs change on every git status or commit an agent runs and show nothing here. The work tree is not
// watched: its uncommitted files are counted on the other looks (a command or an agent's turn ending,
// the fallback).
const SHOWN_GIT = /^(HEAD|config|packed-refs|refs(\/.*)?|worktrees(\/[^/]+(\/(HEAD|gitdir|locked))?)?)$/;
function movesShown(gitDir, changed) {
  // Nothing listed (a watch given back) or the folder itself (too much changed to list): look again.
  if (!changed.length) return true;
  // Watch paths come in Windows' long form (\\?\D:\...): compare without it.
  const top = gitDir.replace(/\\/g, "/").replace(/\/+$/, "");
  return changed.some((path) => {
    const p = path.replace(/\\/g, "/").replace(/^\/\/\?\//, "");
    if (p.toLowerCase() === top.toLowerCase()) return true;
    if (!p.toLowerCase().startsWith(top.toLowerCase() + "/")) return true;
    return SHOWN_GIT.test(p.slice(top.length + 1));
  });
}
// A worktree's branch icon takes its agents' state in the agents list's colors; idle stays gray.
const treeColor = (status, t) => (status === "working" || status === "blocked" || status === "done" ? t[status] : null) ?? t.dim;
// A repo's linked worktrees, from `git worktree list --porcelain` (the main checkout comes first).
const worktrees = (out) => out.replace(/\r/g, "").split(/\n\n+/).slice(1).map((block) => block.split("\n"))
  .filter((lines) => !lines.some((l) => l === "bare" || l.startsWith("prunable")))
  .map((lines) => ({ path: lines.find((l) => l.startsWith("worktree "))?.slice(9), branch: lines.find((l) => l.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? null }))
  .filter((w) => w.path);
// A space's kind (lib.spaces, kept in shared "space.kinds"): its icon replaces a top-level space's
// avatar letter and a subspace's layers icon.

// Workspaces filter this list (the agents list stays global). Shared state:
// "workspaces" [{ id, name, icon, roots }], "workspace.active" (id),
// "space.workspace" { space: { ws, manual } }, "workspace.last" { ws: space }.
// A space's workspace: its parent's for a subspace or worktree; else one picked
// from the menu; else the workspace whose root folder holds it (deepest root);
// else the one it was first seen in (the active one then).
const normPath = (path) => (path ?? "").replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();

function ruleWorkspace(folder, list) {
  const dir = normPath(folder);
  let best = null, depth = -1;
  for (const w of list) for (const root of w.roots ?? []) {
    const r = normPath(root);
    if (r && (dir === r || dir.startsWith(`${r}\\`)) && r.length > depth) { best = w.id; depth = r.length; }
  }
  return best;
}

// A workspace's mark: kept in step with badge() in the workspace dialog mod.
const WS_COLORS = { ansi4: "#5b8def", ansi6: "#22a99a", ansi2: "#3fae6a", ansi3: "#e3814f", ansi1: "#d9649a", ansi5: "#8b7cf6", neutral: null };
function workspaceBadge(w, size, t) {
  const tint = WS_COLORS[w.color] ?? null;
  if (!/^[a-z0-9-]+$/.test(w.icon ?? "")) return div().text_size(size * 0.6).child(w.icon || [...(w.name || "?")][0].toUpperCase());
  const icon = svg(`mods/workspace/icons/${w.icon}.svg`);
  if (w.style === "plain") return icon.size(size * 0.7).text_color(tint ?? t.foreground);
  return h_flex().size(size).flex_none().rounded(Math.round(size * 0.28)).items_center().justify_center().bg(tint ?? t.raised)
    .child(icon.size(size * 0.6).text_color(tint ? "#ffffff" : t.foreground));
}

const workspaceList = () => (Array.isArray(shared("workspaces")) ? shared("workspaces") : []);
function activeWorkspace(list = workspaceList()) {
  const id = shared("workspace.active");
  return list.some((w) => w.id === id) ? id : list[0]?.id ?? null;
}
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// A repo whose watch failed is watched again after this long.
const WATCH_RETRY = 30000;

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

// The global task board (space-anchor in the layout's work-stack) takes the work area's place; going to
// a space brings the work area back. Kept in step in my-spaces and my-agents.
function stackNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = stackNode(child, id);
    if (found) return found;
  }
  return null;
}
function showWork() {
  if (stackNode(layout(), "work-stack")?.active !== "work") run("layout.select", { stack: "work-stack", child: "work" });
}
const selectSpace = (args) => { showWork(); run("space.select", args); };

export default class Spaces extends View {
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
    this.scroll = ScrollHandle.new();
    this.revealed = null; // the active space last scrolled into view
    this.git = {}; // where() -> { name, branch, files, upstream, ahead, behind, conflict, isMain, repo, top, linked }, null: not a repo
    this.syncing = {}; // where() -> its pull or push from a chip: { action } while it runs, { action, error } after it failed
    this.trees = {}; // repo -> its linked worktrees [{ path, branch }], open in a space or not
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Map(); // local repos' git folders -> the pending watch
    this.watchFailed = {}; // repo -> when its watch last failed: tried again after WATCH_RETRY
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.machines = [];
    this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
    for (const state of Object.values(this.reconnecting)) state.busy = false;
    this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]"));
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
    cx.timer.every(250, (cx) => this.followActive(cx));
    cx.timer.every(30000, (cx) => this.fetchRepos(cx));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    this.syncWatches(cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  // Pull or push the branch of the place at `key` from its chip, one action per place at a time; then
  // look at it and the rest of its repo again. A failure is set after that look, so it shows until
  // the next one.
  remote(key, g, action, cx) {
    if (this.syncing[key] && !this.syncing[key].error) return;
    this.syncing[key] = { action };
    cx.spawn(async (cx) => {
      let error = null;
      try { await lib.remote.runRemote(action, { root: g.top, on: JSON.parse(key)[0], branch: g.branch }); }
      catch (e) { error = e.message || `${lib.remote.REMOTE[action].name} failed`; }
      const ps = panes();
      const keys = new Set(this.sameRepo(key, new Set(spaces().map((s) => where(s, ps)))));
      await Promise.all([...keys].map((k) => this.check(k, cx)));
      if (error) this.syncing[key] = { action, error };
      else delete this.syncing[key];
      cx.notify();
    });
    cx.notify();
  }

  // The ± chip goes to its space with the Changes panel open. my-tabs opens it once the space is
  // active, since its switch would otherwise restore the panel the space last had.
  openChanges(w) {
    setShared("panel.request", { space: w.id, panel: "changes", at: Date.now() });
    selectSpace({ id: w.id });
  }

  // A quiet fetch per repo every FETCH_EVERY, so behind learns about new commits on the remote: only
  // repos with an upstream, while the window is in front, one at a time. When each last fetched is
  // remote.js's fetchedAt by top folder, which the Changes panel shares. A local repo's watch sees the
  // refs move; a machine's repo is looked at again here.
  fetchRepos(cx) {
    if (this.fetching || !window().active) return;
    const ps = panes(), tops = new Map(); // repo -> the top folders of its places
    for (const k of new Set(spaces().map((s) => where(s, ps)))) {
      const g = this.git[k];
      if (g?.upstream && !this.folded.has(JSON.parse(k)[0])) tops.set(g.repo, [...(tops.get(g.repo) ?? []), g.top]);
    }
    const due = [...tops].filter(([, list]) => Date.now() - Math.max(...list.map((top) => lib.remote.fetchedAt.get(top) ?? 0)) >= lib.remote.FETCH_EVERY);
    if (!due.length) return;
    this.fetching = true;
    cx.spawn(async (cx) => {
      for (const [repo, list] of due) {
        if (!window().active) break;
        for (const top of list) lib.remote.fetchedAt.set(top, Date.now());
        const on = JSON.parse(repo)[0];
        const fetched = await exec("git", ["-c", "credential.interactive=never", "fetch", "--quiet", "--no-tags"], { cwd: list[0], on, timeout: 60000 }).catch(() => null);
        if (on && fetched?.code === 0) this.refreshGit(Object.keys(this.git).filter((k) => this.git[k]?.repo === repo), cx);
      }
      this.fetching = false;
    });
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        await Promise.all(keys.map((key) => this.check(key, cx)));
      }
      this.refreshing = false;
      this.askPrs(cx);
      cx.notify();
    });
  }

  // Asks gh, one at a time, for the pull request of each published worktree branch that is due, after
  // a look at git. remote.js keeps what it learns, which the Changes panel and the graph share.
  askPrs(cx) {
    if (this.asking) return;
    const ps = panes();
    const due = [...new Set(spaces().map((s) => where(s, ps)))].filter((k) => {
      const g = this.git[k];
      return Boolean(g?.linked && g.upstream && !g.isMain && lib.remote.prDue(g.top, g.branch));
    });
    if (!due.length) return;
    this.asking = true;
    cx.spawn(async (cx) => {
      for (const k of due) {
        const g = this.git[k];
        if (g && await lib.remote.askPr(g.top, JSON.parse(k)[0], g.branch)) cx.notify();
      }
      this.asking = false;
    });
  }

  // The pull request of a worktree's branch, or null.
  prOf(g) { return g?.linked ? lib.remote.prOf(g.top, g.branch) : null; }

  // One place's git: branch, uncommitted files, where it stands against its remote, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await Promise.all([
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      ]);
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) this.unsure.add(key);
        this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [head, trees, status] = await Promise.all([
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["-c", "core.quotePath=false", "worktree", "list", "--porcelain"], { cwd, on }),
        // Counted as the Changes panel counts them; the status writes nothing under .git (no index refresh).
        exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: top, on }),
      ]);
      const name = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
      const branch = head.code === 0 ? head.stdout.trim().replace(/^refs\/heads\//, "") : null;
      const dirty = status.code === 0 ? status.stdout.split("\0").filter(Boolean).map((entry) => entry.slice(3)) : [];
      // A detached HEAD has nothing to pull or push.
      const { upstream, ahead, behind, conflict, isMain } = branch ? await lib.remote.branchSync(top, on, branch, dirty) : { upstream: false, ahead: 0, behind: 0, conflict: false, isMain: false };
      const info = { name, branch: branch ?? "(detached)", files: dirty.length, upstream, ahead, behind, conflict, isMain, repo: JSON.stringify([on, repo]), top, linked: repo !== `${top}/.git` };
      this.git[key] = info;
      // A failed pull or push shows until the place is looked at again.
      if (this.syncing[key]?.error) delete this.syncing[key];
      if (trees.code === 0) this.trees[info.repo] = worktrees(trees.stdout);
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  // Watches the local repos the spaces show now and lets go of the others: a held watch keeps its
  // folder from being renamed or moved (Windows), long after the last space there closed.
  syncWatches(cx) {
    const used = new Set(Object.values(this.at).map((k) => this.git[k]).filter(Boolean).map((g) => JSON.parse(g.repo))
      .filter(([on]) => !on).map(([, repo]) => repo));
    for (const repo of [...this.watching.keys()]) if (!used.has(repo)) this.unwatch(repo);
    for (const repo of used) if (Date.now() - (this.watchFailed[repo] ?? 0) > WATCH_RETRY) this.watch(repo, cx);
  }

  unwatch(repo) {
    const pending = this.watching.get(repo);
    this.watching.delete(repo);
    pending?.cancel();
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.set(repo, null);
    cx.spawn(async (cx) => {
      let pending = null;
      try {
        while (this.watching.has(repo)) {
          pending = watchFolder(repo);
          this.watching.set(repo, pending);
          const changed = await pending;
          // Let go of (unwatch): its cancel resolves with [].
          if (this.watching.get(repo) !== pending) break;
          const mine = JSON.stringify([null, repo]);
          if (movesShown(repo, changed)) this.refreshGit(Object.keys(this.git).filter((k) => this.git[k]?.repo === mine), cx);
        }
      } catch {
        if (this.watching.get(repo) === pending) this.watching.delete(repo);
        this.watchFailed[repo] = Date.now();
      }
    });
  }

  // A space made active from elsewhere (the agents list, a key) brings its
  // workspace along; each workspace remembers its last active space.
  followActive(cx) {
    const id = spaces().find((s) => s.active)?.id;
    if (!id || id === this.lastActive) return;
    this.lastActive = id;
    const ws = this.spaceWorkspace?.[id];
    if (!ws) return;
    const last = shared("workspace.last") ?? {};
    if (last[ws] !== id) setShared("workspace.last", { ...last, [ws]: id });
    if (ws !== activeWorkspace()) setShared("workspace.active", ws);
    cx.notify();
  }

  // Shows workspace `id`, on the space it was last on (else its first).
  switchWorkspace(id, cx) {
    setShared("workspace.active", id);
    const mine = Object.keys(this.spaceWorkspace ?? {}).filter((s) => this.spaceWorkspace[s] === id);
    const last = (shared("workspace.last") ?? {})[id];
    const order = spaces().map((s) => s.id).filter((s) => mine.includes(s));
    const target = mine.includes(last) ? last : order.find((s) => !(shared("subspaces") ?? {})[s]) ?? order[0];
    if (target) selectSpace({ id: target });
    cx.notify();
  }

  // The workspace icons under the list, centered: click switches, right-click
  // edits; + (on the right) adds one.
  workspaceBar(t, collapsed) {
    const list = workspaceList();
    const on = activeWorkspace(list);
    const cell = (id) => h_flex().id(id).size(30).flex_none().items_center().justify_center().rounded(8).cursor_pointer();
    const add = cell("workspace-new").text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(list.length ? "New workspace" : "New workspace: group spaces and switch between them")
      .on_click(() => openOverlay({ mod: "workspace", kind: "dialog", width: 480, height: 680, props: {} }))
      .child(svg("mods/workspace-chrome/plus.svg").size(13));
    // Press, drag onto another icon and let go to move it there; a press let go
    // where it started is a click and switches.
    const from = this.wsPressed ? list.findIndex((w) => w.id === this.wsPressed) : -1;
    const icons = list.map((w, i) => cell(`workspace-${w.id}`)
      .relative()
      .when(w.id === on, (el) => el.bg(t.selected))
      .when(w.id !== on, (el) => el.opacity(0.55).hover((s) => s.bg(t.hover).opacity(1)))
      .when(this.wsPressed === w.id && this.wsOver !== w.id, (el) => el.opacity(0.35))
      .when(from !== -1 && this.wsOver === w.id && this.wsPressed !== w.id, (el) => el.child(
        (collapsed ? div().absolute().left(2).right(2).h(2) : div().absolute().top(2).bottom(2).w(2)).bg(t.accent)
          .when(from < i, (line) => (collapsed ? line.bottom(-3) : line.right(-3)))
          .when(from > i, (line) => (collapsed ? line.top(-3) : line.left(-3)))))
      .tooltip(w.name || "Workspace")
      .on_mouse_down("left", () => { this.wsPressed = w.id; this.wsOver = w.id; })
      .on_mouse_move((_e, cx) => {
        if (this.wsPressed && this.wsOver !== w.id) { this.wsOver = w.id; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => {
        const pressed = this.wsPressed;
        this.wsPressed = null;
        this.wsOver = null;
        if (pressed === w.id) this.switchWorkspace(w.id, cx);
        else if (pressed) this.moveWorkspace(pressed, w.id);
        cx.notify();
      })
      .on_mouse_down("right", () => openOverlay({ mod: "my-menu", kind: "popup", width: 200, height: 120, props: { tab: "workspace", target: { ws: w.id } } }))
      .child(workspaceBadge(w, 20, t)));
    const release = (_e, cx) => { if (this.wsPressed) { this.wsPressed = null; this.wsOver = null; cx.notify(); } };
    if (collapsed) return v_flex().flex_none().items_center().gap(4).py(8).on_mouse_up("left", release).children([...icons, add]);
    // + right after the last icon, all of them centered together.
    return h_flex().flex_none().flex_wrap().justify_center().gap(4).px(10).py(8).on_mouse_up("left", release)
      .children([...icons, add]);
  }

  // Moves workspace `id` to where `target` is, in the bar's order.
  moveWorkspace(id, target) {
    const list = [...workspaceList()];
    const from = list.findIndex((w) => w.id === id), to = list.findIndex((w) => w.id === target);
    if (from === -1 || to === -1) return;
    list.splice(to, 0, list.splice(from, 1)[0]);
    setShared("workspaces", list);
  }

  // Edit space: its name and kind (the mark on a space without a kind; the menu's Edit space…).
  editSpace(w) {
    openOverlay({ mod: "subspace", kind: "dialog", width: 520, height: 250, props: { edit: w.id } });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "my-menu", kind: "popup", width: 200, height: 300, props: { tab: "space", target: { id: w.id } } });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order: each subspace under its parent, each worktree space under
  // its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => { const key = where(w, ps); return { w, i, key, g: this.git[key] ?? null }; });
    const firstMain = new Map(); // repo -> the first of its main checkout's spaces
    for (const r of list) if (r.g && !r.g.linked && !firstMain.has(r.g.repo)) firstMain.set(r.g.repo, r);
    const nested = (r) => Boolean(r.g?.linked && firstMain.has(r.g.repo));
    const subs = shared("subspaces") ?? {};
    const byId = new Map(list.map((r) => [r.w.id, r]));
    const kids = new Map();
    for (const r of list) {
      const sub = byId.get(subs[r.w.id]);
      const parent = sub && sub !== r ? sub : nested(r) ? firstMain.get(r.g.repo) : null;
      if (!parent) continue;
      r.parent = parent;
      r.via = parent === sub ? "subspace" : "worktree";
      if (!kids.has(parent)) kids.set(parent, []);
      kids.get(parent).push(r);
    }
    // A worktree's record points at its repo's space (a new id there after it reopens). A space with
    // no record that isn't a worktree or temporary shows a mark that asks for its kind, once its git
    // is known (a worktree isn't known as one before).
    const kinds = lib.spaces.records(), temporary = shared("space.temporary") ?? {}, point = {};
    for (const r of list) {
      if (r.via === "worktree" && kinds[r.w.id]?.of !== r.parent.w.id) point[r.w.id] = { of: r.parent.w.id, folder: r.w.folder, machine: r.w.machine };
      r.icon = lib.spaces.kindIcon(lib.spaces.kindOf(r.w.id, kinds), r.w.folder);
      r.undecided = !kinds[r.w.id] && r.key in this.git && !r.g?.linked && !temporary[r.w.id];
    }
    if (Object.keys(point).length) lib.spaces.setRecords(point);
    const out = [];
    const seen = new Set();
    const wsList = workspaceList();
    const wsIds = new Set(wsList.map((w) => w.id));
    const activeWs = activeWorkspace(wsList);
    const assigned = shared("space.workspace") ?? {};
    const fresh = {};
    const own = (r) => {
      const e = assigned[r.w.id];
      if (e?.manual && wsIds.has(e.ws)) return e.ws;
      const rule = ruleWorkspace(place(r.w, ps), wsList);
      if (rule) return rule;
      if (e && wsIds.has(e.ws)) return e.ws;
      if (activeWs) fresh[r.w.id] = { ws: activeWs, manual: false };
      return activeWs;
    };
    const walk = (r, depth, tree, ws) => {
      if (seen.has(r)) return;
      seen.add(r);
      const at = ws ?? own(r);
      out.push({ ...r, depth, tree, kind: tree ? r.via : null, ws: at });
      const mine = kids.get(r) ?? [];
      const closed = r.g && firstMain.get(r.g.repo) === r ? this.closedTrees(r.g.repo, list) : [];
      const last = mine.length + closed.length - 1;
      mine.forEach((k, n) => walk(k, depth + 1, n === last ? "└─" : "├─", at));
      closed.forEach((c, n) => out.push({ ghost: c, w: { id: `worktree:${c.path}`, machine: r.w.machine ?? null }, depth: depth + 1, tree: mine.length + n === last ? "└─" : "├─", kind: "worktree", ws: at }));
    };
    for (const r of list) if (!r.parent) walk(r, 0, null, null);
    for (const r of list) walk(r, 0, null, null); // parents that point at each other
    if (Object.keys(fresh).length) setShared("space.workspace", { ...assigned, ...fresh });
    const real = out.filter((r) => !r.ghost);
    this.spaceWorkspace = Object.fromEntries(real.map((r) => [r.w.id, r.ws]));
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = real.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < real.length; i++) {
        const from = order.indexOf(real[i].w.id);
        if (from === i) continue;
        run("space.move", { id: real[i].w.id, index: i + 1 });
        moved.add(real[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => (r.ghost || this.shown.has(r.w.id)) && (!activeWs || r.ws === activeWs));
  }

  // A repo's worktrees that no space shows: no linked space of the repo is at their top.
  closedTrees(repo, list) {
    const open = new Set(list.filter((r) => r.g?.linked && r.g.repo === repo).map((r) => normPath(r.g.top)));
    return (this.trees[repo] ?? []).filter((w) => !open.has(normPath(w.path)));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const rows = this.ordered().filter((r) => !collapsed || !r.ghost);
    const draw = (r) => (r.ghost ? this.closedRow(r, t) : collapsed ? this.compact(r, t) : this.row(r, t));
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length && !rows.length && !loading(null) && workspaceList().length) {
      const ws = workspaceList().find((w) => w.id === activeWorkspace());
      return [div().px(collapsed ? 0 : 8).py(6).text_size(12).text_color(t.dim).when(!collapsed, (el) => el.child(`No spaces in ${ws?.name ?? "this workspace"} yet.`))];
    }
    // Where the active space's row and its group (its top-level space and everything under
    // it) land among the list's children, so render can scroll them into view.
    const activeIn = (list, from = 0) => {
      const active = list.findIndex((r) => !r.ghost && r.w.active);
      if (active < 0) return null;
      let root = active;
      while (root > 0 && list[root].depth > 0) root--;
      let last = root;
      while (last + 1 < list.length && list[last + 1].depth > 0) last++;
      return { root: from + root, last: from + last, active: from + active };
    };
    // Each child's height, as written below, so render knows where a row sits without measuring.
    const tall = (r) => (collapsed && !r.ghost ? 26 : rowHeight(r));
    if (!remote.length) {
      this.activeAt = activeIn(rows);
      this.heights = rows.length ? rows.map(tall) : [28];
      return loading(null) && !rows.length ? [loadingRow(null)] : rows.map(draw);
    }
    this.activeAt = null;
    this.heights = [];
    let before = 0;
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      const headHeight = collapsed ? 30 : 26;
      if (!collapsed && rebuilt) {
        this.heights.push(headHeight);
        return [head];
      }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      const list = [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];
      const at = folded ? null : activeIn(mine, before + 1 + guidance.length);
      if (at) this.activeAt = at;
      // The login note's two text lines come to about 44 px; it shows only while a machine waits for one.
      this.heights.push(headHeight, ...guidance.map(() => 44), ...(folded ? [] : mine.length ? mine.map(tall) : [28]));
      before += list.length;
      return list;
    });
  }

  // Only what's unusual, after the name: "spike ±3 ↓1 ↑2". The branch goes when the
  // name already says it (a worktree is named after its branch), and master/main go:
  // nearly every space is on one. A space renamed away from its repo's folder keeps
  // its branch, master/main included, since the name no longer says where it is.
  shownBranch(g, tree, name) {
    const raw = g.branch ?? "detached";
    const same = (a) => a.toLowerCase() === name.toLowerCase();
    const renamed = !tree && !same(g.name);
    return same(raw) || (!renamed && (raw === "master" || raw === "main")) ? "" : raw;
  }

  // After the branch, at the row's right edge, a chip for each thing waiting: the uncommitted files (a
  // click opens that space's Changes), the commits to pull and those to push (a click runs it); last, a
  // worktree's pull request: its state's icon, its number, and an icon for checks that failed or still
  // run (a click opens it in the browser). The chips keep their width and the branch is cut first. With no branch to show, the tail takes only the chips' width and
  // the name gets the rest. A chip's hover differs from the row's.
  gitTail(g, where, key, w, t) {
    const hover = w.active ? t.hover : t.selected;
    const pr = this.prOf(g), checks = pr ? lib.github.checksIcon(pr, 11) : null;
    const chip = (action) => lib.remote.syncChip({ action, sync: g, run: this.syncing[key], size: 11, hover, t,
      onAction: (action, cx) => this.remote(key, g, action, cx) }).px(3).rounded(4);
    return h_flex()
      .when(!where, (el) => el.flex_none())
      .when(Boolean(where), (el) => el.flex_1().min_w(0))
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.files > 0, (el) => el.child(h_flex().id("changes").flex_none().gap(3).items_center().px(3).rounded(4)
        .text_color(t.muted).cursor_pointer().hover((st) => st.bg(hover))
        .tooltip(`${g.files} uncommitted ${g.files === 1 ? "file" : "files"} · open Changes`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.openChanges(w); })
        // The Changes button's ± (my-tabs): a green + over a red −.
        .child(div().relative().size(11).flex_none()
          .child(svg("mods/my-tabs/plus.svg").absolute().size(11).text_color(t.ansi2))
          .child(svg("mods/my-tabs/minus.svg").absolute().size(11).text_color(t.ansi1)))
        .child(div().child(String(g.files)))))
      .when(g.behind > 0, (el) => el.child(chip("pull")))
      .when(g.ahead > 0, (el) => el.child(chip("push")))
      .when(Boolean(pr), (el) => el.child(h_flex().id("pull-request").flex_none().gap(3).items_center().px(3).rounded(4)
        .text_color(t.muted).cursor_pointer().hover((st) => st.bg(hover))
        .tooltip(`${lib.github.prWords(pr)} · open in the browser`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); cx.open_url(pr.url); })
        .child(lib.github.prIcon(pr, 12))
        .child(div().child(`#${pr.number}`))
        .when(Boolean(checks), (e) => e.child(checks))));
  }

  row({ w, i, key, g, tree, depth, kind, icon, undecided }, t) {
    const on = w.active;
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    // A worktree goes by its branch: its folder can be named anything.
    const name = kind === "worktree" && g?.branch && g.branch !== "(detached)" ? g.branch : w.name;
    const where = g ? this.shownBranch(g, kind === "worktree", name) : "";
    // Each chip in the tail takes about 26 px from the name (the pull request's, twice that), so the
    // branch keeps some room.
    const chips = g ? (g.files > 0) + (g.behind > 0) + (g.ahead > 0) + (this.prOf(g) ? 2 : 0) : 0;
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) selectSpace({ id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), el => el.pl(22 * depth).child(svg(kind === "worktree" ? "mods/workspace-chrome/branch.svg" : icon ?? "mods/workspace-chrome/layers.svg").size(13).text_color(kind === "worktree" ? treeColor(settled(w.status, (a) => a.space === w.id), t) : t.dim)))
          .when(!tree, el => el.child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff")
            .child(icon ? svg(icon).size(12).text_color("#ffffff") : [...w.name][0]?.toUpperCase() ?? "?")))
          // A worktree reads the same open or not: gray, like one with no space.
          .child(div().truncate().text_color(kind === "worktree" ? t.dim : t.foreground).when(!where, (el) => el.flex_1().min_w(0)).when(Boolean(where), (el) => el.flex_shrink(0).max_w(150 - 26 * chips)).child(name))
          // No kind recorded yet: a click asks for it, without selecting the space.
          .when(Boolean(undecided), el => el.child(div().id(`kind-ask-${w.id}`).flex_none().cursor_pointer().text_color(t.dim)
            .hover((s) => s.text_color(t.foreground)).tooltip("No kind yet: click to choose one")
            .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.editSpace(w); })
            .child(svg("mods/my-spaces/icons/circle-help.svg").size(11))))
          // Made as "Temporary space" (my-menu): no anchor tab, closes with its last tab.
          .when(Boolean((shared("space.temporary") ?? {})[w.id]), el => el.child(svg("mods/workspace-chrome/clock.svg").size(11).flex_none().text_color(t.dim).tooltip("Temporary: closes with its last tab")))
          .when(Boolean(g), (el) => el.child(this.gitTail(g, where, key, w, t))),
      );
  }

  // A worktree with no space, dimmed under its repo: click opens a space there.
  closedRow({ ghost, w, tree, depth }, t) {
    return h_flex().id(`space-${w.id}`).px(8).h(rowHeight({ tree })).flex_none().gap(9).items_center().rounded(8)
      .text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.muted))
      .tooltip(`${ghost.path} · no space open: click to open one`)
      .on_click(() => run("space.new", { folder: ghost.path, machine: w.machine ?? "" }))
      .child(h_flex().pl(22 * depth).child(svg("mods/workspace-chrome/branch.svg").size(13)))
      .child(div().flex_1().min_w(0).truncate().child(ghost.branch ?? base(ghost.path)));
  }

  compact({ w, i }, t) {
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => selectSpace({ id: w.id }))
      .child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().absolute().right(5).text_color(tone(t, settled(w.status, (a) => a.space === w.id))).child(glyph(settled(w.status, (a) => a.space === w.id)))));
  }

  // The scroll requests that center a group, or none when it's all on screen. A group taller
  // than the list centers the active row instead. A request shows an item with the least
  // movement, so the list goes to its start first; then revealing the row whose bottom edge
  // sits half a screen below the target's middle scrolls down just far enough to center it.
  centering({ root, last, active }, view, scrolled) {
    const ends = [];
    this.heights.reduce((y, h) => (ends.push(y + h), y + h), 0);
    const span = (from, to) => [from ? ends[from - 1] : 0, ends[to]];
    const [top, bottom] = span(root, last);
    if (top >= scrolled && bottom <= scrolled + view) return [];
    const [from, to] = bottom - top <= view ? [top, bottom] : span(active, active);
    const edge = (from + to) / 2 + view / 2;
    const nearest = ends.reduce((k, e, i) => (Math.abs(e - edge) < Math.abs(ends[k] - edge) ? i : k), 0);
    return [0, nearest];
  }

  render(cx) {
    if (this.waiting) return div();
    const t = theme();
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    // "subspaces" and "space.workspace" are never pruned here: spaces() can be
    // empty or partial for a moment (start, update restart, a layout loading),
    // and pruning then wiped every relation. Space ids aren't reused, so an
    // entry for a closed space is just ignored.
    const items = this.grouped(t, collapsed);
    // Switching spaces centers the active one's group, unless the whole group is already on
    // screen. Before the first layout the viewport reads 0, so the next frame tries again.
    // One scroll request runs per frame, hence the steps.
    const key = `${sp.find((p) => p.active)?.id}|${collapsed}`;
    if (this.activeAt && key !== this.revealed) {
      const view = this.scroll.viewport_size().height;
      if (view > 0) {
        this.revealed = key;
        this.revealSteps = this.centering(this.activeAt, view, this.scroll.offset().y);
      } else cx.spawn(async (cx) => { await cx.sleep(16); cx.notify(); });
    }
    if (this.revealSteps?.length) {
      this.scroll.scroll_to_item(this.revealSteps.shift());
      if (this.revealSteps.length) cx.spawn(async (cx) => { await cx.sleep(16); cx.notify(); });
    }
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().h(31).pl(16).pr(10).items_center().justify_between().text_size(11.5).text_color(t.dim)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed, el => el.child(div().min_w(0).truncate().child(workspaceList().find((w) => w.id === activeWorkspace())?.name || "Spaces")))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => openOverlay({ mod: "my-menu", kind: "popup", width: 200, height: 80, props: { tab: "space-new" } }))
          .child(svg("mods/workspace-chrome/plus.svg").size(14))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always")
        .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
        .track_scroll(this.scroll)
        .children(items))
      .child(this.workspaceBar(t, collapsed));
  }
}
