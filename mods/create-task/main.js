// New task dialog: { space } from a space's anchor, { global: true } from the global board.
// One field takes an issue number (12, #12) or a description of the work; Backlog keeps the task for
// later, To do starts it now. scripts/create-task.mjs does the work and appends one JSON line per step
// to a log this dialog reads, so it shows the step under way, then closes once the new session is up.
// Where the task goes: a space's own folder is fixed; a workspace root's anchor picks one of its
// spaces, and the global board picks the workspace first.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, theme, spaces, shared, exec, appHome, readTextFile, notify } from "herdr";

const SCRIPT = () => `${appHome()}/scripts/create-task.mjs`;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const POLL_MS = 150;

const norm = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const under = (p, root) => norm(p) === norm(root) || norm(p).startsWith(norm(root) + "/");
const workspaces = () => (Array.isArray(shared("workspaces")) ? shared("workspaces") : []).filter((w) => (w.roots ?? []).length);
const lines = (text) => String(text ?? "").split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
// An issue number, as typed: 12 or #12.
const issueIn = (text) => (/^#?\d+$/.test(text.trim()) ? Number(text.trim().replace("#", "")) : null);

// The spaces of a workspace a task can go to: on this computer, under its roots, not the root itself
// and not a worktree's (a task's worktree comes from its repo).
function spacesIn(ws) {
  const seen = new Set();
  return spaces()
    .filter((s) => !s.machine && s.folder && ws.roots.some((r) => under(s.folder, r) && norm(s.folder) !== norm(r)) && !norm(s.folder).includes("/.worktrees/"))
    .filter((s) => (seen.has(norm(s.folder)) ? false : seen.add(norm(s.folder))))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export default class CreateTask extends View {
  init(_props, cx) {
    this.cx = cx;
    this.phase = "form"; // form | running | ask | exists | error
    this.stage = "todo";
    this.text = "";
    this.repos = new Map(); // folder -> [{ name, path }] | null while reading
    this.input = InputState.new({ placeholder: "Issue number, or what the task is about" });
    this.input.on("change", (_e, cx) => { this.text = this.input.value(); this.problem = ""; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.start(cx));
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(50, () => this.input.focus());
    const p = props() ?? {};
    const own = spaces().find((s) => s.id === p.space);
    const root = own && workspaces().find((w) => w.roots.some((r) => norm(r) === norm(own.folder)));
    // fixed: the space's folder; workspace: pick a space of it; global: pick the workspace, then a space.
    this.mode = p.global ? "global" : own && !root ? "fixed" : "workspace";
    this.workspace = p.global ? workspaces().find((w) => own && w.roots.some((r) => under(own.folder, r))) ?? workspaces()[0] : root ?? null;
    this.space = this.mode === "fixed" ? own : null;
    if (this.space) this.loadRepos(this.space.folder, cx);
  }

  close() {
    closeOverlay(props().overlay);
  }

  loadRepos(folder, cx) {
    if (this.repos.has(norm(folder))) return;
    this.repos.set(norm(folder), null);
    cx.spawn(async (cx) => {
      const r = await exec("node", [SCRIPT(), "--repos", "--folder", folder], { timeout: 20000 });
      const found = lines(r.stdout).find((e) => e.repos)?.repos ?? [];
      this.repos.set(norm(folder), found);
      if (this.space && norm(this.space.folder) === norm(folder)) this.repo = found[0] ?? null;
      cx.notify();
    });
  }

  pickWorkspace(w, cx) {
    this.workspace = w;
    this.space = null;
    this.repo = null;
    cx.notify();
  }

  pickSpace(s, cx) {
    this.space = s;
    this.repo = this.repos.get(norm(s.folder))?.[0] ?? null;
    this.loadRepos(s.folder, cx);
    cx.notify();
  }

  start(cx, existing = false) {
    if (this.phase === "running") return;
    const text = this.text.trim();
    if (!text) return void (this.problem = "Type an issue number or describe the task.", cx.notify());
    if (!this.space) return void (this.problem = "Pick a space.", cx.notify());
    if (!this.repo) return void (this.problem = "This space has no git repository.", cx.notify());
    const issue = issueIn(text);
    const log = `${appHome()}/data/create-task/run-${Date.now()}.jsonl`;
    const repoSpace = spaces().find((s) => !s.machine && norm(s.folder) === norm(this.repo.path));
    const args = [SCRIPT(), "--repo", this.repo.path, "--folder", this.space.folder, "--stage", this.stage, "--log", log,
      ...(issue ? ["--issue", String(issue)] : ["--text", text]),
      ...(repoSpace ? ["--space", repoSpace.id] : []),
      ...(existing ? ["--existing"] : [])];
    this.phase = "running";
    this.label = "Starting…";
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
    // Enter creates from anywhere in the form, not only from the field (a chip click takes its focus).
    if (e.key === "enter" && this.phase === "form") this.start(cx);
    else if (e.key === "enter" && this.phase === "ask") this.start(cx, true);
    else if (e.key === "enter" && this.phase === "error") { this.phase = "form"; cx.notify(); cx.timer.after(50, () => this.input.focus()); }
    else return;
    cx.stop_propagation();
  }

  chip(t, id, label, on, pick) {
    return h_flex().id(id).h(24).px(10).items_center().rounded(5).border(1).flex_none()
      .border_color(on ? t.accent : t.border).text_color(on ? t.foreground : t.muted)
      .when(on, (el) => el.bg(t.selected))
      .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { pick(cx); this.input.focus(); })
      .child(label);
  }

  row(t, label, body) {
    return h_flex().gap(8).items_start().text_size(12)
      .child(div().w(70).flex_none().pt(4).text_color(t.dim).child(label))
      .child(h_flex().flex_1().min_w(0).flex_wrap().gap(6).child(body));
  }

  where(t) {
    const rows = [];
    if (this.mode === "global")
      rows.push(this.row(t, "Workspace", h_flex().flex_wrap().gap(6).children(workspaces().map((w) =>
        this.chip(t, `ws-${w.id}`, w.name, this.workspace?.id === w.id, (cx) => this.pickWorkspace(w, cx))))));
    if (this.mode === "fixed") rows.push(this.row(t, "Space", div().pt(4).text_color(t.foreground).child(this.space.name)));
    else {
      const list = this.workspace ? spacesIn(this.workspace) : [];
      rows.push(this.row(t, "Space", list.length
        ? h_flex().flex_wrap().gap(6).children(list.map((s) => this.chip(t, `sp-${s.id}`, s.name, this.space?.id === s.id, (cx) => this.pickSpace(s, cx))))
        : div().pt(4).text_color(t.dim).child("No spaces open in this workspace.")));
    }
    if (this.space) {
      const found = this.repos.get(norm(this.space.folder));
      rows.push(this.row(t, "Repo", found === null || found === undefined ? div().pt(4).text_color(t.dim).child("…")
        : !found.length ? div().pt(4).text_color(t.blocked).child("No git repository here.")
        : found.length === 1 ? div().pt(4).text_color(t.foreground).child(found[0].name)
        : h_flex().flex_wrap().gap(6).children(found.map((r) => this.chip(t, `repo-${r.name}`, r.name, this.repo?.path === r.path, (cx) => { this.repo = r; cx.notify(); })))));
    }
    return v_flex().gap(8).children(rows);
  }

  form(t) {
    const issue = issueIn(this.text);
    const what = !this.text.trim() ? "" : issue ? `Issue #${issue}` : "A new task from this description: Claude names it, and its session starts with it.";
    return v_flex().gap(12)
      .child(this.where(t))
      .child(Input.new(this.input).h(32).px(10).items_center().rounded(6).border(1).border_color(t.input).bg(t.background).text_color(t.foreground))
      .when(Boolean(what), (el) => el.child(div().text_size(11.5).text_color(t.muted).child(what)))
      .child(this.row(t, "Stage", h_flex().gap(6)
        .child(this.chip(t, "stage-todo", "To do · start now", this.stage === "todo", (cx) => { this.stage = "todo"; cx.notify(); }))
        .child(this.chip(t, "stage-backlog", "Backlog · later", this.stage === "backlog", (cx) => { this.stage = "backlog"; cx.notify(); }))))
      .when(Boolean(this.problem), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.problem)));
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
    const footer = { form: "↵ create · esc cancel", running: "", ask: "↵ open the worktree · esc cancel", exists: "esc close", error: "↵ back · esc close" }[this.phase];
    return v_flex().id("create-task").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .w_full().p(16).gap(12).bg(t.popover).text_size(13)
      .child(div().font_semibold().text_color(t.foreground).child("New task"))
      .when(this.phase === "form", (el) => el.child(this.form(t)))
      .when(this.phase === "running", (el) => el.child(h_flex().gap(10).items_center().py(6)
        .child(div().text_color(t.accent).child(div().frames(SPINNER, 90)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(this.label))))
      .when(["ask", "exists", "error"].includes(this.phase), (el) => el.child(this.outcome(t)))
      .when(Boolean(footer), (el) => el.child(h_flex().justify_end().text_size(11).text_color(t.dim).child(footer)));
  }
}
