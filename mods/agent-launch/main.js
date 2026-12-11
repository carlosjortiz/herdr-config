import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { theme, spaces, knownAgents, run, closeOverlay, props, shared, setShared } from "herdr";

// Shares the + menu's per-machine cache (same shape: the full, unfiltered list) so the list shows
// before knownAgents() resolves; refreshing it here keeps the next open from showing stale agents.
const KNOWN_CACHE = "new-menu.agents";
const ROW_H = 32;
const HEAD_H = 26;
const SHOWN = 8;
// Explicit heights: the popup gives no definite height, so flex_1 children collapse to 0.
const listHeight = (count) => HEAD_H + Math.max(1, Math.min(count, SHOWN)) * ROW_H;

// Fuzzy score of `q` in `text`; null when the letters don't appear in order.
function fuzzy(q, text) {
  const t = text.toLowerCase();
  let score = 0;
  let at = 0;
  let streak = 0;
  const hits = [];
  for (const ch of q) {
    const i = t.indexOf(ch, at);
    if (i < 0) return null;
    const wordStart = i === 0 || /[\s:.\-_/]/.test(t[i - 1]);
    streak = i === at && hits.length ? streak + 1 : 0;
    score += 1 + (wordStart ? 6 : 0) + streak * 3 - Math.min(i - at, 6) * 0.3;
    hits.push(i);
    at = i + 1;
  }
  return { score: score - text.length * 0.02, hits };
}

export default class AgentLaunch extends View {
  init(_props, cx) {
    const space = spaces().find((s) => s.active);
    this.machine = space?.machine;
    this.agents = (shared(KNOWN_CACHE)?.[this.machine ?? ""] ?? []).filter((a) => a.installed);
    this.loading = true;
    this.failed = false;
    this.query = "";
    this.at = 0;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Type an agent…" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); this.at = 0; cx.notify(); });
    this.input.on("submit", () => this.launch(this.rows()[this.at]?.agent));
    this.input.focus();
    // The popup may take focus after init; refocus the search box like the palette does.
    cx.timer.after(600, () => this.input.focus());
    cx.spawn(async (cx) => {
      try {
        const known = await knownAgents({ on: this.machine });
        setShared(KNOWN_CACHE, { ...shared(KNOWN_CACHE), [this.machine ?? ""]: known });
        this.agents = known.filter((a) => a.installed);
      } catch {
        this.failed = true;
      }
      this.loading = false;
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  launch(agent) {
    if (!agent) return;
    const space = spaces().find((s) => s.active);
    this.close();
    run("tab.new", { name: agent.name, space: space?.id, mod: "session-loader", props: { argv: agent.run, agent: agent.agent ? agent.key : undefined, name: agent.name } });
  }

  rows() {
    const q = this.query.trim().toLowerCase().replace(/\s+/g, "");
    if (!q) return this.agents.map((agent) => ({ agent, hits: [] }));
    return this.agents
      .map((agent) => {
        const byName = fuzzy(q, agent.name);
        const byKey = fuzzy(q, agent.key ?? "");
        const best = byName ?? (byKey && { score: byKey.score - 4, hits: [] });
        return best && { agent, score: best.score, hits: best.hits };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
  }

  title(t, text, hits, on) {
    if (!hits.length) return div().text_color(on ? t.foreground : t.muted).child(text);
    return h_flex().children([...text].map((ch, i) => {
      const hit = hits.includes(i);
      return div().text_color(hit ? t.accent : on ? t.foreground : t.muted).when(hit, (d) => d.font_semibold())
        .child(ch === " " ? " " : ch);
    }));
  }

  render() {
    const t = theme();
    const rows = this.rows();
    this.at = Math.min(this.at, Math.max(0, rows.length - 1));
    const empty = this.loading && !this.agents.length
      ? "Checking installed agents…"
      : this.failed && !this.agents.length
        ? "Could not load agents"
        : this.query ? `No agent matches "${this.query}"` : "No agents installed";
    const key = (label) =>
      div().px(5).rounded(4).border_1().border_color(t.border).bg(t.raised).text_size(11).text_color(t.dim).child(label);
    // The overlay has a fixed height and no frame (mod.json), so the card draws its own frame
    // and sizes to the list; the rest of the overlay stays transparent.
    return v_flex().size_full().child(v_flex()
      .id("agent-launch")
      .track_focus(this.handle)
      .flex_none()
      .w_full()
      .p(18)
      .gap(10)
      .bg(t.popover)
      .border_1()
      .border_color(t.border)
      .rounded(10)
      .shadow_lg()
      .overflow_hidden()
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (k === "down") this.at = Math.min(this.at + 1, rows.length - 1);
        else if (k === "up") this.at = Math.max(this.at - 1, 0);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        h_flex().h(36).flex_none().px(10).gap(10).items_center().rounded(9)
          .border_1().border_color(t.accent).bg(t.background)
          .child(svg("icons/agent.svg").size(16).text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground))
          .child(div().text_size(11).text_color(t.dim).child("Esc")),
      )
      .child(
        v_flex().id("agent-rows").h(listHeight(rows.length)).flex_none().overflow_y_scrollbar()
          .child(h_flex().h(HEAD_H).flex_none().px(14).pb(4).items_end().text_size(11).font_semibold().text_color(t.dim).child("Agents"))
          .children(rows.length
            ? rows.map((r, i) => {
                const on = i === this.at;
                const a = r.agent;
                const icon = a.tint ? svg(a.icon).size(14).text_color(t.foreground) : image(a.icon).size(14);
                return h_flex().id(`agent-${a.key ?? i}`).h(ROW_H).flex_none().mx(6).px(10).gap(10).items_center()
                  .rounded(7).cursor_pointer().text_size(12.8)
                  .when(on, (el) => el.bg(t.selected))
                  .hover((s) => s.bg(t.hover))
                  .on_click(() => this.launch(a))
                  .child(icon)
                  .child(div().flex_1().min_w(0).child(this.title(t, a.name, r.hits, on)))
                  .child(div().text_size(11.5).text_color(t.dim).child("New tab"))
                  .when(on, (el) => el.child(key("Enter")));
              })
            : [div().px(16).py(10).text_size(13).text_color(t.dim).child(empty)]),
      ));
  }
}
