// The workspaces and spaces as the sidebar shows them (my-spaces): their marks, which workspace holds
// each space, and the tree of a workspace's spaces. The dialogs that ask where work goes use it, as
// lib.spaces: New task (create-task) and New automation (create-automation). A dialog calls look() when
// it opens; the rest works on what that read.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, shared, setShared } from "herdr";

export const norm = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
export const under = (p, root) => norm(p) === norm(root) || norm(p).startsWith(norm(root) + "/");

// The sidebar's marks (my-spaces): a workspace's badge; a top space's avatar (its color, its type's
// icon or its first letter); a subspace's plain gray icon, indented. Kept in step with
// workspaceBadge() and row() there.
const WS_COLORS = { ansi4: "#5b8def", ansi6: "#22a99a", ansi2: "#3fae6a", ansi3: "#e3814f", ansi1: "#d9649a", ansi5: "#8b7cf6", neutral: null };
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// A space's kind: chosen once and kept in shared "space.kinds", the one place it lives (a script outside
// Herdr reads it from shared.json too). One record per space, `at` set on every write:
//   { kind: "workspace" | "devspace" | "code" | "test" | "docs" | null, folder, machine?, at }
//   { of: "<its repo's space id>", folder, machine?, at }   a worktree's: it takes that space's kind
// kind null: decided, no kind. No record: never decided. `machine` only when it isn't this computer.
export const KINDS_KEY = "space.kinds";
export const KINDS = ["workspace", "devspace", "code", "test", "docs"];
const KIND_ICONS = { devspace: "brain", code: "code", test: "flask", docs: "book" };

export const records = () => shared(KINDS_KEY) ?? {};

// The kind of space `id`, following a worktree's `of` to its repo's space. Old entries were plain
// strings ("none" or a kind).
export function kindOf(id, all = records()) {
  const seen = new Set();
  for (let at = id; at && !seen.has(at); ) {
    seen.add(at);
    const rec = all[at];
    if (typeof rec === "string") return KINDS.includes(rec) ? rec : null;
    if (rec?.of) { at = rec.of; continue; }
    return KINDS.includes(rec?.kind) ? rec.kind : null;
  }
  return null;
}

// A space has a record (kind null included), or is a worktree pointing at one.
export const decided = (id, all = records()) => Boolean(all[id]);

// Writes space `id`'s record: { kind } or { of }, with its folder and machine.
export const setRecord = (id, fields) => setRecords({ [id]: fields });
// Several at once, in one write.
export function setRecords(byId) {
  const at = Date.now(), all = { ...records() };
  for (const [id, { kind, of, folder, machine }] of Object.entries(byId)) {
    const rec = of ? { of, folder } : { kind: KINDS.includes(kind) ? kind : null, folder };
    if (machine) rec.machine = machine;
    all[id] = { ...rec, at };
  }
  setShared(KINDS_KEY, all);
}

// One-off load of many records at once (scripts/space-kinds-import.mjs writes the file):
// { records: { id: { kind } | { of }, folder, machine? }, subspaces: { child: parent }, roots: { ws: [folder] },
//   drop: [shared key] }. Records and subspaces merge over what is there; roots replace a workspace's.
export function importKinds({ records: add = {}, subspaces = {}, roots = {}, drop = [] }) {
  const at = Date.now(), all = { ...records() };
  for (const [id, rec] of Object.entries(add)) {
    const r = rec.of ? { of: rec.of, folder: rec.folder } : { kind: KINDS.includes(rec.kind) ? rec.kind : null, folder: rec.folder };
    if (rec.machine) r.machine = rec.machine;
    all[id] = { ...r, at };
  }
  setShared(KINDS_KEY, all);
  if (Object.keys(subspaces).length) setShared("subspaces", { ...(shared("subspaces") ?? {}), ...subspaces });
  const list = Array.isArray(shared("workspaces")) ? shared("workspaces") : [];
  if (Object.keys(roots).length) setShared("workspaces", list.map((w) => (roots[w.id] ? { ...w, roots: roots[w.id] } : w)));
  for (const key of drop) setShared(key, null);
}

// The kinds a new space at `folder` may take, the suggested one first, then null (no kind). A workspace's
// root folder is that workspace: ["workspace"] alone, nothing to ask. Inside a devspace (a recorded one's
// folder holds it): code, test or docs. Directly below a workspace's root: devspace first. The old guess
// (a devspace config, `config`; a "-devspace", test or docs name) only moves its kind to the front.
const TEST = /(^|[-_.])(qa|tests?|e2e)([-_.]|$)/i;
const DOCS = /(^|[-_.])docs?([-_.]|$)/i;
export function suggestKinds(folder, { config = false } = {}) {
  const f = norm(folder);
  if (!f) return [];
  const roots = (Array.isArray(shared("workspaces")) ? shared("workspaces") : []).flatMap((w) => w.roots ?? []).map(norm);
  if (roots.includes(f)) return ["workspace"];
  const inDevspace = Object.values(records()).some((r) => r?.kind === "devspace" && r.folder && f.startsWith(`${norm(r.folder)}/`));
  const below = roots.includes(f.slice(0, f.lastIndexOf("/")));
  const kinds = inDevspace ? ["code", "test", "docs"] : below ? ["devspace", "code", "test", "docs"] : ["code", "devspace", "test", "docs"];
  const name = f.split("/").pop();
  const guess = config || name.endsWith("-devspace") ? "devspace" : TEST.test(name) ? "test" : DOCS.test(name) ? "docs" : null;
  return [...(kinds.includes(guess) ? [guess] : []), ...kinds.filter((k) => k !== guess), null];
}

