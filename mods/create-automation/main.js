// New automation dialog: what an agent is to do by itself, when, where, with which agent and model, and
// whether its answer notifies the person, waits for them, or neither. From the command palette and the Automations view; with
// { automation } it changes that one. Where starts at the focused space and opens into every
// workspace's tree of spaces, drawn as the sidebar draws them (lib.spaces); a filter narrows it.
// ↵ saves, Shift+↵ breaks a line of the prompt, Alt+I has Claude improve it, Esc closes the tree, then the dialog.
// scripts/automations.mjs names the automation from its prompt (lib.automations.save).
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, Scrollbar } from "gpui-base";
import { props, closeOverlay, theme, shared, knownAgents, notify, focused, nextCommand } from "herdr";

const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};
const DEFAULT_AGENT = "claude";
// The agents new-menu lists per machine ("" = this computer), as the New task dialog shows them.
const KNOWN = "new-menu.agents";
// Claude Code's short names for its models; "" is the one it uses by default.
const MODELS = [["", "Default"], ["fable", "fable"], ["opus", "opus"], ["sonnet", "sonnet"], ["haiku", "haiku"]];
// From Monday, as a week is read; the values are Date's days.
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const fold = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export default class CreateAutomation extends View {
  // The shared code (lib) comes with my-brand: a view made before it has loaded waits for it.
  init(_props, cx) {
    this.waiting = true;
    if (lib.rev) return this.setup(cx);
    cx.spawn(async (cx) => {
      while (!lib.rev) await cx.sleep(50);
      this.setup(cx);
      cx.notify();
    });
  }

  setup(cx) {
    this.waiting = false;
    lib.spaces.look();
    const a = (props() ?? {}).automation ?? null;
    this.was = a;
    this.text = a?.prompt ?? "";
    this.every = a ? a.every ?? "" : "day";
    this.day = new Date(a?.at ?? Date.now()).getDay();
    // Once keeps its date; the rest is a time of day.
    this.when = a?.at ? (a.every ? lib.automations.clock(a.at) : this.dated(a.at)) : "09:00";
    this.model = a?.model ?? "";
    this.agentKey = a?.agent ?? DEFAULT_AGENT;
    this.after = a ? lib.automations.afterOf(a) : "notify"; // what happens to its answer (lib.automations.AFTER)
    this.browser = a?.browser ?? false;
    this.keepOpen = a?.keepOpen ?? false; // its session stays open when it is done
    const all = lib.spaces.allSpaces().filter((s) => !s.machine && s.folder);
    const held = a && all.filter((s) => lib.spaces.under(a.cwd, s.folder)).sort((x, y) => y.folder.length - x.folder.length)[0];
    this.space = a ? { id: held?.id, name: held?.name ?? a.cwd, folder: a.cwd } : all.find((s) => s.id === focused()?.space) ?? all[0] ?? null;
    this.picking = false;
    this.query = "";
    this.at = 0;
    this.problem = "";
    this.improver = new lib.improve.Improver((text) => {
      this.text = this.before = text;
      this.problem = "";
      this.draft.set_value(text);
      this.draft.set_selected_range({ start: text.length, end: text.length });
      this.draft.focus();
    });
    // keys.json's "mod:create-automation" command: alt-i → "improve".
    cx.spawn(async (cx) => { for (;;) if ((await nextCommand()) === "improve") this.improve(cx); });
    this.draft = TextareaState.new({ placeholder: "Sum up what was done yesterday in all my repos", value: this.text });
    this.draft.set_auto_grow(3, 10);
    this.draft.on("change", (_e, cx) => { this.before = this.text; this.text = this.draft.value(); this.problem = ""; cx.notify(); });
    this.draft.on("submit", (e, cx) => {
      if (e?.shift) return;
      // The field breaks the line on a plain ↵ before it says so: take that break back.
      const now = this.draft.value();
      this.text = now !== this.text ? this.text : this.before ?? now;
      this.draft.set_value(this.text);
      this.save(cx);
    });
    this.whenInput = InputState.new({ placeholder: "09:00", value: this.when });
    this.whenInput.on("change", (_e, cx) => { this.when = this.whenInput.value(); this.problem = ""; cx.notify(); });
    this.whenInput.on("submit", (_e, cx) => this.save(cx));
    this.find = InputState.new({ placeholder: "Find a space" });
    this.find.on("change", (_e, cx) => { this.query = this.find.value(); this.at = this.firstHit(); cx.notify(); });
    this.find.on("submit", (_e, cx) => { this.pick(this.rows().filter((r) => r.s)[this.at]?.s, cx); });
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(50, () => this.draft.focus());
    this.agents = this.installed(shared(KNOWN)?.[""] ?? []);
    cx.spawn(async (cx) => {
      try {
        const list = this.installed(await knownAgents());
        if (list.length) { this.agents = list; cx.notify(); }
      } catch {}
    });
  }

  dated(at) {
    const d = new Date(at), two = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${lib.automations.clock(at)}`;
  }

  installed(list) {
    return (list ?? []).filter((a) => a.installed && a.agent);
  }

  agent() {
    return this.agents.find((a) => a.key === this.agentKey) ?? { key: this.agentKey, name: this.agentKey === DEFAULT_AGENT ? "Claude Code" : this.agentKey };
  }

  close() {
    closeOverlay(props().overlay);
  }

  firstRun(now) {
    return lib.automations.firstRun(this.every, this.when, this.day, now);
  }

  // The tree: a row per workspace ({ ws }) and under it its spaces ({ s, depth }), with the parents of
  // what the filter matches.
  rows() {
    const want = fold(this.query.trim());
    return lib.spaces.workspaces().flatMap((ws) => {
      const list = lib.spaces.spacesIn(ws), tree = lib.spaces.treeOf(list);
      const hits = new Set(tree.filter((x) => fold(`${x.s.name}`).includes(want)).flatMap((x) => [x.s, ...lib.spaces.ancestorsOf(x.s, list)]).map((s) => s.id));
      const mine = tree.filter((x) => hits.has(x.s.id));
      return mine.length ? [{ ws }, ...mine] : [];
    });
  }

  // The space a filter highlights: one whose name starts with the text, else one that holds it.
  firstHit() {
    const want = fold(this.query.trim());
    const names = this.rows().filter((r) => r.s).map((r) => fold(r.s.name));
    const starts = names.findIndex((n) => n.startsWith(want));
    return Math.max(0, want ? (starts >= 0 ? starts : names.findIndex((n) => n.includes(want))) : 0);
  }

  setPicking(open, cx) {
    this.picking = open;
    this.query = "";
    this.find.set_value("");
    this.at = open ? Math.max(0, this.rows().filter((r) => r.s).findIndex((r) => r.s.id === this.space?.id)) : 0;
    cx.notify();
    cx.timer.after(30, () => (open ? this.find : this.draft).focus());
  }

  pick(s, cx) {
    if (s) this.space = s;
    this.setPicking(false, cx);
  }

  improve(cx) {
    if (this.saving || this.picking) return;
    const every = lib.automations.EVERY.find(([key]) => key === this.every)?.[1] ?? "";
    this.improver.start(cx, { text: this.text, kind: "automation", after: this.after, folder: this.space?.folder ?? "", when: `${every} ${this.when}`.trim() });
  }

  save(cx) {
    if (this.saving || this.picking || this.improver.busy) return;
    const now = Date.now(), prompt = this.text.trim(), at = this.firstRun(now);
    const stop = (why) => { this.problem = why; cx.notify(); };
    if (!prompt) return stop("Write what it has to do.");
    if (at === null) return stop(this.every ? 'Write a time, like "09:00".' : 'Write a time, like "09:00", or a date and time, like "2026-12-17 09:00".');
    if (at <= now) return stop("That time has passed.");
    if (!this.space) return stop("Pick the space it runs in.");
    const agent = this.agent(), claude = agent.key === DEFAULT_AGENT;
    const fields = {
      ...(this.was ? { id: this.was.id, ...(prompt === this.was.prompt ? { title: this.was.title } : {}) } : {}),
      prompt, at, every: this.every || "once", cwd: this.space.folder, agent: agent.key, agentRun: claude ? null : agent.run ?? null,
      model: claude ? this.model : "", silent: this.after === "silent", notify: this.after !== "wait", browser: this.browser,
      keepOpen: claude && this.keepOpen,
    };
    this.saving = true;
    this.problem = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const made = await lib.automations.save(fields);
        notify({ title: this.was ? "Automation changed" : "Automation created", body: `${made.title}\n${lib.automations.whenText(at, Date.now())}`, level: "success", icon: "mods/automations/icons/zap.svg", action: { name: "layout.select", args: { stack: "work-stack", child: "automations" } } });
        this.close();
      } catch (e) {
        this.saving = false;
        stop(String(e?.message ?? e));
      }
    });
  }

  key(e, cx) {
    const k = e.key;
    if (k === "escape") {
      if (this.picking) this.setPicking(false, cx);
      else this.close();
    } else if (this.picking && (k === "up" || k === "down")) {
      const n = this.rows().filter((r) => r.s).length;
      this.at = n ? (this.at + (k === "down" ? 1 : n - 1)) % n : 0;
      cx.notify();
    } else return;
    cx.stop_propagation();
  }

  // ---------- drawing ----------

  chip(t, id, on, label, action, mark = null) {
    return h_flex().id(id).h(28).px(10).gap(7).items_center().rounded(7).border(1).flex_none().text_size(12.5)
      .border_color(on ? t.accent : t.border).text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected))
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { action(cx); this.problem = ""; cx.notify(); })
      .when(Boolean(mark), (el) => el.child(mark)).child(label);
  }

  section(t, label, ...rows) {
    return h_flex().gap(12).items_start()
      .child(div().w(70).flex_none().pt(6).text_size(11.5).text_color(t.dim).child(label))
      .child(v_flex().flex_1().min_w(0).gap(8).children(rows.filter(Boolean)));
  }

  chips(...list) {
    return h_flex().gap(6).flex_wrap().items_center().children(list.flat());
  }

  field(t, input) {
    return input.px(12).rounded(8).border(1).border_color(t.input).bg(t.background).text_size(13.5).text_color(t.foreground);
  }

  tree(t) {
    let i = -1;
    const rows = this.rows();
    return v_flex().gap(6).p(8).rounded(9).border(1).border_color(t.border).bg(t.background)
      .child(this.field(t, Input.new(this.find).h(32).items_center()))
      .child(div().relative()
        .child(v_flex().id("ca-tree").max_h(250).overflow_y_scroll().gap(1).children(rows.map((r) => {
          if (r.ws) return h_flex().flex_none().pt(6).px(8).gap(7).items_center().text_size(11).font_semibold().text_color(t.dim).child(lib.spaces.workspaceBadge(r.ws, 16, t)).child(r.ws.name);
          i++;
          const on = i === this.at;
          return h_flex().id(`ca-sp-${r.s.id}`).flex_none().h(30).pr(8).pl(8 + 20 * r.depth).gap(9).items_center().rounded(6).text_size(12.5).text_color(t.foreground).when(on, (el) => el.bg(t.selected))
            .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(r.s.folder).on_click((_e, cx) => this.pick(r.s, cx)).child(lib.spaces.spaceMark(r.s, r.depth, t)).child(div().min_w(0).truncate().child(r.s.name));
        })).when(!rows.length, (el) => el.child(div().p(8).text_size(12).text_color(t.muted).child("No open space matches."))))
        .child(Scrollbar.vertical("ca-tree").absolute().inset_0()));
  }

  render() {
    const t = theme();
    if (this.waiting) return div().w_full().h(160).bg(t.popover);
    const now = Date.now(), at = this.firstRun(now), agent = this.agent();
    const says = at === null ? "Not a time yet." : at <= now ? "That time has passed."
      : `First run: ${lib.automations.whenText(at, now)}${this.every ? `, then ${{ hour: "every hour", day: "every day", weekdays: "every weekday", week: `every ${lib.automations.DAYS[this.day]}` }[this.every]}` : ""}.`;
    const mark = (a) => (a.icon ? (a.tint ? svg(a.icon).size(14).flex_none().text_color(t.muted) : image(a.icon).size(14).flex_none()) : null);
    const agents = this.agents.some((a) => a.key === agent.key) ? this.agents : [agent, ...this.agents];
    const depth = this.space?.id ? lib.spaces.ancestorsOf(this.space, lib.spaces.allSpaces()).length : 0;
    const button = (id, label, solid, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8).border(1).border_color(solid ? t.solid : t.input).bg(solid ? t.solid : t.raised)
      .text_color(solid ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => action(cx)).child(label);
    return v_flex().id("create-automation").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx)).w_full().p(20).gap(15).bg(t.popover).text_size(13).text_color(t.foreground)
      .child(h_flex().gap(9).items_center().child(svg("mods/automations/icons/zap.svg").size(15).flex_none().text_color(t.accent))
        .child(div().text_size(14).font_semibold().child(this.was ? "Edit automation" : "New automation")).child(div().flex_1()).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(v_flex().gap(6)
        .child(h_flex().items_center().child(div().flex_1().text_size(11.5).text_color(t.muted).child("What it has to do"))
          .child(this.improver.button(t, Boolean(this.text.trim()) && !this.saving, (cx) => this.improve(cx))))
        .child(div().relative().child(this.field(t, Textarea.new(this.draft).w_full().py(9))).child(this.improver.cover(t) ?? div())))
      .child(this.section(t, "When",
        this.chips(lib.automations.EVERY.map(([key, name]) => this.chip(t, `ca-every-${key || "once"}`, this.every === key, name, () => { this.every = key; }))),
        this.every === "week" ? this.chips(WEEK.map((d) => this.chip(t, `ca-day-${d}`, this.day === d, lib.automations.DAYS[d], () => { this.day = d; }))) : null,
        h_flex().gap(10).items_center().child(div().text_size(12).text_color(t.muted).child(this.every === "hour" ? "from" : "at"))
          .child(this.field(t, Input.new(this.whenInput).h(32).w(this.every ? 90 : 190).items_center()))
          .child(div().id("ca-says").flex_1().min_w(0).text_size(12).text_color(at !== null && at > now ? t.muted : t.blocked).child(says))))
      .child(this.section(t, "Where",
        this.chips(this.chip(t, "ca-where", this.picking, this.space?.name ?? "Pick a space", (cx) => this.setPicking(!this.picking, cx), this.space ? lib.spaces.spaceMark(this.space, depth, t) : null)
          .child(svg("mods/workspace-chrome/chevron-down.svg").size(10).flex_none().text_color(t.muted))),
        this.picking ? this.tree(t) : null))
      .child(this.section(t, "Agent", this.chips(agents.map((a) => this.chip(t, `ca-agent-${a.key}`, a.key === agent.key, a.name, () => { this.agentKey = a.key; }, mark(a)))),
        agent.key === DEFAULT_AGENT ? null : div().text_size(12).text_color(t.muted).child("Only Claude's answers are kept here: this one's is in its tab.")))
      .when(agent.key === DEFAULT_AGENT, (el) => el.child(this.section(t, "Model", this.chips(MODELS.map(([key, name]) => this.chip(t, `ca-model-${key || "default"}`, this.model === key, name, () => { this.model = key; }))))))
      .child(this.section(t, "After it runs",
        this.chips(lib.automations.AFTER.map(([key, name]) => this.chip(t, `ca-after-${key}`, this.after === key, name, () => { this.after = key; }))),
        div().id("ca-after").text_size(12).text_color(t.muted).child(`${lib.automations.AFTER.find(([key]) => key === this.after)[2]} It always tells you when it fails or needs you.`)))
      // Another agent's tab always stays: only Claude says when it is done.
      .when(agent.key === DEFAULT_AGENT, (el) => el.child(this.section(t, "Session",
        this.chips([[false, "Closes when done"], [true, "Stays open"]].map(([on, name]) => this.chip(t, `ca-keep-${on ? "open" : "close"}`, this.keepOpen === on, name, () => { this.keepOpen = on; }))),
        div().id("ca-keep").text_size(12).text_color(t.muted).child(this.keepOpen
          ? "The agent stays in its tab when it is done, for you to go on with it."
          : "Its tab closes when it is done; its answer stays here. It stays open when it fails or needs you."))))
      .child(this.section(t, "Browser", this.chips(this.chip(t, "ca-zen", this.browser, this.browser ? "Uses Zen" : "Doesn't use Zen", () => { this.browser = !this.browser; })),
        this.browser ? div().text_size(12).text_color(t.muted).child("Zen is one window: automations that use it go one at a time.") : null))
      .when(Boolean(this.problem || this.improver.problem), (el) => el.child(div().id("ca-problem").text_size(12).text_color(t.blocked).child(this.problem || this.improver.problem)))
      .child(h_flex().gap(8).pt(12).items_center().border_t(1).border_color(t.border)
        .child(h_flex().flex_1().gap(14).text_size(11).text_color(t.muted)
          .when(Boolean(this.saving), (el) => el.child(h_flex().gap(8).child(div().text_color(t.accent).child(div().frames(SPINNER, 90))).child(this.was ? "Saving…" : "Naming it…")))
          .when(!this.saving, (el) => el.child("↵ save").child("Shift+↵ new line").child("Alt+I improve")))
        .child(button("ca-cancel", "Cancel", false, () => this.close()))
        .child(button("ca-save", this.was ? "Save" : "Create", true, (cx) => this.save(cx))));
  }
}
