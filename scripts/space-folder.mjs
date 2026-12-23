// Moves a space of this computer to another folder in place: same id, tabs, splits and terminals. Herdr
// has no command for it, so this writes the folder in herdr-core's "herdr-app" document (doc.set with the
// version read, never over a newer one: a conflict reads again and retries). Then, with --cd, idle shells
// of the space go to the new folder; a terminal it can't tell for sure is idle is left alone. herdr-core
// reports the shell in front even while it runs a program (Windows), so idle also means its process has
// no child process, read from the system's process list.
//   node scripts/space-folder.mjs <space id> <folder> [--cd]
// Prints { ok: true, from, version, moved: [t], skipped: [{ t, why }] } or { ok: false, error }.
import { spawnSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TRIES = 5;
// Shells it knows how to send a cd to, by the foreground program's name.
const SHELLS = {
  pwsh: (dir) => `Set-Location -LiteralPath '${dir.replace(/'/g, "''")}'`,
  powershell: (dir) => `Set-Location -LiteralPath '${dir.replace(/'/g, "''")}'`,
  cmd: (dir) => `cd /d "${dir}"`,
  bash: (dir) => `cd '${dir.replace(/'/g, "'\\''")}'`,
  zsh: (dir) => `cd '${dir.replace(/'/g, "'\\''")}'`,
  sh: (dir) => `cd '${dir.replace(/'/g, "'\\''")}'`,
  fish: (dir) => `cd '${dir.replace(/'/g, "\\'")}'`,
  nu: (dir) => `cd '${dir}'`,
};
// A screen's last line that is only a prompt: it ends in a prompt sign, nothing typed after it.
const PROMPT_END = /[❯›>$#%λ»]\s*$/;

const norm = (p) => String(p ?? "").replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
const shellOf = (name) => String(name ?? "").toLowerCase().replace(/\.exe$/, "").split(/[\\/]/).pop();

// The terminals of space `id` in the document, by its tabs' trees.
export function terminalsOf(space) {
  const out = [];
  const walk = (n) => {
    if (n?.content?.terminal) out.push(n.content.terminal);
    for (const k of n?.children ?? []) walk(k);
  };
  for (const tab of space.tabs ?? []) walk(tab.root);
  return out;
}

// Why terminal `t` must not get a cd, or null when it is a shell at its prompt: its own program in front,
// no agent, no child process, and a last screen line that is a bare prompt. `info`: `hc get --json`;
// `screen`: `hc read`; `kids`: its process's children (null: unknown).
export function busyReason(info, screen, kids) {
  if (!info || info.state !== "live") return "not live";
  if (info.status != null) return "an agent";
  if (!info.foreground || info.foreground.pid !== info.pid) return "a program in front";
  if (!SHELLS[shellOf(info.foreground.name)]) return "not a known shell";
  if (!Array.isArray(kids)) return "can't see its processes";
  if (kids.length) return `running ${kids.join(", ")}`;
  const last = String(screen ?? "").split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).at(-1) ?? "";
  if (!PROMPT_END.test(last)) return "not at a bare prompt";
  return null;
}

export const cdCommand = (info, dir) => SHELLS[shellOf(info.foreground.name)](dir);

// The move itself. `io`: { rpc(method, params) -> { result } | { error }, isDir(path), hc(args) -> { code,
// stdout }, processes() -> [{ pid, ppid, name }] | null }, so tests can stand in for herdr-core.
export function moveSpace(id, folder, { cd = false } = {}, io) {
  const dir = String(folder ?? "").replace(/[\\/]+$/, "").replace(/\//g, "\\") || String(folder ?? "");
  if (!dir || !io.isDir(dir)) return { ok: false, error: `No folder at ${dir || "(empty)"}.` };
  let from = null, version = null;
  for (let n = 0; ; n++) {
    const got = io.rpc("doc.get", { name: "herdr-app" });
    if (got.error || !got.result) return { ok: false, error: `Couldn't read Herdr's layout: ${got.error?.message ?? "no answer"}.` };
    // Written back as read: `preserved` keeps each number as herdr-core wrote it (1.0 stays 1.0).
    const doc = got.preserved?.result?.value ?? got.result.value;
    const hits = Array.isArray(doc?.spaces) ? doc.spaces.filter((s) => s?.id === id) : [];
    if (hits.length !== 1) return { ok: false, error: hits.length ? "This space is in Herdr's layout more than once." : "This space isn't in Herdr's layout." };
    if (typeof hits[0].folder !== "string") return { ok: false, error: "Herdr's layout has no folder for this space." };
    from = hits[0].folder;
    if (norm(from) === norm(dir)) { version = got.result.version; break; }
    hits[0].folder = dir;
    const set = io.rpc("doc.set", { name: "herdr-app", value: doc, version: got.result.version });
    if (set.result) { version = set.result.version; break; }
    if (set.error?.data?.kind !== "conflict" || n + 1 >= TRIES) return { ok: false, error: `Couldn't save the folder: ${set.error?.message ?? "no answer"}.` };
  }
  const moved = [], skipped = [];
  if (cd) {
    const space = io.rpc("doc.get", { name: "herdr-app" }).result?.value?.spaces?.find((s) => s.id === id);
    const procs = io.processes();
    for (const t of space ? terminalsOf(space) : []) {
      const got = io.hc(["get", t, "--json"]);
      const info = got.code === 0 ? JSON.parse(got.stdout) : null;
      const read = info ? io.hc(["read", t]) : null;
      const kids = info && procs ? procs.filter((p) => p.ppid === info.pid).map((p) => p.name) : null;
      const why = busyReason(info, read?.code === 0 ? read.stdout : null, kids);
      if (why) { skipped.push({ t, why }); continue; }
      const sent = io.hc(["send", t, cdCommand(info, dir)]);
      if (sent.code === 0) moved.push(t);
      else skipped.push({ t, why: "send failed" });
    }
  }
  return { ok: true, from, folder: dir, version, moved, skipped };
}

// A JSON-RPC call through `hc connect`. The answer comes twice: plain, and `preserved`, its numbers kept
// as their source text (JSON.rawJSON), so a document written back changes no other byte.
const keepNumbers = (_k, v, ctx) => (typeof v === "number" && ctx?.source ? JSON.rawJSON(ctx.source) : v);
function rpc(method, params) {
  const r = spawnSync("hc", ["connect"], { input: `${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`, encoding: "utf8", timeout: 15000 });
  for (const line of (r.stdout ?? "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.id === 1) return { ...m, preserved: JSON.parse(line, keepNumbers) };
  }
  return { error: { message: (r.stderr || "hc connect gave no answer").trim() } };
}

// Every process: { pid, ppid, name }, or null when the list can't be read.
function processes() {
  const r = process.platform === "win32"
    ? spawnSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.Name)\" }"], { encoding: "utf8", timeout: 20000 })
    : spawnSync("ps", ["-A", "-o", "pid=,ppid=,comm="], { encoding: "utf8", timeout: 20000 });
  if (r.status !== 0 || !r.stdout) return null;
  return r.stdout.split(/\r?\n/).map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean)
    .map(([, pid, ppid, name]) => ({ pid: Number(pid), ppid: Number(ppid), name }));
}

const io = {
  processes,
  rpc,
  isDir: (path) => { try { return statSync(path).isDirectory(); } catch { return false; } },
  hc: (args) => { const r = spawnSync("hc", args, { encoding: "utf8", timeout: 15000 }); return { code: r.status ?? 1, stdout: r.stdout ?? "" }; },
};

// Run as a script (Herdr starts it through ~/.config/herdr-app, a junction: compare real paths).
const main = (() => { try { return realpathSync(process.argv[1]).toLowerCase() === realpathSync(fileURLToPath(import.meta.url)).toLowerCase(); } catch { return false; } })();
if (main) {
  const [id, folder] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const out = id && folder ? moveSpace(id, folder, { cd: process.argv.includes("--cd") }, io) : { ok: false, error: "usage: space-folder.mjs <space id> <folder> [--cd]" };
  console.log(JSON.stringify(out));
  process.exit(out.ok ? 0 : 1);
}
