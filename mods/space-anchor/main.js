// A space's anchor tab: a mod pane, so a program exiting, a lost core terminal or a
// closed shell never leaves its space without tabs (Herdr closes a space with its
// last tab). my-tabs creates one per permanent space, keeps it first and refuses to
// close it. Props: { space }.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, props, run, theme, home, shared, setShared, knownAgents, checking, exec } from "herdr";

// The agents list new-menu caches per machine ("" = this computer); reused so every
// anchor doesn't ask each machine's shell again.
const KNOWN = "new-menu.agents";

function shortFolder(path) {
  if (!path) return "~";
  const h = home();
  return path === h ? "~" : path.startsWith(h) ? "~" + path.slice(h.length) : path;
}

// Where a space is now: its first terminal's live folder (the anchor pane has none),
// else the folder it was made in. Same rule as Herdr's own naming and my-menu.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// Parent spaces from the top, through my-spaces' "subspaces" map (child id -> parent id).
function ancestors(s) {
  const subs = shared("subspaces") ?? {};
  const byId = new Map(spaces().map((x) => [x.id, x]));
  const out = [];
  const seen = new Set([s.id]);
  for (let id = subs[s.id]; id && !seen.has(id); id = subs[id]) {
    seen.add(id);
    const parent = byId.get(id);
    if (!parent) break;
    out.unshift(parent);
  }
  return out;
}

// git prints C:/x/y on Windows; show paths the way the rest of the app does.
function nativePath(p) {
  return /^[A-Za-z]:\//.test(p) ? p.replace(/\//g, "\\") : p;
}

async function git(args, cwd, on) {
  const r = await exec("git", args, { cwd, on, timeout: 5000 });
  return r.code === 0 ? r.stdout.trim() : null;
}

// { worktree: null } for a plain folder or a repo's own checkout; for a linked
// worktree, the main checkout's path plus the worktree's name and path.
async function checkout(folder, on) {
  const top = await git(["rev-parse", "--show-toplevel"], folder, on);
  const common = await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], folder, on);
  if (!top || !common || common === `${top}/.git`) return { worktree: null };
  const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"], folder, on);
  const main = common.replace(/\/\.git$/, "");
  return {
    main: nativePath(main),
    worktree: { name: branch && branch !== "HEAD" ? branch : top.split("/").pop(), path: nativePath(top) },
  };
}

function agentIcon(a, color) {
  if (!a.icon) return null;
  return a.tint ? svg(a.icon).size(14).flex_none().text_color(color) : image(a.icon).size(14).flex_none();
}

export default class Anchor extends View {
  init(_props, cx) {
    this.repo = { worktree: null };
    this.repoFor = null;
    if (checking()) return;
    this.refreshRepo(cx);
    cx.timer.every(3000, (cx) => this.refreshRepo(cx));
    const space = this.space();
    const where = space?.machine ?? "";
    if (shared(KNOWN)?.[where]) return;
    cx.spawn(async (cx) => {
      try {
        const found = await knownAgents({ on: space?.machine ?? null });
        setShared(KNOWN, { ...(shared(KNOWN) ?? {}), [where]: found });
      } catch (e) {
        console.log(`space-anchor: agent check failed: ${e}`);
      }
      cx.notify();
    });
  }

  space() {
    return spaces().find((x) => x.id === props()?.space) ?? spaces().find((x) => x.active);
  }

  repoKey(s) {
    return s ? `${s.machine ?? ""}|${place(s)}` : null;
  }

  // Runs git only when the space's place changed; the timer just notices that.
  refreshRepo(cx) {
    const s = this.space();
    const key = this.repoKey(s);
    if (!key || key === this.repoFor) return;
    this.repoFor = key;
    this.repo = { worktree: null };
    cx.spawn(async (cx) => {
      const found = await checkout(place(s), s.machine).catch(() => ({ worktree: null }));
      if (this.repoFor === key) this.repo = found;
      cx.notify();
    });
  }

