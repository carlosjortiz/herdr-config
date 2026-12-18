// The automations (`board automation`): what says when they run, and the loop that starts them. my-brand
// runs it, since its bar always shows: an automation starts while herdr is open, and one that came due
// while it was closed starts when it opens. The loop looks at the board after each of its changes and
// every half minute; a due automation goes to scripts/automations.mjs, a run that waits for the person is
// counted in shared "automations.waiting" (the button's badge) and comes out of it once, and the tab of a run that
// is done closes, unless its automation keeps it open. The Automations view and dialog use the rest, as lib.automations.
import { exec, appHome, notify, checking, run, setShared, shared, spaces, agents, focused, home } from "herdr";
import { boardRead, onBoardChange } from "./board-client.js";
import { bubble } from "./bubble.js";

const LOOK_EVERY = 30_000;
const ICON = "mods/automations/icons/zap.svg";
const SCRIPT = () => `${appHome()}/scripts/automations.mjs`;
const BOARD = "D:/personal/agent-plugins/board/board.mjs";

// One loop per VM: the last start owns it, and an older one (a reloaded build's) stops at its next step.
const loop = globalThis[Symbol.for("herdr.automations.v1")] ??= { owner: null, starting: false };

const events = (text) => String(text ?? "").split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

// ---------- in words ----------

