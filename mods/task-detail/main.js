// A task of the anchor's board, read in a dialog: its stage, id and title, its issue and pull request,
// why it is paused, what was written about it, where it came from, and a way to the agent working on
// it; a backlog task can start from here (the create-task dialog). Discard ends a task that
// won't be done, with a reason, and a discarded one can be restored; Delete takes it off the board for good.
// Both ask once. Discard offers the usual reasons and the last comment of its pull request or issue, which
// often says why it was closed. Opened by space-anchor with props { task (as `board agents` gives it), agent: { name,
// terminal } | null, discard: true to open asking why it is discarded }.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { props, closeOverlay, openOverlay, theme, run, home, notify } from "herdr";

// The code several mods use lives in mods/my-brand/lib, which publishes it on this object: a mod can't
// import another mod's files. `rev` is set once it is there.
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

// Why a task is usually discarded; any other reason is typed.
const REASONS = ["No longer needed", "Done another way", "Decided not to merge"];
// A comment as a reason: on one line, cut where a card would no longer show it.
const REASON_MAX = 200;
const asReason = (text) => {
  const line = text.replace(/\s+/g, " ");
  return line.length > REASON_MAX ? `${line.slice(0, REASON_MAX - 1).trimEnd()}…` : line;
};

// Each stage's title and the theme color of its icon, as the anchor draws them.
const STAGES = {
  backlog: ["Backlog", "muted"],
  todo: ["To do", "green"],
  progress: ["In progress", "working"],
  review: ["Review", "green"],
  done: ["Done", "done"],
  discarded: ["Discarded", "muted"],
};

function age(ms) {
  if (ms < 3600000) return Math.max(1, Math.floor(ms / 60000)) + "m ago";
  if (ms < 86400000) return Math.floor(ms / 3600000) + "h ago";
  return Math.floor(ms / 86400000) + "d ago";
}

function shortFolder(path) {
  const h = home();
  return path && h && path.startsWith(h) ? "~" + path.slice(h.length) : path;
}

export default class TaskDetail extends View {
  init(given, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.asking = null; // "delete" or "discard" was pressed: the buttons ask whether to go on
    this.problem = "";
    this.comment = undefined; // what lib.remote.lastComment gave: undefined until asked, null for none
    this.reason = InputState.new({ placeholder: "Why? (optional)" });
    this.reason.on("change", (_e, cx) => cx.notify());
    this.reason.on("submit", (_e, cx) => this.discard(cx));
    if ((given ?? props())?.discard) this.ask("discard", cx);
    if (!lib.rev) cx.spawn(async (cx) => {
      while (!lib.rev) await cx.sleep(50);
      cx.notify();
    });
  }

  ask(what, cx) {
    this.asking = what;
    this.problem = "";
    if (what === "discard") {
      this.reason.focus();
      this.readComment(cx);
    } else this.handle.focus();
    cx.notify();
  }

  // Once per dialog: where there is a pull request or an issue to read.
  readComment(cx) {
    const task = props()?.task;
    if (this.comment !== undefined || !(task?.pr || task?.issue)) return;
    this.comment = { reading: true };
    cx.spawn(async (cx) => {
      while (!lib.rev) await cx.sleep(50);
      this.comment = await lib.remote.lastComment(task).catch(() => ({ failed: true }));
      cx.notify();
    });
  }

