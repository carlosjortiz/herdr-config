#!/usr/bin/env node
// Rewrite what a person asked for, so an agent does it well: the sparkles of the New task and New
// automation dialogs. Claude gets the text alone, with no tools and none of the person's settings, so
// it can only reword it. Nothing is saved: the dialog puts the answer in its field.
//
//   node ~/.config/herdr-app/scripts/improve-prompt.mjs '{ "text", "kind": "task" | "automation", "folder", "when"?, "after"? }'
//
// Prints { text }, or exits 1 with the reason on stderr.
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";

const MODEL = "sonnet";
const LIMIT = 20000;

const fail = (reason) => { process.stderr.write(String(reason).trim().slice(0, 400) + "\n"); process.exit(1); };
const { text = "", kind = "task", folder = "", when = "", after = "" } = JSON.parse(process.argv[2] ?? "{}");
if (!text.trim()) fail("there is nothing to improve yet");
if (text.length > LIMIT) fail(`the text is over ${LIMIT} characters`);

const setting = kind === "automation"
  ? `The agent runs it by itself in the folder ${folder}${when ? `, on this schedule: ${when}` : ""}. Nobody is there to answer: it has to decide alone, ${after === "silent" ? "and nobody waits for its answer, which is only a short record of what it did." : "and the person reads only its final answer, so the request says what that answer must contain."} Relative dates (yesterday, this week) stay relative: it runs again and again. Leave the schedule itself out of the request.`
  : `The agent is started on it in the folder ${folder}, in a session the person can follow.`;
const prompt = [
  "Rewrite the request below so that an AI agent on the person's computer does it well.",
  setting,
  "",
  "Rules:",
  "- Keep the language it is written in, what it is after, its scope, and every concrete detail: names, paths, numbers, links, commands.",
  "- Say plainly what it implies: the goal, what to look at, the result expected, and any limit it states.",
  "- Add no decision of your own: no condition, exception, prohibition, method, tool, file or fact the person did not give. The agent knows how to do its work, so do not tell it how. Where something needed is missing, have it find that out or say what it assumed. No placeholders to fill in.",
  "- As short as it can be: a small job stays in one or two sentences; a list only where there are several points. No headings for a short one.",
  "- It is a request to an agent, not its answer: do not do the job, and do not address the person.",
  "",
  "<request>",
  text.trim(),
  "</request>",
].join("\n");
const schema = { type: "object", properties: { request: { type: "string", description: "the rewritten request, ready to send" } }, required: ["request"], additionalProperties: false };
const args = ["-p", "--model", MODEL, "--setting-sources=", "--strict-mcp-config", "--tools", "", "--no-session-persistence", "--output-format", "json", "--json-schema", JSON.stringify(schema)];
let out;
try {
  out = JSON.parse(execFileSync("claude", args, { cwd: tmpdir(), input: prompt, encoding: "utf8", windowsHide: true, timeout: 120000, maxBuffer: 16 << 20, stdio: ["pipe", "pipe", "pipe"] }));
} catch (error) {
  fail(`claude -p: ${error.stderr || error.stdout || error.message}`);
}
const better = out.structured_output?.request?.trim();
if (out.is_error || !better) fail(out.result || "Claude gave no text");
process.stdout.write(JSON.stringify({ text: better }));
