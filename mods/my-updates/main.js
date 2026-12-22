// The agents, in the status bar after its machine, branch and agent count: one icon per installed
// coding agent (Claude Code, Codex, Antigravity, Pi, HyperFrames, GitHub Copilot), with a dot when it has a newer
// version to get, and beside it what is used of its plan when the agent tells: Claude Code's and Codex's 5-hour and weekly limits,
// HyperFrames' credits. Pi has no plan of its own (it runs on another provider's), and Antigravity's
// `agy usage --json` is refused for this account's location; its card says why when a read fails.
// GitHub Copilot shows before it is installed too, and its card then has Install.
// Nothing updates by itself. A click on an icon floats a card over the work area, its foot on the
// status bar: the version installed, the one to get and the download as it goes, and each limit with
// what is used and when it resets. Another click on the icon, one beside the card or Esc closes it.
// The card's buttons stand right of the versions, icons only, each named by its tooltip. Update
// starts that agent's update, each on its own. While it
// downloads the card has Cancel, which drops what was downloaded, and for the big binaries
// Pause, which keeps it for Resume. One started here that fails turns its icon's dot red and says why in the card, until its
// "Got it" is pressed or "Try again" is, which goes on from what it had downloaded. An update that
// failed any other way says nothing.
//
// updater.mjs does the work, run by node: `check` here every three hours, and `update <id>` in a
// terminal of its own (update-<id>), since a download outlasts exec's ten minutes. It writes
// data/my-updates/status.json and job-<id>.json; a loop here reads them into shared "updates.state"
// for the bar and the card, which is this same mod opened with props { card: <id> }.
// Claude Code gives its 5-hour and weekly limits to its statusline: ~/.claude/statusline.sh keeps its last
// input in data/my-updates/claude-statusline.json, read by the same loop. The weekly limit it keeps for one
// model (Fable) and the others' limits come from `updater.mjs limits`, run every ten minutes, in limits.json.

import { View, div, image, svg, PathBuilder } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, exec, hc, appHome, readTextFile, terminals, shared, setShared, props, openOverlay, closeOverlay, notify, checking, layout, settings } from "herdr";
import { AGENTS, cards, rows, until, megabytes, grouped } from "./versions.js";

const STATUS = "status";
const CHECK_EVERY = 3 * 60 * 60_000, LIMITS_EVERY = 10 * 60_000;
// The bar: each icon's button, the gap between two, and the block's padding left and right.
const ICON = 22, GAP = 4, PAD = 8;
// While it downloads, the card's ring (where Update was): its size and line, and the megabytes under it.
const RING = 40, RING_LINE = 3.5, RING_LABEL = 14, RING_ROW = RING + 3 + RING_LABEL;
const CARD_W = 288, CARD_H = { current: 58, available: 104, running: 58 - 28 + RING_ROW, paused: 58 - 28 + RING_ROW, failed: 134 };
// A limit's row in the card, the gap between two, and the gap above them; in the bar, a character's width.
// LIMITS_FOOT: room under the limits, whose last line would else sit on the card's edge.
const LIMIT_H = 27, LIMIT_GAP = 10, CARD_GAP = 12, CHAR = 5.9, WHY_H = 18, LIMITS_FOOT = 8;

// One loop and one card per VM: the last copy started owns the loop (a reloaded build's older loop
// stops at its next step), and the card open is known here, so a reload can close it.
// `closed`: the card that closed last and when. A press on its icon closes the popup before the icon
// sees the click, which must not open it again.
const memo = globalThis[Symbol.for("herdr.my-updates.v1")] ??= { owner: null, card: null, checking: false, was: {}, closed: null };

const data = () => `${appHome()}/data/my-updates`;
const updater = () => `${appHome()}/mods/my-updates/updater.mjs`;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

async function readJson(path) {
  try {
    const text = await readTextFile(path);
    return text ? JSON.parse(text) : null;
  } catch {
    return null; // caught between two writes: the next read has it
  }
}

async function check() {
  if (memo.checking) return;
  memo.checking = true;
  try { await exec("node", [updater(), "check"], { timeout: 180_000 }); } catch {}
  memo.checking = false;
}

async function readLimits() {
  if (memo.limiting) return;
  memo.limiting = true;
  try { await exec("node", [updater(), "limits"], { timeout: 120_000 }); } catch {}
  memo.limiting = false;
}

