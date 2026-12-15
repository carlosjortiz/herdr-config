#!/usr/bin/env node
// The updater of the coding agents the status bar watches (the my-updates mod runs it; it works alone too).
//
//   node updater.mjs check           what is installed and what could be: writes status.json, prints it
//   node updater.mjs update <id>     download and install one agent (claude, agy, pi, hyperframes)
//                                    --bar: started by a click in the status bar, which then shows a failure
//   node updater.mjs stop <id>       pause its download: it ends, and what it has waits for the next update
//                                    --discard: cancel it, dropping what it has
//
// Nothing here updates by itself: `check` only reads versions, and each agent's own auto-update is
// off (see D:\personal\scripts\agents-daily-update, the script this replaces).
//
// Files, in ~/.config/herdr-app/data/my-updates:
//   status.json    { checkedAt, agents: { <id>: { installed, latest, size, error } } }
//   job-<id>.json  the update of one agent: { state: "downloading" | "installing" | "paused" | "done" | "failed",
//                  from, to, downloaded, total, percent, error, bar, at }
// and a line per step in ~/.claude/logs/agents-update.log.
//
// Claude Code and Antigravity are one big binary each (~300 MB). Their own updaters give a download
// ten minutes and start over when it runs out, so on a slow link they never finish. Here curl
// downloads it to a .part file that a later try, or a later run, goes on from; the checksum of the
// agent's own manifest guards the result. Pi and HyperFrames are global pnpm packages.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { AGENTS, versionIn, newer, pickRelease, pnpmProgress, pnpmBytes, percent } from "./versions.js";

const DATA = join(homedir(), ".config", "herdr-app", "data", "my-updates");
const CACHE = join(homedir(), ".cache", "agent-updates");
const LOG = join(homedir(), ".claude", "logs", "agents-update.log");
const LOCAL = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
const CLAUDE = join(homedir(), ".local", "bin", "claude.exe");
const CLAUDE_RELEASES = "https://downloads.claude.ai/claude-code-releases";
const AGY_BIN = join(LOCAL, "agy", "bin");
const AGY_MANIFEST = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json";
const PNPM_BIN = join(LOCAL, "pnpm", "bin");

