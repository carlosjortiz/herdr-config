// Snapshots the spaces document (herdr-core's docs.json) and the shared workspace /
// subspace maps whenever their structure changes, keeping the newest KEEP files.
// History instead of one file: a wiped layout must not overwrite the last good copy.

import * as fs from "fs/promises";
import { home, appHome, shared } from "herdr";

const KEEP = 200;
const SHARED_KEYS = ["workspaces", "workspace.active", "space.workspace", "subspaces", "space.kinds", "space.colors", "space.types"];

const docsPath = () => `${home()}\\AppData\\Local\\herdr-core\\default\\docs.json`;
const backupDir = () => `${appHome()}\\data\\space-backups`;

// Only what restoring needs: version and focus churn must not create a file each tick.
function structure(docs, sharedState) {
  const spaces = docs?.["herdr-app"]?.value?.spaces ?? [];
  return JSON.stringify({
    spaces: spaces.map((s) => ({ id: s.id, name: s.name, folder: s.folder, tabs: (s.tabs ?? []).map((c) => ({ id: c.id, name: c.name })) })),
    shared: sharedState,
  });
}

export class SpaceBackup {
  constructor() {
    this.last = null;
  }

  async run() {
    let docs;
    try {
      docs = JSON.parse(await fs.readFile(docsPath(), "utf8"));
    } catch {
      return;
    }
    const sharedState = Object.fromEntries(SHARED_KEYS.map((k) => [k, shared(k) ?? null]));
    const key = structure(docs, sharedState);
    if (key === this.last) return;
    const dir = backupDir();
    await fs.mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    await fs.writeFile(`${dir}\\${stamp}.json`, JSON.stringify({ at: new Date().toISOString(), docs, shared: sharedState }, null, 1), "utf8");
    this.last = key;
    const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".json")).sort();
    for (const old of files.slice(0, Math.max(0, files.length - KEEP))) await fs.rm(`${dir}\\${old}`);
  }
}