// Say once how an update ended: it went on in a terminal nobody watches.
function tell(jobs) {
  for (const agent of AGENTS) {
    const job = jobs[agent.id], was = memo.was[agent.id];
    memo.was[agent.id] = job?.state ?? null;
    if ((was !== "downloading" && was !== "installing") || !job?.bar) continue;
    if (job?.state === "done") notify({ title: `${agent.name} ${job.from ? "updated" : "installed"}`, body: job.from ? `${job.from} → ${job.to}` : job.to, level: "success" });
    else if (job?.state === "failed") notify({ title: `${agent.name} didn't ${job.from ? "update" : "install"}`, body: job.error || "It failed", level: "error" });
  }
}

function start(cx) {
  if (checking()) return;
  const me = {};
  memo.owner = me;
  cx.spawn(async (cx) => {
    while (memo.owner === me) {
      const status = await readJson(`${data()}/status.json`);
      const jobs = {};
      for (const { id } of AGENTS) jobs[id] = await readJson(`${data()}/job-${id}.json`);
      const live = terminals().filter((t) => t.state === "live" && t.name).map((t) => t.name);
      if (memo.owner !== me) return;
      tell(jobs);
      const told = await readJson(`${data()}/limits.json`);
      // Claude Code's two windows are newer in its statusline; the limit of one model is only in limits.json.
      const limits = { ...(told?.agents ?? {}), claude: { ...told?.agents?.claude, ...(await readJson(`${data()}/claude-statusline.json`))?.rate_limits } };
      const next = { status, jobs, live, limits, why: told?.errors ?? {} };
      if (JSON.stringify(next) !== JSON.stringify(shared("updates.state") ?? null)) setShared("updates.state", next);
      if (!status || Date.now() - (status.checkedAt ?? 0) > CHECK_EVERY) check();
      if (!told || Date.now() - (told.at ?? 0) > LIMITS_EVERY) readLimits();
      const busy = Object.values(jobs).some((j) => j?.state === "downloading" || j?.state === "installing") || Object.keys(shared("updates.pending") ?? {}).length > 0;
      await cx.sleep(busy ? 1000 : 4000);
    }
  });
}

// The installed agents to show now, each with its card. A click counts as running until the updater's first word (it starts node,
// then asks the agent its version), so the icon answers at once.
function shown() {
  const state = shared("updates.state") ?? {}, now = Date.now();
  const pending = shared("updates.pending") ?? {};
  const list = cards(state.status, state.jobs, state.live ?? [], now, shared("updates.seen") ?? {}).map((c) =>
    c.kind !== "running" && now - (pending[c.id] ?? 0) < 20_000 ? { ...c, kind: "running", phase: "starting", percent: null, downloaded: 0, total: c.size } : c);
  return rows(state.status, list, state.limits, now, state.why);
}

function update(card) {
  if (card.kind === "running") return;
  setShared("updates.pending", { ...(shared("updates.pending") ?? {}), [card.id]: Date.now() });
  hc(["run", "--bg", "--no-parent", "--no-notify", "--rm", "--name", `update-${card.id}`, "node", updater(), "update", card.id, "--bar"])
    .catch((error) => notify({ title: `${card.name} didn't ${card.from ? "update" : "install"}`, body: String(error?.message ?? error), level: "error" }));
}

// In the bar an agent is its icon and what is used of its 5-hour limit, of its weekly one too once over half
// of that is used, or its credits: "5h 63% · 7d 52%", "4,867 cr left". Its card says every limit.
const limitText = (w) => (w.count !== undefined ? `${grouped(w.count)} cr left` : `${w.short} ${w.used}%`);
const itemWidth = (c) => ICON + (c.bar ? Math.ceil((c.bar.map(limitText).join(" · ").length) * CHAR) + 10 : 0);

// What decides a card's height.
const limitHeight = (w) => (w.count !== undefined ? WHY_H : LIMIT_H);
const shape = (c) => `${c.kind}+${(c.quota ?? []).map(limitHeight).join("+")}${c.why ? "+why" : ""}`;
const cardHeight = (c) => CARD_H[c.kind]
  + (c.quota ? CARD_GAP + c.quota.reduce((sum, w) => sum + limitHeight(w), 0) + (c.quota.length - 1) * LIMIT_GAP : 0)
  + (c.why ? CARD_GAP + WHY_H : 0)
  + (c.quota || c.why ? LIMITS_FOOT : 0);
