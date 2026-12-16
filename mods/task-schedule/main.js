// Schedule task dialog: when a backlog task starts by itself, and with what. Opened with props
// { task } (as `board agents` gives it) from the task-detail dialog or from a card's clock on the anchor.
// It asks when ("09:00", or a date and time), how often, the agent and its model, and where the
// session runs: a worktree on a branch of its own (in a repo of the task's folder, asked only when
// the folder has several) or the task's folder as it is. The task's title and what was written about
// it are the prompt the agent gets. Save writes it with `board schedule`; herdr starts the task when
// its time comes (my-brand's lib/schedule.js). ↵ saves, Esc closes.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, theme, shared, exec, appHome, knownAgents, notify } from "herdr";

const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};
const BOARD = "D:/personal/agent-plugins/board/board.mjs";
const BOARD_SESSION = "herdr-scheduler";
const SCRIPT = () => `${appHome()}/scripts/create-task.mjs`;
const DEFAULT_AGENT = "claude";
// The agents new-menu lists per machine ("" = this computer), as the anchor shows them.
const KNOWN = "new-menu.agents";
// Claude Code's short names for its models; any other name is typed.
const CLAUDE_MODELS = ["fable", "opus", "sonnet", "haiku"];
const WHERES = [["worktree", "Worktree", "a branch of its own"], ["space", "Space", "the task's folder, no branch"]];

const norm = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const lines = (text) => String(text ?? "").split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

export default class TaskSchedule extends View {
  // The shared code (lib) comes with my-brand: a view made before it has loaded waits for it.
  init(_props, cx) {
    if (lib.rev) return this.setup(cx);
    this.waiting = true;
    cx.spawn(async (cx) => {
      while (!lib.rev) await cx.sleep(50);
      this.setup(cx);
      this.waiting = false;
      cx.notify();
    });
  }

  setup(cx) {
    const task = (props() ?? {}).task ?? {};
    const s = task.schedule ?? {};
    this.task = task;
    this.every = s.every ?? "";
    this.where = s.where ?? "worktree";
    this.when = s.at ? lib.schedule.fieldText(s.at) : "";
    this.model = s.model ?? "";
    this.repoPath = s.repo ?? null;
    this.repos = null; // null while read
    this.problem = "";
    this.whenInput = InputState.new({ placeholder: "09:00, or 2026-12-17 09:00" });
    this.whenInput.set_value(this.when);
    this.whenInput.on("change", (_e, cx) => { this.when = this.whenInput.value(); this.problem = ""; cx.notify(); });
    this.whenInput.on("submit", (_e, cx) => this.save(cx));
    this.modelInput = InputState.new({ placeholder: "The agent's own choice" });
    this.modelInput.set_value(this.model);
    this.modelInput.on("change", (_e, cx) => { this.model = this.modelInput.value(); cx.notify(); });
    this.modelInput.on("submit", (_e, cx) => this.save(cx));
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(50, () => this.whenInput.focus());
    this.agents = this.installed(shared(KNOWN)?.[""] ?? []);
    this.agentKey = s.agent ?? DEFAULT_AGENT;
    cx.spawn(async (cx) => {
      try {
        const list = this.installed(await knownAgents());
        if (list.length) { this.agents = list; cx.notify(); }
      } catch {}
    });
    if (task.cwd) cx.spawn(async (cx) => {
      let found = [];
      try {
        found = lines((await exec("node", [SCRIPT(), "--repos", "--folder", task.cwd], { timeout: 20000 })).stdout).find((e) => e.repos)?.repos ?? [];
      } catch {}
      this.repos = found;
      // A folder with no repository can only run the task where it is.
      if (!found.length && !this.task.schedule) this.where = "space";
      cx.notify();
    });
  }

  installed(list) {
    return (list ?? []).filter((a) => a.installed && a.agent);
  }

  agent() {
    return this.agents.find((a) => a.key === this.agentKey) ?? { key: this.agentKey, name: this.agentKey === DEFAULT_AGENT ? "Claude Code" : this.agentKey };
  }

  // The repo a worktree is made in: the one picked, else the folder's only one.
  repo() {
    const list = this.repos ?? [];
    return list.find((r) => norm(r.path) === norm(this.repoPath)) ?? (list.length === 1 ? list[0] : null);
  }

  close() {
    closeOverlay(props().overlay);
  }

  // One write to the board; a refusal becomes the dialog's problem line. `busy` (one ↵ reaches both
  // the dialog's key handler and the field's submit) lets the first report through alone.
  async board(op, cx) {
    let r;
    try {
      r = await exec("node", [BOARD, "ops", JSON.stringify([op]), "--session", BOARD_SESSION, "--cwd", this.task.cwd], { timeout: 20000 });
    } catch (error) {
      r = { code: 1, stderr: String(error) };
    }
    this.busy = false;
    if (r.code === 0) return r;
    this.problem = String(r.stderr || r.stdout || "board did not answer").replace(/^Nothing changed\.\s*/, "").trim();
    cx.notify();
    return null;
  }

