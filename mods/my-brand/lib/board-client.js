// The board's reads for the panels (D:\personal\agent-plugins\board). `board serve` answers them in
// milliseconds and says when the board changes; while it is down they fall back to the CLI (a node start
// each) and herdr-core is asked to start it for the next read.
// The anchor tab (mods/space-anchor) and the Changes panel use it, as lib.board. The changes a person makes
// to a task from its card or its dialog (mods/task-detail) go through the CLI, below.
import { svg } from "gpui-kit";
import { exec, hc, watchFolder } from "herdr";

const DIR = "D:/personal/agent-plugins/board";
const BASE = "http://127.0.0.1:47913";
// herdr-core runs the server as this terminal. A live one holds the name, so a second start only fails;
// --rm frees it when the server exits (it does when its code changes), and the next read starts it again.
const NAME = "board-server";
const START_EVERY = 15000;
let startedAt = 0;

function startServer() {
  if (Date.now() - startedAt < START_EVERY) return;
  startedAt = Date.now();
  hc(["run", "--bg", "--no-parent", "--no-notify", "--rm", "--name", NAME, "--cwd", DIR, "--", "node", "board.mjs", "serve"])
    .catch((e) => console.log(`board-client: starting the server failed: ${e}`));
}

// A task's stages, each with its title and the theme color of its icon, the same wherever one shows.
export const STAGES = {
  backlog: ["Backlog", "muted"],
  todo: ["To do", "green"],
  progress: ["In progress", "working"],
  review: ["Review", "green"],
  done: ["Done", "done"],
  discarded: ["Discarded", "muted"],
};
export function stageColor(t, stage) {
  const [, color] = STAGES[stage] ?? STAGES.backlog;
  return color === "green" ? t.ansi10 || t.ansi2 : t[color];
}
export function stageIcon(t, stage, size = 13) {
  return svg(`mods/space-anchor/icons/stage-${stage}.svg`).size(size).flex_none().text_color(stageColor(t, stage));
}

// `route`: "view" or "agents". `query`: each flag's value, or a list of values for a repeated flag.
export async function boardRead(route, query) {
  const pairs = Object.entries(query).flatMap(([k, v]) => [v].flat().filter((x) => x != null).map((x) => [k, String(x)]));
  try {
    const r = await fetch(`${BASE}/${route}?` + pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&"));
    if (r.ok) return await r.json();
  } catch {}
  startServer();
  const r = await exec("node", [DIR + "/board.mjs", route, ...pairs.flatMap(([k, v]) => ["--" + k, v])], { timeout: 20000 });
  if (r.code !== 0) throw new Error((r.stderr || `board ${route} failed`).trim());
  return JSON.parse(r.stdout);
}

// Runs a command that changes a task, wherever it belongs; throws with the board's own words.
async function change(args) {
  let r;
  try {
    r = await exec("node", [DIR + "/board.mjs", ...args, "--any", "--session", "herdr-task-detail"], { timeout: 20000 });
  } catch (error) {
    r = { code: 1, stderr: String(error) };
  }
  if (r.code !== 0) throw new Error(String(r.stderr || r.stdout || "board did not answer").replace(/^Nothing changed\.\s*/, "").trim());
}
export const deleteTask = (task) => change(["delete", String(task.id)]);
// It won't be done: it leaves the board's columns, with why.
export const discardTask = (task, reason) => change(["discard", String(task.id), ...(reason ? ["--reason", reason] : [])]);
export const moveTask = (task, stage) => change(["stage", String(task.id), stage]);
// A discarded task goes back to the session it had, else to the backlog.
export const restoreTask = (task) => moveTask(task, task.session ? "todo" : "backlog");

// Calls `then` after each change of the board, for as long as it runs (start it in cx.spawn): the
// server's long poll, else the next change in the store's folder.
export async function onBoardChange(storeDir, then) {
  let version = null;
  for (;;) {
    let answer = null;
    try {
      const r = await fetch(`${BASE}/wait?since=${version ?? -1}`);
      if (r.ok) answer = await r.json();
    } catch {}
    if (answer) {
      if (version !== null && answer.version !== version) then();
      version = answer.version;
    } else {
      version = null;
      await watchFolder(storeDir);
      then();
    }
  }
}
