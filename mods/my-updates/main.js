// Agent updates, in the status bar left of its palette hint: one icon per coding agent (Claude Code,
// Antigravity, Pi, HyperFrames) that has a newer version to get, and none when all are current.
// Nothing updates by itself. Resting the pointer on an icon floats a card over the work area, its
// foot on the status bar: the version installed, the one to get, and the download as it goes.
// The card's buttons stand right of the versions, icons only, each named by its tooltip. Update
// starts that agent's update, each on its own; a click on an icon in the bar does nothing. While it
// downloads the card has Cancel, which drops what was downloaded, and for the two big binaries
// Pause, which keeps it for Resume. One started here that fails turns its icon's dot red and says why in the card, until its
// "Got it" is pressed or "Try again" is, which goes on from what it had downloaded. An update that
// failed any other way says nothing.
//
// updater.mjs does the work, run by node: `check` here every three hours, and `update <id>` in a
// terminal of its own (update-<id>), since a download outlasts exec's ten minutes. It writes
// data/my-updates/status.json and job-<id>.json; a loop here reads them into shared "updates.state"
// for the bar and the card, which is this same mod opened with props { card: <id> }.

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, exec, hc, appHome, readTextFile, terminals, shared, setShared, props, openOverlay, closeOverlay, notify, checking, layout, settings } from "herdr";
import { AGENTS, cards, megabytes } from "./versions.js";

const BLOCK = "updates", STATUS = "status", HINT = "status-hint";
const CHECK_EVERY = 3 * 60 * 60_000;
// The bar: each icon's button, the gap between two, and the block's padding left and right.
const ICON = 22, GAP = 4, PAD = 8;
const CARD_W = 288, CARD_H = { available: 104, running: 144, paused: 144, failed: 134 };

// One loop and one card per VM: the last copy started owns the loop (a reloaded build's older loop
// stops at its next step), and the card open is known here, so a reload can close it.
// `over`: the pointer is on the card, which then stays though it left the icon.
const memo = globalThis[Symbol.for("herdr.my-updates.v1")] ??= { owner: null, card: null, checking: false, was: {}, over: false };
// The card closes this long after the pointer leaves its icon, time enough to reach the card.
const LINGER = 280;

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

// Say once how an update ended: it went on in a terminal nobody watches.
function tell(jobs) {
  for (const agent of AGENTS) {
    const job = jobs[agent.id], was = memo.was[agent.id];
    memo.was[agent.id] = job?.state ?? null;
    if ((was !== "downloading" && was !== "installing") || !job?.bar) continue;
    if (job?.state === "done") notify({ title: `${agent.name} updated`, body: `${job.from} → ${job.to}`, level: "success" });
    else if (job?.state === "failed") notify({ title: `${agent.name} didn't update`, body: job.error || "It failed", level: "error" });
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
      const next = { status, jobs, live };
      if (JSON.stringify(next) !== JSON.stringify(shared("updates.state") ?? null)) setShared("updates.state", next);
      if (!status || Date.now() - (status.checkedAt ?? 0) > CHECK_EVERY) check();
      const busy = Object.values(jobs).some((j) => j?.state === "downloading" || j?.state === "installing") || Object.keys(shared("updates.pending") ?? {}).length > 0;
      await cx.sleep(busy ? 1000 : 4000);
    }
  });
}

// The cards to show now. A click counts as running until the updater's first word (it starts node,
// then asks the agent its version), so the icon answers at once.
function shown() {
  const state = shared("updates.state") ?? {}, now = Date.now();
  const pending = shared("updates.pending") ?? {};
  return cards(state.status, state.jobs, state.live ?? [], now, shared("updates.seen") ?? {}).map((c) =>
    c.kind !== "running" && now - (pending[c.id] ?? 0) < 20_000 ? { ...c, kind: "running", phase: "starting", percent: null, downloaded: 0, total: c.size } : c);
}