  save(cx) {
    if (this.busy) return;
    const now = Date.now();
    const at = lib.schedule.parseWhen(this.when, now);
    const stop = (why) => { this.problem = why; cx.notify(); };
    if (at === null) return stop('Write a time like "09:00", or a date and time like "2026-12-17 09:00".');
    if (at <= now) return stop("That time has passed.");
    if (this.where === "worktree") {
      if (this.repos === null) return stop("Still reading the folder's repos.");
      if (!this.repos.length) return stop("This folder has no git repository: run the task in the space.");
      if (!this.repo()) return stop("Pick the repo its worktree is made in.");
    }
    const agent = this.agent();
    const op = {
      op: "schedule", id: this.task.id, at, every: this.every || "once", where: this.where,
      agent: agent.key, agentRun: agent.key === DEFAULT_AGENT ? null : agent.run ?? null,
      model: this.model.trim(), repo: this.where === "worktree" ? this.repo().path : "",
    };
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      if (!(await this.board(op, cx))) return;
      notify({ title: "Task scheduled", body: `#${this.task.id} ${this.task.title}\n${lib.schedule.label({ at, every: this.every }, Date.now())}`, level: "success", icon: "mods/workspace-chrome/clock.svg" });
      this.close();
    });
  }

  remove(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      if (await this.board({ op: "schedule", id: this.task.id, off: true }, cx)) this.close();
    });
  }

  key(e, cx) {
    if (e.key === "escape") this.close();
    else if (e.key === "enter") this.save(cx);
    else return;
    cx.stop_propagation();
  }

  // ---------- drawing ----------

  chip(t, id, on, label, action, extra = null) {
    return h_flex().id(id).h(28).px(10).gap(7).items_center().rounded(7).border(1).flex_none().text_size(12.5)
      .border_color(on ? t.accent : t.border).text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected))
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { action(); this.problem = ""; cx.notify(); })
      .when(Boolean(extra), (el) => el.child(extra))
      .child(label);
  }

  section(t, label, body) {
    return h_flex().gap(12).items_start()
      .child(div().w(62).flex_none().pt(6).text_size(11.5).text_color(t.dim).child(label))
      .child(v_flex().flex_1().min_w(0).gap(6).child(body));
  }

  field(t, state) {
    return Input.new(state).h(34).px(10).items_center().rounded(7).border(1).border_color(t.input).bg(t.background).text_size(13).text_color(t.foreground);
  }

  agentIcon(t, a) {
    if (!a.icon) return null;
    return a.tint ? svg(a.icon).size(14).flex_none().text_color(t.muted) : image(a.icon).size(14).flex_none();
  }

  render() {
    const t = theme();
    if (this.waiting) return div().w_full().h(120).bg(t.popover);
    const task = this.task;
    const now = Date.now();
    const at = lib.schedule.parseWhen(this.when, now);
    const reads = !this.when.trim() ? "The task's title and what was written about it are the agent's prompt."
      : at === null ? "Not a time yet."
      : at <= now ? "That time has passed."
      : `Starts ${lib.schedule.label({ at, every: this.every }, now)}${this.every ? ", then again each time" : ""}.`;
    const agent = this.agent();
    const several = this.where === "worktree" && (this.repos ?? []).length > 1;
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).gap(8).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((s) => s.opacity(0.88)).on_click((_e, cx) => action(cx)).child(text);
    return v_flex().id("task-schedule").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .w_full().p(20).gap(14).bg(t.popover).text_size(13).text_color(t.foreground)
      .child(h_flex().gap(8).items_center()
        .child(svg("mods/workspace-chrome/clock.svg").size(15).flex_none().text_color(t.working))
        .child(div().text_size(14).font_semibold().child("Schedule task"))
        .child(div().text_size(12).text_color(t.dim).child(`#${task.id}`))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_size(13.5).font_semibold().child(task.title ?? ""))
      .child(this.section(t, "When", v_flex().gap(6)
        .child(this.field(t, this.whenInput))
        .child(div().id("ts-reads").text_size(11.5).text_color(at !== null && at > now ? t.working : t.muted).child(reads))))
      .child(this.section(t, "Repeat", h_flex().gap(6).flex_wrap()
        .children(lib.schedule.EVERY.map(([key, name]) => this.chip(t, `ts-every-${key || "once"}`, this.every === key, name, () => { this.every = key; })))))
      .child(this.section(t, "Agent", h_flex().gap(6).flex_wrap()
        .children((this.agents.some((a) => a.key === agent.key) ? this.agents : [agent, ...this.agents])
          .map((a) => this.chip(t, `ts-agent-${a.key}`, a.key === agent.key, a.name, () => { this.agentKey = a.key; }, this.agentIcon(t, a))))))
      .child(this.section(t, "Model", v_flex().gap(6)
        .child(this.field(t, this.modelInput))
        .when(agent.key === DEFAULT_AGENT, (el) => el.child(h_flex().gap(6).flex_wrap()
          .children(CLAUDE_MODELS.map((m) => this.chip(t, `ts-model-${m}`, this.model.trim() === m, m, () => { this.model = m; this.modelInput.set_value(m); })))))))
      .child(this.section(t, "Runs in", v_flex().gap(6)
        .child(h_flex().gap(6).flex_wrap()
          .children(WHERES.map(([key, name, about]) => this.chip(t, `ts-where-${key}`, this.where === key, name, () => { this.where = key; },
            null).child(div().text_size(11.5).text_color(t.muted).child(`· ${about}`)))))
        .when(several, (el) => el.child(h_flex().gap(6).flex_wrap()
          .children(this.repos.map((r) => this.chip(t, `ts-repo-${r.name}`, norm(r.path) === norm(this.repo()?.path), r.name, () => { this.repoPath = r.path; })))))))
      .when(Boolean(this.problem), (el) => el.child(div().id("ts-problem").text_size(12).text_color(t.blocked).child(this.problem)))
      .child(h_flex().gap(8).pt(12).items_center().border_t(1).border_color(t.border)
        .when(Boolean(task.schedule), (el) => el.child(button("ts-remove", "Remove schedule", false, (cx) => this.remove(cx))))
        .child(div().flex_1())
        .child(button("ts-cancel", "Cancel", false, () => this.close()))
        .child(button("ts-save", this.busy ? "Saving…" : "Save", true, (cx) => this.save(cx))));
  }
}
