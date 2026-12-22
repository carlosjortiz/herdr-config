// node --test mods/my-updates/versions.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { versionIn, newer, pickRelease, pnpmProgress, pnpmBytes, percent, megabytes, cards, quota, inBar, until, rows, grouped, releaseTimes } from "./versions.js";

test("a version is read out of what --version prints", () => {
  assert.equal(versionIn("2.1.346 (Claude Code)"), "2.1.346");
  assert.equal(versionIn("agy version 1.5.29\n"), "1.5.29");
  assert.equal(versionIn("command not found"), null);
});

test("versions compare number by number", () => {
  assert.equal(newer("1.10.0", "1.8.0"), true);
  assert.equal(newer("2.1.346", "2.1.347"), false);
  assert.equal(newer("1.5", "1.5.0"), false);
  assert.equal(newer("1.5.1", "1.5"), true);
  assert.equal(newer(null, "1.0.0"), false);
});

test("the release to install is the newest one old enough for pnpm", () => {
  const now = Date.parse("2026-12-15T20:00:00Z");
  const times = {
    created: "2025-01-01T00:00:00Z", modified: "2026-12-15T11:30:00Z",
    "0.10.28": "2026-12-01T10:00:00Z", "0.10.45": "2026-12-13T10:00:00Z",
    "0.10.46": "2026-12-15T11:23:53Z", "0.11.0-beta.1": "2026-12-10T10:00:00Z",
  };
  assert.equal(pickRelease(times, now, 1440), "0.10.45");
  assert.equal(pickRelease(times, now, 0), "0.10.46");
  assert.equal(pickRelease({ "1.0.0": "2026-12-15T19:00:00Z" }, now, 1440), null);
});

test("a pnpm install's bytes add up over its tarballs", () => {
  const lines = [
    { name: "pnpm:fetching-progress", status: "started", size: 8000, packageId: "pi@1.10.0" },
    { name: "pnpm:fetching-progress", status: "started", size: 2000, packageId: "pi-ai@1.10.0" },
    { name: "pnpm:fetching-progress", status: "in_progress", downloaded: 4000, packageId: "pi@1.10.0" },
    { name: "pnpm:progress", status: "resolved", packageId: "pi@1.10.0" },
    "not json",
  ];
  let state = null;
  for (const line of lines) state = pnpmProgress(state, typeof line === "string" ? line : JSON.stringify(line));
  assert.deepEqual(pnpmBytes(state), { total: 10000, downloaded: 4000 });
  state = pnpmProgress(state, JSON.stringify({ name: "pnpm:progress", status: "fetched", packageId: "pi-ai@1.10.0" }));
  state = pnpmProgress(state, JSON.stringify({ name: "pnpm:fetching-progress", status: "in_progress", downloaded: 9000, packageId: "pi@1.10.0" }));
  assert.deepEqual(pnpmBytes(state), { total: 10000, downloaded: 10000 });
  assert.deepEqual(pnpmBytes(null), { total: 0, downloaded: 0 });
});

test("percent and sizes read well", () => {
  assert.equal(percent(154107904, 315126432), 48);
  assert.equal(percent(10, 0), null);
  assert.equal(percent(20, 10), 100);
  assert.equal(megabytes(315126432), "301 MB");
  assert.equal(megabytes(145278), "142 KB");
  assert.equal(megabytes(0), "");
});

test("the bar shows an agent with an update to get, one updating, and one that failed", () => {
  const status = { agents: {
    claude: { installed: "2.1.346", latest: "2.1.348", size: 316988064 },
    agy: { installed: "1.5.29", latest: "1.5.31", size: 308200680 },
    pi: { installed: "1.10.0", latest: "1.10.0" },
    hyperframes: { installed: "0.10.28", latest: "0.10.44" },
  } };
  const now = 1_000_000;
  const jobs = {
    claude: { state: "downloading", from: "2.1.346", to: "2.1.348", downloaded: 100, total: 400, percent: 25, at: now - 60_000 },
    agy: { state: "failed", bar: true, error: "sha mismatch", at: now - 60_000 },
    pi: { state: "failed", error: "old", at: now - 60_000 },
  };
  const got = cards(status, jobs, ["update-claude"], now);
  assert.deepEqual(got.map((c) => [c.id, c.kind]), [["claude", "running"], ["agy", "failed"], ["hyperframes", "available"]]);
  assert.deepEqual([got[0].phase, got[0].percent, got[0].total], ["downloading", 25, 400]);
  assert.deepEqual([got[1].error, got[1].job], ["sha mismatch", now - 60_000]);
  assert.deepEqual([got[2].from, got[2].to], ["0.10.28", "0.10.44"]);
});

