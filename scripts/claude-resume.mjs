// Brings Claude sessions back into the terminals they ran in after those terminals were lost
// (reboot, logout, core crash). Herdr recovers a lost terminal as a fresh shell at the same address
// and never reruns its command; this types the resume command into that shell.
//
//   SessionStart hook -> node claude-resume.mjs record   remember this terminal's session
//   SessionEnd hook   -> node claude-resume.mjs forget   a session that ended cleanly is not resumed
//   my-tabs, on start -> node claude-resume.mjs resume   resume the sessions of recovered terminals
//
// One file per terminal, data/claude-resume/<terminal>.json: { session, cwd, pid, at }. `pid` is the
// terminal's process when the session started: a recovered terminal has a new one.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOME = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = path.join(HOME, "data", "claude-resume");
const LOG = path.join(DIR, "log.txt");
// How long the resume pass waits for the core to bring recovered terminals back.
const PATIENCE = 120000;
const POLL = 3000;

const fileOf = (terminal) => path.join(DIR, terminal + ".json");
const log = (line) => fs.appendFileSync(LOG, new Date().toISOString() + " " + line + "\n");

function hc(args) {
  return execFileSync("hc", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15000, windowsHide: true });
}

// The terminal as the core knows it, or null when it doesn't.
function terminalOf(address) {
  try {
    return JSON.parse(hc(["get", address, "--json"]));
  } catch {
    return null;
  }
}

function readRecord(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

async function hookInput() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return JSON.parse(text || "{}");
}

async function record() {
  const terminal = process.env.HC_TERMINAL_ID;
  const { session_id: session, cwd } = await hookInput();
  if (!terminal || !session) return;
  const pid = terminalOf(terminal)?.pid;
  if (!pid) return;
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = fileOf(terminal) + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ session, cwd: cwd || process.cwd(), pid, at: Date.now() }));
  fs.renameSync(tmp, fileOf(terminal));
}

// Only the session that ended: with async hooks, /clear's SessionStart may land before its SessionEnd.
async function forget() {
  const terminal = process.env.HC_TERMINAL_ID;
  const { session_id: session } = await hookInput();
  if (!terminal || !session) return;
  if (readRecord(fileOf(terminal))?.session === session) fs.rmSync(fileOf(terminal), { force: true });
}

// The command that resumes `rec` in the shell `program`, through the same launcher herdr's
// new-session menu uses (programs.json's claude.run), or null for a shell it can't type into.
function resumeCommand(program, rec) {
  const programs = JSON.parse(fs.readFileSync(path.join(HOME, "programs.json"), "utf8"));
  const argv = [...(programs.programs?.claude?.run ?? ["claude"]), "--resume", rec.session];
  const shell = path.basename(program ?? "").toLowerCase().replace(/\.exe$/, "");
  if (shell === "pwsh" || shell === "powershell") {
    const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
    return "Set-Location -LiteralPath " + q(rec.cwd) + "; & " + argv.map(q).join(" ");
  }
  if (["bash", "sh", "zsh", "fish"].includes(shell)) {
    const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
    return "cd " + q(rec.cwd) + " && " + argv.map(q).join(" ");
  }
  return null;
}

// One look at a recorded terminal: "wait" while the core may still be bringing it back, else done.
function settle(terminal, file) {
  const rec = readRecord(file);
  if (!rec) return "done";
  const t = terminalOf(terminal);
  if (!t || t.state === "finished") {
    fs.rmSync(file, { force: true });
    return "done";
  }
  if (t.state !== "live" || !t.pid) return "wait";
  // The same process: Claude still runs there, or ended into its own shell. Not lost.
  if (t.pid === rec.pid) return "done";
  // Claim it before typing, so two passes never resume one session twice.
  const claimed = file + ".sent";
  try {
    fs.renameSync(file, claimed);
  } catch {
    return "done";
  }
  const command = resumeCommand(t.foreground?.argv?.[0] ?? t.argv?.[0], rec);
  if (!command) {
    log(terminal + " " + rec.session + ": skipped, no known shell in " + JSON.stringify(t.argv));
  } else {
    try {
      hc(["send", terminal, command]);
      log(terminal + " " + rec.session + ": resumed in " + rec.cwd);
    } catch (e) {
      log(terminal + " " + rec.session + ": send failed: " + (e?.message ?? e));
    }
  }
  fs.rmSync(claimed, { force: true });
  return "done";
}

async function resume() {
  if (!fs.existsSync(DIR)) return;
  const until = Date.now() + PATIENCE;
  let pending = fs.readdirSync(DIR).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
  while (pending.length) {
    pending = pending.filter((terminal) => settle(terminal, fileOf(terminal)) === "wait");
    if (!pending.length || Date.now() > until) break;
    await new Promise((r) => setTimeout(r, POLL));
  }
  for (const terminal of pending) log(terminal + ": never came back live, kept for the next start");
}

const commands = { record, forget, resume };
const run = commands[process.argv[2]];
if (!run) {
  process.stderr.write("usage: claude-resume.mjs record|forget|resume\n");
  process.exit(2);
}
await run().catch((e) => process.stderr.write("claude-resume: " + (e?.message ?? e) + "\n"));