// How often, as `board automation --every` names it ("" = once), and as the dialog and the view say it.
export const EVERY = [["", "Once"], ["hour", "Hourly"], ["day", "Daily"], ["weekdays", "Weekdays"], ["week", "Weekly"]];
export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n) => String(n).padStart(2, "0");
export const clock = (at) => { const d = new Date(at); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const dayOf = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
export const daysBetween = (a, b) => Math.round((dayOf(b) - dayOf(a)) / 86400000);

// A time as a person reads it from `now`: "Today 09:00", "Tomorrow 09:00", "Fri 18, 09:00", "Jan 5, 09:00".
export function whenText(at, now) {
  const d = new Date(at), days = daysBetween(now, at);
  if (days === 0) return `Today ${clock(at)}`;
  if (days === 1) return `Tomorrow ${clock(at)}`;
  if (days === -1) return `Yesterday ${clock(at)}`;
  if (Math.abs(days) < 7) return `${DAYS[d.getDay()]} ${d.getDate()}, ${clock(at)}`;
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() === new Date(now).getFullYear() ? "" : ` ${d.getFullYear()}`}, ${clock(at)}`;
}

// An automation's rule in a few words: "Weekdays · 09:00", "Mondays · 08:00", "Hourly", "Once".
export function rule(a) {
  const name = EVERY.find(([key]) => key === (a.every ?? ""))?.[1] ?? a.every;
  if (!a.at || a.every === "hour" || !a.every) return name;
  return `${a.every === "week" ? ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"][new Date(a.at).getDay()] : name} · ${clock(a.at)}`;
}

// An answer's first words, with no Markdown marks, for its row and its notification: past a title, which
// says little more than the automation's own.
export function firstLine(markdown) {
  const lines = String(markdown ?? "").split(/\r?\n/).filter((l) => l.trim());
  const line = lines.find((l) => !/^\s*(#|```|\||---)/.test(l)) ?? lines[0] ?? "";
  return line.replace(/^[#>\s-]+/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*`]/g, "").trim().slice(0, 200);
}

// What happens to an automation's answer: [key, name, what it means], as the dialog and the view say it.
export const AFTER = [
  ["notify", "Notify me", "Its answer comes out of the bolt when it is ready, and waits there until you check it."],
  ["wait", "Leave it waiting", "Its answer waits under Waiting for you, with no notification."],
  ["silent", "Silent", "Keeps its answer and waits for nobody."],
];
export const afterOf = (a) => (a.silent ? "silent" : a.notify === false ? "wait" : "notify");

export function took(r) {
  if (!r.endedAt || r.outcome === "skipped") return "";
  const s = Math.max(1, Math.round((r.endedAt - r.startedAt) / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
}

// What a person typed, in local time: "09:00" (today, or tomorrow when that has passed) or
// "2026-12-17 09:00". null when it is neither. Kept in step with timeOf in board's lib/automations.js.
export function parseWhen(text, now) {
  const value = String(text ?? "").trim();
  const c = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (c) {
    if (Number(c[1]) > 23 || Number(c[2]) > 59) return null;
    const d = new Date(now);
    d.setHours(Number(c[1]), Number(c[2]), 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  const full = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/.exec(value);
  if (!full) return null;
  const [y, mo, day, h, mi] = full.slice(1).map(Number);
  const d = new Date(y, mo - 1, day, h, mi, 0, 0);
  return d.getMonth() === mo - 1 && d.getDate() === day && h < 24 && mi < 60 ? d.getTime() : null;
}

// The first time something that repeats `every` runs, from the time typed: a weekly one on weekday
// `day` (0 = Sunday), one on weekdays never on a weekend. null when the time is none.
export function firstRun(every, text, day, now) {
  const at = parseWhen(text, now);
  if (at === null) return null;
  const d = new Date(at);
  if (every === "week") while (d.getDay() !== day) d.setDate(d.getDate() + 1);
  if (every === "weekdays") while ([0, 6].includes(d.getDay())) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// ---------- reading and changing them ----------

export const read = () => boardRead("automations", {});

async function board(...args) {
  const r = await exec("node", [BOARD, "automation", ...args.map(String)], { timeout: 20000 });
  if (r.code !== 0) throw new Error(String(r.stderr || r.stdout || "board did not answer").replace(/^Nothing changed\.\s*/, "").trim());
}
export const change = board;

// Calls `then` after each change of the board, for as long as it runs (start it in cx.spawn).
export const onChange = (then) => onBoardChange(home().replace(/[\\/]+$/, "") + "/.agent-board", then);

// Make an automation, or change the one `fields.id` names: the script names it from its prompt.
export async function save(fields) {
  const r = await exec("node", [SCRIPT(), "--new", JSON.stringify(fields)], { timeout: 90000 });
  const last = events(r.stdout).at(-1);
  if (!last?.made) throw new Error(last?.failed?.output || r.stderr || "the automation was not saved");
  return last.made;
}

// Run one now, whatever its time is.
export async function runNow(id) {
  tell(events((await exec("node", [SCRIPT(), "--run", String(id)], { timeout: 120000 })).stdout));
}

// A diagram of an answer as a picture: { file, width, height } or { error }, undefined until drawDiagram
// is done with it. Each is drawn once per run of herdr.
const diagrams = globalThis[Symbol.for("herdr.automations.diagrams.v2")] ??= { found: new Map(), asked: new Map() };
export const diagram = (source) => diagrams.found.get(source);
export function drawDiagram(source) {
  if (!diagrams.asked.has(source)) diagrams.asked.set(source, (async () => {
    let found;
    try {
      const r = await exec("node", [`${appHome()}/scripts/mermaid.mjs`, source], { timeout: 90000 });
      found = events(r.stdout).at(-1) ?? { error: r.stderr || "no picture" };
    } catch (e) {
      found = { error: String(e?.message ?? e) };
    }
    diagrams.found.set(source, found);
  })());
  return diagrams.asked.get(source);
}

// ---------- the loop ----------

const OPEN = { name: "layout.select", args: { stack: "work-stack", child: "automations" } };

function tell(list) {
  for (const e of list) {
    // A run that failed to start waits for the person, and comes out of the bolt by itself.
    if (e.failed?.run) continue;
    if (e.failed) notify({ title: e.failed.title || "Automation", body: `It did not start: ${e.failed.output}`, level: "error", icon: ICON, action: OPEN, timeout: 20000 });
    else if (e.skipped) notify({ title: e.skipped.title, body: `Skipped this time. ${e.skipped.note}`, level: "info", icon: ICON, action: OPEN });
  }
}

// What a bubble says before the answer's first words, and its icon's color.
const SAYS = { done: ["", null], need: ["Needs you · ", "working"], failed: ["Failed · ", "blocked"] };

// Count the runs that wait, and bring out of the bolt those that started to since the last look: an
// answer when its automation notifies, and always one that failed or needs the person. Those told are
// kept shared, so a restart of herdr neither repeats them nor forgets one that ended meanwhile.
function announce(k) {
  const waiting = k.runs.filter((r) => r.waits);
  if ((shared("automations.waiting") ?? 0) !== waiting.length) setShared("automations.waiting", waiting.length);
  const told = shared("automations.told"), idOf = (r) => `${r.id}:${r.endedAt}`;
  const now = waiting.map(idOf);
  if (JSON.stringify(told) !== JSON.stringify(now)) setShared("automations.told", now);
  if (!Array.isArray(told)) return;
  const items = waiting.filter((r) => !told.includes(idOf(r)) && (r.notify || r.outcome !== "done")).map((r) => {
    const [before, color] = SAYS[r.outcome] ?? SAYS.done;
    return {
      title: k.automations.find((a) => a.id === r.automationId)?.title ?? "Automation",
      body: before + (firstLine(r.result) || r.note || "Its answer is ready"), ...(color ? { color } : {}), show: ["automations.show", r.id],
    };
  });
  bubble({ key: "automations.alert", button: "automations", icon: ICON, toast: ICON, open: OPEN, items });
}

// A run that is done leaves no tab behind, even while its answer waits to be checked: the answer is
// kept in the view, and its session can be resumed from there. One that failed or needs the person keeps
// it until it is checked; an automation that keeps its session open (keepOpen), always. Not the tab on
// screen, nor one whose agent was put to work again.
function closeTabs(k) {
  const kept = new Set(k.automations.filter((a) => a.keepOpen).map((a) => a.id));
  const done = k.runs.filter((r) => r.tab && r.open && !kept.has(r.automationId) && r.outcome !== "running" && (r.outcome === "done" || !r.waits));
  if (!done.length) return;
  const busy = new Set(agents().filter((a) => a.status === "working" || a.status === "blocked").map((a) => a.tab));
  const open = new Set(spaces().flatMap((s) => (s.tabs ?? []).map((x) => x.id)));
  for (const r of done) if (open.has(r.tab) && !busy.has(r.tab) && focused()?.tab !== r.tab) run("tab.close", { id: r.tab });
}

async function look() {
  const k = await read();
  announce(k);
  closeTabs(k);
  for (const r of k.runs.filter((x) => x.lost)) await board("fail", r.id, "--note", "Its session closed, or never came up.");
  if (loop.starting || !k.automations.some((a) => !a.paused && a.at && a.at <= Date.now())) return;
  loop.starting = true;
  try {
    const r = await exec("node", [SCRIPT(), "--due"], { timeout: 600_000 });
    tell(events(r.stdout));
    if (r.code !== 0) console.log(`automations: exit ${r.code}: ${r.stderr}`);
  } finally {
    loop.starting = false;
  }
}

export function startAutomations(cx) {
  if (checking()) return;
  const me = {};
  loop.owner = me;
  loop.starting = false;
  const safely = () => look().catch((e) => console.log(`automations: ${e?.message ?? e}`));
  cx.spawn(async (cx) => {
    while (loop.owner === me) {
      await safely();
      await cx.sleep(LOOK_EVERY);
    }
  });
  cx.spawn(() => onChange(() => { if (loop.owner === me) safely(); }));
}
