// Generated from mods/space-anchor/board-client.js by scripts/sync-board-client.py: edit that file.
// The board's reads for the panels (D:\personal\agent-plugins\board). `board serve` answers them in
// milliseconds and says when the board changes; while it is down they fall back to the CLI (a node start
// each) and herdr-core is asked to start it for the next read.
// One source: mods/space-anchor/board-client.js; scripts/sync-board-client.py copies it into the other mods.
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
