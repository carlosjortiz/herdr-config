// The GitHub inbox: the person's unread notifications, shown by the layout's work-stack in place of the
// work area (my-brand's bell), as the global task board is. Saved filters on the left can hide as well as
// keep, which GitHub's own can't; the list groups by day. my-brand's poller (poll.js) fills shared
// "inbox.state"; this view owns the filters, the active one (All each time it opens; the bell's badge
// and the alerts count everything, whatever the views hide), and what was read here ("inbox.read").
// A click on a row shows its details ("inbox.details", also the poller's) with Open in browser.
// Esc, or focusing any pane, brings the work area back.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Popover } from "gpui-base";
import { theme, run, shared, setShared, layout, focused, exec, notify, openOverlay, nextCommand, checking } from "herdr";

// The code several mods use lives in mods/my-brand/lib, which publishes it on this object: a mod can't
// import another mod's files. `rev` is set once it is there.
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

const WORK_STACK = "work-stack";
// my-menu's sizes, for the popup's height: its padding and border, a row, a line between groups.
const MENU_PAD = 12, MENU_ROW = 31, MENU_LINE = 9;
// The fields a chip or the Filter picker works on, by name.
const FIELD_NAME = { org: "Organization", repo: "Repo", reason: "Reason", type: "Type" };
// Marking many read runs this many gh calls at a time.
const WAVE = 6;
// What a row's icon says: its state, in the color of what that means (TONE and STATE_ICON), when it has
// one; else its type, one color per type, fixed and saturated like the graph's lanes (the theme's
// terminal colors are too pale to tell eight apart). Why it came is an icon and words with no box.
const TYPE_ICON = {
  PullRequest: ["pr", "#4cc38a"], Issue: ["issue", "#22b8d8"], CheckSuite: ["workflow", "#f2bf3b"], WorkflowRun: ["workflow", "#f2bf3b"],
  Commit: ["commit", "#9789f7"], Release: ["tag", "#c3e04b"], Discussion: ["discussion", "#e571ab"],
  RepositoryVulnerabilityAlert: ["shield", "#eb7478"], RepositoryDependabotAlertsThread: ["shield", "#eb7478"], RepositoryAdvisory: ["shield", "#eb7478"],
  RepositoryInvitation: ["mail", "#b57ef3"],
};
// A chip's [text, fill, border] by what it means (lib.inbox.stateTone): purple for what was resolved,
// red only for what failed; closed without merging is neither, so it stays gray.
const TONE = {
  done: ["#c6abff", "#2a2142", "#51407c"], open: ["#8ab8f5", "#182a40", "#34527b"], bad: ["#f18d90", "#3a1c1f", "#6f3437"],
  warn: ["#e9bf60", "#33290f", "#5f4e1f"], good: ["#72d49c", "#15301f", "#2e5c40"], quiet: ["#aab0b9", "#2a2d33", "#4a4f58"],
};
// A state's icon by type; a state with none here keeps its type's.
const STATE_ICON = {
  PullRequest: { merged: "merge", draft: "draft", closed: "pr-closed" },
  Issue: { closed: "circle-check", "not planned": "circle-slash" },
  CheckSuite: { failed: "circle-x", "timed out": "circle-x", cancelled: "circle-slash", succeeded: "circle-check" },
};
// What a row is, in words under its title.
const KIND = { PullRequest: "Pull request", Issue: "Issue", CheckSuite: "Workflow", WorkflowRun: "Workflow", Commit: "Commit", Release: "Release", Discussion: "Discussion" };
// A row's sizes, which the moving summary is placed by: the row's height, its icon's left edge, where
// the summary starts, its height and the most it is wide, the details' height, and the reason's width.
// The buttons of the details start where the reason does and end where the row's last slot does.
const ROW_H = 58, ICON_X = 44, SUMMARY_X = 72, SUMMARY_H = 38, SUMMARY_MAX = 760, DETAILS_H = 84, REASON_W = 142;
const SIDE_W = REASON_W + 12 + 28;
// How long the icon takes to come down, the summary to open out, and the two buttons to part.
const MOVE = 240, GROW = 300, SPLIT = 200;
// A details button's height and the gap between the two.
const BUTTON_H = 28, BUTTON_GAP = 6;
// A pull request's checks and review as its detail says them: [words, tone, icon].
const CHECKS = { success: ["passing", "good"], failure: ["failing", "bad"], error: ["failing", "bad"], pending: ["running", "warn"], expected: ["running", "warn"] };
const CHECKS_ICON = { good: "circle-check", bad: "circle-x", warn: "clock" };
const REVIEW = { approved: ["approved", "good", "circle-check"], "changes requested": ["changes requested", "bad", "circle-x"], "review required": ["review required", "quiet", "eye"] };
// Why it came, as an icon.
const REASON_ICON = {
  comment: "message", mention: "at", team_mention: "users", review_requested: "eye", assign: "user-check", author: "user",
  state_change: "check", subscribed: "bell", manual: "bookmark", ci_activity: "workflow", security_alert: "shield", invitation: "mail",
  approval_requested: "check",
};
// The row menu's filter items, by group: [command, field, op, label].
const ROW_RULES = [
  [["only-org", "org", "only", (it) => `Only ${it.org}`], ["hide-org", "org", "not", (it) => `Hide ${it.org}`], ["hide-repo", "repo", "not", (it) => `Hide ${it.repo}`]],
  [["only-reason", "reason", "only", (it) => `Only reason ${lib.inbox.reasonLabel(it.reason)}`], ["hide-reason", "reason", "not", (it) => `Hide reason ${lib.inbox.reasonLabel(it.reason)}`]],
];

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}
const inboxShown = () => findNode(layout(), WORK_STACK)?.active === "inbox";
const backToWork = () => run("layout.select", { stack: WORK_STACK, child: "work" });
const saved = () => lib.inbox.parseFilters(shared("inbox.filters")).slice(1);
const saveFilters = (list) => setShared("inbox.filters", list);
const short = (text) => String(text ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 140) ?? "";

// Groups of my-menu items; the first item of each group after the first draws a line above it. Its
// inbox.* items come back through nextCommand, without the row or filter: the copy remembers that.
function menu(list, width) {
  const shown = list.filter((g) => g.length);
  const items = shown.flatMap((g, at) => g.map((it, i) => (at && !i ? [...it, true] : it)));
  openOverlay({ mod: "my-menu", kind: "popup", width, height: MENU_PAD + items.length * MENU_ROW + (shown.length - 1) * MENU_LINE, props: { tab: "list", items, closed: "inbox.focus" } });
}