function update(card) {
  if (card.kind === "running") return;
  setShared("updates.pending", { ...(shared("updates.pending") ?? {}), [card.id]: Date.now() });
  hc(["run", "--bg", "--no-parent", "--no-notify", "--rm", "--name", `update-${card.id}`, "node", updater(), "update", card.id, "--bar"])
    .catch((error) => notify({ title: `${card.name} didn't update`, body: String(error?.message ?? error), level: "error" }));
}

const blockWidth = (count) => (count ? 2 * PAD + count * ICON + (count - 1) * GAP : 0);

// What decides a card's height.
const shape = (c) => c.kind;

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
  memo.over = false;
}

// The pointer left the icon or the card: close unless it is on the other by then.
function leave(id, cx) {
  cx.timer.after(LINGER, () => {
    if (memo.card?.id === id && !memo.over && memo.hovered !== id) closeCard();
  });
}

// Float the card of the icon at `index` of `count`: over the work area, centered on its icon as far
// as the window lets it, its foot on the status bar. The bar's hint block stands right of the icons. Window sizes are window px, the layout's and a
// mod's are script px.
function openCard(card, index, count) {
  if (memo.card?.id === card.id && memo.card.shape === shape(card)) return;
  closeCard();
  let view;
  try { view = globalThis.window.viewport_size(); } catch { return; }
  const zoom = settings().zoom ?? 1, height = CARD_H[shape(card)];
  const wide = view.width / zoom, bar = find(layout(), STATUS)?.size?.px ?? 28;
  const center = wide - (find(layout(), HINT)?.size?.px ?? 0) - blockWidth(count) + PAD + index * (ICON + GAP) + ICON / 2;
  const x = Math.max(8, Math.min(wide - CARD_W - 8, center - CARD_W / 2));
  const y = view.height / zoom - bar - height - 6;
  memo.card = { id: card.id, shape: shape(card), overlay: openOverlay({ mod: "my-updates", kind: "window", frame: "none", width: CARD_W, height, at: { x: x * zoom, y: y * zoom }, props: { card: card.id } }) };
}

// An agent's mark: in its own colors, or a one-color glyph in `color`.
const mark = (c, size, color) => (c.tint ? svg(c.icon).size(size).flex_none().text_color(color) : image(c.icon).w(size).h(size).flex_none());

const SAYS = {
  available: "Update available",
  starting: "Starting…",
  downloading: "Downloading…",
  installing: "Installing…",
  paused: "Paused",
  failed: "Didn't update",
};