  // The last comment, as one more reason to pick: who wrote it, where and when, and its text, scrolling when long.
  commentReason(t, now) {
    const c = this.comment;
    if (c === undefined) return null;
    if (!c?.text) return div().text_color(t.dim).child(c === null ? "Nobody commented on it." : c.failed ? "GitHub did not give its last comment." : "Reading its last comment…");
    const reason = asReason(c.text), on = this.reason.value() === reason;
    return v_flex().id("td-comment").px(10).py(8).gap(5).rounded(8).border(1).cursor_pointer()
      .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.background).hover((s) => s.border_color(t.accent))
      .tooltip("Use it as the reason")
      .on_click((_e, cx) => { this.reason.set_value(on ? "" : reason); cx.notify(); })
      .child(h_flex().gap(6).text_size(11).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(`Last comment on ${c.from} · @${c.who} · ${age(now - c.at)}`))
        .child(div().flex_none().text_color(on ? t.accent : t.muted).child(on ? "Used" : "Use")))
      .child(v_flex().id("td-comment-text").max_h(72).overflow_y_scroll().children(
        c.text.split(/\r?\n/).filter((line) => line.trim()).map((line) => div().flex_none().w_full().text_color(t.foreground).child(line))));
  }

  // Changes the task on the board, says so and closes; a refusal stays in the dialog.
  change(action, title, cx) {
    if (this.busy) return;
    const { task, overlay } = props();
    this.busy = true;
    this.problem = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await action(task);
        notify({ title, body: `#${task.id} ${task.title}`, level: "success" });
        closeOverlay(overlay);
      } catch (error) {
        this.problem = error.message;
      }
      this.busy = false;
      cx.notify();
    });
  }

  discard(cx) {
    const reason = this.reason.value().trim();
    this.change((task) => lib.board.discardTask(task, reason), "Task discarded", cx);
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const task = p.task;
    if (!task || !lib.rev) return div().size_full().bg(t.popover);
    const close = () => closeOverlay(p.overlay);
    const [stage, color] = STAGES[task.stage] ?? STAGES.backlog;
    const tint = color === "green" ? t.ansi10 || t.ansi2 : t[color];
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);
    const link = (id, [icon, after], label, url, tip = url) => h_flex().id(id).flex_none().h(22).px(8).gap(5).items_center().rounded(11).bg(t.hover)
      .text_size(11.5).text_color(t.muted)
      .when(Boolean(url), (el) => el.cursor_pointer().hover((s) => s.bg(t.border).text_color(t.foreground)).tooltip(tip)
        .on_click((_e, cx) => cx.open_url(url)))
      .child(icon)
      .child(label)
      .when(Boolean(after), (el) => el.child(after));
    // Its icon says its state, and another checks that failed or still run.
    const pr = task.pr ? lib.remote.taskPr(task.pr) : null;
    const fact = (label, value) => h_flex().gap(10).items_start().text_size(12)
      .child(div().w(64).flex_none().text_color(t.dim).child(label))
      .child(div().flex_1().min_w(0).text_color(t.muted).child(value));
    const now = Date.now();
    const ended = task.stage === "done" || task.stage === "discarded";
    const comment = this.asking === "discard" ? this.commentReason(t, now) : null;
    const lines = (task.detail ?? "").split(/\r?\n/);
    return v_flex().id("task-detail").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        if (!this.asking) return close();
        this.ask(null, cx);
      })
      .size_full().p(18).gap(12).bg(t.popover).text_color(t.foreground)
      .child(h_flex().gap(8).items_center().text_size(12)
        .child(svg(`mods/space-anchor/icons/stage-${task.stage}.svg`).size(14).flex_none().text_color(tint))
        .child(div().font_semibold().text_color(tint).child(stage))
        .child(div().text_color(t.dim).child(`· #${task.id}`))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_size(16).font_semibold().child(task.title))
      .when(Boolean(task.issue) || Boolean(task.pr), (el) => el.child(h_flex().gap(6).flex_wrap()
        .when(Boolean(task.issue), (row) => row.child(link("td-issue", [lib.github.issueIcon(task.issue, 13)], `Issue #${task.issue.number}`, task.issue.url, `${lib.github.issueWords(task.issue)} · open in the browser`)))
        .when(Boolean(task.pr), (row) => row.child(link("td-pr", [lib.github.prIcon(pr, 13), lib.github.checksIcon(pr, 12)],
          `PR #${pr.number}`, pr.url, `${lib.github.prWords(pr)} · open in the browser`)))))
      .when(Boolean(task.pause), (el) => el.child(h_flex().px(10).py(7).gap(8).items_start().rounded(7).bg(t.working + "17")
        .text_size(12).text_color(t.working)
        .child(svg("mods/space-anchor/icons/pause.svg").size(12).flex_none().mt(2))
        .child(div().flex_1().min_w(0).child(`Paused · ${task.pause.reason}`))))
      .when(task.stage === "discarded", (el) => el.child(h_flex().px(10).py(7).gap(8).items_start().rounded(7).bg(t.hover)
        .text_size(12).text_color(t.muted)
        .child(svg("mods/space-anchor/icons/stage-discarded.svg").size(12).flex_none().mt(2))
        .child(div().flex_1().min_w(0).child(`Discarded ${age(now - (task.doneAt ?? now))}${task.discard ? ` · ${task.discard.reason}` : ""}`))))
      // What was written about it, scrolling when long. Its lines keep their height (flex_none): a line of
      // several rows would shrink to fit instead, its text cut off and nothing left to scroll. While it asks
      // about discarding, the reasons take its room and the facts'.
      .when(this.asking !== "discard", (el) => el.child(div().flex_1().min_h(0).relative().rounded(8).border(1).border_color(t.border).bg(t.background)
        .child(v_flex().id("td-detail").absolute().inset_0().p(12).gap(6).overflow_y_scroll().text_size(12.8)
          .children(task.detail
            ? lines.map((line) => div().flex_none().w_full().min_h(16).text_color(t.foreground).child(line))
            : [div().text_color(t.dim).child("Nothing written about this task.")]))
        .child(Scrollbar.vertical("td-detail").absolute().inset_0())))
      .when(!this.asking, (el) => el.child(v_flex().gap(5)
        .when(Boolean(task.from), (el) => el.child(fact("From", `${task.from.name ?? "a session"}${task.from.at ? ` · ${age(now - task.from.at)}` : ""}`)))
        .when(Boolean(task.from?.cwd), (el) => el.child(fact("Folder", shortFolder(task.from.cwd))))
        .when(Boolean(task.branch), (el) => el.child(fact("Branch", task.branch)))))
      .when(this.asking === "discard", (el) => el.child(v_flex().gap(8).text_size(12)
        .child(div().text_color(t.foreground).child(`Discard #${task.id}? It leaves the board, and you can restore it.`))
        .child(div().text_color(t.muted).child("Its issue, pull request and worktree stay as they are."))
        .when(Boolean(comment), (e2) => e2.child(comment))
        .child(h_flex().gap(6).flex_wrap().children(REASONS.map((text, i) => {
          const on = this.reason.value() === text;
          return h_flex().id(`td-reason-${i}`).h(26).px(10).items_center().rounded(13).border(1).cursor_pointer()
            .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted)
            .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { this.reason.set_value(on ? "" : text); cx.notify(); }).child(text);
        })))
        .child(Input.new(this.reason).h(32).px(10).items_center().rounded(8).border(1).border_color(t.input).bg(t.background).text_color(t.foreground))
        .when(Boolean(this.problem), (e2) => e2.child(div().text_color(t.blocked).child(this.problem)))))
      .when(this.asking === "discard", (el) => el.child(div().flex_1()).child(h_flex().flex_none().gap(8).justify_end()
        .child(button("td-keep", "Keep it", false, (_e, cx) => this.ask(null, cx)))
        .child(button("td-discard-now", this.busy ? "Discarding…" : "Discard", true, (_e, cx) => this.discard(cx)))))
      .when(this.asking === "delete", (el) => el.child(v_flex().gap(4).text_size(12)
        .child(div().text_color(t.blocked).child(`Delete #${task.id} for good? It can't be undone.`))
        .when(Boolean(task.issue), (e2) => e2.child(div().text_color(t.muted).child(`Issue #${task.issue.number} stays as it is on GitHub.`)))
        .when(Boolean(p.agent?.terminal), (e2) => e2.child(div().text_color(t.muted).child("The agent working on it goes on, with no task.")))
        .when(Boolean(this.problem), (e2) => e2.child(div().text_color(t.blocked).child(this.problem)))))
      .when(this.asking === "delete", (el) => el.child(h_flex().gap(8).justify_end()
        .child(button("td-keep", "Keep it", false, (_e, cx) => this.ask(null, cx)))
        .child(button("td-delete-now", this.busy ? "Deleting…" : "Delete", false, (_e, cx) => this.change(lib.board.deleteTask, "Task deleted", cx)).border_color(t.blocked).text_color(t.blocked))))
      .when(!this.asking && Boolean(this.problem), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.problem)))
      .when(!this.asking, (el) => el.child(h_flex().gap(8).items_center()
        .child(h_flex().id("td-delete").size(32).flex_none().items_center().justify_center().rounded(8).cursor_pointer()
          .hover((s) => s.bg(t.blocked + "22")).tooltip("Delete the task")
          .on_click((_e, cx) => this.ask("delete", cx))
          .child(svg("mods/task-detail/trash.svg").size(14).text_color(t.blocked)))
        .when(!ended, (el) => el.child(h_flex().id("td-discard").h(32).px(10).gap(6).flex_none().items_center().rounded(8).cursor_pointer()
          .text_size(12.5).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("It won't be done: take it off the board")
          .on_click((_e, cx) => this.ask("discard", cx))
          .child(svg("mods/space-anchor/icons/stage-discarded.svg").size(13).text_color(t.muted)).child("Discard")))
        .child(div().flex_1())
        .when(Boolean(p.agent?.terminal), (el) => el.child(button("td-agent", `Go to ${p.agent.name ?? "the agent"}`, false, () => { close(); run("pane.focus", { terminal: p.agent.terminal }); })))
        .child(button("td-close", "Close", !["backlog", "discarded"].includes(task.stage), close))
        .when(task.stage === "discarded", (el) => el.child(button("td-restore", this.busy ? "Restoring…" : "Restore", true, (_e, cx) => this.change(lib.board.restoreTask, "Task restored", cx))))
        .when(task.stage === "backlog", (el) => el.child(button("td-start", "Start with an agent", true, () => {
          close();
          openOverlay({ mod: "create-task", kind: "dialog", modal: true, width: 680, props: { task } });
        })))));
  }
}