// A limit nearly used up warns, then alarms.
const limitTone = (t, used, rest) => (used >= 90 ? t.blocked : used >= 75 ? t.working : rest);

// Pause an agent's download, or with `discard` cancel it.
function stop(card, discard) {
  const pending = { ...(shared("updates.pending") ?? {}) };
  delete pending[card.id];
  setShared("updates.pending", pending);
  exec("node", [updater(), "stop", card.id, ...(discard ? ["--discard"] : [])], { timeout: 30_000 }).catch(() => {});
}

function closeCard() {
  if (memo.card) closeOverlay(memo.card.overlay);
  memo.card = null;
}

// A click on an agent's icon, pressed at `press.when`: closes its card when it was open until that
// press (still open, or closed by the press itself), else opens it.
function toggleCard(card, press) {
  if (memo.card?.id === card.id) closeCard();
  else if (!(memo.closed?.id === card.id && memo.closed.at >= press.when - 50)) openCard(card, press.at);
}

// Float an agent's card over the work area, centered on `at` (the middle of its place in the bar, in
// window px, from the press on it) as far as the window lets it, its foot on the status bar.
// Window sizes are window px, the layout's and a mod's are script px.
function openCard(card, at) {
  closeCard();
  let view;
  try { view = globalThis.window.viewport_size(); } catch { return; }
  const zoom = settings().zoom ?? 1, height = cardHeight(card);
  const wide = view.width / zoom, bar = find(layout(), STATUS)?.size?.px ?? 28;
  const x = Math.max(8, Math.min(wide - CARD_W - 8, at / zoom - CARD_W / 2));
  const y = view.height / zoom - bar - height - 6;
  memo.card = { id: card.id, shape: shape(card), at, overlay: openOverlay({ mod: "my-updates", kind: "popup", frame: "none", width: CARD_W, height, at: { x: x * zoom, y: y * zoom }, props: { card: card.id } }) };
}

// A ring's arc from the top, clockwise, over `percent` of the circle; the whole circle at 100.
function arc(percent) {
  const r = (RING - RING_LINE) / 2, c = RING / 2;
  const path = PathBuilder.stroke(RING_LINE).move_to(c, c - r);
  if (percent >= 100) return path.arc_to(r, r, 0, false, true, c, c + r).arc_to(r, r, 0, false, true, c, c - r).build();
  const a = (percent / 100) * 2 * Math.PI - Math.PI / 2;
  return path.arc_to(r, r, 0, percent > 50, true, c + r * Math.cos(a), c + r * Math.sin(a)).build();
}

// An agent's mark: in its own colors, or a one-color glyph in `color`.
const mark = (c, size, color) => (c.tint ? svg(c.icon).size(size).flex_none().text_color(color) : image(c.icon).w(size).h(size).flex_none());

const SAYS = {
  current: "Up to date",
  available: "Update available",
  starting: "Starting…",
  downloading: "Downloading…",
  installing: "Installing…",
  paused: "Paused",
  failed: "Didn't update",
};
// The same of an agent not installed yet.
const SAYS_NEW = { available: "Not installed", failed: "Didn't install" };

export default class Updates extends View {
  init(_props, cx) {
    if (props()?.card) return;
    closeCard();
    start(cx);
  }

  // The card's copy closes with its popup, also by Esc or a click beside it, which the bar must know.
  close() {
    if (!props()?.card || memo.card?.overlay !== props().overlay) return;
    memo.closed = { id: memo.card.id, at: Date.now() };
    memo.card = null;
  }