const readJson = (file) => {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
};
// Through a temp file: the mod reads these while they are written.
function writeJson(file, value) {
  mkdirSync(DATA, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  for (let wait = 20; ; wait *= 2) {
    try { return renameSync(tmp, file); } catch (error) {
      if (wait > 700) { rmSync(tmp, { force: true }); throw error; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}
function log(text) {
  const stamp = new Date().toLocaleString("sv-SE");
  console.log(text);
  try {
    mkdirSync(join(LOG, ".."), { recursive: true });
    appendFileSync(LOG, `[${stamp}] ${text}\n`);
  } catch {}
}
const sizeOf = (file) => {
  try { return statSync(file).size; } catch { return 0; }
};
const short = (text) => String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1)?.slice(0, 200) ?? "";

async function get(url, as = "json") {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return as === "json" ? res.json() : (await res.text()).trim();
}

// What a program says its version is; null when it isn't there or doesn't answer.
function installed(file) {
  if (!existsSync(file)) return null;
  const r = spawnSync(`"${file}" --version`, { shell: true, encoding: "utf8", timeout: 30_000, windowsHide: true });
  return versionIn(r.stdout) ?? versionIn(r.stderr);
}

// pnpm is a .CMD on Windows, which only a shell starts; the arguments here hold no spaces.
const pnpm = (args) => spawnSync(["pnpm", ...args].join(" "), { shell: true, encoding: "utf8", timeout: 60_000, windowsHide: true });

// ---------- each agent: where it is, what its source offers ----------

const SOURCES = {
  claude: {
    bin: CLAUDE,
    // { latest, size, sha256 }
    async offer() {
      const latest = await get(`${CLAUDE_RELEASES}/latest`, "text");
      const build = (await get(`${CLAUDE_RELEASES}/${latest}/manifest.json`)).platforms?.["win32-x64"];
      return { latest, size: build?.size ?? null, sha256: build?.checksum ?? null };
    },
  },
  agy: {
    bin: join(AGY_BIN, "agy.exe"),
    async offer() {
      const manifest = await get(AGY_MANIFEST);
      const head = await fetch(manifest.url, { method: "HEAD", signal: AbortSignal.timeout(30_000) });
      return { latest: manifest.version, size: Number(head.headers.get("content-length")) || null, sha512: manifest.sha512, url: manifest.url };
    },
  },
};
for (const agent of AGENTS.filter((a) => a.pkg)) {
  SOURCES[agent.id] = {
    bin: join(PNPM_BIN, `${agent.id}.CMD`),
    async offer() {
      const times = pnpm(["view", agent.pkg, "time", "--json"]);
      if (times.status !== 0) throw new Error(short(times.stderr) || "pnpm view failed");
      const minAge = Number(pnpm(["config", "get", "minimumReleaseAge"]).stdout) || 0;
      return { latest: pickRelease(JSON.parse(times.stdout), Date.now(), minAge), size: null };
    },
  };
}

// ---------- check ----------

async function check() {
  const before = readJson(join(DATA, "status.json"))?.agents ?? {};
  const agents = Object.fromEntries(AGENTS.map(({ id }) => [id, null]));
  await Promise.all(AGENTS.map(async ({ id }) => {
    const source = SOURCES[id];
    const have = installed(source.bin);
    try {
      const { latest, size } = await source.offer();
      agents[id] = { installed: have, latest, size };
    } catch (error) {
      // The source didn't answer: what it said last still stands.
      agents[id] = { installed: have, latest: before[id]?.latest ?? null, size: before[id]?.size ?? null, error: short(error?.message ?? error) };
    }
  }));
  const status = { checkedAt: Date.now(), agents };
  writeJson(join(DATA, "status.json"), status);
  return status;
}

// ---------- update ----------

function hash(file, algorithm) {
  return new Promise((resolve, reject) => {
    const sum = createHash(algorithm);
    createReadStream(file).on("data", (chunk) => sum.update(chunk)).on("end", () => resolve(sum.digest("hex"))).on("error", reject);
  });
}

const run = (command, args, options = {}) => new Promise((resolve) => {
  const child = spawn(command, args, { windowsHide: true, ...options });
  let out = "";
  child.stdout?.on("data", (d) => { out += d; });
  child.stderr?.on("data", (d) => { out += d; });
  child.on("error", (error) => resolve({ code: 1, out: String(error.message) }));
  child.on("close", (code) => resolve({ code: code ?? 1, out }));
});

// Download `url` to `part`, going on from what is there, and say how far it is once a second.
// Throws when five tries don't bring the whole file, or its checksum is wrong.
async function download(url, part, { size, algorithm, sum }, onBytes) {
  const whole = async () => existsSync(part) && (!size || sizeOf(part) === size) && (await hash(part, algorithm)) === sum.toLowerCase();
  for (let attempt = 1; attempt <= 5; attempt++) {
    if (size && sizeOf(part) > size) rmSync(part, { force: true });
    if (!size || sizeOf(part) < size) {
      const timer = setInterval(() => onBytes(sizeOf(part)), 1000);
      const r = await run("curl.exe", ["--fail", "--location", "--silent", "--show-error", "--continue-at", "-", "--speed-limit", "1024", "--speed-time", "60", "--output", part, url]);
      clearInterval(timer);
      onBytes(sizeOf(part));
      log(`  curl try ${attempt}: exit code ${r.code}, ${Math.round(sizeOf(part) / (1024 * 1024))} MB on disk${r.code ? ` (${short(r.out)})` : ""}`);
    }
    if (await whole()) return;
    // A whole file with the wrong sum can't be gone on from.
    if (size && sizeOf(part) >= size) rmSync(part, { force: true });
  }
  throw new Error("The download didn't finish");
}

// Where the downloads that go on from a part keep it: [folder, the start of its name].
const PARTS = { claude: [CACHE, "claude-"], agy: [AGY_BIN, "agy-"] };

// Parts of versions that are no longer the one to get.
function dropOldParts(folder, prefix, keep) {
  for (const name of existsSync(folder) ? readdirSync(folder) : []) {
    if (name.startsWith(prefix) && name.endsWith(".part") && join(folder, name) !== keep) rmSync(join(folder, name), { force: true });
  }
}

const INSTALL = {
  // A Claude binary installs itself when asked for its own version: it copies itself in, as its
  // installer does, and downloads nothing.
  async claude(offer, job) {
    mkdirSync(CACHE, { recursive: true });
    const part = join(CACHE, `claude-${offer.latest}.part`);
    dropOldParts(CACHE, "claude-", part);
    await download(`${CLAUDE_RELEASES}/${offer.latest}/win32-x64/claude.exe`, part, { size: offer.size, algorithm: "sha256", sum: offer.sha256 }, job.bytes);
    job.installing();
    const exe = join(CACHE, `claude-${offer.latest}.exe`);
    rmSync(exe, { force: true });
    renameSync(part, exe);
    const r = await run(exe, ["install", offer.latest]);
    rmSync(exe, { force: true });
    if (r.code !== 0) throw new Error(short(r.out) || `claude install exited with ${r.code}`);
  },
  // Windows lets a running program be renamed, not replaced: the old one steps aside.
  async agy(offer, job) {
    const exe = SOURCES.agy.bin, part = join(AGY_BIN, `agy-${offer.latest}.part`);
    dropOldParts(AGY_BIN, "agy-", part);
    await download(offer.url, part, { size: offer.size, algorithm: "sha512", sum: offer.sha512 }, job.bytes);
    job.installing();
    const old = `${exe}.old`;
    rmSync(old, { force: true });
    renameSync(exe, old);
    try { renameSync(part, exe); } catch (error) {
      renameSync(old, exe);
      throw error;
    }
    try { rmSync(old, { force: true }); } catch {} // still running somewhere: the next update removes it
  },
};

// A global pnpm package: the version `check` chose, so pnpm's minimumReleaseAge has nothing to refuse.
async function installPackage(agent, offer, job) {
  let last = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    const child = spawn(["pnpm", "add", "-g", `${agent.pkg}@${offer.latest}`, "--reporter=ndjson", ...(agent.flags ?? [])].join(" "), { shell: true, windowsHide: true });
    let state = null;
    createInterface({ input: child.stdout }).on("line", (line) => {
      state = pnpmProgress(state, line);
      const { downloaded, total } = pnpmBytes(state);
      if (total) job.bytes(downloaded, total);
      try {
        const event = JSON.parse(line);
        if (event.level === "error" || event.err) last = event.err?.message ?? event.message ?? last;
        if (event.name === "pnpm:stage" && event.stage === "importing_started") job.installing();
      } catch {}
    });
    child.stderr.on("data", (d) => { last = short(d) || last; });
    const code = await new Promise((resolve) => child.on("close", resolve).on("error", () => resolve(1)));
    if (code === 0) return;
    log(`  pnpm try ${attempt}: exit code ${code}${last ? ` (${short(last)})` : ""}`);
  }
  throw new Error(short(last) || "pnpm add failed");
}

async function update(id, bar) {
  const agent = AGENTS.find((a) => a.id === id);
  if (!agent) throw new Error(`no agent "${id}": ${AGENTS.map((a) => a.id).join(", ")}`);
  const source = SOURCES[id], file = join(DATA, `job-${id}.json`);
  const from = installed(source.bin);
  let state = { state: "downloading", from, to: null, downloaded: 0, total: null, percent: null, ...(bar ? { bar: true } : {}), at: Date.now() };
  // At most one write a second while bytes arrive, and never a percent that goes back.
  let wrote = 0;
  const save = (change, now = false) => {
    state = { ...state, ...change, at: Date.now() };
    if (!now && Date.now() - wrote < 900) return;
    wrote = Date.now();
    writeJson(file, state);
  };
  save({}, true);
  try {
    const offer = await source.offer();
    if (!offer.latest || !newer(offer.latest, from)) {
      log(`${id}: already up to date (${from})`);
      save({ state: "done", to: from, percent: 100 }, true);
      return;
    }
    log(`${id}: updating ${from} -> ${offer.latest}`);
    save({ to: offer.latest, total: offer.size }, true);
    const job = {
      bytes: (downloaded, total = offer.size) => save({ downloaded, total, percent: Math.max(state.percent ?? 0, percent(downloaded, total) ?? 0) }),
      installing: () => save({ state: "installing", percent: 100 }, true),
    };
    await (INSTALL[id] ? INSTALL[id](offer, job) : installPackage(agent, offer, job));
    const now = installed(source.bin);
    if (now !== offer.latest) throw new Error(`installed, but it still says ${now}`);
    log(`${id}: updated ${from} -> ${now}`);
    // The bar goes by status.json: say what is installed now, before the full check below.
    const status = readJson(join(DATA, "status.json"));
    if (status?.agents?.[id]) {
      status.agents[id].installed = now;
      writeJson(join(DATA, "status.json"), status);
    }
    save({ state: "done", percent: 100 }, true);
  } catch (error) {
    const why = short(error?.message ?? error) || "failed";
    log(`${id}: FAILED (${why})`);
    save({ state: "failed", error: why }, true);
    process.exitCode = 1;
  }
  await check().catch(() => {});
}

// End an agent's download, which runs in the terminal update-<id>. Pausing keeps its part and marks
// the job paused; an agent with no part to go on from (a pnpm package), or --discard, is cancelled:
// its parts and its job go. An update past its download is being put in place and is left to finish.
async function stop(id, discard) {
  if (!AGENTS.some((a) => a.id === id)) throw new Error(`no agent "${id}"`);
  const file = join(DATA, `job-${id}.json`), job = readJson(file);
  if (job?.state === "installing") throw new Error("it is being installed: too late to stop");
  const hc = (...args) => spawnSync("hc", args, { encoding: "utf8", windowsHide: true, timeout: 15_000 });
  hc("kill", `update-${id}`);
  for (let i = 0; i < 40 && /"state":"live"/.test(hc("get", `update-${id}`, "--json").stdout ?? ""); i++) await new Promise((r) => setTimeout(r, 250));
  if (discard || !PARTS[id] || !job) {
    if (PARTS[id]) dropOldParts(...PARTS[id], null);
    rmSync(file, { force: true });
    log(`${id}: update cancelled`);
  } else {
    writeJson(file, { ...job, state: "paused", at: Date.now() });
    log(`${id}: update paused at ${job.percent ?? 0} %`);
  }
}

const [command, id] = process.argv.slice(2);
if (command === "check") console.log(JSON.stringify(await check(), null, 2));
else if (command === "update" && id) await update(id, process.argv.includes("--bar"));
else if (command === "stop" && id) await stop(id, process.argv.includes("--discard"));
else {
  console.error("updater: check | update <claude|agy|pi|hyperframes> [--bar] | stop <id> [--discard]");
  process.exit(2);
}