// The icon a kind draws: a workspace space takes its own workspace's icon (the one whose root is its
// folder, else the one holding it); the others their own. Null: no kind, or a workspace icon that isn't
// a drawing (a letter or an emoji).
export function kindIcon(kind, folder) {
  if (kind === "workspace") {
    const list = Array.isArray(shared("workspaces")) ? shared("workspaces") : [];
    const w = list.find((x) => (x.roots ?? []).some((r) => norm(r) === norm(folder))) ?? rootedIn(folder, list);
    return /^[a-z0-9-]+$/.test(w?.icon ?? "") ? `mods/workspace/icons/${w.icon}.svg` : "mods/workspace/icons/folder.svg";
  }
  return KIND_ICONS[kind] ? `mods/my-spaces/icons/${KIND_ICONS[kind]}.svg` : null;
}
// Space `s`'s icon ({ id, folder }), or null.
export const spaceIcon = (s) => kindIcon(kindOf(s.id), s.folder);

export function workspaceBadge(w, size, t) {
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
  const icon = spaceIcon(s);
  return h_flex().size(size).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(size * 0.58).font_bold().text_color("#ffffff")
    .child(icon ? svg(icon).size(size * 0.66).text_color("#ffffff") : [...s.name][0]?.toUpperCase() ?? "?");
}

// A space as its sidebar row draws it: a subspace (depth > 0) by its kind's icon alone.
export function spaceMark(s, depth, t) {
  if (!depth) return spaceAvatar(s, 18, t);
  return svg(spaceIcon(s) ?? "mods/workspace-chrome/layers.svg").size(13).flex_none().text_color(t.dim);
}

// A pick of the New task dialog as its row of chips draws it (create-task), and the same in a task's card
// in the status bar's list (task-launch), there with no label: `lead` before the label (a lock), the mark
// before the value.
// `fit`: it may narrow, its value cut, instead of keeping its width.
export function chip(t, { id, label, value, extra, mark, lead, fit = false }) {
  return h_flex().id(id).h(28).px(10).gap(8).items_center().rounded(7).border(1)
    .border_color(t.border).bg(t.background).text_size(12.5)
    .when(fit, (el) => el.min_w(0).overflow_hidden()).when(!fit, (el) => el.flex_none())
    .when(Boolean(lead), (el) => el.child(lead))
    .when(Boolean(label), (el) => el.child(div().flex_none().text_color(t.muted).child(label)))
    .when(Boolean(mark), (el) => el.child(mark))
    .child(div().text_color(t.foreground).when(fit, (el) => el.min_w(0).truncate()).child(value))
    .when(Boolean(extra), (el) => el.child(div().flex_none().text_color(t.muted).child(extra)));
}

// Herdr's spaces and workspaces, read once when the dialog opens: the tree asks for them many times
// per key, and each read is a call to the app.
let world = null;
export function look() {
  const list = shared("workspaces");
  world = { spaces: spaces(), workspaces: Array.isArray(list) ? list : [], subs: shared("subspaces") ?? {}, stored: shared("space.workspace") ?? {} };
  world.members = new Map();
}
export const workspaces = () => world.workspaces;

export const parentOf = (s, list) => (world.subs[s.id] && world.subs[s.id] !== s.id && list.find((x) => x.id === world.subs[s.id])) || null;
export const childrenOf = (s, list) => list.filter((x) => parentOf(x, list)?.id === s.id);
// The spaces above one, outermost first.
export function ancestorsOf(s, list) {
  const out = [];
  for (let p = parentOf(s, list); p && p.id !== s.id && !out.includes(p); p = parentOf(p, list)) out.unshift(p);
  return out;
}

// The workspace a space shows under in the sidebar (own() in my-spaces): its top parent's, which is the
// one picked from its menu, else the one whose root folder holds it (the deepest), else the one it was
// first seen in.
export function workspaceOf(s, all = world.spaces) {
  const list = workspaces();
  const top = ancestorsOf(s, all)[0] ?? s;
  const stored = world.stored[top.id];
  const byId = (id) => list.find((w) => w.id === id) ?? null;
  if (stored?.manual && byId(stored.ws)) return byId(stored.ws);
  return rootedIn(top.folder, list) ?? byId(stored?.ws);
}

export function rootedIn(folder, list = workspaces()) {
  const held = list.flatMap((w) => (w.roots ?? []).filter((r) => under(folder, r)).map((r) => ({ w, depth: norm(r).length })));
  return held.sort((a, b) => b.depth - a.depth)[0]?.w ?? null;
}

// The spaces of a workspace a task can go to, in the sidebar's order: on this computer, and not a
// worktree's (a task's worktree comes from its repo).
const WORKTREE = /\/\.worktrees\/|\/\.orca\/workspaces\/|\/\.herdr\/worktrees\//;
export function spacesIn(ws) {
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
export function treeOf(list, from = null) {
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

// Every space of this computer a task or an automation can go to, as look() read them.
export const allSpaces = () => world.spaces;