  card(t) {
    const c = shown().find((x) => x.id === props().card);
    // Its update ended while it was open: nothing left to say.
    if (!c) return div().size_full();
    const running = c.kind === "running", failed = c.kind === "failed", paused = c.kind === "paused";
    const stoppable = running && c.phase !== "installing";
    const tone = failed ? t.blocked : t.accent;
    const version = (text, on) => div().flex_none().h(22).px(8).flex().items_center().rounded(6).border(1).text_size(12).font_medium()
      .border_color(on ? tone + "40" : t.border).bg(on ? tone + "14" : t.background).text_color(on ? tone : t.muted).child(text ?? "?");
    const track = CARD_W - 2 * 14 - 2;
    const installing = c.phase === "installing";
    const known = (running || paused) && c.percent !== null && c.phase !== "starting";
    const bytes = c.total ? `${megabytes(c.downloaded) || "0 MB"} of ${megabytes(c.total)}` : "";
    // The download as a ring with its percent inside, the megabytes under it; full while it installs.
    const done = installing ? 100 : known ? Math.max(0, Math.min(100, c.percent)) : 0;
    const ring = () => v_flex().flex_none().gap(3).items_center()
      .child(div().relative().size(RING).flex_none().flex().items_center().justify_center()
        .child(globalThis.window.paint_path(arc(100), t.border).absolute().top(0).left(0).size_full())
        .when(done > 0, (el) => el.child(globalThis.window.paint_path(arc(done), paused ? t.muted : tone).absolute().top(0).left(0).size_full()))
        .child(div().text_size(11).font_medium().text_color(t.foreground).child(known || installing ? `${done}%` : "…")))
      .child(div().h(RING_LABEL).flex_none().whitespace_nowrap().text_size(10.5).text_color(t.dim)
        .child(installing ? "Installing" : bytes || "Getting ready"));
    const now = Date.now();
    const limit = (w) => w.count !== undefined
      ? h_flex().h(WHY_H).flex_none().gap(6).items_center().text_size(11.5)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(w.name))
        .child(div().flex_none().font_medium().text_color(t.foreground).child(`${grouped(w.count)} left`))
      : v_flex().h(LIMIT_H).flex_none().justify_between()
      .child(h_flex().gap(6).items_center().text_size(11.5)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(w.name))
        .when(Boolean(w.resets), (el) => el.child(div().flex_none().text_color(t.dim).child(`resets in ${until(w.resets, now)}`)))
        .child(div().flex_none().font_medium().text_color(limitTone(t, w.used, t.foreground)).child(`${w.used} % used`)))
      .child(div().w(track).h(4).flex_none().rounded(2).bg(t.border).overflow_hidden()
        .child(div().h_full().rounded(2).bg(limitTone(t, w.used, t.accent)).w(Math.round((track * w.used) / 100))));
    const hint = c.error;
    // An icon button, named by its tooltip.
    const button = (id, icon, tip, primary, action) => h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(7).border(1)
      .border_color(primary ? t.accent : t.border).bg(primary ? t.accent : t.raised)
      .text_color(primary ? t.accent_foreground : t.muted).cursor_pointer().tooltip(tip)
      .hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover).text_color(t.foreground)))
      .on_click(action)
      .child(svg(`mods/my-updates/${icon}.svg`).size(13).flex_none());
    const cancel = () => button("updates-cancel", "close", "Cancel and drop what was downloaded", false, () => stop(c, true));
    // What can be done now: get it; stop a download, dropping it or keeping it where its agent's
    // goes on from a part; go on with a paused one; and for one that failed, say it was seen (the
    // agent goes back to a plain update to get) or try again.
    const actions = running
      ? (stoppable ? [...(c.resume ? [button("updates-pause", "pause", "Pause", false, () => stop(c, false))] : []), cancel()] : [])
      : paused ? [cancel(), button("updates-go", "play", "Resume", true, () => update(c))]
      : failed ? [button("updates-seen", "check", "Got it", false, () => setShared("updates.seen", { ...(shared("updates.seen") ?? {}), [c.id]: c.job })),
        button("updates-go", "retry", "Try again", true, () => update(c))]
      : [button("updates-go", "download", c.from ? "Update" : "Install", true, () => update(c))];
    // Its own height: a popup takes its content's, and the card was placed by this one.
    return v_flex().id("updates-card").w(CARD_W).h(cardHeight(c)).p(14).gap(12).rounded(10).border(1).border_color(t.border).bg(t.popover ?? t.raised).shadow_lg()
      // While it downloads the name has the ring on its right, the megabytes under it, and its buttons
      // stacked left of it; the versions are gone.
      .child(h_flex().when(running || paused, (el) => el.h(RING_ROW)).gap(10).items_center()
        .child(h_flex().size(28).flex_none().items_center().justify_center().rounded(7).bg(t.background).border(1).border_color(t.border)
          .child(mark(c, 16, t.foreground)))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(13).font_semibold().text_color(t.foreground).child(c.name))
          .child(div().truncate().text_size(11.5).text_color(failed ? t.blocked : running ? t.accent : t.muted).child((!c.from && SAYS_NEW[c.kind]) || SAYS[running ? c.phase : c.kind])))
        .when(c.kind === "current", (el) => el.child(version(c.from, false)))
        .when(c.kind !== "current" && !running && !paused && Boolean(c.size), (el) => el.child(div().flex_none().px(6).py(2).rounded(5).border(1).border_color(t.border)
          .text_size(10.5).text_color(t.muted).child(megabytes(c.size))))
        .when(running || paused, (el) => el.child(v_flex().flex_none().gap(4).children(actions)).child(ring())))
      .when(c.kind !== "current" && !running && !paused, (el) => el.child(h_flex().h(26).gap(8).items_center()
        .when(Boolean(c.from), (el) => el.child(version(c.from, false))
          .child(svg("mods/my-updates/arrow-right.svg").size(13).flex_none().text_color(t.dim)))
        .child(version(c.to, true))
        .child(div().flex_1())
        .child(h_flex().flex_none().gap(6).items_center().children(actions))))
      .when(Boolean(c.quota), (el) => el.child(v_flex().flex_none().gap(LIMIT_GAP).children(c.quota.map(limit))))
      .when(Boolean(c.why), (el) => el.child(div().id("updates-why").h(WHY_H).flex_none().truncate().text_size(11.5).text_color(t.dim).tooltip(c.why).child(`Limits: ${c.why}`)))
      .when(failed, (el) => el.child(div().truncate().text_size(11.5).text_color(t.muted).child(hint)));
  }

  render() {
    const t = theme();
    if (props()?.card) return this.card(t);
    const list = shown();
    // Drop what waited for the updater's first word once it has spoken, or gave it too long.
    const pending = shared("updates.pending") ?? {}, state = shared("updates.state") ?? {};
    const stale = Object.keys(pending).filter((id) => Date.now() - pending[id] > 20_000 || ["downloading", "installing"].includes(state.jobs?.[id]?.state) && (state.jobs[id].at ?? 0) > pending[id]);
    if (stale.length) setShared("updates.pending", Object.fromEntries(Object.entries(pending).filter(([id]) => !stale.includes(id))));
    // The card open follows its agent: gone with it, and opened again when its state, so its height, changes.
    const open = memo.card ? list.findIndex((c) => c.id === memo.card.id) : -1;
    if (memo.card && open < 0) closeCard();
    else if (memo.card && shape(list[open]) !== memo.card.shape) openCard(list[open], memo.card.at);
    const icon = (c) => {
      const running = c.kind === "running", failed = c.kind === "failed", paused = c.kind === "paused";
      const fill = (running || paused) && c.percent !== null ? Math.round(((ICON - 6) * c.percent) / 100) : 0;
      const dot = failed ? t.blocked : c.kind === "available" ? t.accent : null;
      return h_flex().id(`update-${c.id}`).w(itemWidth(c)).h(ICON).flex_none().items_center().rounded(6)
        .when(running, (el) => el.bg(t.accent + "1f")).cursor_pointer().hover((s) => s.bg(t.hover))
        // The press says where the icon is in the window, which the card is placed by; the click doesn't.
        .on_mouse_down("left", (e) => {
          this.press = { when: Date.now(), at: e.bounds && e.local_position ? e.position.x - e.local_position.x + e.bounds.width / 2 : e.position.x };
        })
        .on_click(() => { if (this.press) toggleCard(c, this.press); })
        .child(div().relative().size(ICON).flex_none().flex().items_center().justify_center()
          .child(mark(c, 14, t.foreground))
          // A dot says there is an update to get; red, that the one started here failed.
          .when(Boolean(dot), (el) => el.child(div().absolute().top(2).right(2).size(6).rounded_full().border(1).border_color(t.chrome).bg(dot)))
          .when(running || paused, (el) => el.child(div().absolute().bottom(2).left(3).w(ICON - 6).h(2).rounded(1).bg(paused ? t.border : t.accent + "40")
            .child(div().h_full().rounded(1).bg(paused ? t.muted : t.accent).w(fill).transition("width", { duration: 600, easing: "ease-out" })))))
        .when(Boolean(c.bar), (el) => el.child(h_flex().flex_1().min_w(0).pl(2).gap(4).items_center().whitespace_nowrap().text_size(11).text_color(t.dim)
          .children(c.bar.flatMap((w, i) => [...(i ? [div().flex_none().child("·")] : []),
            div().flex_none().text_color(limitTone(t, w.used, t.muted)).child(limitText(w))]))));
    };
    return h_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(PAD).gap(GAP).items_center().overflow_hidden()
      .children(list.map(icon));
  }
}
