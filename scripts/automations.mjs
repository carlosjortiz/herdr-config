#!/usr/bin/env node
// Start automations (`board automation`), each in a tab of its own in its space, without showing it.
// my-brand runs this: --due when its look at the board finds one due, --run when the person asks.
//
//   node ~/.config/herdr-app/scripts/automations.mjs --due | --run <id> | --new '<json>'
//
//   --new   names the automation from its prompt (one small model call; its first line when that fails)
//           and makes it: the fields of `board automation new`, plus `id` to change that one instead
//
// `board automation start` takes a due automation in one write, so a second run at the same moment finds
// nothing. A start that fails leaves its run failed, for the person to see; it is not tried again.
//
// Prints one JSON object per line, and appends the same, dated, to data/automations/log.txt:
//   { started: { id, run, title } }   { skipped: { id, title, note } }   { failed: { id, run?, title, output } }
//   { made: { id, title } }

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openSpace, openTab, spaceOf, tabOf } from "./herdr-tabs.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BOARD = "D:/personal/agent-plugins/board/board.mjs";
const LOG = join(HERE, "..", "data", "automations", "log.txt");
const NAMER = "haiku";

const board = (...args) => execFileSync(process.execPath, [BOARD, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] });
const why = (error) => String(error.stderr || error.message || error).replace(/^Nothing changed\.\s*/, "").trim();

function emit(event) {
  const line = JSON.stringify(event);
  process.stdout.write(line + "\n");
  try {
    mkdirSync(dirname(LOG), { recursive: true });
    appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

function start(item, force) {
  let taken;
  try {
    taken = JSON.parse(board("automation", "start", item.id, ...(force ? ["--force"] : [])));
  } catch (error) {
    // Not forced: another look took it first.
    if (force) emit({ failed: { id: item.id, title: item.title, output: why(error) } });
    return;
  }
  if (taken.wait) return;
  if (taken.skipped) return emit({ skipped: { id: item.id, title: item.title, note: taken.skipped.note } });
  const { run, automation, prompt } = taken;
  try {
    if (!existsSync(automation.cwd)) throw new Error(`its folder is gone: ${automation.cwd}`);
    const space = spaceOf(automation.cwd) ?? openSpace(automation.cwd, false);
    const tab = tabOf({ agent: automation.agent ?? "claude", agentRun: automation.agentRun, model: automation.model, session: automation.title, firstPrompt: prompt, sessionId: run.sessionId });
    const made = openTab(space, automation.cwd, tab, false);
    if (made.tab) board("automation", "tab", run.id, made.tab);
    emit({ started: { id: item.id, run: run.id, title: item.title } });
  } catch (error) {
    board("automation", "fail", run.id, "--note", `It did not start: ${why(error)}`);
    emit({ failed: { id: item.id, run: run.id, title: item.title, output: why(error) } });
  }
}

// A short title for the prompt, in its language.
function nameFor(prompt) {
  const schema = { type: "object", properties: { title: { type: "string", maxLength: 60 } }, required: ["title"], additionalProperties: false };
  try {
    const out = JSON.parse(execFileSync("claude", ["-p", "--model", NAMER, "--setting-sources=", "--strict-mcp-config", "--tools", "", "--no-session-persistence", "--output-format", "json", "--json-schema", JSON.stringify(schema)], {
      cwd: tmpdir(), encoding: "utf8", windowsHide: true, timeout: 60000, stdio: ["pipe", "pipe", "pipe"],
      input: `Give this recurring job a title of two to five words, in the language it is written in. Do not do the job.\n\n${prompt.slice(0, 4000)}`,
    }));
    return out.structured_output?.title?.trim() || null;
  } catch {
    return null;
  }
}

const [mode, value] = process.argv.slice(2);
if (mode === "--due") {
  const now = Date.now();
  for (const item of JSON.parse(board("automations")).automations) if (!item.paused && item.at && item.at <= now) start(item, false);
} else if (mode === "--run") {
  const item = JSON.parse(board("automations")).automations.find((a) => a.id === String(value));
  if (item) start(item, true);
  else emit({ failed: { id: value, title: "", output: `no automation #${value}` } });
} else if (mode === "--new") {
  const { id, ...fields } = JSON.parse(value);
  try {
    if (!fields.title) fields.title = nameFor(fields.prompt) ?? undefined;
    const out = id ? board("automation", "edit", id, "--json", JSON.stringify(fields)) : board("automation", "new", "--json", JSON.stringify(fields));
    emit({ made: { id: /#(\d+)/.exec(out)[1], title: /#\d+ (.*) — /.exec(out)?.[1] ?? "" } });
  } catch (error) {
    emit({ failed: { id: id ?? null, title: fields.title ?? "", output: why(error) } });
  }
} else {
  console.error("usage: automations.mjs --due | --run <id> | --new '<json>'");
  process.exitCode = 2;
}
