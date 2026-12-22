import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, agents, terminals, focused, exec, run, openOverlay, closeOverlay, theme, window, shared, layout, settings, nextCommand, checking, appHome } from "herdr";
import { AnchorKeeper, anchorTabs, closeActiveTab, closeFocusedPane } from "./anchor.js";
import { RecentTabs } from "./recent.js";
import { About, aboutChips } from "./about.js";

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

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// The panel floated last, and when each floated panel closed (overlay id -> ms), which the panel
// mods record in close(): a click beside the popup closes it before the button pressed sees the click.
let floated = null;
const floatClosed = globalThis[Symbol.for("herdr.floatPanel.closed.v1")] ??= new Map();

// A side panel floated over the work area as a popup (a click beside it or Esc closes it), where the
// panel would stand: its width, under the tab bar, down to the status bar. Window sizes are window px,
// the layout's are script px. Before the window can be measured it opens at the pointer. The panel goes
// in as a layout block: a popup of a bare mod takes its content's height, and Changes, whose cards share
// the height they are given, collapses to nothing. No frame and no background: what lies behind
// shows between those cards.
function floatPanel(root, id) {
  const size = (nodeId) => find(root, nodeId)?.size?.px ?? 0;
  const pad = find(root, "work-body")?.padding ?? 0;
  const width = size("panel") || 368, zoom = settings().zoom ?? 1;
  let at = "pointer", height = 520;
  try {
    const view = globalThis.window.viewport_size();
    at = { x: view.width - (width + pad) * zoom, y: (size("tabs") + pad) * zoom };
    height = view.height / zoom - size("tabs") - size("status") - 2 * pad;
  } catch {}
  floatClosed.clear();
  floated = { id, overlay: openOverlay({ layout: { id: "float", type: "block", content: { mod: find(root, id)?.content?.mod ?? id } }, kind: "popup", frame: "none", width, height, at }) };
}

// A press on the button of the panel floated: closes it when it was open until that press (still open, or
// closed by the press itself), else floats it again.
function toggleFloat(root, id, pressedAt) {
  const closedAt = floatClosed.get(floated?.overlay);
  if (floated?.id === id && !(closedAt < pressedAt - 50)) {
    closeOverlay(floated.overlay);
    floated = null;
  } else floatPanel(root, id);
}

// The folder you look at, where the Changes panel looks: the focused pane's.
function lookedAt() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { space, on, cwd: pane?.cwd || f?.cwd || space?.folder || null, terminal: pane?.terminal ?? null };
}

// The top folder of the git repository or worktree that folder is in: asked of git once per folder, and
// again after a minute (a git init meanwhile). Null outside git, undefined until git answers.
const repos = new Map();
function topOf({ cwd, on }, cx) {
  if (!cwd) return null;
  const key = JSON.stringify([on, cwd]), known = repos.get(key);
  if (!known || (!known.asking && Date.now() - known.at > 60000)) {
    repos.set(key, { top: known?.top, at: Date.now(), asking: true });
    cx.spawn(async (cx) => {
      const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
      const top = r?.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
      repos.set(key, { top, at: Date.now(), asking: false });
      if (top !== known?.top) cx.notify();
    });
  }
  return known?.top;
}

