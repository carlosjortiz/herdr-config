// Opening a session in herdr, for the scripts that start agents (create-task.mjs, automations.mjs).
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const herdr = (...args) => execFileSync("herdr-app", args, { encoding: "utf8", windowsHide: true, maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "pipe"] });
const norm = (p) => resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// A new space for `folder`, ready for tabs. my-tabs anchors every new space, then closes the tabs of
// one that held only the shell space.new made: a tab added before that would close too. That shell
// ending is the sign the anchor is in (with no my-tabs it never ends: go on after a while).
export function openSpace(folder, focus) {
  const made = JSON.parse(herdr("do", "space.new", JSON.stringify({ folder, focus })));
  if (!made.space) throw new Error("herdr made no space");
  for (const deadline = Date.now() + 10000; made.terminal && Date.now() < deadline; sleep(150)) {
    let t = null;
    try {
      t = JSON.parse(execFileSync("hc", ["get", made.terminal], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }));
    } catch {}
    if (t?.state !== "live") break;
  }
  return made.space;
}

// The open space of this computer whose folder is `folder`, or null.
export function spaceOf(folder) {
  const open = JSON.parse(herdr("ls")).spaces ?? [];
  return open.find((s) => !s.machine && s.folder && norm(s.folder) === norm(folder))?.id ?? null;
}

// The command line of the session's tab: Claude takes its session name and first message as arguments
// (and the id of a session that already holds its work); another agent gets them from herdr.
export function tabOf({ agent, agentRun, model, session, firstPrompt, sessionId }) {
  const modelArgs = model ? ["--model", model] : [];
  if (agent === "claude")
    return { argv: ["claude", "--name", session, ...modelArgs, ...(sessionId ? ["--session-id", sessionId] : []), ...(firstPrompt ? [firstPrompt] : [])] };
  return { argv: [...(agentRun ?? [agent]), ...modelArgs], name: session, ...(firstPrompt ? { task: firstPrompt } : {}) };
}

// Open the tab: { space, tab, pane }.
export function openTab(space, folder, tab, focus) {
  return JSON.parse(herdr("do", "tab.new", JSON.stringify({ space, folder, ...tab, focus })));
}
