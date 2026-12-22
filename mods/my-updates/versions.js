// What the updater (updater.mjs, run by node) and the mod both need: the agents, comparing versions,
// and reading a download's progress. No imports, so both can load it.

// The coding agents the status bar watches, in the order their icons show. Each icon is the agent's
// own mark in its own colors; `tint` marks a one-color glyph, drawn in the theme's text color
// (Pi's is white). `resume`: its download goes on from where it stopped, so it can be paused.
// `install`: shown before it is installed too, to be installed from here.
// hyperframes.svg is the project's favicon (github.com/heygen-com/hyperframes, Apache-2.0).
export const AGENTS = [
  { id: "claude", name: "Claude Code", icon: "icons/claude.svg", resume: true },
  { id: "codex", name: "Codex", icon: "icons/codex.svg", pkg: "@openai/codex" },
  { id: "agy", name: "Antigravity", icon: "icons/antigravity.svg", resume: true },
  { id: "pi", name: "Pi", icon: "icons/pi.svg", tint: true, pkg: "@earendil-works/pi-coding-agent" },
  { id: "copilot", name: "GitHub Copilot", icon: "icons/copilot.svg", tint: true, resume: true, install: true },
  { id: "hyperframes", name: "HyperFrames", icon: "mods/my-updates/hyperframes.svg", pkg: "hyperframes", flags: ["--fetch-timeout=600000"] },
];

// "2.1.346 (Claude Code)" -> "2.1.346"; null when the text holds no version.
export const versionIn = (text) => /\d+(?:\.\d+)+/.exec(String(text ?? ""))?.[0] ?? null;

const parts = (v) => String(v).split(".").map((n) => Number.parseInt(n, 10) || 0);

// Whether version `a` is past `b`, number by number.
export function newer(a, b) {
  if (!a || !b) return false;
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

// Whether `agent` has something to get: a version past the installed one, or, for an agent that can be
// installed from here, any version when it has none.
export const gettable = (agent, installed, latest) => newer(latest, installed) || Boolean(agent.install && latest && !installed);

// The newest release pnpm would install now: `times` is the registry's { version: ISO date }, and
// pnpm's minimumReleaseAge keeps out what was published in the last `minAge` minutes. Pre-releases
// (1.2.0-beta.1) never count. null when none is old enough.
export function pickRelease(times, now, minAge = 0) {
  let best = null;
  for (const [version, at] of Object.entries(times ?? {})) {
    if (!/^\d+(\.\d+)*$/.test(version)) continue;
    const published = Date.parse(at);
    if (!Number.isFinite(published) || now - published < minAge * 60_000) continue;
    if (!best || newer(version, best)) best = version;
  }
  return best;
}

// A pnpm install's download so far, from its ndjson log lines (--reporter=ndjson): the bytes of every
// tarball it fetches. A tarball says its size when it starts and its bytes as they arrive; one too
// small to report bytes counts whole once pnpm has fetched it.
export function pnpmProgress(state, line) {
  let event;
  try { event = JSON.parse(line); } catch { return state; }
  const next = state ?? { sizes: {}, got: {} };
  const id = event.packageId;
  if (event.name === "pnpm:fetching-progress" && id) {
    if (event.status === "started" && event.size) next.sizes[id] = event.size;
    if (event.status === "in_progress") next.got[id] = Math.max(next.got[id] ?? 0, event.downloaded ?? 0);
  } else if (event.name === "pnpm:progress" && id && event.status === "fetched" && next.sizes[id]) next.got[id] = next.sizes[id];
  return next;
}

export function pnpmBytes(state) {
  let total = 0, downloaded = 0;
  for (const [id, size] of Object.entries(state?.sizes ?? {})) {
    total += size;
    downloaded += Math.min(size, state.got[id] ?? 0);
  }
  return { total, downloaded };
}

// GitHub's releases as pickRelease takes them: { version: ISO date }.
export const releaseTimes = (releases) => Object.fromEntries((releases ?? []).filter((r) => !r.draft && !r.prerelease)
  .map((r) => [String(r.tag_name).replace(/^v/, ""), r.published_at]));

// 0..100, whole; null when the total isn't known yet.
export const percent = (downloaded, total) => (total > 0 ? Math.max(0, Math.min(100, Math.floor((downloaded / total) * 100))) : null);

// 315126432 -> "301 MB"; small ones in KB.
export function megabytes(bytes) {
  if (!(bytes > 0)) return "";
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / (1024 * 1024))} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// The plan's limits an agent reports, as the bar and the card say them: [{ key, short, name, used, resets }]
// or null with none. `limits` is Claude Code's statusline `rate_limits`, which the updater gives Codex's
// as too: { five_hour, seven_day }, each { used_percentage, resets_at (epoch seconds) }, either one
// missing at times. `used` is the whole percent spent, as Claude Code's /usage says it; a window whose reset has passed is at 0
// again, and `resets` (ms) is null. An agent that counts credits (HyperFrames: { credits }) gets
// { key: "credits", name, count } instead: how many are left, with no percent and no reset.
// `limits.scoped` are the weekly limits a plan keeps for one model (Claude's Fable), each
// { key, name, used_percentage, resets_at }: they follow the windows, under the model's name.
const WINDOWS = [["five_hour", "5h", "5-hour limit"], ["seven_day", "7d", "Weekly limit"]];
export function quota(limits, now) {
  const out = [];
  const add = (key, short, name, w) => {
    if (!w || !Number.isFinite(w.used_percentage)) return;
    const over = !(w.resets_at * 1000 > now);
    out.push({ key, short, name, used: over ? 0 : Math.max(0, Math.min(100, Math.round(w.used_percentage))), resets: over ? null : w.resets_at * 1000 });
  };
  for (const [key, short, name] of WINDOWS) add(key, short, name, limits?.[key]);
  for (const w of Array.isArray(limits?.scoped) ? limits.scoped : []) add(`scoped-${w?.key}`, w?.name, `${w?.name} weekly limit`, w);
  if (Number.isFinite(limits?.credits)) out.push({ key: "credits", name: "Credits", count: limits.credits });
  return out.length ? out : null;
}