test("an update whose terminal is gone stopped, unless it only just started", () => {
  const status = { agents: { claude: { installed: "2.1.346", latest: "2.1.348" } } };
  const job = (at) => ({ claude: { state: "downloading", bar: true, at } });
  assert.equal(cards(status, job(0), [], 60_000)[0].kind, "failed");
  assert.equal(cards(status, job(55_000), [], 60_000)[0].kind, "running");
  assert.deepEqual(cards({ agents: { claude: { installed: "2.1.348", latest: "2.1.348" } } }, { claude: { state: "done" } }, [], 0), []);
});

test("a failure shows only for an update started from the bar, until it is acknowledged", () => {
  const status = { agents: { claude: { installed: "2.1.346", latest: "2.1.348" } } };
  const kind = (job, seen) => cards(status, { claude: job }, [], 100_000, seen)[0].kind;
  assert.equal(kind({ state: "failed", error: "x", at: 5 }), "available");
  assert.equal(kind({ state: "downloading", at: 5 }), "available");
  assert.equal(kind({ state: "failed", bar: true, error: "x", at: 5 }), "failed");
  assert.equal(kind({ state: "failed", bar: true, error: "x", at: 5 }, { claude: 5 }), "available");
  assert.equal(kind({ state: "failed", bar: true, error: "x", at: 9 }, { claude: 5 }), "failed");
});

test("a paused download waits with what it has, on an agent that can go on from it", () => {
  const status = { agents: { claude: { installed: "2.1.346", latest: "2.1.348", size: 400 }, pi: { installed: "1.8.0", latest: "1.10.0" } } };
  const got = cards(status, { claude: { state: "paused", downloaded: 100, total: 400, percent: 25, at: 5 } }, [], 100_000);
  assert.deepEqual([got[0].kind, got[0].percent, got[0].downloaded, got[0].resume], ["paused", 25, 100, true]);
  assert.deepEqual([got[1].kind, got[1].resume], ["available", false]);
  assert.deepEqual(cards({ agents: { claude: { installed: "2.1.348", latest: "2.1.348" } } }, { claude: { state: "paused" } }, [], 0), []);
});

test("an agent to install from here shows before it is installed, others don't", () => {
  const status = { agents: { copilot: { installed: null, latest: "1.0.129", size: 400 }, agy: { installed: null, latest: "1.5.31" } } };
  const got = (jobs, live = []) => rows(status, cards(status, jobs, live, 100_000), {}, 100_000).map((c) => [c.id, c.kind, c.from, c.to]);
  assert.deepEqual(got({}), [["copilot", "available", null, "1.0.129"]]);
  assert.deepEqual(got({ copilot: { state: "downloading", from: null, to: "1.0.129", at: 5 } }, ["update-copilot"]), [["copilot", "running", null, "1.0.129"]]);
  assert.deepEqual(got({ copilot: { state: "paused", at: 5 } }), [["copilot", "paused", null, "1.0.129"]]);
  assert.deepEqual(cards({ agents: { copilot: { installed: null, latest: null } } }, {}, [], 0), []);
  assert.deepEqual(cards({ agents: { copilot: { installed: "1.0.129", latest: "1.0.129" } } }, {}, [], 0), []);
});

test("GitHub's releases: the newest stable one old enough", () => {
  const now = Date.parse("2026-12-22T21:00:00Z");
  const times = releaseTimes([
    { tag_name: "v1.0.131", prerelease: false, draft: false, published_at: "2026-12-22T20:00:00Z" },
    { tag_name: "v1.0.130-4", prerelease: true, draft: false, published_at: "2026-12-21T02:00:00Z" },
    { tag_name: "v1.0.129", prerelease: false, draft: false, published_at: "2026-12-18T16:21:21Z" },
  ]);
  assert.equal(pickRelease(times, now, 1440), "1.0.129");
});