  // Workspace › parent spaces, above the name; parents are links to their space.
  lineage(t, s) {
    const parents = ancestors(s);
    const root = parents[0] ?? s;
    const wsId = (shared("space.workspace") ?? {})[root.id]?.ws;
    const ws = (Array.isArray(shared("workspaces")) ? shared("workspaces") : []).find((w) => w.id === wsId);
    if (!ws && !parents.length) return null;
    const sep = () => div().flex_none().text_color(t.dim).child("›");
    const crumbs = [];
    if (ws) crumbs.push(h_flex().flex_none().gap(5).items_center().text_color(t.dim)
      .child(svg("mods/workspace-chrome/layers.svg").size(12)).child(ws.name));
    parents.forEach((p) => {
      if (crumbs.length) crumbs.push(sep());
      crumbs.push(div().id(`anchor-up-${p.id}`).flex_none().text_color(t.muted)
        .hover((st) => st.text_color(t.foreground)).on_click(() => run("space.select", { id: p.id })).child(p.name));
    });
    return h_flex().gap(6).items_center().text_size(12).children(crumbs);
  }

  // Where the space is now; for a worktree, the main checkout's path, then the
  // worktree's name and path on a second line.
  location(t, s) {
    const row = (id, icon, ...parts) => h_flex().id(id).gap(7).items_center().min_w(0).max_w_full()
      .child(svg(icon).size(13).flex_none().text_color(t.dim)).children(parts);
    const path = (p) => div().min_w(0).truncate().text_color(t.muted).child(shortFolder(p));
    // git answers for the place it was asked about; a stale answer is not shown.
    const wt = this.repoFor === this.repoKey(s) ? this.repo.worktree : null;
    return v_flex().gap(6).items_center().max_w(620).px(16).text_size(12)
      .child(row("anchor-path", "mods/workspace-chrome/folder.svg", path(wt ? this.repo.main : place(s))))
      .when(Boolean(wt), (el) => el.child(row("anchor-worktree", "mods/workspace-chrome/git-branch.svg",
        div().flex_none().font_medium().text_color(t.foreground).child(wt.name),
        div().flex_none().text_color(t.dim).child("·"),
        path(wt.path))));
  }

  render() {
    const t = theme();
    const s = this.space();
    if (!s) return div().size_full().bg(t.background);
    const here = place(s);
    const folder = here ? { folder: here } : {};
    const lineage = this.lineage(t, s);
    const agents = (shared(KNOWN)?.[s.machine ?? ""] ?? []).filter((a) => a.installed && a.agent);
    const button = (id, icon, label, onClick) =>
      h_flex().id(id).h(30).px(12).gap(7).items_center().rounded(7).border(1).border_color(t.border)
        .bg(t.raised).text_size(12.5).text_color(t.foreground).hover((st) => st.bg(t.hover))
        .on_click(onClick).when(Boolean(icon), (el) => el.child(icon)).child(label);
    return v_flex().size_full().items_center().justify_center().gap(12).bg(t.background)
      .child(svg("mods/space-anchor/anchor.svg").size(26).text_color(t.dim))
      .child(v_flex().gap(4).items_center()
        .when(Boolean(lineage), (el) => el.child(lineage))
        .child(div().text_size(18).font_semibold().text_color(t.foreground).child(s.name)))
      .child(this.location(t, s))
      .child(h_flex().flex_wrap().justify_center().gap(8).pt(6).max_w(560)
        .child(button("anchor-shell", svg("icons/shell.svg").size(14).flex_none().text_color(t.muted), "Shell",
          () => run("tab.new", { space: s.id, ...folder })))
        .children(agents.map((a) => button(`anchor-${a.key}`, agentIcon(a, t.muted), a.name,
          () => run("tab.new", { name: a.name, space: s.id, argv: a.run, ...folder })))));
  }
}