function kbd(t, label) {
  return h_flex().flex_none().h(18).min_w(18).px(5).items_center().justify_center().rounded(4).border(1)
    .border_color(t.border).bg(t.background).text_size(10.5).font_medium().text_color(t.muted).child(label);
}

export default class Inbox extends View {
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
    this.handle = cx.focus_handle();
    this.query = "";
    this.typing = false;
    this.hovered = null;
    this.busy = new Set();
    this.bulk = false;
    // Rows picked to mark read together (view-local); `anchor` is the last row clicked, where a
    // Shift-click's range starts, and `order` the shown rows' ids top to bottom. Selecting lasts while
    // a row is picked: with none left, the view is back to normal.
    this.selected = new Set();
    this.anchor = null;
    this.order = [];
    // The rows showing their details, opening or closing ({ id: { at, filled, opening } }, see toggle), the last
    // pressed row's width, and the workflow run found for a check suite's row ({ id: { url } }).
    this.motions = {};
    this.rowW = 0;
    this.runs = {};
    // A filter's name being typed in place: { input, id } renames that filter, { input, rule? } makes one.
    this.naming = null;
    // What the last right-click was on.
    this.target = null;
    this.filterId = null;
    // Quick filters: rules narrowing the active view for now, not saved; they go when the view changes.
    // A view's own rules are fixed: shown, never edited here.
    this.quick = { rules: [] };
    this.quickView = null;
    // A view's rules being edited ({ id, name, rules }), saved only with Save rules: while it is there the
    // chips, the picker and the list work on it instead of the quick filters.
    this.draft = null;
    // The open value picker: { id: "add" or a chip's, field }, and the text that narrows its values.
    this.picking = null;
    this.pickQuery = "";
    this.pickInput = InputState.new({ placeholder: "Find a value…" });
    this.pickInput.on("change", (_e, cx) => { this.pickQuery = this.pickInput.value(); cx.notify(); });
    this.shownAt = null;
    this.input = InputState.new({ placeholder: "Title or repo" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); cx.notify(); });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    if (checking()) return;
    // Shown: take the keyboard (Esc goes back) and note where the focus is; going to another space,
    // tab or pane while it shows brings the work area back (as space-anchor's global board does).
    const focusAt = () => { const f = focused(); return `${f?.space ?? ""}|${f?.tab ?? ""}|${f?.pane ?? ""}`; };
    cx.timer.every(300, () => {
      this.pruneRead();
      const shown = inboxShown();
      if (shown && this.shownAt === null) {
        this.shownAt = focusAt();
        // It opens on All, what the bell counts.
        if (shared("inbox.active") !== lib.inbox.ALL.id) setShared("inbox.active", lib.inbox.ALL.id);
        cx.timer.after(0, () => this.handle.focus());
      } else if (!shown) this.shownAt = null;
      else if (focusAt() !== this.shownAt) backToWork();
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        this.command(c, cx);
        cx.notify();
      }
    });
  }

  data() {
    const state = shared("inbox.state");
    const filters = lib.inbox.parseFilters(shared("inbox.filters"));
    const active = filters.find((f) => f.id === shared("inbox.active")) ?? lib.inbox.ALL;
    const items = lib.inbox.visible(state?.items ?? [], shared("inbox.read"));
    return { state, filters, active, items, base: items.filter((it) => lib.inbox.matches(active, it)), details: shared("inbox.details") };
  }

  // A click on a row shows its details under it, or hides them. The row's icon goes down to where the
  // summary starts and opens there, left to right, into the summary; hiding them, the summary closes
  // right to left and the icon goes back. The row's Mark as read check does the same on the right: it
  // comes down, opens right to left into the button, and that button then moves down from over Open in
  // browser, which shows where it was. One row is open at a time: opening another closes the one
  // before, both moving at once. `motions[id].at` is where a row's summary is: "row" (the icon in its
  // place, the details shut), "down" (the icon under the row), "open" (the summary at its width),
  // "split" (the buttons parted) and "rest" (the details as they stay); a row with none is shut. A check suite's row also looks for its
  // workflow run among the branch's, which GitHub's notification doesn't name.
  toggle(it, cx) {
    const m = this.motions[it.id];
    if (m && m.at !== "rest") return;
    if (m) return this.move(it.id, false, cx);
    for (const [id, other] of Object.entries(this.motions)) if (other.opening) this.move(id, false, cx);
    this.move(it.id, true, cx);
    const ci = it.type === "CheckSuite" && lib.inbox.ciRun(it.title);
    if (!ci || this.runs[it.id]) return;
    this.runs[it.id] = {};
    cx.spawn(async (cx) => {
      try {
        const r = await exec("gh", ["api", `repos/${it.repo}/actions/runs?branch=${encodeURIComponent(ci.branch)}&per_page=50`], { timeout: 30000 });
        const run = lib.inbox.pickRun(JSON.parse(r.stdout).workflow_runs, ci, it.updatedAt);
        if (run?.html_url) this.runs[it.id] = { url: run.html_url };
      } catch {}
      cx.notify();
    });
  }

  // Opens a row's details, or shuts them, step by step; a later move of the same row takes over.
  move(id, opening, cx) {
    const run = {};
    const step = async (cx, at, filled, ms) => {
      if (this.motions[id]?.run !== run) return false;
      this.motions[id] = { at, filled, run, opening };
      cx.notify();
      await cx.sleep(ms);
      return this.motions[id]?.run === run;
    };
    this.motions[id] = { at: "row", filled: false, ...this.motions[id], run, opening };
    cx.spawn(async (cx) => {
      // The first step lasts a frame, so the move after it has somewhere to start from.
      if (opening) {
        if (await step(cx, "row", false, 30) && await step(cx, "down", false, MOVE) && await step(cx, "open", true, GROW) && await step(cx, "split", true, SPLIT)) await step(cx, "rest", true, 0);
      } else if (await step(cx, "split", true, 30) && await step(cx, "open", true, SPLIT) && await step(cx, "down", true, GROW) && await step(cx, "row", false, MOVE)) {
        delete this.motions[id];
        cx.notify();
      }
    });
  }

  // Open in browser: at the comment or the workflow run the notification is about when known, and read.
  openItem(it, detail, cx) {
    cx.open_url(this.runs[it.id]?.url ?? lib.inbox.target(it, detail));
    this.markRead([it], cx);
  }

  // A tag: an icon and a word in a tone's colors; with `url` a click opens it in the browser (the
  // notification stays unread).
  tag(t, id, icon, text, tone, url, tip) {
    const [ink, fill, edge] = TONE[tone];
    return h_flex().id(id).flex_none().h(22).px(8).gap(5).items_center().rounded(11).bg(fill).border(1).border_color(edge)
      .text_size(11.5).font_medium().text_color(ink)
      .when(Boolean(url), (el) => el.cursor_pointer().hover((s) => s.border_color(ink)).tooltip(tip)
        .on_click((_e, cx) => { cx.stop_propagation(); cx.open_url(url); }))
      .child(svg(`mods/inbox/${icon}.svg`).size(12).flex_none().text_color(ink))
      .child(text);
  }

  // A row's icon and its color: its state's when it has one (a pull request merged, a run that failed),
  // else its type's.
  icon(t, it, state) {
    const [type, color] = TYPE_ICON[it.type] ?? ["bell", null];
    if (!state) return [type, color ?? t.muted, "quiet"];
    const tone = lib.inbox.stateTone(it, state);
    return [STATE_ICON[it.type]?.[state] ?? type, TONE[tone][0], tone];
  }

  // The summary: the state's icon and what happened, in the state's colors. Bare (`filled` false) it is
  // the icon alone, as it travels from the row; its icon sits where the row's does.
  summary(t, it, detail, state, now, filled) {
    const [icon, , tone] = this.icon(t, it, state);
    const [ink, fill, edge] = TONE[tone];
    const { lead, rest } = lib.inbox.summary(it, detail, now);
    return h_flex().h(SUMMARY_H).flex_none().gap(12).items_center().rounded(8).overflow_hidden().text_size(12.5).text_color(ink)
      .when(filled, (el) => el.px(10).border(1).border_color(edge).bg(fill)).when(!filled, (el) => el.px(11))
      .child(svg(`mods/inbox/${icon}.svg`).size(16).flex_none().text_color(ink))
      .child(div().flex_none().font_semibold().child(lead))
      .when(Boolean(rest), (el) => el.child(div().flex_none().child(rest)));
  }

  // Under an open row: the summary, tags for how it stands (each opens its page) and why it came, and
  // what to do with it. Its height opens while the icon comes down, and shuts while it goes back.
  details(t, d, it, detail, state, now, m) {
    const ci = it.type === "CheckSuite" ? lib.inbox.ciRun(it.title) : null;
    const web = `https://github.com/${it.repo}`;
    const [checks, checksTone] = CHECKS[detail?.checks] ?? [];
    const [review, reviewTone, reviewIcon] = REVIEW[detail?.review] ?? [];
    const run = this.runs[it.id]?.url;
    const tags = [
      detail && this.tag(t, `inbox-d-author-${it.id}`, "user", `@${detail.author}`, "quiet", `https://github.com/${detail.author}`, "Who opened it"),
      checks && this.tag(t, `inbox-d-checks-${it.id}`, CHECKS_ICON[checksTone], `checks ${checks}`, checksTone, `${it.url}/checks`, "Open its checks"),
      review && this.tag(t, `inbox-d-review-${it.id}`, reviewIcon, review, reviewTone),
      ci && this.tag(t, `inbox-d-branch-${it.id}`, "branch", ci.branch, "quiet", `${web}/tree/${ci.branch}`, "Open the branch"),
      ci && run && this.tag(t, `inbox-d-run-${it.id}`, "workflow", "this run", "quiet", run, "Open this run"),
      !detail && lib.inbox.detailable(it) && !d.details?.[it.id] && this.tag(t, `inbox-d-wait-${it.id}`, "clock", "reading its state from GitHub…", "quiet"),
      (detail || ci) && this.tag(t, `inbox-d-why-${it.id}`, REASON_ICON[it.reason] ?? "bell", lib.inbox.why(it.reason), "quiet"),
    ].filter(Boolean);
    return div().id(`inbox-details-${it.id}`).flex_none().overflow_hidden().h(m.at === "row" ? 0 : DETAILS_H)
      .transition("height", { duration: MOVE, easing: "ease-in-out" })
      .child(h_flex().h(DETAILS_H).pl(SUMMARY_X).pr(16).pt(2).gap(14).items_start()
        .child(v_flex().flex_1().min_w(0).gap(8)
          // While the summary moves it is the one over the row; here it only keeps its room.
          .child(m.at === "rest" ? h_flex().child(this.summary(t, it, detail, state, now, true).id(`inbox-summary-${it.id}`).flex_1().min_w(0).max_w(SUMMARY_MAX)) : div().h(SUMMARY_H).flex_none())
          .child(h_flex().h(22).gap(6).items_center().overflow_hidden().children(tags)))
        .child(v_flex().w(SIDE_W).flex_none().gap(BUTTON_GAP)
          // Open in browser shows once Mark as read has moved down from over it.
          .child(this.button(t, `inbox-open-${it.id}`, "external", "Open in browser", true, (cx) => this.openItem(it, detail, cx))
            .opacity(m.at === "split" || m.at === "rest" ? 1 : 0).transition("opacity", { duration: SPLIT, easing: "ease-in-out" }))
          .when(m.at === "rest", (el) => el.child(this.readButton(t, it, true)))));
  }

  // A button of the details: Open in browser is the main one.
  button(t, id, icon, label, main, action) {
    return h_flex().id(id).w(SIDE_W).flex_none().h(BUTTON_H).px(10).gap(6).items_center().rounded(7).overflow_hidden().text_size(12.5).cursor_pointer()
      .when(main, (el) => el.bg(t.accent).text_color(t.accent_foreground).hover((s) => s.opacity(0.9)))
      .when(!main, (el) => el.border(1).border_color(t.border).bg(t.raised).text_color(t.foreground).hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(svg(`mods/inbox/${icon}.svg`).size(13).flex_none().text_color(main ? t.accent_foreground : t.muted)).child(div().flex_none().child(label));
  }

  // Mark as read: the button, or bare (`filled` false) its check alone, as it travels from the row.
  readButton(t, it, filled) {
    if (filled) return this.button(t, `inbox-details-read-${it.id}`, "check", "Mark as read", false, (cx) => this.markRead([it], cx));
    return h_flex().id(`inbox-details-read-${it.id}`).h(BUTTON_H).flex_none().items_center().justify_center()
      .child(svg("mods/inbox/check.svg").size(14).flex_none().text_color(t.accent));
  }

  command(c, cx) {
    const rule = ROW_RULES.flat().find(([name]) => name === c);
    // A menu took the keyboard: it comes back here when the menu closes (my-menu sends "focus" when nothing
    // was chosen), except for Rename, whose name field takes it.
    if (c !== "rename" && inboxShown()) this.handle.focus();
    if (c === "read" && this.target) this.markRead([this.target], cx);
    else if (rule && this.target) this.editChips((f) => lib.inbox.addRule(f, rule[1], rule[2], this.target[rule[1]]), cx);
    else if (c === "edit" && this.filterId) {
      const f = saved().find((x) => x.id === this.filterId);
      if (f) {
        setShared("inbox.active", f.id);
        this.draft = { id: f.id, name: f.name, rules: f.rules };
      }
    }
    else if (c === "rename" && this.filterId) {
      const f = saved().find((x) => x.id === this.filterId);
      if (f) this.startNaming({ id: f.id }, f.name, cx);
    } else if (c === "delete" && this.filterId) {
      saveFilters(saved().filter((f) => f.id !== this.filterId));
      if (shared("inbox.active") === this.filterId) setShared("inbox.active", lib.inbox.ALL.id);
    } else if ((c === "up" || c === "down") && this.filterId) saveFilters(lib.inbox.move(saved(), this.filterId, c === "up" ? -1 : 1));
  }

  // What the chips and the picker change: the rules being edited, else the quick filters.
  get chips() {
    return this.draft ?? this.quick;
  }

  editChips(edit, cx) {
    if (this.draft) this.draft = edit(this.draft);
    else this.quick = edit(this.quick);
    cx.notify();
  }

  saveDraft(cx) {
    const draft = this.draft;
    this.draft = null;
    if (draft) saveFilters(saved().map((f) => (f.id === draft.id ? { ...f, rules: draft.rules } : f)));
    cx.notify();
  }

  // Save as view: a new view whose rules are the active one's plus the quick filters, named in place.
  saveAsView(d, cx) {
    let rules = { rules: d.active.rules };
    for (const r of this.quick.rules) for (const v of r.values) rules = lib.inbox.addRule(rules, r.field, r.op, v);
    this.startNaming({ rules: rules.rules }, "New view", cx);
  }

  startNaming(target, value, cx) {
    const input = InputState.new({ value });
    input.set_selected_range({ start: 0, end: value.length });
    input.on("submit", (_e, cx) => this.finishNaming(cx));
    this.naming = { ...target, input };
    input.focus();
    // A closing menu can take the keyboard back.
    cx.spawn(async (cx) => { await cx.sleep(150); if (this.naming?.input === input) input.focus(); });
    cx.notify();
  }

  finishNaming(cx) {
    const n = this.naming;
    if (!n) return;
    const name = n.input.value().trim();
    this.naming = null;
    this.handle.focus();
    if (name && n.id) saveFilters(saved().map((f) => (f.id === n.id ? { ...f, name } : f)));
    else if (name) {
      const id = `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      saveFilters([...saved(), { id, name, rules: n.rules ?? [] }]);
      setShared("inbox.active", id);
      if (n.rules) this.quick = { rules: [] };
      this.quickView = id;
      // A view made empty (+ New view) goes straight to its rules, with the picker open.
      if (!n.rules) {
        this.draft = { id, name, rules: [] };
        this.picking = { id: "add", field: "org" };
        this.pickQuery = "";
        this.pickInput.set_value("");
        cx.spawn(async (cx) => { await cx.sleep(60); if (this.picking?.id === "add") this.pickInput.focus(); });
      }
    }
    cx.notify();
  }

  // Marks threads read on GitHub, then here: "inbox.read" hides them until GitHub's answer drops them.
  // One that fails stays, with a warning.
  markRead(list, cx, bulk = false) {
    // Marked rows leave the selection.
    for (const it of list) this.selected.delete(it.id);
    const todo = list.filter((it) => !this.busy.has(it.id));
    if (!todo.length) return;
    for (const it of todo) this.busy.add(it.id);
    this.bulk = bulk;
    cx.notify();
    cx.spawn(async (cx) => {
      const failed = [];
      for (let i = 0; i < todo.length; i += WAVE) {
        const wave = todo.slice(i, i + WAVE);
        const errors = await Promise.all(wave.map((it) => exec("gh", ["api", "-X", "PATCH", `notifications/threads/${it.id}`], { timeout: 30000 })
          .then((r) => (r.code === 0 ? null : short(r.stderr) || "gh failed"), (e) => short(e?.message ?? e) || "gh did not start")));
        const read = { ...(shared("inbox.read") ?? {}) };
        wave.forEach((it, k) => {
          this.busy.delete(it.id);
          if (errors[k] === null) read[it.id] = it.updatedAt;
          else failed.push(errors[k]);
        });
        if (errors.includes(null)) setShared("inbox.read", read);
        cx.notify();
      }
      if (bulk) {
        this.bulk = false;
        setShared("inbox.refresh", Date.now());
      }
      if (failed.length) notify({ title: failed.length === 1 ? "Couldn't mark it as read" : `Couldn't mark ${failed.length} as read`, body: failed[0], level: "warning" });
      cx.notify();
    });
  }

  get selecting() {
    return this.selected.size > 0;
  }

  // A click while selecting: Shift adds the rows from the last one clicked, else it toggles this one.
  pick(id, shift, cx) {
    const from = this.order.indexOf(this.anchor), to = this.order.indexOf(id);
    if (shift && from >= 0 && to >= 0) this.order.slice(Math.min(from, to), Math.max(from, to) + 1).forEach((x) => this.selected.add(x));
    else if (this.selected.has(id)) this.selected.delete(id);
    else this.selected.add(id);
    this.anchor = id;
    cx.notify();
  }

  // A day's checkbox: all of its rows, or none when all were picked.
  pickDay(items, cx) {
    const all = items.every((it) => this.selected.has(it.id));
    for (const it of items) {
      if (all) this.selected.delete(it.id);
      else this.selected.add(it.id);
    }
    cx.notify();
  }

  clearSelection() {
    this.selected.clear();
    this.anchor = null;
  }

  checkbox(t, id, on) {
    return div().id(id).size(16).flex_none().flex().items_center().justify_center().rounded(4).border(1)
      .border_color(on ? t.accent : t.muted).when(on, (el) => el.bg(t.accent).child(svg("mods/inbox/check.svg").size(12).text_color(t.accent_foreground)));
  }

  // Read marks last only while GitHub's answer still holds their thread.
  pruneRead() {
    const state = shared("inbox.state");
    if (!state?.checkedAt || state.checkedAt === this.prunedAt) return;
    this.prunedAt = state.checkedAt;
    const ids = new Set((state.items ?? []).map((it) => it.id));
    const read = shared("inbox.read") ?? {};
    const kept = Object.entries(read).filter(([id]) => ids.has(id));
    if (kept.length < Object.keys(read).length) setShared("inbox.read", Object.fromEntries(kept));
  }

  // A saved view's menu (All has none): Move up/down (All stays first), Edit rules…, Rename…, Delete; only
  // the items that would do something.
  filterMenu(d, f) {
    const at = d.filters.indexOf(f);
    const custom = f.id !== lib.inbox.ALL.id;
    const list = [
      [...(custom && at > 1 ? [["Move up", "inbox.up", {}]] : []),
        ...(custom && at < d.filters.length - 1 ? [["Move down", "inbox.down", {}]] : [])],
      custom ? [["Edit rules…", "inbox.edit", {}], ["Rename…", "inbox.rename", {}], ["Delete", "inbox.delete", {}]] : [],
    ];
    if (!list.some((g) => g.length)) return;
    this.filterId = f.id;
    menu(list, 200);
  }

  rowMenu(it) {
    this.target = it;
    menu([[["Mark as read", "inbox.read", {}]], ...ROW_RULES.map((g) => g.map(([c, , op, label]) => [label(it), `inbox.${c}`, { op }]))], 320);
  }

  // The value picker, opened from + Filter or a chip's values: tabs for the field, a search, and per value
  // ✓ (only it) and − (hide it), lit when the active filter has it so; a press on a lit one takes it out.
  picker(t, d, id, field, trigger) {
    const open = this.picking?.id === id;
    return Popover.new(`inbox-picker-${id}`).open(open)
      .on_open_change((on, cx) => {
        this.picking = on ? { id, field } : null;
        this.pickQuery = "";
        this.pickInput.set_value("");
        // The search takes the keyboard once the open surface draws it: focus sent to it before then
        // lands outside the surface, which closes it.
        if (on) cx.spawn(async (cx) => { await cx.sleep(30); if (this.picking?.id === id) this.pickInput.focus(); });
        else this.handle.focus();
        cx.notify();
      })
      .trigger(trigger)
      .content(open ? this.pickerBody(t, d) : div());
  }

  pickerBody(t, d) {
    const field = this.picking.field;
    const label = (v) => (field === "reason" ? lib.inbox.reasonLabel(v) : v);
    const q = this.pickQuery.trim().toLowerCase();
    // Organization also offers the person's account and organizations ("inbox.owners"), and Repo their
    // repositories ("inbox.repos"), with or without a notification of theirs now.
    const own = (field === "org" ? shared("inbox.owners") : field === "repo" ? shared("inbox.repos") : null) ?? [];
    const values = lib.inbox.pickValues(this.draft ? d.items : d.base, this.chips, field, own).filter(([v]) => !q || label(v).toLowerCase().includes(q));
    const has = (op, v) => this.chips.rules.some((r) => r.field === field && r.op === op && r.values.includes(v));
    const tab = (f) => h_flex().id(`inbox-pick-tab-${f}`).h(26).px(10).items_center().rounded(6).cursor_pointer().text_size(12)
      .text_color(f === field ? t.foreground : t.muted).when(f === field, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.picking = { ...this.picking, field: f };
        this.pickQuery = "";
        this.pickInput.set_value("");
        this.pickInput.focus();
        cx.notify();
      })
      .child(FIELD_NAME[f]);
    const toggle = (v, op) => {
      const on = has(op, v);
      const color = op === "only" ? t.accent : t.ansi3;
      const name = `${op === "only" ? "Only" : "Hide"} ${label(v)}`;
      return h_flex().id(`inbox-pick-${op}-${field}-${v}`).w(26).h(24).flex_none().items_center().justify_center().rounded(6).border(1)
        .border_color(on ? color : t.border).when(on, (el) => el.bg(color)).cursor_pointer().hover((s) => s.border_color(color))
        .tooltip(on ? `${name} (on)` : name)
        .on_click((_e, cx) => this.editChips((f) => lib.inbox.toggleValue(f, field, op, v), cx))
        .child(svg(`mods/inbox/${op === "only" ? "check" : "minus"}.svg`).size(12).text_color(on ? t.background : t.muted));
    };
    const head = (text) => h_flex().w(26).flex_none().justify_center().child(text);
    return v_flex().id("inbox-picker").w(340).mt(4).p(8).gap(4).rounded(10).border(1).border_color(t.border)
      .bg(t.popover ?? t.raised).shadow_lg()
      .child(h_flex().gap(4).pb(2).child(tab("org")).child(tab("repo")).child(tab("reason")))
      .child(h_flex().h(30).px(8).gap(8).items_center().rounded(7).border(1).border_color(t.accent).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(12).flex_none().text_color(t.dim))
        .child(Input.new(this.pickInput).flex_1().h_full().text_size(12.5).text_color(t.foreground)))
      .child(h_flex().px(8).pt(4).gap(6).text_size(10.5).text_color(t.dim).child(div().flex_1()).child(head("is")).child(head("not")))
      .child(v_flex().id("inbox-picker-list").max_h(300).gap(1).overflow_y_scroll()
        .when(!values.length, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child("No value matches.")))
        .children(values.map(([v, n]) => h_flex().id(`inbox-pick-row-${field}-${v}`).h(32).flex_none().px(8).gap(6).items_center().rounded(6)
          .hover((s) => s.bg(t.hover))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(label(v)))
          .child(div().flex_none().pr(4).text_size(11).text_color(t.dim).child(String(n)))
          .child(toggle(v, "only")).child(toggle(v, "not")))));
  }

  // A rule of the active view: fixed, so a plain chip with a lock and no controls.
  ruleChip(t, d, r) {
    const values = r.values.map((v) => (r.field === "reason" ? lib.inbox.reasonLabel(v) : v)).join(", ");
    return h_flex().id(`inbox-rule-${r.field}-${r.op}`).flex_none().h(28).px(9).gap(6).items_center().rounded(7).border(1)
      .border_color(t.border).text_size(12.5).tooltip(`${d.active.name}'s rule: always applies here`)
      .child(svg("mods/inbox/lock.svg").size(11).flex_none().text_color(t.dim))
      .child(div().text_color(t.muted).child(FIELD_NAME[r.field] ?? r.field))
      .child(div().text_color(r.op === "only" ? t.accent : t.ansi3).child(r.op === "only" ? "is" : "is not"))
      .child(div().max_w(260).truncate().text_color(t.foreground).child(values));
  }

  // A quick filter as a chip: its field; is / is not, which a click turns over; its values, which open
  // the picker on that field; × takes it out.
  chip(t, d, r) {
    const only = r.op === "only";
    const key = `${r.field}-${r.op}`;
    const seg = (id) => h_flex().id(id).h_full().px(9).items_center().border_l(1).border_color(t.border).cursor_pointer()
      .hover((s) => s.bg(t.hover));
    const values = r.values.map((v) => (r.field === "reason" ? lib.inbox.reasonLabel(v) : v)).join(", ");
    return h_flex().id(`inbox-chip-${key}`).flex_none().h(28).items_center().rounded(7).border(1).border_color(t.border)
      .bg(t.raised).text_size(12.5).overflow_hidden()
      .child(div().px(9).text_color(t.muted).child(FIELD_NAME[r.field] ?? r.field))
      .child(seg(`inbox-chip-op-${key}`).text_color(only ? t.accent : t.ansi3).tooltip(only ? "Turn into is not" : "Turn into is")
        .on_click((_e, cx) => this.editChips((f) => lib.inbox.flipRule(f, r.field, r.op), cx))
        .child(only ? "is" : "is not"))
      .child(this.picker(t, d, `chip-${key}`, r.field, seg(`inbox-chip-values-${key}`).text_color(t.foreground)
        .child(div().max_w(260).truncate().child(values))))
      .child(seg(`inbox-chip-x-${key}`).px(8).text_color(t.dim).tooltip("Remove this rule")
        .on_click((_e, cx) => this.editChips((f) => lib.inbox.dropRule(f, r.field, r.op), cx))
        .child("×"));
  }

  // Above the list: the view's fixed rules, then the quick filters, + Filter and Save as view; what to mark
  // read on the right.
  toolbar(t, d, shown, picked) {
    const button = (id, label, enabled, action) => h_flex().id(id).flex_none().h(30).px(10).gap(6).items_center().rounded(7).border(1)
      .border_color(t.border).bg(t.raised).text_size(12.5).text_color(enabled ? t.foreground : t.dim)
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(action))
      .children(label);
    const add = h_flex().id("inbox-filter-add").flex_none().h(28).px(10).gap(6).items_center().rounded(7).border(1).border_dashed()
      .border_color(t.border).text_size(12.5).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .child(this.draft ? "+ Rule" : "+ Filter");
    const used = new Set(this.chips.rules.map((r) => r.field));
    const first = ["org", "repo", "reason"].find((f) => !used.has(f)) ?? "org";
    if (this.draft) {
      return h_flex().flex_none().gap(8).items_center()
        .child(h_flex().flex_1().min_w(0).gap(8).items_center().flex_wrap()
          .child(div().flex_none().text_size(12.5).text_color(t.accent).child(`Rules of ${this.draft.name}`))
          .children(this.draft.rules.map((r) => this.chip(t, d, r)))
          .child(this.picker(t, d, "add", first, add)))
        .child(button("inbox-edit-cancel", ["Cancel"], true, (_e, cx) => { this.draft = null; this.picking = null; cx.notify(); }))
        .child(h_flex().id("inbox-edit-save").flex_none().h(30).px(12).items_center().rounded(7).bg(t.accent).text_size(12.5)
          .text_color(t.accent_foreground).cursor_pointer().hover((s) => s.opacity(0.9)).on_click((_e, cx) => this.saveDraft(cx))
          .child("Save rules"));
    }
    const quick = this.quick.rules.length > 0;
    return h_flex().flex_none().gap(8).items_center()
      .child(h_flex().flex_1().min_w(0).gap(8).items_center().flex_wrap()
        .children(d.active.rules.map((r) => this.ruleChip(t, d, r)))
        .when(d.active.rules.length > 0, (el) => el.child(div().w(1).h(20).mx(2).flex_none().bg(t.border)))
        .children(this.quick.rules.map((r) => this.chip(t, d, r)))
        .child(this.picker(t, d, "add", first, add))
        .when(quick, (el) => el.child(h_flex().id("inbox-save-view").flex_none().h(28).px(8).items_center().rounded(7)
          .text_size(12.5).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("A new view with these rules").on_click((_e, cx) => this.saveAsView(d, cx)).child("Save as view"))))
      .when(picked.length > 0, (el) => el
        .child(div().flex_none().text_size(12.5).text_color(t.muted).child(`${picked.length} selected`))
        .child(button("inbox-read-picked", [svg("mods/inbox/check.svg").size(13).text_color(t.accent), "Mark read"], true, (_e, cx) => this.markRead(picked, cx, true))))
      .when(!picked.length, (el) => el
        .child(button("inbox-read-all", [this.bulk ? "Marking…" : "Mark all read"], shown.length > 0 && !this.bulk, (_e, cx) => this.markRead(shown, cx, true))));
  }

  header(t, d, shown) {
    const st = d.state;
    const [line, color] = st?.error ? [`GitHub · ${st.error}`, t.blocked]
      : [`GitHub · unread · ${st?.checkedAt ? `checked ${lib.inbox.ago(st.checkedAt, Date.now())}` : "checking…"}`, t.dim];
    return h_flex().flex_none().gap(10).items_center()
      .child(div().flex_none().text_size(22).font_semibold().text_color(t.foreground).child("Inbox"))
      .child(div().flex_none().px(5).py(1).rounded(4).border(1).border_color(t.border).text_size(10).text_color(t.muted).child(String(shown.length)))
      .child(h_flex().flex_1().min_w(0)
        .child(div().id("inbox-checked").min_w(0).truncate().text_size(12).text_color(color).cursor_pointer().tooltip("Check now")
          .on_click(() => setShared("inbox.refresh", Date.now())).child(line)))
      .child(h_flex().w(260).h(30).flex_none().px(8).gap(8).items_center().rounded(7).border(1)
        .border_color(this.typing ? t.accent : t.input).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(12).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(12.5).text_color(t.foreground)))
      .child(h_flex().flex_none().gap(5).items_center().text_size(11.5).text_color(t.dim).child(kbd(t, "Esc")).child("back to work"));
  }

  nameField(t) {
    // A press anywhere else ends the naming, as Enter does: it keeps the name typed.
    return h_flex().id("inbox-naming").h(34).flex_none().px(2).items_center()
      .on_mouse_down_out((_e, cx) => this.finishNaming(cx))
      .child(Input.new(this.naming.input).flex_1().h(28).px(8).rounded(6).border_1().border_color(t.accent).bg(t.background)
        .text_size(13).text_color(t.foreground));
  }

  filters(t, d) {
    const row = (f) => {
      if (this.naming?.id === f.id) return this.nameField(t);
      const on = f.id === d.active.id;
      return h_flex().id(`inbox-filter-${f.id}`).h(34).flex_none().px(10).gap(8).items_center().rounded(7).cursor_pointer()
        .text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.naming = null; setShared("inbox.active", f.id); cx.notify(); })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.filterMenu(d, f); })
        .child(div().flex_1().min_w(0).truncate().text_size(13).child(f.name))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(String(d.items.filter((it) => lib.inbox.matches(f, it)).length)));
    };
    return v_flex().id("inbox-filters").w(220).flex_none().gap(4)
      .child(div().px(10).pb(6).text_size(11).font_semibold().text_color(t.dim).child("VIEWS"))
      .children(d.filters.map(row))
      .when(Boolean(this.naming) && !this.naming.id, (el) => el.child(this.nameField(t)))
      .child(h_flex().id("inbox-new-filter").h(32).mt(4).flex_none().px(10).items_center().rounded(7).border(1).border_dashed()
        .border_color(t.border).text_size(12.5).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.startNaming({}, "New view", cx)).child("+ New view"));
  }

  // A row of a day's card: a line above all but the first, the last rounded as the card's corners. Its
  // icon says its state, in the state's color, so what it is goes in words under the title; why it came
  // is a column of its own on the right, icons in one line. A click shows its details under it.
  row(t, d, it, now, first, last) {
    const detail = lib.inbox.detailOf(d.details, it);
    const state = lib.inbox.stateLabel(it, detail);
    const [icon, color] = this.icon(t, it, state);
    const ci = it.type === "CheckSuite" ? lib.inbox.ciRun(it.title) : null;
    const busy = this.busy.has(it.id);
    const on = this.selected.has(it.id);
    const m = this.motions[it.id] ?? null;
    // While a row is picked, a checkbox in every dot's place; otherwise one shows on hover, and a click
    // on it picks this row.
    const slot = this.selecting ? this.checkbox(t, `inbox-pick-${it.id}`, on)
      : this.hovered === it.id && !busy ? this.checkbox(t, `inbox-pick-${it.id}`, false).on_click((_e, cx) => { cx.stop_propagation(); this.pick(it.id, false, cx); })
      : div().size(7).flex_none().rounded(4).bg(t.accent);
    const sep = () => div().flex_none().child("·");
    const meta = h_flex().gap(6).items_center().text_size(12).text_color(t.dim)
      .when(Boolean(KIND[it.type]), (el) => el.child(div().flex_none().text_color(t.muted).child(KIND[it.type])).child(sep()))
      .child(div().min_w(0).truncate().child(it.repo))
      .when(Boolean(it.number), (el) => el.child(sep()).child(div().flex_none().child(`#${it.number}`)))
      .when(Boolean(ci), (el) => el.child(sep()).child(svg("mods/inbox/branch.svg").size(12).flex_none().text_color(t.dim)).child(div().min_w(0).truncate().child(ci.branch)))
      .child(sep()).child(div().flex_none().child(lib.inbox.ago(it.updatedAt, now)));
    const line = h_flex().id(`inbox-row-${it.id}`).flex_none().h(ROW_H).px(16).gap(12).items_center()
      .cursor_pointer().hover((s) => s.bg(t.hover)).when(last && !m, (el) => el.rounded_b(9))
      // The row's width, which the summary's comes from.
      .on_mouse_down("left", (e) => { if (e?.bounds?.width) this.rowW = e.bounds.width; })
      .on_click((e, cx) => {
        if (this.selecting) return this.pick(it.id, e?.modifiers?.shift, cx);
        this.toggle(it, cx);
      })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.rowMenu(it); })
      .child(div().size(16).flex_none().flex().items_center().justify_center().child(slot))
      // Open, its icon is the summary's.
      .child(svg(`mods/inbox/${icon}.svg`).size(16).flex_none().text_color(color).opacity(m ? 0 : 1))
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(div().truncate().text_size(13.5).text_color(t.foreground).child(ci?.workflow ?? it.title))
        .child(meta))
      .child(h_flex().w(REASON_W).flex_none().ml(10).gap(8).items_center()
        .child(svg(`mods/inbox/${REASON_ICON[it.reason] ?? "bell"}.svg`).size(14).flex_none().text_color(t.dim))
        .child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(lib.inbox.reasonLabel(it.reason))))
      // Open, its check is the details' Mark as read.
      .child(this.hovered === it.id && !busy && !m
        ? div().id(`inbox-read-${it.id}`).size(28).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim)
          .hover((s) => s.bg(t.raised)).tooltip("Mark as read")
          // The icon takes its own color: a hover style's text color doesn't reach an svg.
          .on_hover((on, cx) => { this.hoveredCheck = on ? it.id : null; cx.notify(); })
          .on_click((_e, cx) => { cx.stop_propagation(); this.markRead([it], cx); })
          .child(svg("mods/inbox/check.svg").size(14).text_color(this.hoveredCheck === it.id ? t.accent : t.dim))
        : div().size(28).flex_none().flex().items_center().justify_center()
          .child(svg(`mods/inbox/chevron-${m ? "down" : "right"}.svg`).size(13).text_color(t.dim)));
    // The summary while it moves: from the row's icon down to its place, then out to its width.
    const side = 16 + SIDE_W + 14;
    const moving = m && m.at !== "rest" && this.summary(t, it, detail, state, now, m.filled).id(`inbox-moving-${it.id}`).absolute()
      .left(m.at === "row" ? ICON_X - 11 : SUMMARY_X).top(m.at === "row" ? (ROW_H - SUMMARY_H) / 2 : ROW_H + 2)
      .w(m.at === "open" || m.at === "split" ? Math.max(SUMMARY_H, Math.min(SUMMARY_MAX, (this.rowW || 900) - SUMMARY_X - side)) : SUMMARY_H)
      .transition("left", { duration: MOVE, easing: "ease-in-out" }).transition("top", { duration: MOVE, easing: "ease-in-out" })
      .transition("width", { duration: GROW, easing: "ease-in-out" });
    // Mark as read while it moves: the row's check down to the first button's place, out to the left
    // into the button, then down to the second's, off Open in browser.
    const narrow = m && (m.at === "row" || m.at === "down");
    const reading = m && m.at !== "rest" && this.readButton(t, it, m.filled).absolute().right(16)
      .top(m.at === "row" ? (ROW_H - BUTTON_H) / 2 : ROW_H + 2 + (m.at === "split" ? BUTTON_H + BUTTON_GAP : 0))
      .w(narrow ? BUTTON_H : SIDE_W)
      .transition("top", { duration: narrow ? MOVE : SPLIT, easing: "ease-in-out" }).transition("width", { duration: GROW, easing: "ease-in-out" });
    return v_flex().id(`inbox-item-${it.id}`).relative().flex_none()
      .when(!first, (el) => el.border_t(1).border_color(t.border)).when(last, (el) => el.rounded_b(9))
      .when(on, (el) => el.bg(t.selected)).when(busy, (el) => el.opacity(0.5))
      .on_hover((on, cx) => {
        if (on) this.hovered = it.id;
        else if (this.hovered === it.id) this.hovered = null;
        cx.notify();
      })
      .child(line)
      .when(Boolean(m), (el) => el.child(this.details(t, d, it, detail, state, now, m)))
      .when(Boolean(moving), (el) => el.child(moving))
      .when(Boolean(reading), (el) => el.child(reading));
  }

  list(t, d, passing, shown) {
    const now = Date.now();
    const empty = !d.state ? "Checking GitHub…"
      : !d.items.length ? (d.state.error ? "GitHub could not be read." : "No unread notifications.")
      : !passing.length ? "Nothing passes this filter." : "No notification matches the search.";
    const card = () => v_flex().flex_none().rounded(10).border(1).border_color(t.border).bg(t.surface);
    const days = lib.inbox.groups(shown, now);
    this.order = days.flatMap((g) => g.items.map((it) => it.id));
    // Each day is a card of its own; its header: a checkbox for all its rows, the day, how many, and a
    // Mark read for that day.
    return v_flex().id("inbox-list").flex_1().min_w(0).min_h(0).gap(12).overflow_y_scrollbar()
      .when(!shown.length, (el) => el.child(card().child(div().p(16).text_size(12.5).text_color(t.dim).child(empty))))
      .children(days.map((g) => card().id(`inbox-day-${g.name}`)
        .child(h_flex().px(16).pt(12).pb(6).gap(12).items_center().text_size(11)
          .child(this.checkbox(t, `inbox-day-pick-${g.name}`, g.items.every((it) => this.selected.has(it.id))).cursor_pointer()
            .on_click((_e, cx) => this.pickDay(g.items, cx)))
          .child(div().font_semibold().text_color(t.dim).child(g.name.toUpperCase()))
          .child(div().text_color(t.dim).child(String(g.items.length)))
          .child(div().flex_1())
          .child(div().id(`inbox-day-read-${g.name}`).text_size(11.5).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => this.markRead(g.items, cx, true)).child("Mark read")))
        .children(g.items.map((it, i) => this.row(t, d, it, now, i === 0, i === g.items.length - 1)))));
  }

  render(cx) {
    if (this.waiting) return div();
    const t = theme();
    const d = this.data();
    if (this.quickView !== d.active.id) {
      this.quickView = d.active.id;
      this.quick = { rules: [] };
      this.picking = null;
    }
    if (this.draft && this.draft.id !== d.active.id) this.draft = null;
    const passing = this.draft ? d.items.filter((it) => lib.inbox.matches(this.draft, it)) : d.base.filter((it) => lib.inbox.matches(this.quick, it));
    const shown = lib.inbox.search(passing, this.query);
    // Picked rows no longer shown (read, filtered out) leave the selection.
    const ids = new Set(shown.map((it) => it.id));
    for (const id of this.selected) if (!ids.has(id)) this.selected.delete(id);
    const picked = shown.filter((it) => this.selected.has(it.id));
    // An open row that left the list (read, filtered out) is no longer open.
    for (const id of Object.keys(this.motions)) if (!ids.has(id)) delete this.motions[id];
    const hint = (key, text) => h_flex().flex_none().gap(5).items_center().child(kbd(t, key)).child(text);
    return v_flex().id("inbox").size_full().p(26).gap(16).bg(t.background)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        if (this.picking) { this.picking = null; this.handle.focus(); }
        else if (this.draft) this.draft = null;
        else if (this.naming) { this.naming = null; this.handle.focus(); }
        else if (this.typing) { this.typing = false; this.handle.focus(); }
        else if (this.selecting) this.clearSelection();
        else backToWork();
        cx.stop_propagation();
        cx.notify();
      })
      .child(this.header(t, d, shown))
      // Stretched, so the list fills the height rather than being centered at its content's.
      .child(h_flex().flex_1().min_h(0).w_full().gap(16).items_stretch()
        .child(this.filters(t, d))
        .child(v_flex().flex_1().min_w(0).min_h(0).gap(12)
          .child(this.toolbar(t, d, shown, picked))
          .child(this.list(t, d, passing, shown))))
      .child(h_flex().flex_none().pt(12).gap(20).items_center().flex_wrap().border_t(1).border_color(t.border).text_size(11.5).text_color(t.dim)
        .child(hint("Esc", this.draft ? "cancel editing" : this.selecting ? "clear the selection" : "back to work"))
        .child(hint("Click", this.selecting ? "select" : "show its details"))
        .when(this.selecting, (el) => el.child(hint("Shift-click", "select a range")))
        .child(hint("Right-click", "filter by it")));
  }
}
