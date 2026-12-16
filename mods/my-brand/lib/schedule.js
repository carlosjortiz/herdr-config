// What starts the scheduled tasks (`board schedule`): a look at the board every half minute, and when a
// backlog task is due, scripts/scheduled-tasks.mjs, which fires and starts each one. my-brand runs it,
// since its bar always shows: tasks start while herdr is open, and one that came due while it was closed
// starts when it opens. Each start, or what stopped it, is a notification.
import { exec, appHome, notify, checking } from "herdr";
import { boardRead } from "./board-client.js";

const LOOK_EVERY = 30_000;
const ICON = "mods/workspace-chrome/clock.svg";

// One loop per VM: the last start owns it, and an older one (a reloaded build's) stops at its next step.
const loop = globalThis[Symbol.for("herdr.schedule.v1")] ??= { owner: null };

const events = (text) => String(text ?? "").split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

// ---------- a schedule in words (the anchor's cards, the task dialogs) ----------

// How often, as `board schedule --every` names it ("" = once), and as the dialogs say it.
export const EVERY = [["", "Once"], ["hour", "Hourly"], ["day", "Daily"], ["weekdays", "Weekdays"], ["week", "Weekly"]];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n) => String(n).padStart(2, "0");

// A time as a person reads it from `now`: "Today 09:00", "Tomorrow 09:00", "Thu Dec 17, 09:00".
export function whenText(at, now) {
  const d = new Date(at), n = new Date(now);
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 86400000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days === -1) return `Yesterday ${time}`;
  return `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() === n.getFullYear() ? "" : ` ${d.getFullYear()}`}, ${time}`;
}

// A schedule in one line: when it starts next and how often. One that is due starts within the minute.
export function label(schedule, now) {
  const every = EVERY.find(([key]) => key === (schedule.every ?? ""))?.[1].toLowerCase();
  return (schedule.at <= now ? "Starting…" : whenText(schedule.at, now)) + (schedule.every ? ` · ${every}` : "");
}

// A time as its field holds it, and as `board schedule --at` reads it: "2026-12-17 09:00".
export function fieldText(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

// What a person typed, in local time: "09:00" (today, or tomorrow when that has passed) or
// "2026-12-17 09:00". null when it is neither. Kept in step with timeOf in board's lib/model.js.
export function parseWhen(text, now) {
  const value = String(text ?? "").trim();
  const clock = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (clock) {
    if (Number(clock[1]) > 23 || Number(clock[2]) > 59) return null;
    const d = new Date(now);
    d.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  const full = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/.exec(value);
  if (!full) return null;
  const [y, mo, day, h, mi] = full.slice(1).map(Number);
  const d = new Date(y, mo - 1, day, h, mi, 0, 0);
  return d.getMonth() === mo - 1 && d.getDate() === day && h < 24 && mi < 60 ? d.getTime() : null;
}

// ---------- the loop ----------

export const isDue = (task, now) => task.stage === "backlog" && Boolean(task.schedule) && task.schedule.at <= now;

async function tick() {
  const board = await boardRead("agents", { cwd: "*" });
  if (!(board.tasks ?? []).some((t) => isDue(t, Date.now()))) return;
  const r = await exec("node", [`${appHome()}/scripts/scheduled-tasks.mjs`], { timeout: 900_000 });
  for (const e of events(r.stdout)) {
    if (e.started) notify({ title: "Scheduled task started", body: `#${e.started.task} ${e.started.title}`, level: "success", icon: ICON });
    else if (e.failed) notify({ title: `Scheduled task #${e.failed.task} did not start`, body: `${e.failed.title}\n${e.failed.output}`, level: "error", icon: ICON, timeout: 20000 });
  }
  if (r.code !== 0) console.log(`schedule: scheduled-tasks.mjs exit ${r.code}: ${r.stderr}`);
}

export function startSchedule(cx) {
  if (checking()) return;
  const me = {};
  loop.owner = me;
  cx.spawn(async (cx) => {
    while (loop.owner === me) {
      try {
        await tick();
      } catch (e) {
        console.log(`schedule: ${e?.message ?? e}`);
      }
      await cx.sleep(LOOK_EVERY);
    }
  });
}
