// New task dialog: { space } from a space's anchor, { global: true } from the global board.
// Keyboard first, one step at a time: Workspace, Space, Repo (only when the space has several),
// then Issue. Each step is a search field over a list: typing filters it, ↑↓ moves, ↵ picks and
// moves the pick up to the chips row; Alt+← goes back a step and Alt+→ on to the next with the
// highlighted row. Space shows the workspace's spaces as the sidebar does (same order, icons and
// indents), each subspace under its parent: any level can be picked, and each row says whether its
// folder is a repo, and how many of its subspaces are. A filter keeps the parents of what matches. In the Issue step a
// number lists the open issues it starts, words search their titles, and the first row offers a new
// task from the text (Shift+↵ breaks its line: the field then holds several). Tab switches To do / Backlog, Alt+A opens the agent picker (keys.json binds it
// for this mod: "mod:create-task" wins over herdr's global Alt+A while the dialog has the focus) (Claude Code by
// default, with a search of its own). A space's anchor fixes its workspace and space (locked chips)
// and starts at Repo or Issue; a workspace root's anchor fixes the workspace. Opened from the command
// palette (mod.open, no props), it starts where the focused space is, with nothing locked: Alt+← changes it.
// A space with no git repository (a workspace's root folder) shows no issues and asks only what the
// task is about: the task belongs to the space's folder, for work over several repos or none, and
// started now its session opens there with that description, with no branch and no worktree.
// With { task } (the task-detail dialog's Start, as `board agents` gives the task) it starts that task instead:
// its folder fixes where, Repo asks only when the folder has several, then one screen shows the task
// and ↵ starts it with the agent picked (script's --task): the same task moves to To do.
// scripts/create-task.mjs does the work and appends one JSON line per step to a log this dialog
// reads, so one line shows the step under way; the dialog closes once the new session is up.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, ScrollHandle, Scrollbar } from "gpui-base";
import { props, closeOverlay, theme, spaces, shared, exec, appHome, readTextFile, notify, knownAgents, nextCommand, focused } from "herdr";

const SCRIPT = () => `${appHome()}/scripts/create-task.mjs`;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const POLL_MS = 150;
const ROWS = 7;
// The tree of spaces scrolls past this height: ten rows and half of the next.
const TREE_HEIGHT = 440;
const DEFAULT_AGENT = "claude";
// The agents new-menu lists per machine ("" = this computer), as the anchor shows them.
const KNOWN = "new-menu.agents";
const STEPS = ["workspace", "space", "repo", "issue"];

// The sidebar's marks (my-spaces): a workspace's badge; a top space's avatar (its color, its type's
// icon or its first letter); a subspace's plain gray icon, indented. Kept in step with
// workspaceBadge() and row() there.
const WS_COLORS = { ansi4: "#5b8def", ansi6: "#22a99a", ansi2: "#3fae6a", ansi3: "#e3814f", ansi1: "#d9649a", ansi5: "#8b7cf6", neutral: null };
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const TYPE_ICONS = { devspace: "brain", code: "code", test: "flask", docs: "book" };

function workspaceBadge(w, size, t) {
  const tint = WS_COLORS[w.color] ?? null;
  if (!/^[a-z0-9-]+$/.test(w.icon ?? "")) return div().size(size).flex_none().text_size(size * 0.6).child(w.icon || [...(w.name || "?")][0].toUpperCase());
  const icon = svg(`mods/workspace/icons/${w.icon}.svg`);
  if (w.style === "plain") return h_flex().size(size).flex_none().items_center().justify_center().child(icon.size(size * 0.7).text_color(tint ?? t.foreground));
  return h_flex().size(size).flex_none().rounded(Math.round(size * 0.28)).items_center().justify_center().bg(tint ?? t.raised)
    .child(icon.size(size * 0.6).text_color(tint ? "#ffffff" : t.foreground));
}

function spaceAvatar(s, size, t) {
  const color = (shared("space.colors") ?? {})[s.id] ?? "ansi6";
  const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
  const type = (shared("space.types") ?? {})[s.id];
  return h_flex().size(size).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(size * 0.58).font_bold().text_color("#ffffff")
    .child(TYPE_ICONS[type] ? svg(`mods/my-spaces/icons/${TYPE_ICONS[type]}.svg`).size(size * 0.66).text_color("#ffffff") : [...s.name][0]?.toUpperCase() ?? "?");
}