export default class Tabs extends View {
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
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    // A choice of a panel the layout no longer has (Tasks, once) is no choice: the panel is closed.
    const known = (find(layout(), "panel-body")?.children ?? []).map((c) => c.id);
    const gone = known.length ? Object.keys(this.panels).filter((id) => this.panels[id] && !known.includes(this.panels[id])) : [];
    for (const id of gone) this.panels[id] = null;
    if (gone.length) localStorage.setItem("panels", JSON.stringify(this.panels));
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.recent = new RecentTabs();
    this.syncing = {}; // repository -> its pull or push from the chips: { action }, { action, error, seen }
    if (checking()) return;
    // Once per app run: resume the Claude sessions of terminals recovered as shells (reboot, logout).
    const resumed = Symbol.for("my-tabs.claude-resume.v1");
    if (!globalThis[resumed]) {
      globalThis[resumed] = true;
      exec("node", [appHome() + "/scripts/claude-resume.mjs", "resume"], { timeout: 180000 }).catch(() => {});
    }
    this.keeper = new AnchorKeeper();
    this.about = new About(cx);
    cx.timer.every(1000, () => this.keeper.ensure());
    cx.spawn(async () => {
      for (;;) {
        const c = await nextCommand();
        if (c === "close_tab") closeActiveTab();
        // A shell tab that shows itself loading until the prompt appears (session-loader).
        else if (c === "new_tab") run("tab.new", { mod: "session-loader" });
        else if (c === "close_pane") closeFocusedPane();
        // A side panel floated over the work area, as the anchor tab's buttons open it.
        else if (c === "float_files" || c === "float_changes") floatPanel(layout(), c.slice(6));
        // The tab bar's buttons, from keys.json.
        else if (c === "toggle_files" || c === "toggle_changes") this.togglePanel(c.slice(7));
        else if (c === "git_graph") this.openGraph();
        else if (c === "recent_tab" || c === "recent_tab_back") {
          const space = spaces().find(p => p.active);
          const id = space && this.recent.step(space, c === "recent_tab" ? 1 : -1);
          if (id) run("tab.select", { id });
        }
        // The folder dialog the my-spaces + menu opens, for a new permanent or temporary space.
        else if (c === "new_space_permanent" || c === "new_space_temporary") openOverlay({ mod: "subspace", kind: "dialog", width: 560, height: 480, props: { space: c.split("_").pop() } });
      }
    });
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // Pull or push the repository the Changes panel looks at, from its chip: one action per repository
  // at a time. my-changes' folder watch brings the new totals; a failure stays on its chip until then.
  remote(action, { root, on, branch }, cx) {
    if (this.syncing[root] && !this.syncing[root].error) return;
    this.syncing[root] = { action };
    cx.spawn(async (cx) => {
      try { await lib.remote.runRemote(action, { root, on, branch }); delete this.syncing[root]; }
      catch (e) { this.syncing[root] = { action, error: e.message || `${lib.remote.REMOTE[action].name} failed`, seen: JSON.stringify(shared("changes.totals")) }; }
      cx.notify();
    });
    cx.notify();
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled, onAnchor) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    // What the panel may show changes with the space.
    const context = space.id + "|" + enabled.join(",");
    // The Spaces sidebar's ± asks for a space's Changes (shared "panel.request"). Once that space is
    // active it becomes the space's choice and opens, in place of what the switch would restore; on the
    // anchor tab it floats over the board, and the docked panel closes as usual. A request whose space
    // never came goes stale.
    const request = shared("panel.request");
    if (request?.space === space.id && request.at !== this.requestAt && Date.now() - request.at < 5000) {
      this.requestAt = request.at;
      this.panels[space.id] = request.panel;
      localStorage.setItem("panels", JSON.stringify(this.panels));
      if (onAnchor) floatPanel(layout(), request.panel);
      else {
        this.context = context;
        this.pending = { want: request.panel, until: Date.now() + 1000 };
        run("layout.select", { stack: "panel-body", child: request.panel });
        run("layout.show", { id: "panel" });
        return;
      }
    }
    if (context !== this.context) {
      const first = this.context === undefined;
      this.context = context; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    // Closed because this tab can't show the space's choice (any panel on the anchor tab): keep
    // the choice.
    const stored = this.panels[space.id] ?? null;
    if (now === null && stored && !enabled.includes(stored)) return;
    if (stored === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  // A side panel's button and its key: shows that panel, or hides it when it is the one shown. On the
  // anchor tab the panel floats over the board instead. `bar` is what the last render drew.
  togglePanel(id, pressedAt = Date.now()) {
    const b = this.bar;
    if (!b?.offered.includes(id)) return;
    if (b.onAnchor) toggleFloat(b.root, id, pressedAt);
    else if (b.panel && !b.panel.hidden && b.body?.active === id) run("layout.hide", { id: "panel" });
    else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
  }

  // The git graph of the repository you look at, in a dialog; with one open (my-graph records them),
  // closes it instead.
  openGraph() {
    const open = globalThis[Symbol.for("herdr.my-graph.dialogs.v1")];
    if (open?.size) { for (const id of open) closeOverlay(id); open.clear(); return; }
    const b = this.bar;
    if (b?.top) openOverlay({ kind: "dialog", mod: "my-graph", width: 0.9, height: 0.85, props: { root: b.top, on: b.on, mode: "dialog" } });
  }

  render(cx) {
    if (this.waiting) return div();
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (space) this.recent.shown(space, selected);
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const anchored = anchorTabs();
    const item = (c, i) => {
      if (anchored.has(c.id)) return h_flex().id(`tab-${c.id}`).h(29).px(9).rounded(7).items_center().flex_none()
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); run("tab.select", { id: c.id }); })
        .child(svg("mods/space-anchor/anchor.svg").size(14));
      const lead = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const status = settled(c.status, (a) => a.tab === c.id);
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "my-menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        // A middle click closes the tab. Anchor tabs are drawn above, without it.
        .on_mouse_down("middle", (_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(status === "blocked" || status === "done", el => el.child(div().size(6).rounded(3).bg(t[status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    // The panels the welcome enables; Changes only where there is a git repository to show.
    // Unknown counts as yes, so the button doesn't blink while git answers.
    const place = lookedAt(), top = topOf(place, cx);
    const offered = (shared("workspace.panels") ?? ["files", "changes"])
      .filter((id) => id !== "changes" || top !== null);
    // The anchor tab keeps the whole width for its board: the side panel closes there (the space keeps
    // its choice for the other tabs) and its buttons float the panel over the board instead.
    const onAnchor = anchored.has(selected);
    this.syncPanel(space, panel, body, onAnchor ? [] : offered, onAnchor);
    this.bar = { root, panel, body, onAnchor, offered, top, on: place.on };
    // After its label, the Changes button shows ± (a green + over a red −) when the repository you look
    // at has uncommitted changes (my-changes shares its totals).
    const totals = shared("changes.totals");
    const changesStatus = totals?.files ? [div().relative().size(12).flex_none()
      .child(svg("mods/my-tabs/plus.svg").absolute().size(12).text_color(t.ansi2))
      .child(svg("mods/my-tabs/minus.svg").absolute().size(12).text_color(t.ansi1))] : [];
    // The totals are still the last place's for a moment after a switch, or another repository's when
    // the panel was told to show one: only this place's say its branch.
    const repo = top && totals && totals.on === place.on && lib.folders.norm(totals.root) === lib.folders.norm(top) ? totals : null;
    shared("prs.changed"); // read, so a pull request asked of gh elsewhere shows here too
    const about = this.about ? aboutChips(t, this.about.of({ ...place, top, repo }, cx), onAnchor ? null : shown.find((c) => anchored.has(c.id))?.id ?? null) : [];
    // Before the panel buttons (only where Changes shows), a chip for the commits to pull and one for
    // those to push (remote.js), which run on that repository. A failure shows until its totals change.
    const mine = totals && this.syncing[totals.root];
    if (mine?.error && mine.seen !== JSON.stringify(totals)) delete this.syncing[totals.root];
    const chip = (action) => lib.remote.syncChip({ action, sync: totals, run: this.syncing[totals.root], size: 13, hover: t.hover, t,
      onAction: (action, cx) => this.remote(action, totals, cx) }).h(26).px(6).rounded(6).text_size(12);
    const panelButton = (id, label, icon, status = []) => {
      const on = !onAnchor && panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", (e, cx) => { this.pressedAt = Date.now(); stop(e, cx); })
        .on_click(() => this.togglePanel(id, this.pressedAt)).child(svg(icon).size(14).flex_none())
        .child(label)
        .when(status.length > 0, el => el.child(h_flex().gap(1).items_center().children(status)));
    };
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "my-new-menu", kind: "popup", width: 250, height: 512 })))
      .when(offered.includes("changes") && Boolean(totals?.root && (totals.behind || totals.ahead)), el => el.child(h_flex().flex_none().gap(1).items_center()
        .when(totals.behind > 0, el => el.child(chip("pull")))
        .when(totals.ahead > 0, el => el.child(chip("push")))))
      .when(about.length > 0, el => el.child(h_flex().flex_none().gap(1).items_center().children(about)))
      .when(Boolean(top), el => el.child(button("git-graph", svg("mods/my-changes/icons/git-graph.svg").size(14), () => this.openGraph()).tooltip("Git graph")))
      .when(offered.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg", changesStatus)))
      .when(offered.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
