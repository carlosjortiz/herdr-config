// The history of every branch of a repository as a graph, laid out like Zed's git graph: the refs,
// the graph, then each commit's message, date, author and hash. A click on a commit opens its details
// on the right. The Changes panel opens it as a dialog; its ↗ reopens it as a window that stays open.
// Props: { root, on, mode: "dialog" | "window", overlay }. Opened without a root (the
// command palette's mod.open), it shows the repository of the focused pane's folder.

import { View, div, svg, image, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list, InputState, Input, Popover } from "gpui-base";
import { exec, readTextFile, writeTextFile, theme, settings, props, openOverlay, closeOverlay, focused, panes, spaces, appHome } from "herdr";
import { layout, parseRefs, chips } from "./lanes.js";
import { git } from "./actions.js";

// The code several mods use lives in mods/my-brand/lib, which publishes it on this object: a mod can't
// import another mod's files. `rev` is set once it is there.
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
const LIMIT = 3000;
const icon = (name) => `mods/my-graph/icons/${name}.svg`;

// The graph's geometry, in px: row height, the gap between lanes, the first lane's x, the node's
// radius and the radius of a bend.
const ROW = 26, LANE = 14, PAD = 12, NODE = 4, BEND = 6, MAX_LANES = 20;
// The Graph column is never narrower than its header, even with a single lane.
const GRAPH_MIN = 64;
const laneX = (col) => PAD + col * LANE;
// The table's fixed columns, and the details panel.
const COLS = { refs: 200, date: 136, author: 160, hash: 76 }, PANEL = 380;

// Each lane keeps one color. Saturated, as in Zed: the theme's terminal colors are too pale for lines.
// HEAD's line (color 0) is always the blue one; the other lanes take the rest in turn.
const HEAD_BLUE = "#3b8eea";
const PALETTE = ["#c3e04b", "#f07f2f", "#e0569b", "#23b89a", "#a25ef0", "#f2bf3b", "#e5484d", "#4cc38a", "#22b8d8", "#8b7cf6", "#d9774b"];
const laneColor = (i) => (i === 0 ? HEAD_BLUE : PALETTE[(i - 1) % PALETTE.length]);
// What a file's icon color says: new green, modified yellow, deleted red.
const KIND = { A: (t) => t.ansi2, M: (t) => t.ansi3, D: (t) => t.ansi1, T: (t) => t.ansi3 };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad2 = (n) => String(n).padStart(2, "0");
const when = (ms) => {
  const d = new Date(ms);
  return `${pad2(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

// Where the branch stands against its remote (remote.js). Null on a detached HEAD.
async function branchState(root, on, branch) {
  if (branch === "detached HEAD") return null;
  const status = await exec("git", [...READ, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=no"], { cwd: root, on });
  const dirty = status.code === 0 ? status.stdout.split("\0").filter(Boolean).map((e) => e.slice(3)) : [];
  return lib.remote.branchSync(root, on, branch, dirty).catch(() => null);
}

// Reword and squash rewrite history with a rebase whose todo todo.mjs edits; the message it sets is
// read from MESSAGE.
const HOME = appHome().replace(/\\/g, "/").replace(/\/+$/, "");
const TODO = `${HOME}/mods/my-graph/todo.mjs`, MESSAGE = `${HOME}/data/my-graph/message.txt`;
async function writeMessage(text) {
  await writeTextFile(MESSAGE, text, await readTextFile(MESSAGE).catch(() => null));
}

// The overlay ids of the graph dialogs open now: my-tabs reads it to toggle the graph.
const OPEN_DIALOGS = globalThis[Symbol.for("herdr.my-graph.dialogs.v1")] ??= new Set();

// Rewrites commits of the current branch with a scripted interactive rebase (todo.mjs): `mode`
// reword or squash, `hashes` the commits, `base` the oldest one. Merges after it are kept.
async function rewrite(root, on, mode, hashes, base, message) {
  await writeMessage(message);
  const parent = await git(root, on, ["rev-parse", "-q", "--verify", `${base}^`]).catch(() => null);
  return git(root, on, ["-c", `sequence.editor=node '${TODO}' ${mode} ${hashes.join(",")} '${MESSAGE}'`,
    "rebase", "-i", "--autostash", ...(mode === "reword" ? ["--rebase-merges"] : []), parent ? parent.trim() : "--root"]);
}

// Pull: the current branch fast-forwards from its upstream; another one is fetched straight into
// itself (fast-forward only), without checking it out.
async function pullBranch(root, on, name, current) {
  if (current) return git(root, on, ["pull", "--ff-only"]);
  const up = (await git(root, on, ["rev-parse", "--abbrev-ref", `${name}@{u}`])).trim();
  const [remote, ...rest] = up.split("/");
  return git(root, on, ["fetch", remote, `${rest.join("/")}:${name}`]);
}

// Checkout of a remote branch: a new local branch that tracks it, or, when the local branch of that
// name exists, that one, fast-forwarded to the remote. A local branch that has diverged is left as is.
async function checkoutRemote(root, on, name) {
  const local = name.split("/").slice(1).join("/");
  const exists = await git(root, on, ["rev-parse", "-q", "--verify", `refs/heads/${local}`]).then(() => true, () => false);
  if (!exists) return git(root, on, ["switch", "--track", name]);
  await git(root, on, ["switch", local]);
  await git(root, on, ["merge", "--ff-only", name]).catch(() => {
    throw new Error(`switched to ${local}, but it has diverged from ${name}: pull or rebase it`);
  });
}

// Push: to the branch's upstream, else to origin (or the only remote), which it then tracks.
async function pushBranch(root, on, name) {
  const up = await git(root, on, ["rev-parse", "--abbrev-ref", `${name}@{u}`]).catch(() => null);
  if (up) {
    const [remote, ...rest] = up.trim().split("/");
    return git(root, on, ["push", remote, `${name}:${rest.join("/")}`]);
  }
  const remotes = (await git(root, on, ["remote"])).split(/\r?\n/).filter(Boolean);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote) throw new Error("this repository has no remote");
  return git(root, on, ["push", "-u", remote, name]);
}

// The repository to show: the one in the props, else the one of the focused pane's folder.
async function repository() {
  const p = props() ?? {};
  // The branch is read each time: an action (checkout, rename) changes it.
  let { root, on = null } = p;
  if (!root) {
    const f = focused(), space = spaces().find((s) => s.active);
    const cwd = panes().find((x) => x.pane === f?.pane)?.cwd || f?.cwd || space?.folder;
    if (!cwd) return null;
    on = space?.machine ?? null;
    const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
    if (top.code !== 0) return null;
    root = top.stdout.trim();
  }
  const head = await exec("git", [...READ, "symbolic-ref", "--short", "-q", "HEAD"], { cwd: root, on });
  return { root, on, branch: head.code === 0 ? head.stdout.trim() : "detached HEAD" };
}

// Where origin lives: { kind: "github", web, slug } or { kind: "gitlab", web, host }, else null.
function host(url) {
  const m = /^(?:\w+:\/\/)?(?:[^@/]+@)?([^/:]+)[:/](.+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m) return null;
  const [, name, slug] = m;
  if (name === "github.com") return { kind: "github", web: `https://github.com/${slug}`, slug };
  if (name.includes("gitlab")) return { kind: "gitlab", web: `https://${name}/${slug}`, host: name };
  return null;
}