// A space as its sidebar row draws it: a subspace (depth > 0) by its type's icon alone.
function spaceMark(s, depth, t) {
  if (!depth) return spaceAvatar(s, 18, t);
  const type = TYPE_ICONS[(shared("space.types") ?? {})[s.id]];
  return svg(type ? `mods/my-spaces/icons/${type}.svg` : "mods/workspace-chrome/layers.svg").size(13).flex_none().text_color(t.dim);
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const norm = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const under = (p, root) => norm(p) === norm(root) || norm(p).startsWith(norm(root) + "/");
const fold = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
// Herdr's spaces and workspaces, read once when the dialog opens: the tree asks for them many times
// per key, and each read is a call to the app.
let world = null;
function look() {
  const list = shared("workspaces");
  world = { spaces: spaces(), workspaces: Array.isArray(list) ? list : [], subs: shared("subspaces") ?? {}, stored: shared("space.workspace") ?? {} };
  world.members = new Map();
}
const workspaces = () => world.workspaces;
const lines = (text) => String(text ?? "").split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const isNumber = (q) => /^#?\d+$/.test(q.trim());

// Names that start with the query first, then those holding it; the rest drop out.
function ranked(list, query, nameOf) {
  const q = fold(query.trim());
  if (!q) return list;
  return list
    .map((it) => ({ it, at: fold(nameOf(it)).indexOf(q) }))
    .filter((r) => r.at >= 0)
    .sort((a, b) => (a.at === 0 ? 0 : 1) - (b.at === 0 ? 0 : 1))
    .map((r) => r.it);
}

const parentOf = (s, list) => (world.subs[s.id] && world.subs[s.id] !== s.id && list.find((x) => x.id === world.subs[s.id])) || null;
const childrenOf = (s, list) => list.filter((x) => parentOf(x, list)?.id === s.id);
// The spaces above one, outermost first.
function ancestorsOf(s, list) {
  const out = [];
  for (let p = parentOf(s, list); p && p.id !== s.id && !out.includes(p); p = parentOf(p, list)) out.unshift(p);
  return out;
}

// The workspace a space shows under in the sidebar (own() in my-spaces): its top parent's, which is the
// one picked from its menu, else the one whose root folder holds it (the deepest), else the one it was
// first seen in.
function workspaceOf(s, all = world.spaces) {
  const list = workspaces();
  const top = ancestorsOf(s, all)[0] ?? s;
  const stored = world.stored[top.id];
  const byId = (id) => list.find((w) => w.id === id) ?? null;
  if (stored?.manual && byId(stored.ws)) return byId(stored.ws);
  return rootedIn(top.folder, list) ?? byId(stored?.ws);
}

function rootedIn(folder, list = workspaces()) {
  const held = list.flatMap((w) => (w.roots ?? []).filter((r) => under(folder, r)).map((r) => ({ w, depth: norm(r).length })));
  return held.sort((a, b) => b.depth - a.depth)[0]?.w ?? null;
}

// The spaces of a workspace a task can go to, in the sidebar's order: on this computer, and not a
// worktree's (a task's worktree comes from its repo).
const WORKTREE = /\/\.worktrees\/|\/\.orca\/workspaces\/|\/\.herdr\/worktrees\//;
function spacesIn(ws) {
  if (world.members.has(ws.id)) return world.members.get(ws.id);
  const seen = new Set();
  const mine = world.spaces
    .filter((s) => !s.machine && s.folder && !WORKTREE.test(norm(s.folder)) && workspaceOf(s)?.id === ws.id)
    .filter((s) => (seen.has(norm(s.folder)) ? false : seen.add(norm(s.folder))));
  world.members.set(ws.id, mine);
  return mine;
}

// Those spaces as the sidebar's tree, flat: [{ s, depth }], each subspace under its parent. With
// `from`, that space and what is under it.
function treeOf(list, from = null) {
  const out = [];
  const walk = (s, depth) => {
    if (out.some((x) => x.s.id === s.id)) return;
    out.push({ s, depth });
    for (const kid of childrenOf(s, list)) walk(kid, depth + 1);
  };
  if (from) walk(from, 0);
  else {
    for (const s of list) if (!parentOf(s, list)) walk(s, 0);
    for (const s of list) walk(s, 0); // parents that point at each other
  }
  return out;
}

export default class CreateTask extends View {
  init(_props, cx) {
    look();
    this.phase = "form"; // form | running | ask | exists | error
    this.top = null; // the space whose part of the tree shows: an anchor's own, with its subspaces
    this.checkouts = {}; // space folder -> "main" | "linked" | null: whether the folder is a repo
    this.treeScroll = ScrollHandle.new();
    this.readCheckouts(cx);
    this.stage = "todo";
    this.text = "";
    this.at = 0;
    this.repos = new Map(); // space folder -> [{ name, path }], null while read
    this.issues = new Map(); // repo path -> [{ number, title, branch, worktree }], null while read
    this.input = InputState.new({ placeholder: "" });
    this.input.on("change", (_e, cx) => { this.text = this.input.value(); this.problem = ""; this.moveTo(this.firstMatch()); cx.notify(); });
    this.input.on("submit", (e, cx) => this.enterOnce(cx, "submit", e?.shift));
    // What the task is about, once it has a line break (Shift+↵): a field of several lines takes the
    // place of the one-line one, where ↑↓ move the cursor. In the one-line field they choose a row.
    this.lined = false;
    this.draft = TextareaState.new({ placeholder: "" });
    this.draft.set_auto_grow(2, 10);
    this.draft.on("change", (_e, cx) => { this.before = this.text; this.text = this.draft.value(); this.problem = ""; this.at = 0; cx.notify(); });
    this.draft.on("submit", (e, cx) => {
      if (e?.shift || !this.lined) return;
      // This field breaks the line on a plain ↵ too, before it says so: take that break back.
      const now = this.draft.value();
      this.text = now !== this.text ? this.text : this.before ?? now;
      this.draft.set_value(this.text);
      this.enterOnce(cx, "submit");
    });
    this.agentInput = InputState.new({ placeholder: "Search agents" });
    this.agentInput.on("change", (_e, cx) => { this.agentText = this.agentInput.value(); this.agentAt = 0; cx.notify(); });
    // A second pick of the same ↵ would land on the unfiltered list: see enterOnce.
    this.agentInput.on("submit", (_e, cx) => this.enterOnce(cx, "submit"));
    this.agentText = "";
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(50, () => this.focusMain());
    this.agentList = this.installedAgents(shared(KNOWN)?.[""] ?? []);
    this.agent = this.agentList.find((a) => a.key === DEFAULT_AGENT) ?? this.agentList[0] ?? { key: DEFAULT_AGENT, name: "Claude Code" };
    // keys.json's "mod:create-task" commands: alt-a → "agent", escape → "escape", alt-left → "back",
    // alt-right → "forward" (herdr's own Alt+arrows move between panes).
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "agent" && this.phase === "form") this.setAgentOpen(!this.agentOpen, cx);
        else if (c === "escape") this.escapeOnce(cx, "command");
        else if ((c === "back" || c === "forward") && this.phase === "form" && !this.agentOpen) this.moveOnce(cx, c, "command");
      }
    });
    cx.spawn(async (cx) => {
      try {
        const list = this.installedAgents(await knownAgents());
        if (list.length) {
          this.agentList = list;
          if (!list.some((a) => a.key === this.agent.key)) this.agent = list.find((a) => a.key === DEFAULT_AGENT) ?? list[0];
          cx.notify();
        }
      } catch {}
    });
    // Where it opened: a space's own folder fixes workspace and space; a workspace root's, the workspace.
    const p = props() ?? {};
    if (p.task) {
      this.task = p.task;
      const at = p.task.cwd;
      const held = spaces().filter((s) => !s.machine && s.folder && under(at, s.folder)).sort((a, b) => b.folder.length - a.folder.length)[0];
      this.ws = held ? workspaceOf(held) : rootedIn(at);
      this.space = { id: held?.id, name: held?.name ?? at.split(/[\\/]/).filter(Boolean).pop(), folder: at };
      this.locked = new Set(["workspace", "space"]);
      return this.go("repo", cx);
    }
    // From an anchor the space is given and locked; from the palette it is the focused one, unlocked.
    const palette = !p.global && !p.space;
    const own = spaces().find((s) => s.id === (palette ? focused()?.space : p.space) && !s.machine);
    const ws = own ? workspaceOf(own) : null;
    const all = ws ? spacesIn(ws) : [];
    const inTree = all.find((s) => s.id === own.id);
    // A workspace's own space: its root folder, or the folder every other space of it is in.
    const root = Boolean(own && ws) && ((ws.roots ?? []).some((r) => norm(r) === norm(own.folder)) || (all.length > 1 && all.every((s) => under(s.folder, own.folder))));
    this.locked = new Set();
    if (p.global || !ws) return this.go("workspace", cx);
    this.ws = ws;
    if (!palette) this.locked.add("workspace");
    if (root || (!palette && inTree && childrenOf(inTree, all).length)) {
      // Here or a space under it; the workspace's own space offers the whole workspace.
      if (!root) this.top = inTree;
      this.go("space", cx);
      return this.moveTo(this.rows().findIndex((r) => r.id === `sp-${own.id}`));
    }
    this.space = own;
    if (!palette) this.locked.add("space");
    this.go("repo", cx);
  }

  installedAgents(list) {
    return (list ?? []).filter((a) => a.installed && a.agent);
  }

  close() {
    closeOverlay(props().overlay);
  }

  steps() {
    return this.task ? ["workspace", "space", "repo", "confirm"] : STEPS;
  }

  // The field has the keyboard, except on the screen with nothing to type.
  focusMain() {
    (this.step === "confirm" ? this.handle : this.lined ? this.draft : this.input).focus();
  }

  // Move to a step with an empty field; Repo picks the only repo by itself, and none when the space has none.
  go(step, cx) {
    this.step = step;
    this.text = "";
    this.at = 0;
    this.input.set_value("");
    if (this.lined) {
      this.lined = false;
      this.input.focus();
    }
    if (step === "repo") {
      const found = this.repos.get(norm(this.space.folder));
      if (found === undefined) this.loadRepos(this.space.folder, cx);
      else if (found && found.length <= 1) return this.pickRepo(found[0] ?? null, cx);
    }
    if (step === "issue" && this.repo) this.loadIssues(this.repo.path, cx);
    if (step === "confirm") cx.timer.after(0, () => this.focusMain());
    cx.notify();
  }

  // The step Alt+← goes back to: the one before, past a Repo step that had one repo, never into a locked one.
  backTo() {
    const steps = this.steps();
    for (let j = steps.indexOf(this.step) - 1; j >= 0; j--) {
      const step = steps[j];
      if (this.locked.has(step)) return null;
      if (step === "repo" && (this.repos.get(norm(this.space?.folder)) ?? []).length <= 1) continue;
      return step;
    }
    return null;
  }

  back(cx) {
    const step = this.backTo();
    const { ws, space } = this;
    if (step) {
      if (step === "workspace") { this.ws = null; this.space = null; this.repo = null; }
      // A worktree's space is not in the tree: the space of the checkout it is in stands for it.
      const listed = step === "space" ? spacesIn(ws) : [];
      const held = listed.find((s) => s.id === space?.id) ?? listed.filter((s) => under(space?.folder, s.folder)).sort((a, b) => b.folder.length - a.folder.length)[0];
      const was = step === "workspace" ? `ws-${ws?.id}` : step === "space" ? `sp-${held?.id}` : null;
      if (step === "space") { this.space = null; this.repo = null; }
      if (step === "repo") this.repo = null;
      this.go(step, cx);
      // Back on the row it left from.
      if (was) this.moveTo(this.rows().findIndex((r) => r.id === was));
    }
  }

  // Which spaces' folders are repos, for the tree's rows: one look at the disk for all of them.
  readCheckouts(cx) {
    const folders = [...new Set(spaces().filter((s) => !s.machine && s.folder).map((s) => s.folder))];
    if (!folders.length) return;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [SCRIPT(), "--checkouts", JSON.stringify(folders)], { timeout: 20000 });
        const found = lines(r.stdout).find((e) => e.checkouts)?.checkouts ?? {};
        this.checkouts = Object.fromEntries(Object.entries(found).map(([folder, kind]) => [norm(folder), kind]));
        cx.notify();
      } catch {}
    });
  }

  // Highlight row `i`, in view.
  moveTo(i) {
    this.at = Math.max(0, i);
    if (this.step === "space") this.treeScroll.scroll_to_item(this.at);
  }

  // The row a filter highlights: in the tree, the first whose own name matches (one that starts with
  // the text before one that holds it), not a parent that only leads to it.
  firstMatch() {
    const q = fold(this.text.trim());
    if (this.step !== "space" || !q) return 0;
    const names = this.rows().map((r) => fold(r.name));
    const starts = names.findIndex((n) => n.startsWith(q));
    return starts >= 0 ? starts : names.findIndex((n) => n.includes(q));
  }

  loadRepos(folder, cx) {
    this.repos.set(norm(folder), null);
    cx.spawn(async (cx) => {
      const r = await exec("node", [SCRIPT(), "--repos", "--folder", folder], { timeout: 20000 });
      const found = lines(r.stdout).find((e) => e.repos)?.repos ?? [];
      this.repos.set(norm(folder), found);
      if (this.step === "repo" && norm(this.space?.folder) === norm(folder)) {
        if (found.length <= 1) this.pickRepo(found[0] ?? null, cx);
      }
      cx.notify();
    });
  }

  loadIssues(path, cx) {
    if (this.issues.has(norm(path))) return;
    this.issues.set(norm(path), null);
    cx.spawn(async (cx) => {
      const r = await exec("node", [SCRIPT(), "--issues", "--repo", path], { timeout: 30000 });
      const found = lines(r.stdout).find((e) => e.issues)?.issues;
      this.issues.set(norm(path), found ?? []);
      if (!found) this.issuesProblem = lines(r.stdout).find((e) => e.error)?.error?.output ?? (r.stderr || "Could not list the issues.");
      cx.notify();
    });
  }

  chooseSpace(s, cx) {
    this.space = s;
    this.go("repo", cx);
  }

  pickRepo(repo, cx) {
    this.repo = repo;
    this.go(this.task ? "confirm" : "issue", cx);
  }

  // The current step's list, each row { id, name, detail, badge, pick }.
  rows() {
    const q = this.text;
    if (this.step === "workspace")
      return ranked(workspaces(), q, (w) => w.name).map((w) => ({
        id: `ws-${w.id}`, name: w.name, mark: (t) => workspaceBadge(w, 20, t), detail: w.roots[0], aside: plural(spacesIn(w).length, "space"),
        pick: (cx) => { this.ws = w; this.go("space", cx); },
      }));
    if (this.step === "space") {
      const list = this.ws ? spacesIn(this.ws) : [];
      const tree = treeOf(list, this.top);
      const want = fold(q.trim());
      // What matches, with the parents that lead to it.
      const hits = new Set(tree.filter((x) => fold(x.s.name).includes(want)).flatMap((x) => [x.s, ...ancestorsOf(x.s, list)]).map((s) => s.id));
      const isRepo = (s) => Boolean(this.checkouts[norm(s.folder)]);
      return tree.filter((x) => hits.has(x.s.id)).map(({ s, depth }) => {
        const inside = treeOf(list, s).slice(1).filter((x) => isRepo(x.s)).length;
        return {
          id: `sp-${s.id}`, name: s.name, depth, mark: (t) => spaceMark(s, depth, t), tip: s.folder,
          detail: inside ? `${plural(inside, "repo")} inside` : "", repo: this.checkouts[norm(s.folder)] === undefined ? undefined : isRepo(s),
          pick: (cx) => this.chooseSpace(s, cx),
        };
      });
    }
    if (this.step === "repo")
      return ranked(this.repos.get(norm(this.space?.folder)) ?? [], q, (r) => r.name).map((r) => ({
        id: `repo-${r.name}`, name: r.name, detail: r.path, pick: (cx) => this.pickRepo(r, cx),
      }));
    if (this.step === "confirm") return [{ id: "start-task", name: this.task.title, pick: (cx) => this.start(cx, { task: this.task.id }) }];
    const issues = this.repo ? this.issues.get(norm(this.repo.path)) ?? [] : [];
    const issueRow = (it) => ({
      id: `issue-${it.number}`, number: it.number, name: it.title,
      badge: it.worktree ? "worktree" : it.branch ? "branch" : "new",
      pick: (cx) => this.start(cx, { issue: it.number }),
    });
    const trimmed = q.trim();
    if (!trimmed) return issues.slice(0, ROWS).map(issueRow);
    if (isNumber(trimmed) && this.repo) {
      const digits = trimmed.replace("#", "");
      return issues.filter((it) => String(it.number).startsWith(digits)).map(issueRow);
    }
    const words = fold(trimmed).split(/\s+/).filter((w) => w.length > 2);
    const similar = issues.filter((it) => words.some((w) => fold(it.title).includes(w))).slice(0, ROWS - 1).map(issueRow);
    return [{ id: "new-text", fresh: true, name: "New task from this text", pick: (cx) => this.start(cx, { text: trimmed }) }, ...similar];
  }

  agentRows() {
    return ranked(this.agentList, this.agentText ?? "", (a) => a.name);
  }

  pickAgent(a, cx) {
    if (a) this.agent = a;
    this.setAgentOpen(false, cx);
  }

  setAgentOpen(open, cx) {
    this.agentOpen = open;
    this.agentText = "";
    this.agentAt = 0;
    this.agentInput.set_value("");
    cx.notify();
    cx.timer.after(30, () => (open ? this.agentInput.focus() : this.focusMain()));
  }

  // One ↵ reaches both the dialog's key handler and the focused field's submit: act on the first
  // report and drop the other one of the same ↵ (until the next tick).
  // Shift+↵ breaks the line where the task is described, and does nothing in the other fields.
  enterOnce(cx, from, shift = false) {
    if (this.enterFrom && this.enterFrom !== from) return;
    this.enterFrom = from;
    cx.timer.after(0, () => { this.enterFrom = null; });
    if (shift) this.breakLine(cx);
    else this.enter(cx);
  }

  // The one-line field's text goes on in the field of several lines, broken at the cursor.
  breakLine(cx) {
    if (this.phase !== "form" || this.step !== "issue" || this.agentOpen || this.lined) return;
    const text = this.input.value();
    const { start, end } = this.input.selected_range() ?? { start: text.length, end: text.length };
    this.text = text.slice(0, start) + "\n" + text.slice(end);
    this.before = this.text;
    this.lined = true;
    this.at = 0;
    this.problem = "";
    this.draft.set_value(this.text);
    this.draft.set_selected_range({ start: start + 1, end: start + 1 });
    this.draft.focus();
    cx.notify();
  }

  // Esc closes the agent menu first, the dialog only when no menu is open. One Esc may come both as
  // keys.json's command and as the key: act on the first report, as enterOnce does.
  escapeOnce(cx, from) {
    if (this.escapeFrom && this.escapeFrom !== from) return;
    this.escapeFrom = from;
    cx.timer.after(0, () => { this.escapeFrom = null; });
    if (this.agentOpen) this.setAgentOpen(false, cx);
    else this.close();
  }

  // Alt+→: on to the next step with the highlighted row. The last step has no next: ↵ creates there.
  forward(cx) {
    if (this.step === "issue" || this.step === "confirm") return;
    const rows = this.rows();
    rows[Math.min(this.at, rows.length - 1)]?.pick(cx);
  }

  // Alt+← and Alt+→ may come both as keys.json's command and as the key: act on the first report, as enterOnce does.
  moveOnce(cx, way, from) {
    if (this.moveFrom && this.moveFrom !== from) return;
    this.moveFrom = from;
    cx.timer.after(0, () => { this.moveFrom = null; });
    if (way === "back") this.back(cx);
    else this.forward(cx);
  }

  // ↵ (and Ctrl+↵) pick the highlighted row; in the Issue step that creates the task.
  enter(cx) {
    if (this.phase === "ask") return this.start(cx, this.last, true);
    if (this.phase === "error") { this.phase = "form"; cx.notify(); cx.timer.after(30, () => this.focusMain()); return; }
    if (this.phase !== "form") return;
    if (this.agentOpen) return this.pickAgent(this.agentRows()[this.agentAt ?? 0], cx);
    const rows = this.rows();
    const row = rows[Math.min(this.at, rows.length - 1)];
    if (row) row.pick(cx);
    else if (this.step === "issue" && isNumber(this.text) && this.repo) { this.problem = `No open issue ${this.text.trim().replace(/^#?/, "#")} in ${this.repo.name}.`; cx.notify(); }
  }

  start(cx, what, existing = false) {
    if (this.phase === "running") return;
    this.last = what;
    const log = `${appHome()}/data/create-task/run-${Date.now()}.jsonl`;
    const repoSpace = this.repo && spaces().find((s) => !s.machine && norm(s.folder) === norm(this.repo.path));
    // With no repository the task belongs to the folder, and starts there.
    const args = [SCRIPT(), ...(this.repo ? ["--repo", this.repo.path] : ["--where", "space"]), "--folder", this.space.folder, "--stage", this.stage, "--log", log,
      ...(what.task ? ["--task", String(what.task)] : what.issue ? ["--issue", String(what.issue)] : ["--text", what.text]),
      "--agent", this.agent.key, ...(this.agent.run ? ["--agent-run", JSON.stringify(this.agent.run)] : []),
      ...(repoSpace ? ["--space", repoSpace.id] : []),
      ...(existing ? ["--existing"] : [])];
    this.phase = "running";
    this.label = "Starting…";
    this.what = what;
    this.result = null;
    cx.notify();
    let running = true;
    // The step under way, from the run's log, until the run ends.
    cx.spawn(async (cx) => {
      while (running) {
        await cx.sleep(POLL_MS);
        const steps = lines(await readTextFile(log)).filter((e) => e.label && e.step);
        if (running && steps.length && steps.at(-1).label !== this.label) { this.label = steps.at(-1).label; cx.notify(); }
      }
    });
    cx.spawn(async (cx) => {
      let events = [];
      try {
        const r = await exec("node", args, { timeout: 600000 });
        events = lines(r.stdout);
        if (!events.some((e) => e.done || e.error || e.ask || e.exists)) events.push({ error: { label: this.label, output: r.stderr || r.stdout || `exit ${r.code}` } });
      } catch (error) {
        events = [{ error: { label: this.label, output: String(error) } }];
      }
      running = false;
      this.finish(events.at(-1), cx);
    });
  }

  finish(last, cx) {
    if (last.done) {
      const d = last.done;
      if (this.stage === "backlog") notify({ title: "Task in the backlog", body: d.title, level: "success" });
      else if (d.warnings?.length) notify({ title: "Task started, with warnings", body: d.warnings.join("\n"), level: "warning", timeout: 12000 });
      this.close();
      return;
    }
    this.result = last;
    this.phase = last.ask ? "ask" : last.exists ? "exists" : "error";
    cx.notify();
    this.handle.focus();
  }

  key(e, cx) {
    const { control, alt, shift } = e.modifiers ?? {};
    const k = e.key;
    let done = true;
    if (k === "enter") this.enterOnce(cx, "key", shift);
    else if (k === "escape") this.escapeOnce(cx, "key");
    else if (this.phase !== "form") done = false;
    // Alt+A comes as the "agent" command (keys.json); the key itself only where no binding takes it.
    else if (alt && k === "a") this.setAgentOpen(!this.agentOpen, cx);
    else if (this.agentOpen && (k === "down" || k === "up")) {
      const n = this.agentRows().length;
      this.agentAt = n ? ((this.agentAt ?? 0) + (k === "down" ? 1 : n - 1)) % n : 0;
      cx.notify();
    } else if (k === "down" || k === "up") {
      const n = this.step === "space" ? this.rows().length : Math.min(this.rows().length, ROWS);
      this.moveTo(n ? (this.at + (k === "down" ? 1 : n - 1)) % n : 0);
      cx.notify();
    } else if (alt && !control && !shift && (k === "left" || k === "right")) this.moveOnce(cx, k === "left" ? "back" : "forward", "key");
    else if (k === "tab" && !control && !alt && !this.task) { this.stage = this.stage === "todo" ? "backlog" : "todo"; cx.notify(); }
    else done = false;
    if (done) cx.stop_propagation();
  }

  // ---------- drawing ----------

  kbd(t, text) {
    return div().flex_none().px(4).rounded(4).border(1).border_color(t.border).text_size(10.5).text_color(t.muted).child(text);
  }

  agentIcon(t, a, size) {
    if (a?.icon) return a.tint ? svg(a.icon).size(size).flex_none().text_color(t.muted) : image(a.icon).size(size).flex_none();
    return div().size(size).flex_none().rounded(4).bg(t.border);
  }

  lock(t) {
    return svg("mods/create-task/lock.svg").size(11).flex_none().text_color(t.dim);
  }

  chips(t) {
    const chip = (step, label, value, extra, mark) => h_flex().id(`chip-${step}`).h(28).px(10).gap(8).items_center().rounded(7).border(1)
      .border_color(t.border).bg(t.background).text_size(12.5).flex_none()
      .when(this.locked.has(step), (el) => el.child(this.lock(t)))
      .child(div().text_color(t.muted).child(label))
      .when(Boolean(mark), (el) => el.child(mark))
      .child(div().text_color(t.foreground).child(value))
      .when(Boolean(extra), (el) => el.child(div().text_color(t.muted).child(extra)));
    const list = [];
    if (this.ws) list.push(chip("workspace", "Workspace", this.ws.name, "", workspaceBadge(this.ws, 18, t)));
    // The space picked, after the spaces it is under.
    if (this.space) {
      const above = this.space.id ? ancestorsOf(this.space, world.spaces) : [];
      list.push(chip("space", "Space", [...above, this.space].map((s) => s.name).join(" › "), this.space.branch ? `· ${this.space.branch}` : "", spaceMark(this.space, above.length, t)));
    }
    if (this.repo && (this.repos.get(norm(this.space?.folder)) ?? []).length > 1) list.push(chip("repo", "Repo", this.repo.name));
    if (this.phase === "running" && this.what?.issue) list.push(chip("issue", "Issue", `#${this.what.issue}`, this.stage === "todo" ? "To do" : "Backlog"));
    return list.length ? h_flex().flex_wrap().gap(8).children(list) : null;
  }

  header(t) {
    const shown = this.agent ?? {};
    const steps = this.task ? [] : STEPS.filter((s) => s !== "repo" || (this.repos.get(norm(this.space?.folder)) ?? []).length > 1);
    return h_flex().gap(10).items_center()
      .child(div().flex_none().text_size(14).font_semibold().text_color(t.foreground).child(this.task ? "Start task" : "New task"))
      .child(h_flex().id("agent-button").h(28).px(9).gap(7).items_center().rounded(7).border(1).flex_none()
        .border_color(this.agentOpen ? t.accent : t.border).bg(this.agentOpen ? t.selected : t.background)
        .when(this.phase === "form", (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.setAgentOpen(!this.agentOpen, cx)))
        .child(this.agentIcon(t, shown, 15))
        .child(div().text_size(12.5).text_color(t.foreground).child(shown.name ?? "Claude Code"))
        .when(shown.key === DEFAULT_AGENT && this.phase === "form", (el) => el.child(div().text_size(12).text_color(t.muted).child("· default")))
        .when(this.phase === "form", (el) => el.child(svg("mods/workspace-chrome/chevron-down.svg").size(10).flex_none().text_color(t.muted))))
      .when(this.phase === "form", (el) => el.child(this.kbd(t, "Alt+A")))
      .child(div().flex_1())
      .when(this.phase === "form", (el) => el.child(h_flex().gap(6).text_size(11).text_color(t.muted).children(
        steps.flatMap((s, i) => [...(i ? [div().child("›")] : []), div().text_color(s === this.step ? t.foreground : t.muted).when(s === this.step, (d) => d.font_medium()).child(s === "issue" ? "Task" : s[0].toUpperCase() + s.slice(1))]))));
  }

  agentMenu(t) {
    const rows = this.agentRows();
    return v_flex().id("agent-menu").absolute().top(52).left(96).w(320).p(6).gap(2).rounded(9).border(1).border_color(t.border).bg(t.popover).shadow_lg()
      .child(h_flex().h(34).px(10).gap(8).items_center().rounded(7).border(1).border_color(t.accent).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(12).flex_none().text_color(t.muted))
        .child(Input.new(this.agentInput).flex_1().h_full().text_size(13).text_color(t.foreground)))
      .children(rows.map((a, i) => h_flex().id(`agent-${a.key}`).h(36).px(10).gap(10).items_center().rounded(6)
        .when(i === (this.agentAt ?? 0), (el) => el.bg(t.selected))
        .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.pickAgent(a, cx))
        .child(this.agentIcon(t, a, 16))
        .child(div().text_size(13).text_color(t.foreground).child(a.name))
        .when(a.key === DEFAULT_AGENT, (el) => el.child(div().text_size(11).text_color(t.muted).child("default")))
        .when(a.key === this.agent?.key, (el) => el.child(div().flex_1()).child(div().text_size(12).text_color(t.accent).child("✓")))))
      .when(!rows.length, (el) => el.child(div().p(10).text_size(12).text_color(t.muted).child("No installed agent matches.")))
      .child(div().pt(6).px(10).border_t(1).border_color(t.border).text_size(11).text_color(t.muted)
        .child(`Type to filter${this.agentList.length - rows.length ? ` · ${this.agentList.length - rows.length} hidden` : ""}`));
  }

  row(t, r, i, digits) {
    const on = i === this.at;
    const badge = { worktree: ["worktree open", t.done], branch: ["has a branch", t.working], new: ["new", t.muted] }[r.badge];
    return h_flex().id(r.id).min_h(40).px(10).gap(10).items_center().rounded(7)
      .when(on, (el) => el.bg(t.selected))
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => r.pick(cx))
      .when(Boolean(r.tip), (el) => el.tooltip(r.tip))
      .when(Boolean(r.depth), (el) => el.pl(10 + 22 * r.depth))
      .when(Boolean(r.mark), (el) => el.child(r.mark(t)))
      .when(Boolean(r.fresh), (el) => el.child(svg("mods/workspace-chrome/plus.svg").size(13).flex_none().text_color(t.foreground)))
      .when(r.number !== undefined, (el) => el.child(div().w(14 + 8 * digits).flex_none().text_size(12.5).text_color(t.accent).child(`#${r.number}`)))
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(r.name))
      .when(Boolean(r.detail), (el) => el.child(div().flex_none().max_w(240).truncate().text_size(11.5).text_color(t.muted).child(r.detail)))
      .when(r.aside !== undefined, (el) => el.child(div().w(96).ml(14).flex_none().text_size(11.5).text_color(t.muted).text_right().child(r.aside)))
      .when(r.repo !== undefined, (el) => el.child(div().flex_none().px(5).rounded(4).border(1).text_size(11)
        .border_color(r.repo ? t.ansi10 || t.ansi2 : t.border).text_color(r.repo ? t.ansi10 || t.ansi2 : t.muted).child(r.repo ? "repo" : "no repo")))
      .when(Boolean(badge), (el) => el.child(div().flex_none().px(5).rounded(4).border(1).border_color(badge[1]).text_size(11).text_color(badge[1]).child(badge[0])))
      .child(this.kbd(t, "↵").when(!on, (el) => el.invisible()));
  }

  form(t) {
    const tree = this.step === "space";
    const rows = tree ? this.rows() : this.rows().slice(0, ROWS);
    const digits = Math.max(1, ...rows.filter((r) => r.number !== undefined).map((r) => String(r.number).length));
    const loading = (this.step === "repo" && this.repos.get(norm(this.space?.folder)) === null)
      || (this.step === "issue" && this.issues.get(norm(this.repo?.path)) === null);
    const label = { workspace: "Workspace", space: this.top ? `${this.top.name}, or a space inside it` : `Space of ${this.ws?.name}: any level`, repo: "Repo", issue: this.repo ? "Issue number, words of its title, or what the task is about" : "What the task is about" }[this.step];
    const empty = { workspace: "No workspace matches.", space: "No open space matches in this workspace.", repo: "No repo matches.",
      issue: !this.repo ? "This space has no repo: describe the task, and it runs here." : this.text.trim() ? "No open issue matches." : "No open issues." }[this.step];
    const back = this.backTo();
    return v_flex().gap(12)
      .child(v_flex().gap(6)
        .child(div().text_size(11.5).text_color(t.muted).child(label))
        .child((this.lined ? Textarea.new(this.draft).w_full().py(9) : Input.new(this.input).h(38).items_center())
          .px(12).rounded(8).border(1).border_color(this.agentOpen ? t.input : t.accent).bg(t.background).text_size(14).text_color(t.foreground)))
      .child(v_flex().gap(2)
        .when(loading, (el) => el.child(h_flex().gap(8).p(10).text_size(12).text_color(t.muted).child(div().frames(SPINNER, 90)).child(this.step === "issue" ? "Reading the issues…" : "Reading the repos…")))
        .when(!loading && !rows.length, (el) => el.child(div().p(10).text_size(12).text_color(t.muted).child(this.step === "issue" && this.issuesProblem ? this.issuesProblem : empty)))
        .when(tree && rows.length > 0, (el) => el.child(div().relative()
          .child(v_flex().id("space-tree").max_h(TREE_HEIGHT).overflow_y_scroll().track_scroll(this.treeScroll).gap(2)
            .children(rows.map((r, i) => this.row(t, r, i, digits).flex_none())))
          .child(Scrollbar.vertical("space-tree").absolute().inset_0())))
        .when(!loading && !tree, (el) => el.children(rows.map((r, i) => this.row(t, r, i, digits)))))
      .when(this.step === "issue", (el) => el.child(h_flex().gap(8).items_center().text_size(12)
        .child(div().text_color(t.muted).child("Stage"))
        .child(this.stageChip(t, "todo", "To do · start now"))
        .child(this.stageChip(t, "backlog", "Backlog · later"))
        .child(this.kbd(t, "Tab"))))
      .when(Boolean(this.problem), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.problem)))
      .child(h_flex().justify_end().gap(14).pt(10).border_t(1).border_color(t.border).text_size(11).text_color(t.muted)
        .when(!this.lined, (el) => el.child("↑↓ choose"))
        .child(this.step === "issue" ? "↵ create" : "↵ select")
        .when(this.step === "issue", (el) => el.child("Shift+↵ new line"))
        .when(Boolean(back), (el) => el.child(`Alt+← back to ${back}`))
        .when(this.step !== "issue", (el) => el.child("Alt+→ next"))
        .child("Esc close"));
  }

  // A backlog task about to start: the task, what was written about it, and what starting does.
  confirm(t) {
    const task = this.task;
    const detail = (task.detail ?? "").replace(/\s+/g, " ").trim();
    const back = this.backTo();
    return v_flex().gap(12)
      .child(h_flex().gap(8).items_start()
        .child(div().flex_none().text_size(14).text_color(t.accent).child(`#${task.id}`))
        .child(div().flex_1().min_w(0).text_size(14).font_semibold().text_color(t.foreground).child(task.title)))
      .when(Boolean(detail), (el) => el.child(div().p(10).rounded(8).border(1).border_color(t.border).bg(t.background)
        .text_size(12).text_color(t.muted).child(detail.length > 420 ? detail.slice(0, 420) + "…" : detail)))
      .child(div().text_size(12).text_color(t.muted).child(task.issue
        ? `Starts issue #${task.issue.number}: its branch in ${this.repo.name}, and ${this.agent.name} on it. The task moves to To do.`
        : !this.repo ? `Opens ${this.agent.name} in ${this.space.name}, as the folder stands, with no branch. The task moves to To do.`
        : `Makes its branch and worktree in ${this.repo.name}, and opens ${this.agent.name} on it. The task moves to To do.`))
      .when(Boolean(this.problem), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.problem)))
      .child(h_flex().gap(14).pt(10).items_center().border_t(1).border_color(t.border).text_size(11).text_color(t.muted)
        .child(div().flex_1())
        .child("Alt+A agent")
        .when(Boolean(back), (el) => el.child(`Alt+← back to ${back}`))
        .child("Esc close")
        .child(h_flex().id("start-task").h(30).px(12).gap(8).items_center().rounded(7).border(1).border_color(t.accent).bg(t.selected)
          .text_size(12.5).font_medium().text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.start(cx, { task: task.id }))
          .child("Start").child(this.kbd(t, "↵"))));
  }

  stageChip(t, id, label) {
    const on = this.stage === id;
    return h_flex().id(`stage-${id}`).h(26).px(10).items_center().rounded(6).border(1).flex_none()
      .border_color(on ? t.accent : t.border).text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected))
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.stage = id; cx.notify(); cx.timer.after(30, () => this.focusMain()); })
      .child(label);
  }

  outcome(t) {
    const r = this.result ?? {};
    if (this.phase === "ask")
      return v_flex().gap(6).child(div().text_color(t.foreground).child(`The branch ${r.ask.branch} exists.`))
        .child(div().text_color(t.muted).child("Open a worktree on it? No new branch, nothing reset."));
    if (this.phase === "exists")
      return v_flex().gap(6).child(div().text_color(t.foreground).child(`A worktree already has ${r.exists.branch}:`))
        .child(div().text_size(12).text_color(t.muted).child(r.exists.path))
        .child(div().text_color(t.muted).child("Nothing was changed."));
    const out = String(r.error?.output ?? "").split(/\r?\n/).slice(-14);
    return v_flex().gap(6).child(div().text_color(t.blocked).child(`Failed: ${r.error?.label ?? "?"}`))
      .child(v_flex().p(8).rounded(6).bg(t.background).text_size(11.5).text_color(t.muted).children(out.map((l) => div().child(l))));
  }

  render(cx) {
    const t = theme();
    const footer = { running: "Esc hides it; the work goes on", ask: "↵ open the worktree · esc cancel", exists: "esc close", error: "↵ back · esc close" }[this.phase];
    const issue = this.what?.issue && (this.issues.get(norm(this.repo?.path)) ?? []).find((it) => it.number === this.what.issue);
    const about = issue ? issue.title : this.what?.text ?? (this.what?.task ? this.task.title : null);
    return v_flex().id("create-task").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .relative().w_full().p(20).gap(13).bg(t.popover).text_size(13)
      .child(this.header(t))
      .when(Boolean(this.chips(t)), (el) => el.child(this.chips(t)))
      .when(this.phase === "form", (el) => el.child(this.step === "confirm" ? this.confirm(t) : this.form(t)))
      .when(this.phase === "running", (el) => el
        .when(Boolean(about), (e2) => e2.child(div().text_size(13).text_color(t.muted).child(about)))
        .child(h_flex().gap(12).items_center().p(14).rounded(9).border(1).border_color(t.border).bg(t.background)
          .child(div().text_color(t.accent).child(div().frames(SPINNER, 90)))
          .child(div().flex_1().min_w(0).truncate().text_size(14).text_color(t.foreground).child(this.label))))
      .when(["ask", "exists", "error"].includes(this.phase), (el) => el.child(this.outcome(t)))
      .when(Boolean(footer), (el) => el.child(h_flex().justify_end().pt(10).border_t(1).border_color(t.border).text_size(11).text_color(t.muted).child(footer)))
      .when(Boolean(this.agentOpen) && this.phase === "form", (el) => el.child(this.agentMenu(t)));
  }
}
