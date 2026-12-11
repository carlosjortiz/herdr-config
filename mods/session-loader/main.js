// A tab that shows a terminal while it loads. Every "new tab" opens it with tab.new {mod}, so the tab
// appears on the click. It starts the program in a pane hidden behind its own (zoomed), then closes
// itself when the program is ready, and the terminal takes over the same tab. Ready means: an agent
// reported its state; a shell (no agent) printed its prompt.
// Props: { agent?, argv?, args?, folder?, name? }. argv runs as given; without it an agent runs as
// new-menu's agent list starts it, plus args; with neither it is the default shell.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, checking, focused, knownAgents, panes, props, run, setShared, shared, terminalRows, theme } from "herdr";

const MOD = "session-loader";
// The agents list new-menu and space-anchor cache per machine ("" = this computer).
const KNOWN = "new-menu.agents";
// Show the terminal even when its agent never reports its state.
const GIVE_UP = 30000;

async function command(key) {
  let list = shared(KNOWN)?.[""];
  if (!list?.length) {
    list = await knownAgents();
    setShared(KNOWN, { ...(shared(KNOWN) ?? {}), "": list });
  }
  return list.find((a) => a.key === key)?.run ?? [key];
}

export default class SessionLoader extends View {
  init(_props, cx) {
    // waiting (for its own pane) -> starting -> loading -> gone; or failed.
    this.state = { kind: "waiting" };
    if (checking()) return;
    this.tick = cx.timer.every(100, (cx) => this.step(cx));
  }

  step(cx) {
    const s = this.state;
    if (s.kind === "waiting") {
      // tab.new focuses the new tab, so the focused loader pane is this copy's; when the person
      // already left it, the only loader pane is.
      const loaders = panes().filter((p) => p.mod === MOD);
      const own = loaders.find((p) => p.focused) ?? (loaders.length === 1 ? loaders[0] : null);
      if (!own) return;
      this.state = { kind: "starting", pane: own.pane, tab: own.tab };
      cx.spawn(async (cx) => this.start(cx));
      cx.notify();
    } else if (s.kind === "loading") {
      const term = panes().find((p) => p.tab === s.tab && p.terminal);
      if (!term) {
        this.fail("The session closed before it opened.", cx);
        return;
      }
      if (Date.now() - s.since > GIVE_UP || this.ready(term.terminal)) this.reveal(term.terminal);
    }
  }

  async start(cx) {
    const { pane, tab } = this.state;
    const p = props() ?? {};
    let argv = p.argv;
    if (!argv && p.agent) {
      try {
        argv = [...(await command(p.agent)), ...(p.args ?? [])];
      } catch (e) {
        this.fail("Could not find how to start " + p.agent + ": " + (e?.message ?? e), cx);
        return;
      }
    }
    // terminal.open places the new pane beside the focused one: focus the loader for it, then give
    // the focus back if the person went elsewhere while the agent list loaded.
    const before = focused();
    run("pane.focus", { pane });
    run("terminal.open", { argv, folder: p.folder, place: "right", name: p.name });
    run("pane.zoom", { pane });
    if (before?.pane && before.pane !== pane) run("pane.focus", { pane: before.pane });
    else run("pane.focus", { pane });
    this.state = { kind: "loading", pane, tab, since: Date.now() };
    cx.notify();
  }

  ready(terminal) {
    if (props()?.agent) return agents().some((a) => a.address === terminal);
    const view = terminalRows(terminal, 0, 128);
    return Boolean(view?.rows.some((r) => r.cells.some((c) => c.text.trim())));
  }

  reveal(terminal) {
    const { pane } = this.state;
    const here = focused()?.pane === pane;
    this.tick.cancel();
    this.state = { kind: "gone" };
    run("pane.close", { pane });
    if (here) run("pane.focus", { terminal });
  }

  fail(message, cx) {
    this.tick.cancel();
    this.state = { kind: "failed", pane: this.state.pane, message };
    cx.notify();
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const s = this.state;
    const failed = s.kind === "failed";
    const what = !p.agent ? "the terminal" : p.agent === "claude" ? "Claude" : p.agent;
    const stage = s.kind === "loading" ? (p.agent ? "Loading the session…" : "Loading the shell…") : "Starting " + what + "…";
    return v_flex().id("session-loader").size_full().items_center().justify_center().gap(14).bg(t.background).text_color(t.foreground)
      .child(failed
        ? svg("mods/session-loader/error.svg").size(48).text_color(t.ansi1)
        : svg("mods/workspace-chrome/spinner.svg").size(28).text_color(t.accent).spin(900))
      .child(v_flex().items_center().gap(4).max_w(480).px(20)
        .child(div().text_size(15).font_semibold().truncate().child(p.name || (p.agent ? "Session" : "Terminal")))
        .when(Boolean(p.folder), (e) => e.child(div().text_size(11.5).text_color(t.dim).truncate().child(p.folder))))
      .child(failed
        ? v_flex().items_center().gap(10)
          .child(div().text_size(12).text_color(t.ansi1).child(s.message))
          .child(h_flex().id("close").h(26).px(10).items_center().rounded(6).border_1().border_color(t.border).text_size(12)
            .cursor_pointer().hover((st) => st.bg(t.hover)).on_click(() => run("pane.close", { pane: s.pane })).child("Close"))
        : div().text_size(12).text_color(t.muted).loop("opacity", { from: 0.35, to: 1, period: 1400 }).child(stage));
  }
}
