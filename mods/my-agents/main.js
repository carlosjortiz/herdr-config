// Agents or shells (the switch at the bottom) in grouped or priority views; parents take
// their most urgent sub-agent's place.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, hc, checking, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout } from "herdr";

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

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  // An unnamed tab reads as its program ("pwsh"), as the tab bar shows it.
  const base = tab.named || l?.program?.agent ? tab.name : prog ?? tab.name;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}
const RANK = { blocked: 5, done: 4, later: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
// A shell's state uses the agents' words, so both lists draw and sort alike; only the section names differ.
const VIEWS = [
  { id: "agents", label: "Agents", icon: "bot", sections: { 5: "Needs you", 4: "Done", 3: "Later", 2: "Working", 1: "Idle" } },
  { id: "shells", label: "Shells", icon: "terminal", sections: { 5: "Waiting", 4: "Done", 3: "Later", 2: "Running", 1: "Idle" } },
];
const viewOf = () => VIEWS.find((v) => v.id === shared("agents.view")) ?? VIEWS[0];
const sortOf = (view) => SORTS.find((s) => s.id === shared(`${view}.sort`)) ?? SORTS[0];

// Windows reports no child process under a shell, so its screen tells: a prompt on the last
// line is idle, a question waits for you, anything else runs.
const PROMPT = /^(❯|λ|PS [^>]*>|[$%#])(\s|$)/;
const ASKS = /\(y\/n\)|\[y\/n\]|\(yes\/no\)|(password|passphrase)[^:]*:\s*$|press any key|press enter|^\?\s|\?\s*(\([^)]*\)|\[[^\]]*\])?\s*:?\s*$/i;
function screenState(text) {
  const last = (text ?? "").split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? "";
  if (PROMPT.test(last)) return "idle";
  return ASKS.test(last) ? "blocked" : "working";
}

// A space's type icon, published by the my-spaces sidebar in shared "space.types";
// a subspace without a type still gets the layers icon, so two spaces with the same
// name tell apart. Kept in step with TYPE_ICONS in my-spaces.
const TYPE_ICONS = { devspace: "brain", code: "code", test: "flask", docs: "book" };
function spaceIcon(id) {
  const type = (shared("space.types") ?? {})[id];
  if (TYPE_ICONS[type]) return `mods/my-spaces/icons/${TYPE_ICONS[type]}.svg`;
  return (shared("subspaces") ?? {})[id] ? "mods/workspace-chrome/layers.svg" : null;
}
// After a restart, how long a later mark or a done waits for its terminal, and how long that one
// must sit at rest as an agent again before the usual rules take over.
const RETURN = 300000;
const REST = 15000;
const SECTION_STATUS = { 5: "blocked", 4: "done", 3: "later", 2: "working" };
// Later is green: work put off on purpose.
const tone = (t, status) => (status === "later" ? t.ansi10 || t.ansi2 : t[status]);

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// The global task board (space-anchor in the layout's work-stack) takes the work area's place; going to
// a pane brings the work area back. Kept in step in my-spaces and my-agents.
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
const focusPane = (args) => { showWork(); run("pane.focus", args); };

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu) return;
    this.folded = new Set();
    // Each agent's last state and when it changed (ms), kept across restarts.
    this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}");
    this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]");
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    // Idle or done ones you marked to review later: they sit in Later until they work again or you clear them.
    this.flagged = new Set(JSON.parse(localStorage.getItem("flagged") ?? "[]"));
    // The done ones as last shown, kept across restarts: a resumed Claude comes back idle.
    this.carried = new Set(JSON.parse(localStorage.getItem("done") ?? "[]"));
    this.doneKept = null;
    this.shownDone = new Set();
    // Terminals whose later mark or done waits for them to come back: when each went missing, and since when it rests.
    this.away = new Map([...this.flagged, ...this.carried].map((k) => [k, { at: Date.now(), rest: null }]));
    // Each one's state as herdr last gave it, and the done ones you opened: they stay done until you look elsewhere.
    this.seen = new Map();
    this.held = new Set();
    // Each shell's screen state, and the ones that finished while you looked elsewhere.
    this.screens = new Map();
    this.finished = new Set();
    cx.timer.every(30000, (cx) => cx.notify());
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        await this.readScreens();
        cx.notify();
        await cx.sleep(viewOf().id === "shells" ? 3000 : 10000);
      }
    });
  }

  async readScreens() {
    const shells = panes().filter((p) => p.terminal && !p.program?.agent && !p.status);
    const states = await Promise.all(shells.map(async (p) => {
      // A full-screen program (nvim, lazygit) sits open: idle, not running.
      if (p.scroll === null) return [p.terminal, "idle"];
      const r = await hc(["read", p.terminal, "--json"]).catch(() => null);
      if (r?.code !== 0) return [p.terminal, this.screens.get(p.terminal) ?? "idle"];
      try { return [p.terminal, screenState(JSON.parse(r.stdout).text)]; } catch { return [p.terminal, "idle"]; }
    }));
    const looking = focused()?.terminal;
    for (const [address, s] of states) {
      if (this.screens.get(address) === "working" && s === "idle" && address !== looking) this.finished.add(address);
      if (s !== "idle") this.finished.delete(address);
    }
    this.screens = new Map(states);
  }

  // Shell panes in the agents' shape: a finished command reads done until you look at it.
  shells() {
    const tabs = new Map(spaces().flatMap((sp) => sp.tabs.map((tab) => [tab.id, { tab, sp }])));
    const pinned = new Set(terminals().filter((t) => t.labels?.["herdr.pinned"]).map((t) => t.address));
    const looking = focused()?.terminal;
    if (looking) this.finished.delete(looking);
    return panes().filter((p) => p.terminal && !p.program?.agent && !p.status && tabs.has(p.tab)).map((p) => {
      const { tab, sp } = tabs.get(p.tab);
      const s = this.screens.get(p.terminal) ?? "idle";
      return {
        address: p.terminal, pane: p.pane, space: sp.id, space_name: sp.name, tab: p.tab,
        status: s === "idle" && this.finished.has(p.terminal) ? "done" : s,
        program: p.program, title: p.title, seq: 0,
        pinned: pinned.has(p.terminal), focused: p.terminal === looking,
      };
    });
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  rank(a) {
    return RANK[a.status] ?? 0;
  }

  sortMenu(t) {
    const view = props().sortMenu;
    const on = sortOf(view).id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child(`Sort ${view}`))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared(`${view}.sort`, s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  // Agents or shells, drawn like the workspace bar in my-spaces.
  switcher(t, view, collapsed, waiting) {
    const cells = VIEWS.map((v) => div().relative().child(h_flex()
      .id(`view-${v.id}`)
      .size(30)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(8)
      .cursor_pointer()
      .when(v.id === view.id, (el) => el.bg(t.selected))
      .when(v.id !== view.id, (el) => el.opacity(0.55).hover((s) => s.bg(t.hover).opacity(1)))
      .tooltip(v.label)
      .on_click(() => setShared("agents.view", v.id))
      .child(svg(`mods/workspace/icons/${v.icon}.svg`).size(15).text_color(t.foreground)))
      .when(waiting && v.id !== view.id, (el) => el.child(div().absolute().top(3).right(3).size(7).rounded_full().bg(t.done))));
    return (collapsed ? v_flex() : h_flex()).flex_none().items_center().justify_center().gap(4).py(8).children(cells);
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  subRow(t, s, shown, compact) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => (this.listed.has(k.address) ? focusPane({ terminal: k.address }) : this.peek(k.address)))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.status(t, { status: st }, compact));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  flag(address, on) {
    on ? this.flagged.add(address) : this.flagged.delete(address);
    localStorage.setItem("flagged", JSON.stringify([...this.flagged]));
  }

  // Opening a done one makes herdr call it idle at once; it reads done until focus moves on or it works again.
  holdDone(list) {
    return list.map((a) => {
      const was = this.seen.get(a.address);
      this.seen.set(a.address, a.status);
      if (!a.focused || a.status !== "idle") this.held.delete(a.address);
      else if (was === "done") this.held.add(a.address);
      return this.held.has(a.address) ? { ...a, status: "done" } : a;
    });
  }

  // Claude Code reports working while only its in-process sub-agents run. Its Stop hook
  // (scripts/claude-main.mjs) labels the terminal main=free: that reads done, then idle
  // once you've looked at it. Shared "main.seen" tells the other mods which ones you have.
  mainFree(list, all) {
    const free = new Set(all.filter((x) => x.labels?.main === "free").map((x) => x.address));
    const was = shared("main.seen") ?? [];
    const stuck = (a) => a.status === "working" && free.has(a.address);
    const seen = [...new Set([...was.filter((k) => free.has(k)), ...list.filter((a) => a.focused && stuck(a)).map((a) => a.address)])];
    if (seen.join() !== was.join()) setShared("main.seen", seen);
    return list.map((a) => (stuck(a) ? { ...a, status: was.includes(a.address) ? "idle" : "done" } : a));
  }

  // A done parent whose sub-agent still works isn't finished: it reads idle, and the
  // sub-agent's state places it.
  awaitKids(list, all) {
    const raw = new Map(list.map((a) => [a.address, a.status]));
    const busy = (s) => ["working", "blocked"].includes(kidStatus(s.t, raw));
    return list.map((a) => (a.status === "done" && this.tree(all, a.address).some(busy) ? { ...a, status: "idle" } : a));
  }

  // A restart loses every terminal: each comes back as a shell that runs the resume command, then as
  // a resumed Claude. Its later mark and its done wait meanwhile, until it has rested REST ms as an
  // agent again; one still gone after RETURN ms loses them.
  comeBack(list, all, now) {
    const live = new Set(all.map((x) => x.address));
    for (const k of new Set([...this.flagged, ...this.carried])) if (!live.has(k) && !this.away.has(k)) this.away.set(k, { at: now, rest: null });
    const status = new Map(list.map((a) => [a.address, a.status]));
    for (const [k, w] of [...this.away]) {
      const s = status.get(k);
      w.rest = s === "idle" || s === "done" ? w.rest ?? now : null;
      if (w.rest !== null && now - w.rest >= REST) this.away.delete(k);
      else if (now - w.at >= RETURN) {
        this.away.delete(k);
        if (all.length && !live.has(k)) { this.flag(k, false); this.carried.delete(k); }
      }
    }
  }

  // A done one from before a restart reads done again once it is back, until you look at it or it works.
  carry(list) {
    return list.map((a) => {
      if (!this.carried.has(a.address)) return a;
      if (a.status === "idle" && !a.focused) return { ...a, status: "done" };
      // Looked at: holdDone keeps it done until focus moves on.
      if (a.status === "idle") this.held.add(a.address);
      if (a.status === "idle" || a.status === "done" || !this.away.has(a.address)) this.carried.delete(a.address);
      return a;
    });
  }

  // Stores the done ones. One whose terminal went missing while done waits for it in `carried`.
  keepDone(list, all) {
    const live = new Set(all.map((x) => x.address));
    for (const k of this.shownDone) if (!live.has(k)) this.carried.add(k);
    this.shownDone = new Set(list.filter((a) => a.status === "done").map((a) => a.address));
    const done = JSON.stringify([...new Set([...this.carried, ...this.shownDone])].sort());
    if (done !== this.doneKept) localStorage.setItem("done", (this.doneKept = done));
  }

  // A mark stays until the agent or shell works again (you answered it) or its terminal is gone (comeBack).
  applyFlags(list) {
    for (const a of list) if (this.flagged.has(a.address) && !this.away.has(a.address) && (a.status === "working" || a.status === "blocked")) this.flag(a.address, false);
    return list.map((a) => this.flagged.has(a.address) ? { ...a, status: "later", flagged: true } : a);
  }

  // Clicking an idle ring or a done dot moves it to Later (a clock); clicking the clock clears it.
  markable(t, a, el) {
    if (a.status !== "idle" && a.status !== "done" && !a.flagged) return el;
    return div().id(`mark-${a.address}`).size(17).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer().hover((s) => s.bg(t.hover))
      .tooltip(a.flagged ? "Clear review later" : "Review later")
      .on_click((_e, cx) => { cx.stop_propagation(); this.flag(a.address, !a.flagged); cx.notify(); })
      .child(el);
  }

  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    if (a.status === "later") return svg("mods/workspace-chrome/clock.svg").size(12).mx(1).flex_none().text_color(tone(t, "later"));
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  render(cx) {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    const collapsed = narrow();
    const view = viewOf();
    const isAgents = view.id === "agents";
    const sort = sortOf(view.id);
    const all = terminals();
    const now = Date.now();
    const core = agents();
    this.comeBack(core, all, now);
    const lists = {
      agents: () => this.awaitKids(this.holdDone(this.carry(this.mainFree(core, all))), all),
      shells: () => this.holdDone(this.shells()),
    };
    const mine = lists[view.id]();
    const other = lists[isAgents ? "shells" : "agents"]();
    this.keepDone(isAgents ? mine : other, all);
    let list = this.applyFlags(mine);
    // The view you aren't looking at gets a dot when something there waits for you.
    const waiting = this.applyFlags(other).some((a) => a.status === "done" || a.status === "blocked");
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    this.migratePins(all);
    const shown = focused()?.agent;
    this.track(list, now);
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const nested = new Set(collapsed ? [] : list.flatMap((a) => this.tree(all, a.address).map((s) => s.t.address)));
    list = list.filter((a) => a.pinned || !nested.has(a.address));
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const byPriority = sort.id === "priority";
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.tree(all, a.address).map((s) => RANK[kidStatus(s.t, this.listed)] ?? 0))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(x) - this.since(y) || x.seq - y.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    if (isAgents) setAgentOrder(list.map((a) => a.address));

    const withKids = (a, i) => {
      const subs = collapsed ? [] : this.tree(all, a.address);
      const r = row(a, i, subs);
      if (this.folded.has(a.address)) return [r];
      return [r, ...subs.map((s) => this.subRow(t, s, shown, byPriority))];
    };

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, subs) => {
      const sts = subs.map((s) => kidStatus(s.t, this.listed));
      const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      const open = !this.folded.has(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.folded.add(a.address) : this.folded.delete(a.address);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open, (el) => el.child(String(subs.length)));
    };

    // A row reads "space \u00b7 detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    // Read the pane snapshot once: every host read copies the whole list into JS.
    const allPanes = panes();
    const leads = leadPanes(allPanes);
    // A space's anchor tab can't close (as in my-menu).
    const anchored = new Set(allPanes.filter((p) => p.mod === "space-anchor").map((p) => p.tab));
    const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
    const labels = new Map(list.map(a => {
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many || !isAgents ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
    }));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, i, subs = []) => {
      const pic = icon(a.program, 16, t.foreground);
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .px(8)
          .flex_none()
          .items_center()
          .gap(4)
          .hover((s) => s.bg(t.hover))
          .on_click(() => focusPane({ pane: a.pane }))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.markable(t, a, this.status(t, a, true))));
      }
      const when = this.since(a);
      // Most shells sit idle all day: dimming them would grey out the whole list.
      const idle = isAgents && a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      const close = div()
        .id(`close-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Close tab")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("tab.close", { id: a.tab });
          this.hovered = null;
          cx.notify();
        })
        .child(svg("mods/pane/close.svg").size(12));
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || isPinned;
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      return h_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .h(30)
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(9)
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => focusPane({ pane: a.pane }))
        .when(Boolean(pic), el => el.child(div().id(`agent-fold-${a.address}`)
          .when(subs.length > 0, el => el.on_click((_e, cx) => {
            cx.stop_propagation();
            this.folded.has(a.address) ? this.folded.delete(a.address) : this.folded.add(a.address);
            cx.notify();
          })).child(pic)))
        .child(h_flex().flex_1().min_w(0).gap(5).items_center()
          .when(full && Boolean(spaceIcon(a.space)), el => el.child(svg(spaceIcon(a.space)).size(12).flex_none().text_color(t.dim)))
          .child(div().min_w(0).max_w(full && more ? 120 : 200).truncate().text_color(idle ? t.muted : t.foreground).child(name))
          .when(full && Boolean(more), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`\u00b7 ${more}`))))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(subs.length > 0, el => el.child(fold(a, subs)))
        .when(this.hovered === a.address, el => el.child(pin).when(!anchored.has(a.tab), el => el.child(close)))
        .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.markable(t, a, this.status(t, a, byPriority && !isPinned)));
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? view.sections[r] : a.space_name || "", icon: byPriority ? null : spaceIcon(a.space), status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .when(Boolean(g.icon), (el) => el.child(svg(g.icon).size(11).flex_none().text_color(t.dim)))
        .child(div().truncate().text_color(tone(t, g.status) ?? t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids))]);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .justify_between()
            .child(div().text_size(11.5).font_medium().text_color(t.dim).child(view.label))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "my-agents", kind: "popup", width: 200, height: 140, props: { sortMenu: view.id } }))
                .tooltip(`Sort ${view.id}: ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child(isAgents ? "No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not." : "No shells open.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))
      .child(this.switcher(t, view, collapsed, waiting))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