export default class Updates extends View {
  init(_props, cx) {
    if (props()?.card) return;
    memo.hovered = null;
    closeCard();
    start(cx);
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
    const known = (running || paused) && c.percent !== null && c.phase !== "starting";
    const bar = div().w(track).h(4).flex_none().rounded(2).bg(t.border).overflow_hidden()
      .child(div().h_full().rounded(2).bg(paused ? t.muted : tone).w(known ? Math.round((track * c.percent) / 100) : 0)
        .transition("width", { duration: 600, easing: "ease-out" }));
    const bytes = c.total ? `${megabytes(c.downloaded) || "0 MB"} of ${megabytes(c.total)}` : "";
    const hint = running || paused ? (c.phase === "installing" ? "Putting it in place" : bytes || "Getting ready") : c.error;
    // An icon button, named by its tooltip. The card is a window: a press on one must not drag it.
    const button = (id, icon, tip, primary, action) => h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(7).border(1)
      .border_color(primary ? t.accent : t.border).bg(primary ? t.accent : t.raised)
      .text_color(primary ? t.accent_foreground : t.muted).cursor_pointer().tooltip(tip)
      .hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover).text_color(t.foreground)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action)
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
      : [button("updates-go", "download", "Update", true, () => update(c))];
    // A press here must not drag the card, which is a window.
    return v_flex().id("updates-card").size_full().p(14).gap(12).rounded(10).border(1).border_color(t.border).bg(t.popover ?? t.raised).shadow_lg()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_hover((on, cx) => {
        memo.over = on;
        if (!on) leave(c.id, cx);
      })
      .child(h_flex().gap(10).items_center()
        .child(h_flex().size(28).flex_none().items_center().justify_center().rounded(7).bg(t.background).border(1).border_color(t.border)
          .child(mark(c, 16, t.foreground)))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(13).font_semibold().text_color(t.foreground).child(c.name))
          .child(div().truncate().text_size(11.5).text_color(failed ? t.blocked : running ? t.accent : t.muted).child(SAYS[running ? c.phase : c.kind])))
        .when(!running && !paused && Boolean(c.size), (el) => el.child(div().flex_none().px(6).py(2).rounded(5).border(1).border_color(t.border)
          .text_size(10.5).text_color(t.muted).child(megabytes(c.size)))))
      .child(h_flex().h(26).gap(8).items_center()
        .child(version(c.from, false))
        .child(svg("mods/my-updates/arrow-right.svg").size(13).flex_none().text_color(t.dim))
        .child(version(c.to, true))
        .child(div().flex_1())
        .child(h_flex().flex_none().gap(6).items_center().children(actions)))
      .when(running || paused || failed, (el) => el.child(v_flex().gap(6)
        .when(running || paused, (el) => el.child(bar))
        .child(h_flex().gap(8).items_center().text_size(11.5)
          .child(div().flex_1().min_w(0).truncate().text_color(failed ? t.muted : t.dim).child(hint))
          .when(known, (el) => el.child(div().flex_none().font_medium().text_color(t.foreground).child(`${c.percent} %`))))));
  }

  render() {
    const t = theme();
    if (props()?.card) return this.card(t);
    const list = shown();
    // Drop what waited for the updater's first word once it has spoken, or gave it too long.
    const pending = shared("updates.pending") ?? {}, state = shared("updates.state") ?? {};
    const stale = Object.keys(pending).filter((id) => Date.now() - pending[id] > 20_000 || ["downloading", "installing"].includes(state.jobs?.[id]?.state) && (state.jobs[id].at ?? 0) > pending[id]);
    if (stale.length) setShared("updates.pending", Object.fromEntries(Object.entries(pending).filter(([id]) => !stale.includes(id))));
    const width = blockWidth(list.length);
    if ((find(layout(), BLOCK)?.size?.px ?? 0) !== width) run("layout.resize", { id: BLOCK, px: width });
    // The card open follows its agent: gone with it, and opened again when its state, so its height, changes.
    const open = memo.card ? list.findIndex((c) => c.id === memo.card.id) : -1;
    if (memo.card && open < 0) closeCard();
    else if (memo.card && shape(list[open]) !== memo.card.shape) openCard(list[open], open, list.length);
    const icon = (c, index) => {
      const running = c.kind === "running", failed = c.kind === "failed", paused = c.kind === "paused";
      const fill = (running || paused) && c.percent !== null ? Math.round(((ICON - 6) * c.percent) / 100) : 0;
      return div().id(`update-${c.id}`).relative().size(ICON).flex_none().flex().items_center().justify_center().rounded(6)
        .when(running, (el) => el.bg(t.accent + "1f")).hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          memo.hovered = on ? c.id : memo.hovered === c.id ? null : memo.hovered;
          if (on) openCard(c, index, list.length);
          else leave(c.id, cx);
        })
        .child(mark(c, 14, t.foreground))
        // An icon here already says there is an update: only one that failed gets a dot.
        .when(failed, (el) => el.child(div().absolute().top(2).right(2).size(6).rounded_full().border(1).border_color(t.chrome).bg(t.blocked)))
        .when(running || paused, (el) => el.child(div().absolute().bottom(2).left(3).w(ICON - 6).h(2).rounded(1).bg(paused ? t.border : t.accent + "40")
          .child(div().h_full().rounded(1).bg(paused ? t.muted : t.accent).w(fill).transition("width", { duration: 600, easing: "ease-out" }))));
    };
    return h_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(PAD).gap(GAP).items_center().justify_end().overflow_hidden()
      .children(list.map(icon));
  }
}