test("the plan's limits say what is used, and a window past its reset starts again", () => {
  const now = 1_000_000_000_000;
  const limits = { five_hour: { used_percentage: 63.4, resets_at: now / 1000 + 600 }, seven_day: { used_percentage: 52, resets_at: now / 1000 - 5 } };
  assert.deepEqual(quota(limits, now), [
    { key: "five_hour", short: "5h", name: "5-hour limit", used: 63, resets: now + 600_000 },
    { key: "seven_day", short: "7d", name: "Weekly limit", used: 0, resets: null },
  ]);
  assert.equal(quota({ seven_day: { used_percentage: 120, resets_at: now / 1000 + 60 } }, now)[0].used, 100);
  assert.equal(quota(null, now), null);
  assert.equal(quota({}, now), null);
});

test("a limit kept for one model follows the plan's windows, under that model's name", () => {
  const now = 1_000_000_000_000;
  const limits = {
    seven_day: { used_percentage: 57, resets_at: now / 1000 + 600 },
    scoped: [{ key: "fable", name: "Fable", used_percentage: 64.6, resets_at: now / 1000 + 900 }, { key: "old", name: "Old", used_percentage: 80, resets_at: now / 1000 - 5 }, { key: "bad", name: "Bad" }],
  };
  assert.deepEqual(quota(limits, now), [
    { key: "seven_day", short: "7d", name: "Weekly limit", used: 57, resets: now + 600_000 },
    { key: "scoped-fable", short: "Fable", name: "Fable weekly limit", used: 65, resets: now + 900_000 },
    { key: "scoped-old", short: "Old", name: "Old weekly limit", used: 0, resets: null },
  ]);
});

test("the bar keeps the 5-hour limit and credits, the weekly one once over half is used, never one model's", () => {
  const w = (key, used) => ({ key, short: key, name: key, used, resets: 1 });
  const credits = { key: "credits", name: "Credits", count: 12 };
  assert.deepEqual(inBar([w("five_hour", 10), w("seven_day", 50), w("scoped-fable", 95), credits]).map((x) => x.key), ["five_hour", "credits"]);
  assert.deepEqual(inBar([w("five_hour", 10), w("seven_day", 51), w("scoped-fable", 95)]).map((x) => x.key), ["five_hour", "seven_day"]);
  assert.equal(inBar([w("seven_day", 20), w("scoped-fable", 95)]), null);
  assert.equal(inBar(null), null);
});

test("the time to a reset reads in minutes, hours or days", () => {
  assert.equal(until(12 * 60_000, 0), "12m");
  assert.equal(until(185 * 60_000, 0), "3h 05m");
  assert.equal(until((2 * 1440 + 250) * 60_000, 0), "2d 4h");
});

test("every installed agent has a row: its update when it has one, else the version it has", () => {
  const now = 1_000_000_000_000;
  const status = { agents: { claude: { installed: "2.1.346", latest: "2.1.348" }, pi: { installed: "1.10.0", latest: "1.10.0" }, agy: { installed: null, latest: "1.5.31" } } };
  const out = rows(status, cards(status, {}, [], now), { claude: { five_hour: { used_percentage: 10, resets_at: now / 1000 + 60 } } }, now);
  assert.deepEqual(out.map((c) => [c.id, c.kind, c.from]), [["claude", "available", "2.1.346"], ["pi", "current", "1.10.0"]]);
  assert.equal(out[0].quota[0].used, 10);
  assert.equal(out[1].quota, null);
});

test("credits are a count, and an agent whose limits could not be read says why", () => {
  assert.deepEqual(quota({ credits: 4867 }, 0), [{ key: "credits", name: "Credits", count: 4867 }]);
  assert.equal(grouped(4867), "4,867");
  assert.equal(grouped(1234567), "1,234,567");
  assert.equal(grouped(12), "12");
  const status = { agents: { codex: { installed: "0.177.4", latest: "0.177.4" }, hyperframes: { installed: "0.10.44", latest: "0.10.44" } } };
  const out = rows(status, [], { hyperframes: { credits: 10 } }, 0, { codex: "sign in again", hyperframes: "ignored" });
  assert.deepEqual(out.map((c) => [c.id, c.why]), [["codex", "sign in again"], ["hyperframes", null]]);
});