// Authors' pictures from the repository's host, downloaded into AVATARS (image() reads only from the
// app's folder), one file per email, once per run: what is known is kept for every graph opened
// until Herdr restarts. An author the host has no picture for is asked again after a day.
const AVATARS = "data/my-graph/avatars", RETRY = 86400000;
const avatars = globalThis[Symbol.for("herdr.myGraph.avatars.v2")] ??= new Map(); // email → file | { none: time }
const avatarFile = (email) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < email.length; i++) h = Math.imul(h ^ email.toLowerCase().charCodeAt(i), 0x01000193);
  return `${AVATARS}/${(h >>> 0).toString(36)}.png`;
};

async function avatarUrl(origin, email, git) {
  if (origin.kind === "github") {
    // GitHub knows only commits it has: ask about the author's latest one on a remote.
    const pushed = await git(["log", "--remotes", "-F", `--author=<${email}>`, "-1", "--format=%H"]);
    const hash = pushed.code === 0 ? pushed.stdout.trim() : "";
    if (!hash) return null;
    const r = await exec("gh", ["api", `repos/${origin.slug}/commits/${hash}`, "--jq", ".author.avatar_url // empty"], { timeout: 20000 });
    const url = r.code === 0 ? r.stdout.trim() : "";
    return url ? `${url}${url.includes("?") ? "&" : "?"}s=96` : null;
  }
  const r = await fetch(`https://${origin.host}/api/v4/avatar?email=${encodeURIComponent(email)}&size=96`);
  return r.ok ? (await r.json()).avatar_url ?? null : null;
}

// Finds the pictures of these authors that aren't known yet, all at once, and calls `arrived` after
// each one that shows.
async function fetchAvatars(origin, emails, git, arrived) {
  const now = Date.now();
  await Promise.all([...emails].map(async (email) => {
    const known = avatars.get(email);
    if (typeof known === "string" || (known && now - known.none < RETRY)) return;
    const file = avatarFile(email), url = await avatarUrl(origin, email, git).catch(() => null);
    const saved = url && (await exec("curl", ["-sfL", "--create-dirs", "-o", `${appHome()}/${file}`, url], { timeout: 20000 })).code === 0;
    avatars.set(email, saved ? file : { none: now });
    if (!saved) return;
    arrived();
  }));
}

// Every branch's commits, newest first, with what the table shows of each.
// Every branch's commits, or only those of `range` (a revision range: the compare view) or of
// `branch`; since a date (`since`, as git reads it) and touching a path (`path`) when given.
async function history(root, on, { range = null, branch = null, since = null, path = "" } = {}) {
  const git = (args) => exec("git", [...READ, ...args], { cwd: root, on, timeout: 60000 });
  const [remotes, origin, log] = await Promise.all([
    git(["remote"]),
    git(["remote", "get-url", "origin"]),
    git(["log", ...(range ? [range] : branch ? [branch] : ["--all"]), "--date-order", "-n", String(LIMIT), ...(since ? [`--since=${since}`] : []),
      "--format=%H%x00%h%x00%P%x00%D%x00%an%x00%ae%x00%ct%x00%s", ...(path ? ["--", path] : [])]),
  ]);
  if (log.code !== 0) throw new Error(log.stderr.trim() || "git log failed");
  const names = remotes.code === 0 ? remotes.stdout.split(/\r?\n/).filter(Boolean) : [];
  const commits = log.stdout.split("\n").filter(Boolean).map((line) => {
    const [hash, short, parents, refs, author, email, time, subject] = line.split("\0");
    return { hash, short, parents: parents ? parents.split(" ") : [], chips: chips(parseRefs(refs, names)), author, email, at: Number(time) * 1000, subject };
  });
  return { commits, limited: commits.length >= LIMIT, origin: origin.code === 0 ? host(origin.stdout) : null };
}

// A commit's message and the files it changed (a merge: against its first parent).
async function details(root, on, c) {
  const git = (args) => exec("git", [...READ, ...args], { cwd: root, on, timeout: 30000 });
  const range = c.parents.length ? [c.parents[0], c.hash] : ["--root", c.hash];
  const [body, numstat, status] = await Promise.all([
    git(["show", "-s", "--format=%B", c.hash]),
    git(["diff-tree", "-r", "--no-commit-id", "--no-renames", "-z", "--numstat", ...range]),
    git(["diff-tree", "-r", "--no-commit-id", "--no-renames", "-z", "--name-status", ...range]),
  ]);
  const files = new Map();
  const st = status.stdout.split("\0");
  for (let i = 0; i + 1 < st.length; i += 2) if (st[i]) files.set(st[i + 1], { path: st[i + 1], status: st[i][0], add: 0, del: 0 });
  for (const entry of numstat.stdout.split("\0")) {
    const [a, d, ...parts] = entry.split("\t"), f = files.get(parts.join("\t"));
    if (f) { f.add = Number(a) || 0; f.del = Number(d) || 0; }
  }
  return { message: body.code === 0 ? body.stdout.trim() : c.subject, files: [...files.values()] };
}

// The files as rows of a tree: each folder once, above its files, indented by depth.
function treeRows(files) {
  const rows = [], seen = new Set();
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    const parts = f.path.split("/");
    for (let d = 0; d < parts.length - 1; d++) {
      const folder = parts.slice(0, d + 1).join("/");
      if (!seen.has(folder)) { seen.add(folder); rows.push({ folder: true, name: parts[d], depth: d, key: folder }); }
    }
    rows.push({ folder: false, name: parts.at(-1), depth: parts.length - 1, key: f.path, file: f });
  }
  return rows;
}

// The strokes of one row's graph cell: one path per color, then the node.
// Flat: only the node, when a filter left gaps in the history that lines would bridge wrongly.
function rowPaths(row, refs, flat) {
  const mid = ROW / 2, byColor = new Map();
  const stroke = (color) => {
    if (!byColor.has(color)) byColor.set(color, PathBuilder.stroke(1.75));
    return byColor.get(color);
  };
  for (const l of flat ? [] : row.lines) {
    if (l.kind === "pass") { stroke(l.color).move_to(laneX(l.col), 0).line_to(laneX(l.col), ROW); continue; }
    const from = laneX(l.from), to = laneX(l.to), dir = Math.sign(to - from);
    if (l.kind === "in") {
      // Down its own lane, then across into the node.
      if (!dir) { stroke(l.color).move_to(from, 0).line_to(from, mid - NODE); continue; }
      stroke(l.color).move_to(from, 0).line_to(from, mid - BEND).curve_to(from + dir * BEND, mid, from, mid).line_to(to - dir * NODE, mid);
    } else {
      // Out of the node, across to the parent's lane, then down it.
      if (!dir) { stroke(l.color).move_to(from, mid + NODE).line_to(from, ROW); continue; }
      stroke(l.color).move_to(from + dir * NODE, mid).line_to(to - dir * BEND, mid).curve_to(to, mid + BEND, to, mid).line_to(to, ROW);
    }
  }
  const x = laneX(row.col), paths = [...byColor].map(([color, b]) => ({ path: b.build(), color }));
  // A commit with refs is tied to its chips by a dotted line from the cell's left edge.
  if (refs) paths.push({ path: PathBuilder.stroke(1).dash_array([2, 3]).move_to(0, mid).line_to(x - NODE - 2, mid).build(), color: row.color });
  const ring = PathBuilder.stroke(1.75).move_to(x + NODE, mid).arc_to(NODE, NODE, 0, false, true, x - NODE, mid).arc_to(NODE, NODE, 0, false, true, x + NODE, mid).build();
  paths.push({ path: ring, color: row.color });
  return paths;
}