// What of an agent's quota the status bar says, the card saying all of it: the 5-hour limit and credits
// always, the weekly limit once more than half of it is used, a limit kept for one model never.
export function inBar(quota) {
  const out = (quota ?? []).filter((w) => w.key === "five_hour" || w.key === "credits" || (w.key === "seven_day" && w.used > 50));
  return out.length ? out : null;
}

// 4867 -> "4,867".
export const grouped = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ",");

// How long until `at`: "12m", "3h 05m", "2d 4h".
export function until(at, now) {
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
  return `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`;
}

// Every installed agent, and those to install from here, in the bar's order: its card from cards() when it has something to say, else
// kind "current" with the version it has. `limits`: { id: rate limits }, which gives each its `quota`, and `bar`, the part of it the bar says;
// `why`: { id: why its limits could not be read }, kept on an agent that has none.
export function rows(status, list, limits, now, why = {}) {
  const by = new Map(list.map((c) => [c.id, c]));
  const out = [];
  for (const agent of AGENTS) {
    const have = status?.agents?.[agent.id]?.installed;
    const card = by.get(agent.id) ?? (have ? { id: agent.id, name: agent.name, icon: agent.icon, tint: Boolean(agent.tint), kind: "current", from: have } : null);
    if (!card) continue;
    const told = quota(limits?.[agent.id], now);
    out.push({ ...card, quota: told, bar: inBar(told), why: told ? null : why?.[agent.id] ?? null });
  }
  return out;
}

// What the bar shows of each agent: [{ id, name, icon, tint, kind, from, to, size, percent, downloaded,
// total, phase, error, job, resume }], only those with something to say. kind: "running" (its update
// is on: `phase` downloading or installing), "paused" (the person stopped its download, which waits
// to go on), "failed" (its last update ended badly and there is still one to get) or "available". `status` and `jobs` are the updater's files; `live` the names of the
// terminals running now, since a job whose terminal is gone (a reboot, a closed Herdr) stopped
// without saying so.
// A failure shows only for an update the person started from the bar (`bar` in its job), and until
// they say they saw it: `seen` is { id: the `at` of the job acknowledged }, and `job` on a failed
// card is that `at`. Any other update that failed just leaves its agent "available".
export function cards(status, jobs, live, now, seen = {}) {
  const out = [];
  for (const agent of AGENTS) {
    const at = status?.agents?.[agent.id], job = jobs?.[agent.id];
    const on = job && (job.state === "downloading" || job.state === "installing");
    const running = on && (live.includes(`update-${agent.id}`) || now - (job.at ?? 0) < 15_000);
    const available = gettable(agent, at?.installed, at?.latest);
    if (!running && !available) continue;
    const base = { id: agent.id, name: agent.name, icon: agent.icon, tint: Boolean(agent.tint), resume: Boolean(agent.resume), from: at?.installed ?? job?.from ?? null, to: at?.latest ?? null, size: at?.size ?? null };
    if (running) out.push({ ...base, kind: "running", from: job.from ?? base.from, to: job.to ?? base.to, phase: job.state, percent: job.percent ?? null, downloaded: job.downloaded ?? 0, total: job.total ?? base.size });
    else if (job?.state === "paused") out.push({ ...base, kind: "paused", percent: job.percent ?? null, downloaded: job.downloaded ?? 0, total: job.total ?? base.size });
    else if ((on || job?.state === "failed") && job.bar && seen?.[agent.id] !== job.at)
      out.push({ ...base, kind: "failed", job: job.at, error: on ? "It stopped before it finished" : job.error || "It failed" });
    else out.push({ ...base, kind: "available" });
  }
  return out;
}
