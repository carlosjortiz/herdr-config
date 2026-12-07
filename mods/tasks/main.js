// Tasks: the board of the agent you look at, the work put off for later, and the sessions of this folder.
// Data comes from the `board` CLI (D:\personal\agent-plugins\board): `board view` prints it as JSON.
// Agents write their boards through that CLI; Claude Code's hooks also report each tool call.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { agents, checking, exec, focused, hc, home, knownAgents, panes, run, settings, spaces, theme, watchFolder } from "herdr";

const BOARD = "D:/personal/agent-plugins/board/board.mjs";
const ICONS = "mods/tasks/icons/";
const DAY = 86400000;
const HEADER = 36;
// Each box's share of the panel's height while it is open.
const SHARE = { current: 0.4, pending: 0.3, sessions: 0.3 };
// The groups the Tasks summary counts, and the filter each of its counts sets.
const FILTER = { running: ["in_progress"], done: ["done"], todo: ["pending"], wait: ["blocked"], failed: ["failed"] };

function age(ms) {
  if (ms < 60000) return "now";
  if (ms < 3600000) return Math.floor(ms / 60000) + "m ago";
  if (ms < DAY) return Math.floor(ms / 3600000) + "h ago";
  return Math.floor(ms / DAY) + "d ago";
}

function duration(ms) {
  if (!(ms >= 0)) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  return m < 60 ? m + "m " + (s % 60) + "s" : Math.floor(m / 60) + "h " + (m % 60) + "m";
}

// The agent you look at: the one in the focused pane, else the most recent one in the active tab, then in the space.
function location() {
  const f = focused();
  const space = spaces().find((s) => s.active);
  const list = agents();
  let agent = f?.terminal ? list.find((a) => a.address === f.terminal) : null;
  if (!agent && space) {
    const mine = list.filter((a) => a.space === space.id).sort((a, b) => (b.tab === f?.tab) - (a.tab === f?.tab) || b.seq - a.seq);
    agent = mine[0] ?? null;
  }
  const pane = agent ? panes().find((p) => p.terminal === agent.address) : f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, terminal: agent?.address ?? null, working: agent?.status === "working" };
}

export default class Tasks extends View {
  init(_props, cx) {
    this.data = null;
    this.error = null;
    this.open = new Set();
    this.confirm = null;
    this.choose = null;
    this.folded = new Set();
    this.filter = null;
    // Groups the user folded or opened by hand; the others follow the default (only the newest open).
    this.groupOpen = new Map();
    // Pending places the user folded by hand; every place starts open.
    this.placeFolded = new Set();
    this.busy = false;
    this.where = null;
    this.size = null;
    if (checking()) return;
    cx.timer.every(3000, (cx) => this.refresh(cx));
    // A board file changes as soon as an agent writes it: show it at once.
    cx.spawn(async (cx) => {
      const dir = home().replace(/[\\/]+$/, "") + "/.agent-board";
      for (;;) {
        await watchFolder(dir);
        this.refresh(cx);
      }
    });
    this.refresh(cx);
  }

