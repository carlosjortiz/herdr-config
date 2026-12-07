// Tasks: the board of the agent you look at, the work put off for later, and the sessions of this folder.
// Data comes from the `board` CLI (D:\personal\agent-plugins\board): `board view` prints it as JSON.
// Agents write their boards through that CLI; Claude Code's hooks also report each tool call.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { agents, checking, exec, focused, hc, home, panes, run, settings, spaces, theme, watchFolder } from "herdr";

const BOARD = "D:/personal/agent-plugins/board/board.mjs";
const ICON = { pending: "○", in_progress: "◉", done: "✔", blocked: "✖" };
const SESSION = { self: "◆", open: "◈", closed: "◇" };
const DAY = 86400000;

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

  // Open a closed Claude session in a new tab of this space, through the user's `claude` launcher.
  resume(session, cwd) {
    run("tab.new", { name: (session.name ?? "session").slice(0, 40), folder: cwd, argv: ["claude", "--resume", session.id] });
  }

  render(cx) {
    const t = theme();
    const where = location();
    if (!this.busy && JSON.stringify(where) !== JSON.stringify(this.where)) this.refresh(cx);
    const d = this.data;
    const zoom = settings().zoom ?? 1;
    const height = this.size ? this.size.height / zoom - 16 : null;
    const heights = height ? [Math.round(height * 0.3), Math.round(height * 0.3), height - 2 * Math.round(height * 0.3)] : [null, null, null];

    const button = (id, label, onClick, danger = false) =>
      div().id(id).h(24).px(8).flex().items_center().rounded(6).border_1().border_color(danger ? t.blocked : t.border)
        .text_size(11.5).text_color(danger ? t.blocked : t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }).child(label);

    const row = (key, children, open) =>
      h_flex().id(key).min_h(26).px(8).gap(8).items_center().rounded(7).cursor_pointer()
        .when(open, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.toggle(key, cx)).children(children);

    const note = (text, color = t.muted) => div().pl(26).pr(8).text_size(11.5).text_color(color).child(text);

    const box = (id, title, subtitle, h, items) =>
      v_flex().id("box-" + id).when(h !== null, (e) => e.h(h)).when(h === null, (e) => e.flex_1()).min_h(60).flex_none()
        .rounded(10).bg(t.background).border_1().border_color(t.border).overflow_hidden()
        .child(h_flex().h(34).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
          .child(div().font_semibold().text_size(12.5).child(title))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(subtitle)))
        .child(div().flex_1().min_h(0).relative()
          .child(v_flex().id("list-" + id).absolute().inset_0().overflow_y_scroll().p(6).gap(2).children(items))
          .child(Scrollbar.vertical("list-" + id).absolute().inset_0()));

    // ---- Current session
    const current = d?.current;
    const currentItems = [];
    if (!current) currentItems.push(note(where.terminal ? "No board yet for this agent." : "Focus an agent pane to see its board.", t.dim));
    else {
      if (current.goal) currentItems.push(div().px(8).py(2).text_size(12).text_color(t.muted).child(current.goal));
      for (const task of current.tasks) {
        const key = "c:" + task.id, open = this.open.has(key), active = task.status === "in_progress";
        const color = task.status === "done" ? t.done : task.status === "blocked" ? t.blocked : active ? t.working : t.dim;
        const time = task.startedAt ? duration((task.endedAt ?? d.now) - task.startedAt) : "";
        currentItems.push(row(key, [
          div().w(14).text_color(color).child(ICON[task.status]),
          div().flex_1().min_w(0).truncate().text_size(12.5).when(active, (e) => e.font_semibold()).when(task.status === "pending", (e) => e.text_color(t.muted)).child(task.title),
          div().text_size(10.5).text_color(t.dim).child([task.id, time].filter(Boolean).join(" · ")),
        ], open));
        const status = [active ? task.phase : null, active && where.working ? current.activity?.text : null, task.note].filter(Boolean);
        if (status.length) currentItems.push(note(status.join(" · "), active ? t.working : t.muted));
        if (open && task.detail) currentItems.push(note(task.detail, t.foreground));
        const stats = active ? task.liveStats : task.git?.stats;
        if (open && stats) currentItems.push(h_flex().pl(26).gap(8).text_size(11)
          .child(div().text_color(t.muted).child(stats.modified + " modified · " + stats.added + " added"))
          .child(div().text_color(t.ansi2).child("+" + stats.plus)).child(div().text_color(t.ansi1).child("−" + stats.minus)));
        const ops = open ? task.ops ?? [] : active ? (task.ops ?? []).slice(-3) : [];
        for (const op of ops) currentItems.push(note("· " + op.label, t.dim));
      }
    }

    // ---- Pending
    const pendingItems = [];
    for (const item of d?.pending ?? []) {
      const key = "p:" + item.id, open = this.open.has(key);
      pendingItems.push(row(key, [
        div().w(14).text_color(t.blocked).child("▪"),
        div().flex_1().min_w(0).truncate().text_size(12.5).child(item.title),
        div().text_size(10.5).text_color(t.dim).child(item.id),
      ], open));
      if (!open) continue;
      if (item.detail) pendingItems.push(note(item.detail, t.foreground));
      pendingItems.push(note("from " + (item.origin.name ?? item.origin.sessionId) + " · " + (item.isOpen ? "open" : age(d.now - item.createdAt)), t.dim));
      if (item.origin.cwd !== where.cwd) pendingItems.push(note(item.origin.cwd, t.dim));
      pendingItems.push(h_flex().pl(26).py(4).gap(6).flex_wrap()
        .when(Boolean(current && where.terminal), (e) => e.child(button("work-" + item.id, "Work on it here", (cx) =>
          this.board(["take", item.id, "--session", current.sessionId], cx, async (r) => {
            const task = /took \S+ as (T\d+)/.exec(r.stdout)?.[1];
            if (task) await hc(["send", "--if", "idle", where.terminal, "Work on task " + task + " of the board: " + item.title]);
          }))))
        .child(button("origin-" + item.id, "Open its session", () =>
          item.isOpen && item.terminal ? run("pane.focus", { terminal: item.terminal }) : this.resume({ id: item.origin.sessionId, name: item.origin.name }, item.origin.cwd)))
        .child(button("done-" + item.id, "Done", (cx) => this.board(["resolve", item.id, "--session", current?.sessionId ?? item.origin.sessionId], cx))));
    }
    if (!pendingItems.length) pendingItems.push(note("Nothing put off for later. Tell the agent to leave something for later.", t.dim));

    // ---- Sessions here
    const sessionItems = [];
    for (const s of d?.sessions ?? []) {
      const key = "s:" + s.id, open = this.open.has(key);
      const isSelf = s.id === current?.sessionId;
      const kind = isSelf ? "self" : s.running ? "open" : "closed";
      const state = isSelf ? "this session" : s.running ? "open" : "closed " + age(d.now - s.mtimeMs);
      sessionItems.push(h_flex().id(key).px(8).py(4).gap(8).items_start().rounded(7).cursor_pointer()
        .when(open, (e) => e.bg(t.selected)).hover((st) => st.bg(t.hover)).on_click((_e, cx) => this.toggle(key, cx))
        .child(div().w(14).pt(1).text_color(kind === "self" ? t.accent : kind === "open" ? t.done : t.dim).child(SESSION[kind]))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(12.5).font_medium().child(s.name))
          .child(div().text_size(10.5).text_color(t.dim).child((s.total ? s.done + "/" + s.total + " tasks · " : "") + state))));
      if (!open || isSelf) continue;
      const actions = h_flex().pl(26).py(4).gap(6).flex_wrap();
      if (s.running) {
        sessionItems.push(actions.when(Boolean(s.terminal), (e) => e.child(button("focus-" + s.id, "Go to it", () => run("pane.focus", { terminal: s.terminal })))));
      } else if (this.confirm === s.id) {
        sessionItems.push(actions
          .child(button("really-" + s.id, "Delete for good", (cx) => { this.confirm = null; this.board(["session-delete", s.id, "--cwd", where.cwd], cx); }, true))
          .child(button("keep-" + s.id, "Keep it", (cx) => { this.confirm = null; cx.notify(); })));
      } else {
        sessionItems.push(actions
          .child(button("resume-" + s.id, "Open in new tab", () => this.resume(s, where.cwd)))
          .child(button("delete-" + s.id, "Delete", (cx) => { this.confirm = s.id; cx.notify(); }, true)));
      }
    }
    if (!sessionItems.length) sessionItems.push(note("No sessions in this folder yet.", t.dim));

    const title = current ? (current.name || current.goal || "This session") + " · " + current.tasks.filter((x) => x.status === "done").length + "/" + current.tasks.length : "";
    return v_flex().id("tasks-root").size_full().min_h(0).gap(8).text_color(t.foreground).text_size(13)
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .when(Boolean(this.error), (e) => e.child(div().px(10).py(6).rounded(8).bg(t.background).border_1().border_color(t.blocked).text_size(11).text_color(t.blocked).child(this.error)))
      .child(box("current", "Current session", title, heights[0], currentItems))
      .child(box("pending", "Pending in " + (d?.scope?.name ?? "…"), "", heights[1], pendingItems))
      .child(box("sessions", "Sessions here", String(d?.sessions?.length ?? 0), heights[2], sessionItems));
  }
}
