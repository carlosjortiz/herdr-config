// A task of the anchor's board, read in a dialog: its stage, id and title, its issue and pull request,
// why it is paused, what was written about it, where it came from, and a way to the agent working on
// it; a backlog task can start from here (the create-task dialog). Delete takes the task off the board for good, after asking once. Opened by space-anchor with props { task (as `board agents` gives it), agent: { name, terminal } | null }.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { props, closeOverlay, openOverlay, theme, run, home, exec, notify } from "herdr";

// The code several mods use lives in mods/my-brand/lib, which publishes it on this object: a mod can't
// import another mod's files. `rev` is set once it is there.
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

const BOARD = "D:/personal/agent-plugins/board/board.mjs";
const BOARD_SESSION = "herdr-task-detail";

// Each stage's title and the theme color of its icon, as the anchor draws them.
const STAGES = {
  backlog: ["Backlog", "muted"],
  todo: ["To do", "green"],
  progress: ["In progress", "working"],
  review: ["Review", "green"],
  done: ["Done", "done"],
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
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.asking = false; // Delete was pressed: the buttons ask whether to go on
    this.problem = "";
    if (!lib.rev) cx.spawn(async (cx) => {
      while (!lib.rev) await cx.sleep(50);
      cx.notify();
    });
  }

  remove(task, close, cx) {
    if (this.busy) return;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      let r;
      try {
        r = await exec("node", [BOARD, "delete", String(task.id), "--any", "--session", BOARD_SESSION], { timeout: 20000 });
      } catch (error) {
        r = { code: 1, stderr: String(error) };
      }
      this.busy = false;
      if (r.code === 0) {
        notify({ title: "Task deleted", body: `#${task.id} ${task.title}`, level: "success" });
        return close();
      }
      this.problem = String(r.stderr || r.stdout || "board did not answer").replace(/^Nothing changed\.\s*/, "").trim();
      cx.notify();
    });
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
    const lines = (task.detail ?? "").split(/\r?\n/);
    return v_flex().id("task-detail").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        if (!this.asking) return close();
        this.asking = false;
        this.problem = "";
        cx.notify();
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
        .when(Boolean(task.issue), (row) => row.child(link("td-issue", [lib.github.issueIcon(13)], `Issue #${task.issue.number}`, task.issue.url)))
        .when(Boolean(task.pr), (row) => row.child(link("td-pr", [lib.github.prIcon(pr, 13), lib.github.checksIcon(pr, 12)],
          `PR #${pr.number}`, pr.url, `${lib.github.prWords(pr)} · open in the browser`)))))
      .when(Boolean(task.pause), (el) => el.child(h_flex().px(10).py(7).gap(8).items_start().rounded(7).bg(t.working + "17")
        .text_size(12).text_color(t.working)
        .child(svg("mods/space-anchor/icons/pause.svg").size(12).flex_none().mt(2))
        .child(div().flex_1().min_w(0).child(`Paused · ${task.pause.reason}`))))
      // What was written about it, scrolling when long. Its lines keep their height (flex_none): a line of
      // several rows would shrink to fit instead, its text cut off and nothing left to scroll.
      .child(div().flex_1().min_h(0).relative().rounded(8).border(1).border_color(t.border).bg(t.background)
        .child(v_flex().id("td-detail").absolute().inset_0().p(12).gap(6).overflow_y_scroll().text_size(12.8)
          .children(task.detail
            ? lines.map((line) => div().flex_none().w_full().min_h(16).text_color(t.foreground).child(line))
            : [div().text_color(t.dim).child("Nothing written about this task.")]))
        .child(Scrollbar.vertical("td-detail").absolute().inset_0()))
      .child(v_flex().gap(5)
        .when(Boolean(task.from), (el) => el.child(fact("From", `${task.from.name ?? "a session"}${task.from.at ? ` · ${age(now - task.from.at)}` : ""}`)))
        .when(Boolean(task.from?.cwd), (el) => el.child(fact("Folder", shortFolder(task.from.cwd))))
        .when(Boolean(task.branch), (el) => el.child(fact("Branch", task.branch))))
      .when(this.asking, (el) => el.child(v_flex().gap(4).text_size(12)
        .child(div().text_color(t.blocked).child(`Delete #${task.id} for good? It can't be undone.`))
        .when(Boolean(task.issue), (e2) => e2.child(div().text_color(t.muted).child(`Issue #${task.issue.number} stays as it is on GitHub.`)))
        .when(Boolean(p.agent?.terminal), (e2) => e2.child(div().text_color(t.muted).child("The agent working on it goes on, with no task.")))
        .when(Boolean(this.problem), (e2) => e2.child(div().text_color(t.blocked).child(this.problem)))))
      .when(this.asking, (el) => el.child(h_flex().gap(8).justify_end()
        .child(button("td-keep", "Keep it", false, (_e, cx) => { this.asking = false; this.problem = ""; cx.notify(); }))
        .child(button("td-delete-now", this.busy ? "Deleting…" : "Delete", false, (_e, cx) => this.remove(task, close, cx)).border_color(t.blocked).text_color(t.blocked))))
      .when(!this.asking, (el) => el.child(h_flex().gap(8).items_center()
        .child(h_flex().id("td-delete").size(32).flex_none().items_center().justify_center().rounded(8).cursor_pointer()
          .hover((s) => s.bg(t.blocked + "22")).tooltip("Delete the task")
          .on_click((_e, cx) => { this.asking = true; cx.notify(); })
          .child(svg("mods/task-detail/trash.svg").size(14).text_color(t.blocked)))
        .child(div().flex_1())
        .when(Boolean(p.agent?.terminal), (el) => el.child(button("td-agent", `Go to ${p.agent.name ?? "the agent"}`, false, () => { close(); run("pane.focus", { terminal: p.agent.terminal }); })))
        .child(button("td-close", "Close", task.stage !== "backlog", close))
        .when(task.stage === "backlog", (el) => el.child(button("td-start", "Start with an agent", true, () => {
          close();
          openOverlay({ mod: "create-task", kind: "dialog", modal: true, width: 680, props: { task } });
        })))));
  }
}