  refresh(cx) {
    if (this.busy || checking()) return;
    const where = location();
    if (!where.cwd) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const args = [BOARD, "view", "--cwd", where.cwd];
        if (where.terminal) args.push("--terminal", where.terminal);
        const r = await exec("node", args, { timeout: 20000 });
        if (r.code === 0) {
          this.data = JSON.parse(r.stdout);
          this.error = null;
        } else this.error = (r.stderr || "board view failed").trim();
      } catch (error) {
        this.error = String(error?.message ?? error);
      } finally {
        this.where = where;
        this.busy = false;
        cx.notify();
      }
    });
  }

  // Run a board command, then show the result.
  board(args, cx, then) {
    cx.spawn(async (cx) => {
      const r = await exec("node", [BOARD, ...args], { timeout: 20000 });
      if (r.code !== 0) this.error = (r.stderr || r.stdout).trim();
      if (then) await then(r);
      this.refresh(cx);
      cx.notify();
    });
  }

  toggle(key, cx) {
    if (this.open.has(key)) this.open.delete(key);
    else this.open.add(key);
    cx.notify();
  }

  // Resume a closed Claude session through the user's `claude` launcher (programs.json's `run`, which
  // loads the plugins and the hooks that feed this board): in a pane beside the one you look at
  // (`here`), or in a new tab of this space.
  async resume(session, cwd, here = false) {
    const known = await knownAgents().catch(() => []);
    const argv = [...(known.find((a) => a.key === "claude")?.run ?? ["claude"]), "--resume", session.id];
    const name = (session.name ?? "session").slice(0, 40);
    if (here) run("terminal.open", { argv, folder: cwd, place: "right", name });
    else run("tab.new", { name, folder: cwd, argv });
  }

  render(cx) {
    const t = theme();
    const where = location();
    if (!this.busy && JSON.stringify(where) !== JSON.stringify(this.where)) this.refresh(cx);
    const d = this.data;
    const zoom = settings().zoom ?? 1;
    const height = this.size ? this.size.height / zoom - 16 : null;
    // Each open box gets its share of the height; a folded box keeps only its header, and the
    // open boxes split what it leaves in the same proportions.
    const ids = Object.keys(SHARE);
    const shown = ids.filter((id) => !this.folded.has(id));
    const room = height === null ? null : height - (ids.length - shown.length) * HEADER;
    const total = shown.reduce((sum, id) => sum + SHARE[id], 0);
    const heights = Object.fromEntries(ids.map((id) =>
      [id, this.folded.has(id) ? HEADER : room === null ? null : Math.max(60, Math.floor((room * SHARE[id]) / total))]));

    // A small icon, centered in a fixed 16 px cell, so every row lines up.
    const icon = (name, color, spin = false) =>
      div().w(16).h(16).flex_none().flex().items_center().justify_center()
        .child(spin ? svg("mods/workspace-chrome/spinner.svg").size(12).text_color(color).spin(900) : svg(ICONS + name + ".svg").size(13).text_color(color));

    // The theme's bright green reads better than its normal green on a dark card.
    const green = t.ansi10 || t.ansi2;
    const statusIcon = (status, working) => {
      if (status === "done") return icon("check", green);
      if (status === "failed") return icon("cross", t.ansi1);
      if (status === "blocked") return icon("wait", t.ansi3);
      if (status === "in_progress") return working ? icon(null, t.accent, true) : icon("dot", t.accent);
      return icon("circle", t.dim);
    };

    const button = (id, label, onClick, danger = false) =>
      div().id(id).h(24).px(8).flex().items_center().rounded(6).border_1().border_color(danger ? t.ansi1 : t.border)
        .text_size(11.5).text_color(danger ? t.ansi1 : t.foreground).bg(t.background).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }).child(label);

    const line = (text, color = t.muted) => div().text_size(11.5).text_color(color).child(text);

    // One item and what belongs to it. Opened, the row and its text share one framed block,
    // so it is clear which item the text is about.
    const group = (key, rowChildren, below, open, alwaysBelow = []) =>
      v_flex().id("g-" + key).rounded(8).border_1().border_color(open ? t.border : t.background).when(open, (e) => e.bg(t.raised))
        .child(h_flex().id(key).min_h(28).px(7).gap(8).items_center().rounded(7).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.toggle(key, cx)).children(rowChildren))
        .when(alwaysBelow.length > 0 || (open && below.length > 0), (e) => e.child(
          v_flex().pl(31).pr(8).pb(open ? 8 : 4).gap(4).children(open ? [...alwaysBelow, ...below] : alwaysBelow)));

    // A card with a header: a chevron that folds it, the title, then a subtitle that fades out before
    // the right-hand part. A click anywhere on the header folds or unfolds the card.
    const box = (id, title, subtitle, items, right = null) => {
      const folded = this.folded.has(id), h = heights[id];
      return v_flex().id("box-" + id).when(h !== null, (e) => e.h(h)).when(h === null, (e) => e.when(folded, (f) => f.h(HEADER)).when(!folded, (f) => f.flex_1().min_h(60))).flex_none()
        .rounded(10).bg(t.background).border_1().border_color(t.border).overflow_hidden()
        .child(h_flex().id("head-" + id).h(HEADER - 2).flex_none().pl(8).pr(12).gap(6).items_center().cursor_pointer()
          .when(!folded, (e) => e.border_b(1).border_color(t.border)).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { if (folded) this.folded.delete(id); else this.folded.add(id); cx.notify(); })
          .child(svg(ICONS + (folded ? "chevron-right" : "chevron-down") + ".svg").size(12).text_color(t.dim))
          .child(div().flex_none().font_semibold().text_size(12.5).child(title))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(subtitle))
          .when(right !== null, (e) => e.child(div().flex_none().pl(8).child(right))))
        .when(!folded, (e) => e.child(div().flex_1().min_h(0).relative()
          .child(v_flex().id("list-" + id).absolute().inset_0().overflow_y_scroll().p(6).gap(3).children(items))
          .child(Scrollbar.vertical("list-" + id).absolute().inset_0())));
    };

    // ---- Tasks: one foldable section per group (one per request), newest first. Only the newest
    // is open by default. A filter keeps each task under its group and hides groups with no match.
    const current = d?.current;
    const currentItems = [];
    const taskItem = (task) => {
      const key = "c:" + task.id, open = this.open.has(key), active = task.status === "in_progress";
      const time = task.startedAt ? duration((task.endedAt ?? d.now) - task.startedAt) : "";
      const status = [active ? task.phase : null, active && where.working ? current.activity?.text : null, task.note].filter(Boolean);
      const color = active ? t.accent : task.status === "blocked" ? t.ansi3 : task.status === "failed" ? t.ansi1 : t.muted;
      const below = [];
      if (task.detail) below.push(line(task.detail, t.foreground));
      const stats = active ? task.liveStats : task.git?.stats;
      if (stats) below.push(h_flex().gap(8).text_size(11)
        .child(div().text_color(t.muted).child(stats.modified + " modified · " + stats.added + " added"))
        .child(div().text_color(t.ansi2).child("+" + stats.plus)).child(div().text_color(t.ansi1).child("−" + stats.minus)));
      for (const op of task.ops ?? []) below.push(line("· " + op.label, t.dim));
      if (!below.length) below.push(line("No detail yet.", t.dim));
      return group(key, [
        statusIcon(task.status, where.working),
        div().flex_1().min_w(0).truncate().text_size(12.5).when(active, (e) => e.font_semibold()).when(task.status === "pending", (e) => e.text_color(t.muted)).child(task.title),
        div().text_size(10.5).text_color(t.dim).child([task.id, time].filter(Boolean).join(" · ")),
      ], below, open, status.length ? [line(status.join(" · "), color)] : []);
    };
    if (!current) currentItems.push(div().p(8).child(line(where.terminal ? "No board yet for this agent." : "Focus an agent pane to see its board.", t.dim)));
    else if (!current.tasks.length) currentItems.push(div().p(8).child(line("No tasks yet. The agent adds them when it starts a task with several steps.", t.dim)));
    else {
      const groups = (current.groups?.length ? current.groups : [{ id: "G1", goal: current.goal }]).slice().reverse();
      const newest = groups[0]?.id;
      let shown = 0;
      for (const g of groups) {
        const mine = current.tasks.filter((x) => (x.group ?? "G1") === g.id);
        const matches = this.filter ? mine.filter((x) => FILTER[this.filter].includes(x.status)) : mine;
        if (this.filter && !matches.length) continue;
        shown += 1;
        const isOpen = this.groupOpen.has(g.id) ? this.groupOpen.get(g.id) : g.id === newest || Boolean(this.filter);
        const done = mine.filter((x) => x.status === "done").length;
        const waiting = mine.filter((x) => x.status === "blocked").length;
        const failed = mine.filter((x) => x.status === "failed").length;
        currentItems.push(h_flex().id("grp-" + g.id).min_h(28).px(7).gap(6).items_center().rounded(7).cursor_pointer()
          .hover((st) => st.bg(t.hover)).on_click((_e, cx) => { this.groupOpen.set(g.id, !isOpen); cx.notify(); })
          .child(div().w(16).flex_none().flex().justify_center().child(svg(ICONS + (isOpen ? "chevron-down" : "chevron-right") + ".svg").size(12).text_color(t.dim)))
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(t.muted).child(g.goal || "Tasks"))
          .when(waiting > 0, (e) => e.child(h_flex().gap(2).items_center().child(svg(ICONS + "wait.svg").size(10).text_color(t.ansi3)).child(div().text_size(10.5).text_color(t.dim).child(String(waiting)))))
          .when(failed > 0, (e) => e.child(h_flex().gap(2).items_center().child(svg(ICONS + "cross.svg").size(10).text_color(t.ansi1)).child(div().text_size(10.5).text_color(t.dim).child(String(failed)))))
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child(done + "/" + mine.length)));
        if (isOpen) currentItems.push(v_flex().pl(10).gap(3).children(matches.map(taskItem)));
      }
      if (!shown) currentItems.push(div().p(8).child(line("No tasks match this filter. Click the count again to show all.", t.dim)));
    }

    // ---- Pending: one foldable group per place the items belong to (a space, a devspace, a repo),
    // the place you are in first. With a single place the box's title names it, so no group header.
    const pendingItem = (item) => {
      const key = "p:" + item.id, open = this.open.has(key);
      const below = [];
      if (item.detail) below.push(line(item.detail, t.foreground));
      below.push(line("from " + (item.origin.name ?? item.origin.sessionId) + " · " + (item.isOpen ? "open" : age(d.now - item.createdAt)), t.dim));
      if (item.origin.cwd !== where.cwd) below.push(line(item.origin.cwd, t.dim));
      below.push(h_flex().pt(2).gap(6).flex_wrap()
        .when(Boolean(current && where.terminal), (e) => e.child(button("work-" + item.id, "Work on it here", (cx) =>
          this.board(["take", item.id, "--session", current.sessionId], cx, async (r) => {
            const task = /took \S+ as (T\d+)/.exec(r.stdout)?.[1];
            if (task) await hc(["send", "--if", "idle", where.terminal, "Work on task " + task + " of the board: " + item.title]);
          }))))
        .child(button("origin-" + item.id, "Open its session", () =>
          item.isOpen && item.terminal ? run("pane.focus", { terminal: item.terminal }) : this.resume({ id: item.origin.sessionId, name: item.origin.name }, item.origin.cwd)))
        .child(button("done-" + item.id, "Done", (cx) => this.board(["resolve", item.id, "--session", current?.sessionId ?? item.origin.sessionId], cx))));
      return group(key, [
        icon("item", t.ansi3),
        div().flex_1().min_w(0).truncate().text_size(12.5).child(item.title),
        div().text_size(10.5).text_color(t.dim).child(item.id),
      ], below, open);
    };
    const places = new Map();
    for (const item of d?.pending ?? []) {
      const node = item.place?.node ?? "";
      if (!places.has(node)) places.set(node, { name: item.place?.name ?? "", items: [] });
      places.get(node).items.push(item);
    }
    const here = d?.scope?.node;
    const ordered = [...places].sort(([a, pa], [b, pb]) => (b === here) - (a === here) || pa.name.localeCompare(pb.name));
    const pendingItems = [];
    for (const [node, place] of ordered) {
      if (ordered.length === 1) { pendingItems.push(...place.items.map(pendingItem)); break; }
      const isOpen = !this.placeFolded.has(node);
      pendingItems.push(h_flex().id("place-" + node).min_h(28).px(7).gap(6).items_center().rounded(7).cursor_pointer()
        .hover((st) => st.bg(t.hover)).on_click((_e, cx) => { if (isOpen) this.placeFolded.add(node); else this.placeFolded.delete(node); cx.notify(); })
        .child(div().w(16).flex_none().flex().justify_center().child(svg(ICONS + (isOpen ? "chevron-down" : "chevron-right") + ".svg").size(12).text_color(t.dim)))
        .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(t.muted).child(place.name))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(String(place.items.length))));
      if (isOpen) pendingItems.push(v_flex().pl(10).gap(3).children(place.items.map(pendingItem)));
    }
    if (!pendingItems.length) pendingItems.push(div().p(8).child(line("Nothing put off for later. Tell the agent to leave something for later.", t.dim)));

    // ---- Sessions here: this session is a green filled diamond, other open ones blue, closed ones an outline.
    const sessionItems = [];
    for (const s of d?.sessions ?? []) {
      const key = "s:" + s.id, open = this.open.has(key);
      const isSelf = s.id === current?.sessionId;
      const mark = isSelf ? icon("diamond-fill", green) : s.running ? icon("diamond-fill", t.ansi12 || t.ansi4) : icon("diamond", t.dim);
      const state = isSelf ? "this session" : s.running ? "open" : "closed " + age(d.now - s.mtimeMs);
      const below = [];
      if (s.running && !isSelf && s.terminal) below.push(h_flex().gap(6).child(button("focus-" + s.id, "Go to it", () => run("pane.focus", { terminal: s.terminal }))));
      else if (!s.running && this.confirm === s.id) {
        below.push(h_flex().gap(6)
          .child(button("really-" + s.id, "Delete for good", (cx) => { this.confirm = null; this.board(["session-delete", s.id, "--cwd", where.cwd], cx); }, true))
          .child(button("keep-" + s.id, "Keep it", (cx) => { this.confirm = null; cx.notify(); })));
      } else if (!s.running && this.choose === s.id) {
        // Resume asks where: in this tab (a pane beside the one you look at) or in a new tab.
        below.push(h_flex().gap(6)
          .child(button("here-" + s.id, "In this tab", (cx) => { this.choose = null; this.resume(s, where.cwd, true); cx.notify(); }))
          .child(button("tab-" + s.id, "In a new tab", (cx) => { this.choose = null; this.resume(s, where.cwd, false); cx.notify(); }))
          .child(button("back-" + s.id, "Cancel", (cx) => { this.choose = null; cx.notify(); })));
      } else if (!s.running) {
        below.push(h_flex().gap(6)
          .child(button("resume-" + s.id, "Resume", (cx) => { this.choose = s.id; this.confirm = null; cx.notify(); }))
          .child(button("delete-" + s.id, "Delete", (cx) => { this.confirm = s.id; this.choose = null; cx.notify(); }, true)));
      }
      sessionItems.push(group(key, [
        mark,
        v_flex().flex_1().min_w(0).py(3)
          .child(div().truncate().text_size(12.5).font_medium().child(s.name))
          .child(div().text_size(10.5).text_color(t.dim).child((s.total ? s.done + "/" + s.total + " tasks · " : "") + state)),
      ], below, open && below.length > 0));
    }
    if (!sessionItems.length) sessionItems.push(div().p(8).child(line("No sessions in this folder yet.", t.dim)));

    // The Tasks header: the session's name, then on the right how many tasks are running, done, left,
    // waiting and failed, each only when not 0 (or while it filters). A click on a count shows only
    // those tasks; a second click shows all of them again.
    const count = (group) => current ? current.tasks.filter((x) => FILTER[group].includes(x.status)).length : 0;
    const tally = (group, name, color) => count(group) === 0 && this.filter !== group ? null : h_flex().id("filter-" + group).h(22).px(4).gap(3).items_center().rounded(5).cursor_pointer()
      .when(this.filter === group, (e) => e.bg(t.selected).border_1().border_color(t.border)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); this.filter = this.filter === group ? null : group; cx.notify(); })
      .child(svg(ICONS + name + ".svg").size(11).text_color(color))
      .child(div().text_size(11).text_color(this.filter === group ? t.foreground : t.muted).child(String(count(group))));
    const summary = current ? h_flex().gap(1).items_center().children([
      tally("running", "running", t.accent),
      tally("done", "check", green),
      tally("todo", "circle", t.muted),
      tally("wait", "wait", t.ansi3),
      tally("failed", "cross", t.ansi1),
    ].filter(Boolean)) : null;
    return v_flex().id("tasks-root").size_full().min_h(0).gap(8).text_color(t.foreground).text_size(13)
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .when(Boolean(this.error), (e) => e.child(div().px(10).py(6).rounded(8).bg(t.background).border_1().border_color(t.ansi1).text_size(11).text_color(t.ansi1).child(this.error)))
      .child(box("current", "Tasks", current ? current.name || current.goal || "New session" : "", currentItems, summary))
      .child(box("pending", "Pending in " + (d?.scope?.name ?? "…"), "", pendingItems))
      .child(box("sessions", "Sessions", String(d?.sessions?.length ?? 0), sessionItems));
  }
}