export default class Graph extends View {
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
    this.commits = []; this.rows = []; this.width = 1; this.paths = []; this.error = null; this.loading = true;
    // The commit clicked, and what was read of it: { hash, message, files, tree } once loaded.
    this.selected = null; this.detail = null;
    // The right-click menu ({ x, y, items }), the question asked before an action ({ title, detail,
    // ok, danger, input, then }), the action running (its label), and the operation git stopped half
    // way (remote.js).
    this.menu = null; this.ask = null; this.busy = null; this.op = null;
    // Compare with the current branch: { name, mine, theirs } (the counts once read).
    this.compare = null;
    // The commits picked with Ctrl/Shift (hashes), the last one clicked, and the keys held at the press.
    this.multi = new Set(); this.anchor = null; this.mods = null;
    // The filters: text and author pick among the commits loaded; branch, since and path are asked of
    // git. `visible` holds the indexes of the commits shown.
    this.filter = { text: "", author: null, branch: null, since: null, path: "" };
    this.visible = []; this.branches = []; this.picking = null;
    this.search = InputState.new({ placeholder: "Search: hash, branch, tag, author, message" });
    this.search.on("change", (_e, cx) => { this.filter.text = this.search.value().trim(); this.refilter(); cx.notify(); });
    this.pathInput = InputState.new({ placeholder: "Folder or file" });
    this.pathInput.on("submit", (_e, cx) => this.setFilter({ path: this.pathInput.value().trim() }, cx));
    this.handle = cx.focus_handle();
    // The reload icon turns while the history loads, and at least one full turn so a quick reload
    // shows too: eight frames, each 45° further (icons/refresh-N.svg).
    this.spin = 0; this.spinUntil = 0;
    cx.timer.every(80, (cx) => {
      if (!this.loading && Date.now() >= this.spinUntil && this.spin === 0) return;
      this.spin = (this.spin + 1) % 8;
      cx.notify();
    });
    // The open graph dialogs, for the key that opens one (my-tabs.git_graph) to close it instead.
    if (props()?.mode === "dialog" && props()?.overlay) OPEN_DIALOGS.add(props().overlay);
    this.load(cx);
  }

  close() { OPEN_DIALOGS.delete(props()?.overlay); }

  load(cx) {
    this.loading = true; this.spinUntil = Date.now() + 640;
    cx.spawn(async (cx) => {
      try {
        const where = await repository();
        if (!where) throw new Error("Not a git repository");
        Object.assign(this, where);
        const [{ commits, limited, origin }, sync, op] = await Promise.all([
          history(where.root, where.on, { range: this.compare ? `HEAD...${this.compare.name}` : null, ...this.filter }), branchState(where.root, where.on, where.branch), lib.remote.ongoing(where.root, where.on),
        ]);
        this.sync = sync; this.op = op;
        const { rows, width } = layout(commits, commits.find((c) => c.chips.some((ch) => ch.head))?.hash);
        this.commits = commits; this.rows = rows; this.width = width; this.limited = limited; this.origin = origin;
        this.byHash = new Map(commits.map((c, i) => [c.hash, i]));
        // The branches the Branch filter offers: local ones, then remote ones.
        const refs = (await git(where.root, where.on, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"]).catch(() => "")).split(/\r?\n/);
        this.branches = [...refs.filter((r) => r.startsWith("refs/heads/")).map((r) => r.slice(11)),
          ...refs.filter((r) => r.startsWith("refs/remotes/") && !r.endsWith("/HEAD")).map((r) => r.slice(13))];
        // Each row's strokes are built the first time it shows.
        this.paths = [];
        this.refilter();
        if (this.selected && !this.byHash.has(this.selected)) { this.selected = null; this.detail = null; }
        this.error = null;
        if (this.compare) {
          const [mine, theirs] = (await git(where.root, where.on, ["rev-list", "--left-right", "--count", `HEAD...${this.compare.name}`])).trim().split(/\s+/).map(Number);
          this.compare = { ...this.compare, mine, theirs };
        }
      } catch (e) { this.error = String(e?.message ?? e); }
      finally { this.loading = false; cx.notify(); }
      // The branch's pull request: the one known (the Changes panel asks too), else asked of gh when due.
      if (this.sync?.upstream && !this.sync.isMain && lib.remote.prDue(this.root, this.branch)) {
        if (await lib.remote.askPr(this.root, this.on, this.branch)) cx.notify();
      }
      // The pictures of the authors of the latest commits.
      if (!this.origin) return;
      const read = (args) => exec("git", [...READ, ...args], { cwd: this.root, on: this.on });
      await fetchAvatars(this.origin, new Set(this.commits.slice(0, 500).map((c) => c.email)), read, () => cx.notify());
    });
  }

  // An author's picture, else their initials on the lane's color.
  avatar(c, size, color, t) {
    const file = avatars.get(c.email);
    if (typeof file === "string") return image(file).size(size).flex_none().rounded_full();
    return div().size(size).flex_none().rounded_full().flex().items_center().justify_center().bg(`${color}33`).border_1().border_color(`${color}99`)
      .text_size(Math.round(size * 0.34)).font_semibold().text_color(t.foreground).child(initials(c.author));
  }

  // A file of the selected commit, in the diff window: what the commit changed in it, read only.
  // Over the graph's dialog it opens as a dialog too, since a window would go under it.
  openDiff(c, f) {
    const dialog = props()?.mode !== "window";
    openOverlay({
      kind: dialog ? "dialog" : "window", key: "my-diff", mod: "my-diff",
      ...(dialog ? { width: 0.8, height: 0.85 } : {}),
      props: {
        root: this.root, on: this.on, path: f.path, fill: dialog,
        commit: { hash: c.hash, parent: c.parents[0] ?? null, short: c.short },
        files: this.detail.files.map((g) => ({ path: g.path, status: g.status })),
      },
    });
  }

  select(hash, cx, keep = false) {
    if (keep && this.selected === hash) { cx.notify(); return; }
    this.selected = this.selected === hash && !keep ? null : hash;
    this.detail = null;
    cx.notify();
    const c = this.commits[this.byHash.get(hash)];
    if (!this.selected || !c) return;
    cx.spawn(async (cx) => {
      const d = await details(this.root, this.on, c).catch(() => ({ message: c.subject, files: [] }));
      if (this.selected !== hash) return;
      this.detail = { hash, ...d, tree: treeRows(d.files) };
      cx.notify();
    });
  }

  deselect(cx) {
    this.selected = null; this.detail = null;
    cx.notify();
  }

  // Pull, push, publish or open the PR (remote.js); then the history and the counts load again.
  remote(action, cx) {
    if (!this.root || this.syncing) return;
    const { root, on, branch } = this;
    this.syncing = action; this.note = null;
    cx.spawn(async (cx) => {
      try { await lib.remote.runRemote(action, { root, on, branch }); }
      catch (e) { this.note = `${lib.remote.REMOTE[action].name} failed: ${e.message ?? e}`; }
      finally { this.syncing = null; if (action !== "pr") this.load(cx); cx.notify(); }
    });
    cx.notify();
  }

  // Runs an action's git commands in order. The history loads again after; a failure shows in the bar.
  act(label, commands, cx) {
    if (this.busy || !this.root) return;
    const { root, on } = this;
    this.busy = label; this.note = null; this.menu = null; this.ask = null;
    cx.spawn(async (cx) => {
      try { for (const step of commands) await (typeof step === "function" ? step(root, on) : git(root, on, step)); }
      catch (e) { this.note = `${label} failed: ${e.message ?? e}`; }
      finally { this.busy = null; this.load(cx); }
    });
    cx.notify();
  }

  // Asks before an action: a question, a text to type when `input` is given ({ value, placeholder }),
  // and the button. `then(text, cx)` runs on yes, with the text typed (null without a field).
  confirm({ title, detail, input, ok, danger }, then, cx) {
    let field = null;
    if (input) {
      field = InputState.new({ value: input.value ?? "", placeholder: input.placeholder ?? "" });
      if (input.value) field.set_selected_range({ start: 0, end: input.value.length });
      field.on("submit", (_e, cx) => this.answer(cx));
      field.focus();
    }
    this.menu = null;
    this.ask = { title, detail, ok: ok ?? "OK", danger: Boolean(danger), input: field, then };
    cx.notify();
  }

  answer(cx) {
    const ask = this.ask;
    const text = ask?.input ? ask.input.value().trim() : null;
    if (!ask || (ask.input && !text)) return;
    this.ask = null;
    ask.then(text, cx);
    cx.notify();
  }

  // A right-click's menu: over the Refs column, the actions on that commit's branches; elsewhere, the
  // commit's own. An item is { label, run(cx), danger, disabled, sep } or { header } (sep: a line above).
  openMenu(hash, x, cx) {
    const c = this.commits[this.byHash?.get(hash)];
    if (!c || this.busy) return;
    if (this.multi.size > 1 && this.multi.has(hash)) {
      this.menuFor = [
        { label: "Copy Revision Numbers", run: (cx) => { cx.write_to_clipboard([...this.multi].join("\n")); this.menu = null; cx.notify(); } },
        { label: `Squash ${this.multi.size} Commits…`, run: (cx) => this.squash(cx) },
      ];
      cx.notify();
      return;
    }
    const refs = x < COLS.refs && c.chips.some((ch) => ch.kind !== "tag");
    this.menuFor = refs ? this.branchMenu(c) : this.commitMenu(c);
    this.multi = new Set();
    this.select(hash, cx, true);
  }

  // The commit's actions, IntelliJ's. A merge commit is cherry-picked or reverted against its first
  // parent. Undo Commit is for the last commit while it is not pushed.
  commitMenu(c) {
    const ask = (q, then) => (cx) => this.confirm(q, then, cx);
    const head = this.commits.find((x) => x.chips.some((ch) => ch.head))?.hash ?? this.commits[0]?.hash;
    const merge = c.parents.length > 1 ? ["-m", "1"] : [];
    const pushed = this.sync?.upstream && this.sync.ahead === 0;
    const reset = (mode, what) => ({ label: `Reset to Here (${mode})`, danger: mode === "hard",
      run: ask({ title: `Reset ${this.branch} to ${c.short} (${mode})?`, detail: what, ok: "Reset", danger: mode === "hard" }, (_t, cx) => this.act("Reset", [["reset", `--${mode}`, c.hash]], cx)) });
    return [
      { label: "Copy Revision Number", run: (cx) => { cx.write_to_clipboard(c.hash); this.menu = null; cx.notify(); } },
      { label: "Show Diff with Local", run: (cx) => this.diffWithLocal(c, cx) },
      { label: "Checkout Revision", sep: true, run: ask({ title: `Check out ${c.short}?`, detail: "HEAD will point at this commit, on no branch (detached HEAD).", ok: "Checkout" },
        (_t, cx) => this.act("Checkout", [["checkout", "--detach", c.hash]], cx)) },
      { label: "Cherry-Pick", sep: true, disabled: c.hash === head, run: (cx) => this.act("Cherry-pick", [["cherry-pick", ...merge, c.hash]], cx) },
      { label: "Revert Commit", run: ask({ title: `Revert ${c.short}?`, detail: "A new commit undoes its changes.", ok: "Revert" }, (_t, cx) => this.act("Revert", [["revert", "--no-edit", ...merge, c.hash]], cx)) },
      { label: "Undo Commit", disabled: c.hash !== head || !c.parents.length || pushed,
        run: ask({ title: `Undo ${c.short}?`, detail: "The commit goes away and its changes stay, uncommitted.", ok: "Undo" }, (_t, cx) => this.act("Undo commit", [["reset", "--soft", "HEAD~1"]], cx)) },
      { label: "Edit Commit Message…", run: (cx) => this.reword(c, head, cx) },
      { header: `Reset ${this.branch} to here`, sep: true },
      reset("soft", "Commits after it go away; their changes stay staged."),
      reset("mixed", "Commits after it go away; their changes stay, unstaged."),
      reset("keep", "Commits after it go away; your uncommitted changes stay, and it stops if they would be overwritten."),
      reset("hard", "Commits after it AND every uncommitted change are lost."),
      { label: "New Branch…", sep: true, run: ask({ title: `New branch at ${c.short}`, input: { placeholder: "Branch name" }, ok: "Create" }, (name, cx) => this.act("New branch", [["switch", "-c", name, c.hash]], cx)) },
      { label: "New Tag…", run: ask({ title: `New tag at ${c.short}`, input: { placeholder: "Tag name" }, ok: "Create" }, (name, cx) => this.act("New tag", [["tag", name, c.hash]], cx)) },
    ];
  }

  // Checks the commits are on the current branch and whether any is pushed already: the question
  // before rewriting them warns that the branch will then need a force push.
  async rewritable(hashes) {
    const { root, on } = this;
    for (const h of hashes) {
      if (await git(root, on, ["merge-base", "--is-ancestor", h, "HEAD"]).then(() => false, () => true)) throw new Error("only commits of the current branch can be rewritten");
    }
    const up = await git(root, on, ["rev-parse", "-q", "--verify", "@{u}"]).catch(() => null);
    if (!up) return false;
    for (const h of hashes) if (await git(root, on, ["merge-base", "--is-ancestor", h, "@{u}"]).then(() => true, () => false)) return true;
    return false;
  }

  // A new message for a commit: the last one is amended (only its message), an older one is
  // reworded by a rebase.
  reword(c, head, cx) {
    this.menu = null;
    cx.spawn(async (cx) => {
      let pushed;
      try { pushed = await this.rewritable([c.hash]); }
      catch (e) { this.note = `Edit message failed: ${e.message}`; cx.notify(); return; }
      this.confirm({ title: `Edit the message of ${c.short}`, input: { value: c.subject }, ok: "Save",
        detail: pushed ? "It is already pushed: the branch will need a force push." : null, danger: pushed },
      (text, cx) => this.act("Edit message", [c.hash === head
        ? ["commit", "--amend", "--only", "--no-verify", "-m", text]
        : (root, on) => rewrite(root, on, "reword", [c.hash], c.hash, text)], cx), cx);
    });
    cx.notify();
  }

  // The commits picked with Ctrl or Shift become one, the oldest's place in history, with the
  // message typed. They must be on the current branch, with no merge after the oldest.
  squash(cx) {
    const picked = [...this.multi].map((h) => this.commits[this.byHash.get(h)]).sort((a, b) => this.byHash.get(b.hash) - this.byHash.get(a.hash));
    const oldest = picked[0];
    this.menu = null;
    cx.spawn(async (cx) => {
      let pushed;
      try {
        pushed = await this.rewritable(picked.map((c) => c.hash));
        const merges = (await git(this.root, this.on, ["rev-list", "--merges", `${oldest.hash}..HEAD`])).trim();
        if (merges) throw new Error("there is a merge after the oldest commit");
      } catch (e) { this.note = `Squash failed: ${e.message}`; cx.notify(); return; }
      this.confirm({ title: `Squash ${picked.length} commits`, input: { value: oldest.subject }, ok: "Squash",
        detail: pushed ? "Some are already pushed: the branch will need a force push." : null, danger: pushed },
      (text, cx) => { this.multi = new Set(); this.act("Squash", [(root, on) => rewrite(root, on, "squash", picked.map((c) => c.hash), oldest.hash, text)], cx); }, cx);
    });
    cx.notify();
  }

  // Whether a filter leaves gaps in the history: then the graph shows only the nodes.
  flat() {
    const f = this.filter;
    return Boolean(f.text || f.author || f.since || f.path);
  }

  // The commits shown: those matching the search (hash, branch or tag name, author, message) and the
  // author picked.
  refilter() {
    const q = this.filter.text.toLowerCase(), who = this.filter.author;
    const match = (c) => (!who || c.author === who) && (!q || c.hash.startsWith(q) || c.subject.toLowerCase().includes(q)
      || c.author.toLowerCase().includes(q) || c.chips.some((ch) => ch.names.some((n) => n.toLowerCase().includes(q))));
    this.visible = this.commits.flatMap((c, i) => (match(c) ? [i] : []));
    const flat = this.flat();
    if (flat !== this.wasFlat) { this.paths = []; this.wasFlat = flat; }
  }

  // Sets filters: those git applies load the history again.
  setFilter(change, cx) {
    this.filter = { ...this.filter, ...change }; this.picking = null;
    if ("branch" in change || "since" in change || "path" in change) this.load(cx);
    else { this.refilter(); cx.notify(); }
  }

  // The row under the bar, as in IntelliJ: the search, then Branch, User, Date and Path, each a list
  // to pick from, Clear once one is set, and at the end the branch's pull, push and PR.
  filterBar(t) {
    const f = this.filter;
    const authors = [...new Set(this.commits.map((c) => c.author))].sort((a, b) => a.localeCompare(b));
    const dates = [["Last 24 hours", "24 hours ago"], ["Last 7 days", "1 week ago"], ["Last 30 days", "1 month ago"], ["Last year", "1 year ago"]];
    const option = (id, label, on, pick) => h_flex().id(id).h(26).flex_none().px(8).gap(6).items_center().rounded(5).cursor_pointer().text_size(12.5)
      .when(on, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => pick(cx))
      .child(div().min_w(0).truncate().child(label));
    const picker = (id, title, value, options) => Popover.new(`filter-${id}`).open(this.picking === id)
      .on_open_change((open, cx) => { this.picking = open ? id : null; if (open && id === "path") { this.pathInput.set_value(f.path); this.pathInput.focus(); } cx.notify(); })
      .trigger(h_flex().id(`filter-${id}-trigger`).h(26).px(8).gap(4).items_center().rounded(6).cursor_pointer().text_size(12)
        .text_color(value ? t.foreground : t.muted).when(Boolean(value), (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
        .child(div().max_w(180).truncate().child(`${title}: ${value || "All"}`)).child(svg(icon("chevron-down")).size(11).flex_none()))
      .content(v_flex().id(`filter-${id}-list`).w(260).max_h(360).mt(4).p(4).gap(1).rounded(8).overflow_y_scroll()
        .bg(t.popover ?? t.raised).border_1().border_color(t.border).text_color(t.foreground)
        .children(options));
    const active = Boolean(f.text || f.author || f.branch || f.since || f.path);
    return h_flex().h(36).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(Input.new(this.search).w(300).h(26).px(8).items_center().rounded(6).border(1).border_color(f.text ? t.accent : t.border).bg(t.background).text_size(12.5))
      .child(picker("branch", "Branch", f.branch, [
        option("branch-all", "All branches", !f.branch, (cx) => this.setFilter({ branch: null }, cx)),
        ...this.branches.map((b) => option(`branch-${b}`, b, f.branch === b, (cx) => this.setFilter({ branch: b }, cx))),
      ]))
      .child(picker("author", "User", f.author, [
        option("author-all", "All users", !f.author, (cx) => this.setFilter({ author: null }, cx)),
        ...authors.map((a) => option(`author-${a}`, a, f.author === a, (cx) => this.setFilter({ author: a }, cx))),
      ]))
      .child(picker("since", "Date", dates.find(([, v]) => v === f.since)?.[0], [
        option("since-all", "Any time", !f.since, (cx) => this.setFilter({ since: null }, cx)),
        ...dates.map(([label, v]) => option(`since-${v}`, label, f.since === v, (cx) => this.setFilter({ since: v }, cx))),
      ]))
      .child(picker("path", "Path", f.path, [
        Input.new(this.pathInput).h(28).px(8).items_center().rounded(6).border(1).border_color(t.accent).bg(t.background).text_size(12.5),
        option("path-all", "Any path", !f.path, (cx) => this.setFilter({ path: "" }, cx)),
      ]))
      .child(div().flex_1())
      .when(active, (e) => e.child(div().text_size(11).text_color(t.dim)
        .child(`${this.visible.length} of ${this.commits.length}`)))
      .when(active, (e) => e.child(this.textButton(t, "filter-clear", "✕ Clear", (_e, cx) => {
        this.search.set_value(""); this.pathInput.set_value("");
        const reload = f.branch || f.since || f.path;
        this.filter = { text: "", author: null, branch: null, since: null, path: "" };
        if (reload) this.load(cx); else { this.refilter(); cx.notify(); }
      })))
      // Pull, push and PR, as in the Changes panel: shown only when there is something to do.
      .child(lib.remote.syncButtons({
        sync: this.sync, pr: lib.remote.prOf(this.root, this.branch), syncing: this.syncing, busy: this.loading, t,
        icon, onAction: (action, cx) => this.remote(action, cx),
      }));
  }

  // A click picks one commit; Ctrl adds or removes one from the pick, Shift picks the run from the
  // last one clicked. Squash works on the pick.
  click(hash, cx) {
    const m = this.mods ?? {};
    if (m.control || m.platform) {
      if (!this.multi.size && this.selected) this.multi.add(this.selected);
      this.multi.has(hash) ? this.multi.delete(hash) : this.multi.add(hash);
      this.anchor = hash; this.selected = this.multi.size === 1 ? [...this.multi][0] : null; this.detail = null;
      if (this.selected) this.select(this.selected, cx, true); else cx.notify();
      return;
    }
    if (m.shift && (this.anchor ?? this.selected)) {
      const pos = (h) => this.visible.indexOf(this.byHash.get(h));
      const [a, b] = [pos(this.anchor ?? this.selected), pos(hash)].sort((x, y) => x - y);
      this.multi = new Set(this.visible.slice(a, b + 1).map((i) => this.commits[i].hash));
      this.selected = null; this.detail = null;
      cx.notify();
      return;
    }
    this.multi = new Set(); this.anchor = hash;
    this.select(hash, cx);
  }

  // The commit against the files as they are now, in the diff window: every tracked file that differs.
  diffWithLocal(c, cx) {
    this.menu = null;
    const { root, on } = this;
    cx.spawn(async (cx) => {
      const out = await git(root, on, ["diff", "--name-status", "--no-renames", "-z", c.hash]).catch((e) => { this.note = `Diff failed: ${e.message}`; return null; });
      const parts = out?.split("\0") ?? [], files = [];
      for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) files.push({ path: parts[i + 1], status: parts[i][0] });
      if (out !== null && !files.length) this.note = `No differences with ${c.short}`;
      if (files.length) {
        const dialog = props()?.mode !== "window";
        openOverlay({
          kind: dialog ? "dialog" : "window", key: "my-diff", mod: "my-diff", ...(dialog ? { width: 0.8, height: 0.85 } : {}),
          props: { root, on, path: files[0].path, fill: dialog, files, commit: { hash: null, parent: c.hash, short: "local" } },
        });
      }
      cx.notify();
    });
    cx.notify();
  }

  // The actions on each branch of a commit, IntelliJ's: those that act on the current branch are
  // left out on the current branch's own chip. A remote branch checks out as a local branch that
  // tracks it, and its Delete deletes it on the remote.
  branchMenu(c) {
    const ask = (q, then) => (cx) => this.confirm(q, then, cx);
    // A chip can stand for a local branch and the same branch on a remote: each gets its section.
    const refs = c.chips.filter((ch) => ch.kind !== "tag" && ch.label !== "HEAD")
      .flatMap((ch) => ch.names.map((name, k) => ({ name, remote: ch.kind === "remote" || k > 0, current: ch.head && k === 0 })));
    const items = refs.flatMap(({ name, remote, current }, i) => {
      const [remoteName, ...rest] = remote ? name.split("/") : [];
      const short = remote ? rest.join("/") : name;
      return [
        { header: name, sep: i > 0 },
        ...(current ? [] : [
          { label: "Checkout", run: (cx) => this.act("Checkout", [remote ? (root, on) => checkoutRemote(root, on, name) : ["switch", name]], cx) },
          { label: `Merge into ${this.branch}`, run: ask({ title: `Merge ${name} into ${this.branch}?`, ok: "Merge" }, (_t, cx) => this.act("Merge", [["merge", "--no-edit", name]], cx)) },
          { label: `Rebase ${this.branch} onto ${name}`, run: ask({ title: `Rebase ${this.branch} onto ${name}?`, detail: `${this.branch}'s own commits are rewritten on top of ${name}.`, ok: "Rebase" }, (_t, cx) => this.act("Rebase", [["rebase", name]], cx)) },
          { label: `Compare with ${this.branch}`, run: (cx) => this.startCompare(name, cx) },
        ]),
        ...(remote ? [
          { label: `Pull into ${this.branch} (merge)`, sep: true, run: (cx) => this.act("Pull", [["fetch", remoteName, short], ["merge", "--no-edit", name]], cx) },
          { label: `Pull into ${this.branch} (rebase)`, run: (cx) => this.act("Pull", [["fetch", remoteName, short], ["rebase", name]], cx) },
          { label: "Delete on remote…", danger: true, sep: true, run: ask({ title: `Delete ${short} on ${remoteName}?`, detail: "The branch goes away on the remote for everyone.", ok: "Delete", danger: true }, (_t, cx) => this.act("Delete", [["push", remoteName, "--delete", short]], cx)) },
        ] : [
          { label: "Pull", sep: true, run: (cx) => this.act("Pull", [(root, on) => pullBranch(root, on, name, current)], cx) },
          { label: "Push", run: (cx) => this.act("Push", [(root, on) => pushBranch(root, on, name)], cx) },
          { label: "Rename…", sep: true, run: ask({ title: `Rename ${name}`, input: { value: name }, ok: "Rename" }, (to, cx) => this.act("Rename", [["branch", "-m", name, to]], cx)) },
          ...(current ? [] : [{ label: "Delete…", danger: true, run: ask({ title: `Delete ${name}?`, ok: "Delete", danger: true }, (_t, cx) => this.deleteBranch(name, cx)) }]),
        ]),
      ];
    });
    return [...items, { label: "Push All Tags", sep: true, run: (cx) => this.act("Push tags", [["push", "--tags"]], cx) }];
  }

  // Deletes a local branch; one with commits no other branch has needs a second yes.
  deleteBranch(name, cx) {
    const { root, on } = this;
    this.busy = "Delete"; this.note = null;
    cx.spawn(async (cx) => {
      try { await git(root, on, ["branch", "-d", name]); this.busy = null; this.load(cx); }
      catch (e) {
        this.busy = null;
        if (!/not fully merged/.test(e.message)) { this.note = `Delete failed: ${e.message}`; cx.notify(); return; }
        this.confirm({ title: `${name} is not merged`, detail: "Its commits that are on no other branch will be lost. Delete it anyway?", ok: "Delete", danger: true },
          (_t, cx) => this.act("Delete", [["branch", "-D", name]], cx), cx);
      }
    });
    cx.notify();
  }

  // The graph shows only the commits one of the two branches has and the other lacks.
  startCompare(name, cx) {
    this.compare = { name }; this.menu = null; this.selected = null; this.detail = null;
    this.load(cx);
  }
  endCompare(cx) {
    this.compare = null;
    this.load(cx);
  }

  // Continue or abort the operation git stopped half way. Continue waits for the conflicts to go.
  goOn(cx) { this.act(`${this.op.name} continue`, [this.op.next], cx); }
  goBack(cx) {
    const op = this.op;
    this.confirm({ title: `Abort the ${op.name.toLowerCase()}?`, detail: "Everything goes back to how it was before it started.", ok: "Abort", danger: true },
      (_text, cx) => this.act(`${op.name} abort`, [op.back], cx), cx);
  }

  // Reopens the dialog as a window that stays open until closed, where it was last dropped.
  popOut() {
    const { overlay } = props() ?? {};
    const p = { root: this.root, on: this.on, mode: "window" };
    openOverlay({ kind: "window", key: "my-graph", mod: "my-graph", width: 0.9, height: 0.85, props: p });
    if (overlay) closeOverlay(overlay);
  }

  // A bar button: a press on it must not start dragging the window.
  button(t, id, iconName, tip, onClick) {
    return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(onClick)
      .child(svg(icon(iconName)).size(14));
  }

  // A text button of the bar, as in the other windows (peek, the diff): ↗ keep and ✕.
  textButton(t, id, label, onClick) {
    return div().id(id).px(8).py(2).rounded(5).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(onClick)
      .child(label);
  }

  // A ref's chip in the table: the lane's color, a branch or tag icon, the name, a cloud when the
  // branch is on the remote too, and how many more refs the commit has.
  chip(c, more, color, t, mono) {
    return h_flex().min_w(0).h(20).px(6).gap(4).items_center().rounded(4).border_1().border_color(`${color}99`).bg(`${color}26`)
      .font_family(mono).text_size(11.5).text_color(t.foreground)
      .child(svg(icon(c.head ? "check" : c.kind === "tag" ? "tag" : "git-branch")).size(11).flex_none().text_color(color))
      .when(c.head, (e) => e.child(div().flex_none().child("HEAD")).child(div().flex_none().text_color(t.muted).child("→")))
      .child(div().min_w(0).truncate().child(c.label))
      .when(c.synced, (e) => e.child(svg(icon("cloud")).size(11).flex_none().text_color(t.muted)))
      .when(more > 0, (e) => e.child(div().flex_none().pl(4).border_l(1).border_color(`${color}66`).text_color(t.muted).child(`+${more}`)));
  }

  row(i, t, mono, graphWidth) {
    const c = this.commits[i], r = this.rows[i], color = laneColor(r.color);
    const [first] = c.chips;
    return h_flex().id(c.hash).h(ROW).w_full().items_center().text_size(12.5)
      .when(this.selected === c.hash || this.multi.has(c.hash), (e) => e.bg(t.selected))
      .when(this.selected !== c.hash && !this.multi.has(c.hash), (e) => e.hover((s) => s.bg(t.hover)))
      .child(h_flex().w(COLS.refs).h_full().flex_none().pl(8).items_center().overflow_hidden()
        .when(Boolean(first), (e) => e.child(this.chip(first, c.chips.length - 1, color, t, mono))
          .child(div().flex_1().min_w(4).h_full().relative()
            .child(window.paint_path(PathBuilder.stroke(1).dash_array([2, 3]).move_to(2, ROW / 2).line_to("100%", ROW / 2).build(), color).absolute().top(0).left(0).size_full()))))
      .child(div().w(graphWidth).h_full().flex_none().relative().overflow_hidden()
        .children((this.paths[i] ??= rowPaths(r, c.chips.length > 0, this.flat())).map((p) => window.paint_path(p.path, laneColor(p.color)).absolute().top(0).left(0).size_full())))
      .child(div().flex_1().min_w(0).px(10).truncate().child(c.subject))
      .child(div().w(COLS.date).flex_none().px(8).truncate().text_color(t.muted).child(when(c.at)))
      .child(h_flex().w(COLS.author).flex_none().px(8).gap(6).items_center().text_color(t.muted)
        .child(this.avatar(c, 16, color, t)).child(div().min_w(0).truncate().child(c.author)))
      .child(div().w(COLS.hash).flex_none().px(8).font_family(mono).text_size(11.5).text_color(t.muted).child(c.short));
  }

  // The selected commit, as in Zed: who and when, its refs, email, hash and GitHub page, the full
  // message, then the files it changed with their line counts.
  panel(t, mono) {
    const i = this.byHash.get(this.selected), c = this.commits[i], color = laneColor(this.rows[i].color), d = this.detail;
    const add = d ? d.files.reduce((n, f) => n + f.add, 0) : 0, del = d ? d.files.reduce((n, f) => n + f.del, 0) : 0;
    const line = (iconName, text, id) => h_flex().id(id).min_w(0).gap(8).items_center().text_size(12).text_color(t.muted)
      .child(svg(icon(iconName)).size(13).flex_none()).child(div().min_w(0).truncate().child(text));
    // Here every ref gets its own chip: the table's merged ones come apart.
    const refChips = c.chips.flatMap((ch) => ch.names.map((name, k) => h_flex().h(20).px(6).gap(4).items_center().rounded(4)
      .border_1().border_color(`${color}99`).bg(`${color}26`).font_family(mono).text_size(11.5)
      .child(svg(icon(ch.head && k === 0 ? "check" : ch.kind === "tag" ? "tag" : "git-branch")).size(11).flex_none().text_color(color))
      .when(ch.head && k === 0, (e) => e.child(div().child("HEAD")).child(div().text_color(t.muted).child("→")))
      .child(div().child(name))));
    return v_flex().id("detail").w(PANEL).h_full().flex_none().min_h(0).border_l(1).border_color(t.border).bg(t.surface)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("detail-body").absolute().inset_0().overflow_y_scroll().p(14).gap(12)
          .child(h_flex().justify_end().child(this.button(t, "detail-close", "close", "Close details", (_e, cx) => this.deselect(cx))))
          .child(v_flex().items_center().gap(4).mt(-18)
            .child(this.avatar(c, 48, color, t))
            .child(div().mt(4).text_size(13.5).font_semibold().child(c.author))
            .child(div().text_size(12).text_color(t.muted).child(when(c.at)))
            .when(refChips.length > 0, (e) => e.child(h_flex().mt(6).flex_wrap().justify_center().gap(4).children(refChips))))
          .child(v_flex().gap(6)
            .child(line("mail", c.email, "detail-email"))
            .child(line("hash", c.hash, "detail-hash"))
            .when(Boolean(this.origin), (e) => e.child(line("external", this.origin.kind === "github" ? "View on GitHub" : "View on GitLab", "detail-web").cursor_pointer()
              .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => cx.open_url(`${this.origin.web}${this.origin.kind === "github" ? "" : "/-"}/commit/${c.hash}`)))))
          .child(div().h(1).flex_none().bg(t.border))
          .child(v_flex().gap(6)
            .child(div().text_size(12).text_color(t.muted).child("Message"))
            .child(div().text_size(13).child(d ? d.message : c.subject)))
          .child(div().h(1).flex_none().bg(t.border))
          .child(h_flex().gap(8).items_center().text_size(12)
            .child(div().text_color(t.muted).child(d ? `${d.files.length} Changed ${d.files.length === 1 ? "File" : "Files"}` : "Loading files…"))
            .child(div().flex_1())
            .when(Boolean(d), (e) => e.child(div().text_color(t.ansi2).child(`+${add}`)).child(div().text_color(t.ansi1).child(`−${del}`))))
          .when(Boolean(d), (e) => e.child(v_flex().gap(1).children(d.tree.map((r) => h_flex().id("tree-" + r.key).h(24).flex_none().pl(4 + r.depth * 16).pr(4).gap(6).items_center().rounded(5)
            .hover((s) => s.bg(t.hover))
            // A double-click on a file shows what the commit changed in it.
            .when(!r.folder, (e) => e.on_click((ev) => { if (ev.click_count === 2) this.openDiff(c, r.file); }))
            .child(svg(icon(r.folder ? "folder" : "file")).size(13).flex_none().text_color(r.folder ? t.dim : KIND[r.file.status]?.(t) ?? t.muted))
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).when(r.folder, (e) => e.text_color(t.muted)).child(r.name))
            .when(!r.folder && r.file.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${r.file.add}`)))
            .when(!r.folder && r.file.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${r.file.del}`))))))))
        .child(Scrollbar.vertical("detail-body").absolute().inset_0()));
  }

  // The right-click menu, where it was pressed, kept inside the graph. A press beside it closes it.
  menuView(t) {
    const m = this.menu, W = 240, rowH = 28, headH = 24;
    const height = 8 + m.items.reduce((n, it) => n + (it.header ? headH : rowH) + (it.sep ? 9 : 0), 0);
    const x = Math.max(4, Math.min(m.x, (this.box?.w ?? 9999) - W - 4)), y = Math.max(4, Math.min(m.y, (this.box?.h ?? 9999) - height - 4));
    const close = (_e, cx) => { this.menu = null; cx.stop_propagation(); cx.notify(); };
    return div().absolute().inset_0()
      .child(div().id("menu-away").absolute().inset_0().on_mouse_down("left", close).on_mouse_down("right", close))
      .child(v_flex().id("menu").absolute().left(x).top(y).w(W).p(4).rounded(8).bg(t.popover ?? t.raised).border_1().border_color(t.border)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .children(m.items.map((it, i) => v_flex()
          .when(Boolean(it.sep), (e) => e.child(div().h(1).mx(4).my(4).bg(t.border)))
          .child(it.header
            ? div().h(headH).px(8).flex().items_center().text_size(11).text_color(t.dim).truncate().child(it.header)
            : h_flex().id(`menu-${i}`).h(rowH).px(8).items_center().rounded(5).text_size(12.5)
              .text_color(it.disabled ? t.dim : it.danger ? t.ansi1 : t.foreground)
              .when(!it.disabled, (e) => e.cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => it.run(cx)))
              .child(it.label)))));
  }

  // The question before an action, over the graph: its text, a field when it asks for one, and the
  // buttons. Enter answers yes, Esc no.
  askView(t) {
    const a = this.ask;
    const button = (id, label, primary, onClick) => div().id(id).h(30).px(14).flex().items_center().rounded(7).cursor_pointer()
      .when(primary, (e) => e.bg(a.danger ? t.ansi1 : t.solid).text_color(a.danger ? t.background : t.solid_foreground))
      .when(!primary, (e) => e.border_1().border_color(t.border).text_color(t.foreground).hover((s) => s.bg(t.hover)))
      .on_click(onClick).child(label);
    return div().id("ask").absolute().inset_0().flex().items_center().justify_center().bg(`${t.background}b3`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(v_flex().w(440).p(18).gap(12).rounded(10).bg(t.surface).border_1().border_color(t.border)
        .child(div().text_size(14).font_semibold().child(a.title))
        .when(Boolean(a.detail), (e) => e.child(div().text_size(12.5).text_color(t.muted).child(a.detail)))
        .when(Boolean(a.input), (e) => e.child(Input.new(a.input).h(32).px(8).items_center().rounded(6).border(1).border_color(t.accent).bg(t.background).text_size(12.5)))
        .child(h_flex().gap(8).justify_end()
          .child(button("ask-no", "Cancel", false, (_e, cx) => { this.ask = null; cx.notify(); }))
          .child(button("ask-yes", a.ok, true, (_e, cx) => this.answer(cx)))));
  }

  // The compare view's bar: what is compared, how many commits each side alone has, and Exit.
  compareView(t) {
    const c = this.compare;
    return h_flex().h(34).flex_none().px(12).gap(10).items_center().bg(`${t.accent}1a`).border_b(1).border_color(t.border).text_size(12.5)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(div().font_semibold().child(`${c.name} ⇄ ${this.branch}`))
      .child(div().min_w(0).flex_1().truncate().text_color(t.muted)
        .child(c.theirs === undefined ? "Comparing…" : `${c.theirs} only in ${c.name} · ${c.mine} only in ${this.branch}`))
      .child(this.textButton(t, "compare-exit", "Exit", (_e, cx) => this.endCompare(cx)));
  }

  render(cx) {
    if (this.waiting) return div();
    const t = theme(), mono = settings().font_family ?? "JetBrains Mono";
    const { overlay, mode } = props() ?? {}, root = this.root, branch = this.branch;
    const graphWidth = Math.max(GRAPH_MIN, PAD * 2 + (Math.min(this.width, MAX_LANES) - 1) * LANE);
    const name = (root ?? "").split(/[\\/]/).pop();
    const shown = this.selected !== null && this.multi.size <= 1 && Boolean(this.byHash?.has(this.selected));
    const head = (label, w) => div().when(Boolean(w), (e) => e.w(w).flex_none()).when(!w, (e) => e.flex_1().min_w(0)).px(label === "Refs" ? 10 : 8).child(label);
    const zoom = settings().zoom || 1;
    return v_flex().id("graph").size_full().min_h(0).overflow_hidden().relative().bg(t.background).text_color(t.foreground).text_size(12.5)
      .track_focus(this.handle)
      .on_size_change((size) => { this.box = { w: size.width / zoom, h: size.height / zoom }; })
      // A right-click on a row (on_item_secondary_click) chose the menu; here it learns where to open.
      .on_mouse_down("right", (e, cx) => {
        if (!this.menuFor) return;
        const at = e.local_position ?? { x: e.position.x - (e.bounds?.x ?? 0), y: e.position.y - (e.bounds?.y ?? 0) };
        this.menu = { x: at.x / zoom, y: at.y / zoom, items: this.menuFor };
        this.menuFor = null;
        cx.notify();
      })
      // Esc closes the question, the menu, the details, then the dialog, in that order.
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        if (this.ask) { this.ask = null; cx.notify(); }
        else if (this.menu) { this.menu = null; cx.notify(); }
        else if (this.multi.size) { this.multi = new Set(); cx.notify(); }
        else if (this.compare) this.endCompare(cx);
        else if (this.selected) this.deselect(cx);
        else if (overlay) closeOverlay(overlay);
        cx.stop_propagation();
      })
      // The bar: in a window, the part that drags it.
      .child(h_flex().h(34).flex_none().px(12).gap(8).items_center().bg(t.surface).border_b(1).border_color(t.border)
        .child(svg(icon("git-graph")).size(14).flex_none().text_color(t.muted))
        .child(div().font_semibold().child("Git graph"))
        .child(div().min_w(0).truncate().text_color(t.muted).child(branch ? `${name} / ${branch}` : name))
        .child(div().flex_1())
        .when(Boolean(this.limited), (e) => e.child(div().text_size(11).text_color(t.dim).child(`Latest ${LIMIT} commits`)))
        .when(Boolean(this.note), (e) => e.child(div().min_w(0).truncate().text_size(11).text_color(t.ansi1).child(this.note)))
        .when(Boolean(this.busy), (e) => e.child(div().flex_none().text_size(11).text_color(t.muted).child(`${this.busy}…`)))
        .child(this.button(t, "reload", `refresh-${this.spin}`, "Reload", (_e, cx) => this.load(cx)))
        .when(mode !== "window" && Boolean(overlay), (e) => e.child(this.textButton(t, "keep", "↗ keep", () => this.popOut())))
        .when(Boolean(overlay), (e) => e.child(this.textButton(t, "close", "✕", () => closeOverlay(overlay)))))
      .when(Boolean(this.op), (e) => e.child(lib.remote.opBar({ op: this.op, t, onContinue: (cx) => this.goOn(cx), onAbort: (cx) => this.goBack(cx) })))
      .when(Boolean(this.compare), (e) => e.child(this.compareView(t)))
      .child(this.filterBar(t))
      .child(h_flex().flex_1().min_h(0)
        .child(v_flex().flex_1().min_w(0).h_full()
          .child(h_flex().h(30).flex_none().items_center().text_color(t.muted).text_size(12).border_b(1).border_color(t.border)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .child(head("Refs", COLS.refs)).child(head("Graph", graphWidth)).child(head("Description")).child(head("Date", COLS.date))
            .child(head("Author", COLS.author)).child(head("Commit", COLS.hash)))
          .child(div().flex_1().min_h(0).relative()
            .on_mouse_down("left", (e, cx) => { this.mods = e.modifiers; cx.stop_propagation(); })
            .child(v_virtual_list("graph-rows", this.visible.length, ROW, (k) => this.commits[this.visible[k]].hash,
              (range) => this.visible.slice(range.start, range.end).map((i) => this.row(i, t, mono, graphWidth)))
              .on_item_click((hash, cx) => this.click(hash, cx))
              .on_item_secondary_click((hash, e, cx) => {
                const x = e.local_position?.x ?? (e.bounds ? e.position.x - e.bounds.x : 0);
                this.openMenu(hash, x / zoom, cx);
              })
              .size_full())
            .child(Scrollbar.vertical("graph-rows").absolute().inset_0())
            .when(!this.visible.length, (e) => e.child(div().absolute().inset_0().p(16).text_color(t.dim)
              .child(this.error ?? (this.loading ? "Loading history…" : this.commits.length ? "No commits match" : "No commits"))))))
        .when(shown, (e) => e.child(this.panel(t, mono))))
      .when(Boolean(this.menu), (e) => e.child(this.menuView(t)))
      .when(Boolean(this.ask), (e) => e.child(this.askView(t)));
  }
}
