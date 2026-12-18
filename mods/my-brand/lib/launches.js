// The tasks being started from the New task dialog (mods/create-task). Each runs scripts/create-task.mjs,
// which appends one JSON line per step to a log. my-brand runs the loop here, since its bar always shows:
// an exec started from a view that goes away never settles, and this one stays. The loop starts each run,
// follows its log and publishes them all in shared "launches", which the status bar (my-status, beside
// "commands") and the list that opens above it (task-launch, props { list: true }) draw. The end of a run
// comes from the script's stdout, or from its log when the exec was stranded (my-brand reloaded).
// A run that is done shows a moment and goes; one that asks (the branch exists), finds a worktree with the
// branch or fails stays until the person closes it from the list.
import { exec, readTextFile, notify, setShared, openOverlay, closeOverlay, layout, settings, checking } from "herdr";

const POLL_MS = 150;
// A run done shows this long before it goes; one with no word from the script this long has failed.
const HOLD_DONE = 2500, GIVE_UP = 15 * 60_000;
// The list's cards: their width, a running card's height, the gap between two and the list's padding.
export const CARD_W = 360, CARD_H = 98, GAP = 8, PAD = 8;
export const OUTPUT_LINES = 6, LINE_H = 15;
const STATUS = "status", HINT = "status-hint";

// One loop per VM: the last start owns it. The runs outlast a reload of the code.
const memo = globalThis[Symbol.for("herdr.launches.v1")] ??= { runs: {}, owner: null, list: null, closed: 0, said: "" };
// Two runs started in the same millisecond still get their own id.
let seq = 0;

const lines = (text) => String(text ?? "").split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const ends = (e) => e.done || e.error || e.ask || e.exists;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// `spec`: { args, log, title, stage, ws: { id, name, icon, style, color }, space: { id, name, depth, path, branch } }.
// Returns the run's id.
export function start(spec) {
  const id = `run-${Date.now()}-${++seq}`;
  memo.runs[id] = { ...spec, id, order: Date.now() };
  begin(memo.runs[id]);
  publish();
  return id;
}

// The runs, oldest first, as the bar and the list draw them.
export const list = () => Object.values(memo.runs).sort((a, b) => a.order - b.order);
export const get = (id) => memo.runs[id];

// The branch exists: open a worktree on it.
export function retry(id) {
  const r = memo.runs[id];
  if (!r) return;
  r.args = [...r.args, "--existing"];
  begin(r);
  publish();
}

export function drop(id) {
  delete memo.runs[id];
  publish();
  syncList();
}

// The last lines of a failure's output.
export const output = (r) => String(r.result?.error?.output ?? "").split(/\r?\n/).filter((l) => l.trim()).slice(-OUTPUT_LINES);

// A run starting (again): the loop runs the script at its next look.
function begin(r) {
  Object.assign(r, { phase: "running", label: "Starting…", since: Date.now(), result: null, started: false, skip: null, ended: null });
}

function finish(r, last) {
  if (r.phase !== "running") return;
  r.result = last;
  r.phase = last.done ? "done" : last.ask ? "ask" : last.exists ? "exists" : "error";
  r.ended = Date.now();
  if (last.done?.warnings?.length) notify({ title: "Task started, with warnings", body: last.done.warnings.join("\n"), level: "warning", timeout: 12000 });
}

// What this attempt wrote to the log: a run again with --existing appends to the same log.
async function logged(r) {
  try {
    const all = lines(await readTextFile(r.log));
    r.skip ??= all.length;
    return all.slice(r.skip);
  } catch {
    r.skip ??= 0;
    return [];
  }
}

async function execute(r) {
  await logged(r);
  let events;
  try {
    const out = await exec("node", r.args, { timeout: 600000 });
    events = lines(out.stdout);
    if (!events.some(ends)) events.push({ error: { label: r.label, output: out.stderr || out.stdout || `exit ${out.code}` } });
  } catch (error) {
    events = [{ error: { label: r.label, output: String(error) } }];
  }
  finish(r, events.filter(ends).at(-1));
}

