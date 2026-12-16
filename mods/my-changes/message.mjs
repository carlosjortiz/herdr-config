// Asks Claude for the message of the commit the Changes panel is about to make.
// Usage: node message.mjs <session folder> <repository root> <picks.json>
// picks.json holds { paths: [ticked files], patches: [the picked hunks of a file, as a patch] }; with
// both empty the commit takes every change. Prints { message }, or exits 1 with the reason on stderr.
// Claude runs in the session's folder, so the commit skill it follows is that workspace's own.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MODEL = "sonnet";
const DIFF_LIMIT = 60000;

const [cwd, root, picksFile] = process.argv.slice(2);
const fail = (reason) => { process.stderr.write(String(reason).trim() + "\n"); process.exit(1); };
if (!cwd || !root || !picksFile) fail("usage: message.mjs <session folder> <repository root> <picks.json>");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-message-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

// The commit is built in an index of its own, so the repository's index stays as it is.
const env = { ...process.env, GIT_INDEX_FILE: path.join(tmp, "index") };
function git(args, { check = true } = {}) {
  try {
    return execFileSync("git", ["--literal-pathspecs", ...args], { cwd: root, env, encoding: "utf8", windowsHide: true, maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    if (!check) return null;
    fail(`git ${args[0]}: ${error.stderr || error.message}`);
  }
}

function stagedDiff() {
  const { paths = [], patches = [] } = JSON.parse(fs.readFileSync(picksFile, "utf8"));
  const hasHead = git(["rev-parse", "--verify", "-q", "HEAD"], { check: false }) != null;
  if (hasHead) git(["read-tree", "HEAD"]);
  if (!paths.length && !patches.length) git(["add", "-A"]);
  // A command line holds about 32,000 characters on Windows: add the paths in batches.
  for (let i = 0, size = 0, batch = []; i <= paths.length; i++) {
    if (i === paths.length || size + paths[i].length > 8000) {
      if (batch.length) git(["add", "-A", "--", ...batch]);
      batch = []; size = 0;
    }
    if (i < paths.length) { batch.push(paths[i]); size += paths[i].length + 3; }
  }
  patches.forEach((patch, i) => {
    const file = path.join(tmp, `hunks-${i}.patch`);
    fs.writeFileSync(file, patch);
    git(["apply", "--cached", "--whitespace=nowarn", file]);
  });
  const diff = ["diff", "--cached", "--no-ext-diff", "--no-color", ...(hasHead ? ["HEAD"] : [])];
  return { stat: git([...diff, "--stat"]), diff: git(diff), branch: (git(["branch", "--show-current"], { check: false }) ?? "").trim() };
}

const { stat, diff, branch } = stagedDiff();
if (!diff.trim()) fail("Nothing to describe: no changes are picked");

const prompt = [
  "Write the message of ONE git commit that holds exactly the changes below.",
  "Follow the commit skill of this workspace for the format and conventions of the message (load it with the Skill tool).",
  "Its steps that gather changes, split them into several commits or create commits do not apply: the changes are given here and the person commits them.",
  "Do not run commands. Reply with the commit message only: no preface, no code fence, no closing remark.",
  "",
  `Branch: ${branch || "(none)"}`,
  "",
  "Files:",
  stat.trimEnd(),
  "",
  diff.length > DIFF_LIMIT ? `Diff (first ${DIFF_LIMIT} of ${diff.length} characters):` : "Diff:",
  diff.slice(0, DIFF_LIMIT),
].join("\n");

// No hooks (the board and herdr ones belong to sessions people run), no MCP servers, no tool that writes.
const args = ["-p", "--model", MODEL, "--tools", "Skill,Read", "--strict-mcp-config", "--no-session-persistence",
  "--settings", JSON.stringify({ disableAllHooks: true }), "--output-format", "json"];
let out;
try {
  out = JSON.parse(execFileSync("claude", args, { cwd, input: prompt, encoding: "utf8", windowsHide: true, maxBuffer: 16 << 20, stdio: ["pipe", "pipe", "pipe"] }));
} catch (error) {
  fail(`claude -p: ${error.stderr || error.stdout || error.message}`);
}
const message = String(out.result ?? "").trim().replace(/^```[a-z]*\n([\s\S]*?)\n```$/, "$1").trim();
if (out.is_error || !message) fail(out.result || "claude -p gave no message");
process.stdout.write(JSON.stringify({ message }));
