// Claude Code hook: labels this terminal main=free while Claude's main thread waits for
// you. Claude reports "working" as long as a background sub-agent runs, even with the
// main thread free; my-agents reads the label to tell the two apart.
//   Stop                           -> node claude-main.mjs free
//   UserPromptSubmit, SessionStart -> node claude-main.mjs busy
import { spawnSync } from "node:child_process";

const terminal = process.env.HC_TERMINAL_ID;
if (terminal) {
  const label = process.argv[2] === "free" ? "main=free" : "main=";
  spawnSync("hc", ["label", terminal, label], { stdio: "ignore", windowsHide: true });
}