function publish() {
  const view = list().map(({ id, title, stage, ws, space, phase, label, result }) => ({ id, title, stage, ws, space, phase, label, result }));
  const said = JSON.stringify(view);
  if (said === memo.said) return;
  memo.said = said;
  setShared("launches", view);
}

export function startLaunches(cx) {
  if (checking()) return;
  const me = {};
  memo.owner = me;
  cx.spawn(async (cx) => {
    while (memo.owner === me) {
      await cx.sleep(POLL_MS);
      for (const r of list()) {
        if (r.phase === "running" && !r.started) {
          r.started = true;
          cx.spawn(() => execute(r));
        }
        if (r.phase === "running") {
          const events = await logged(r);
          const steps = events.filter((e) => e.label && e.step), end = events.filter(ends).at(-1);
          if (steps.length && r.phase === "running") r.label = steps.at(-1).label;
          if (end) finish(r, end);
          else if (Date.now() - r.since > GIVE_UP) finish(r, { error: { label: r.label, output: "create-task.mjs gave no answer." } });
        }
        if (r.phase === "done" && Date.now() - r.ended > HOLD_DONE) delete memo.runs[r.id];
      }
      publish();
      syncList();
    }
  });
}

// ---------- where things are on screen (script px) ----------

function screen() {
  let view = { width: 1600, height: 900 };
  try { view = globalThis.window.viewport_size(); } catch {}
  const zoom = settings().zoom ?? 1;
  return { zoom, wide: view.width / zoom, high: view.height / zoom, bar: find(layout(), STATUS)?.size?.px ?? 28 };
}

// Where the bar's item is: at the left of the block that ends the status bar (status-hint).
export function barItem() {
  const { wide, high, bar } = screen();
  const block = find(layout(), HINT)?.size?.px ?? 110;
  return { x: wide - block + 4, y: high - bar + 4, w: 180, h: bar - 8 };
}

// A card's height in the list: what a run that needs the person says takes room.
export function cardHeight(r) {
  if (r.phase === "ask") return CARD_H + 64;
  if (r.phase === "exists") return CARD_H + 80;
  if (r.phase === "error") return CARD_H + 62 + output(r).length * LINE_H;
  return CARD_H;
}
const listHeight = (runs) => 2 * PAD + runs.reduce((sum, r) => sum + cardHeight(r), 0) + (runs.length - 1) * GAP;
const shape = (runs) => runs.map((r) => `${r.id}:${cardHeight(r)}`).join("+");

// ---------- the list above the bar's item ----------

function openList() {
  const runs = list();
  if (!runs.length) return;
  const { zoom, wide, high, bar } = screen(), height = listHeight(runs), width = CARD_W + 2 * PAD;
  const at = { x: Math.max(8, wide - width - 6), y: Math.max(8, high - bar - height - 2) };
  const old = memo.list;
  memo.list = { shape: shape(runs), overlay: openOverlay({ mod: "task-launch", kind: "popup", frame: "none", width, height, at: { x: at.x * zoom, y: at.y * zoom }, props: { list: true } }) };
  if (old) closeOverlay(old.overlay);
}

function closeList() {
  if (memo.list) closeOverlay(memo.list.overlay);
  memo.list = null;
}

// A click on the bar's item, pressed at `when`: closes the list when it was open until that press (still
// open, or closed by the press itself, since a press beside a popup closes it), else opens it.
export function toggleList(when) {
  if (memo.list) closeList();
  else if (memo.closed < when - 50) openList();
}

// The list's view closed (Esc, a click beside it, or here).
export function listClosed(overlay) {
  if (memo.list?.overlay !== overlay) return;
  memo.list = null;
  memo.closed = Date.now();
}

// The open list follows the runs: gone with the last one, opened again when its height changes.
function syncList() {
  if (!memo.list) return;
  const runs = list();
  if (!runs.length) closeList();
  else if (shape(runs) !== memo.list.shape) openList();
}
