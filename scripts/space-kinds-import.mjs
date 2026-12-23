// One-off, kept as the record of the migration to space kinds: writes data/my-spaces/kinds-import.json,
// the kind of every space open then. Worktree spaces point at their repo's space ({ of }). Prints what it
// decided and the spaces it left out. Its loader (my-spaces.import_kinds, lib.spaces.importKinds) ran once
// and was removed; see git history to load such a file again.
//   node scripts/space-kinds-import.mjs [--dry]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const home = join(dirname(fileURLToPath(import.meta.url)), "..");
const norm = (p) => String(p ?? "").replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
const base = (p) => norm(p).split("\\").pop();

const WORKSPACE = ["D:\\personal", "D:\\businet", "D:\\bitallink", "D:\\third-party", "D:\\work\\TreewInc"].map(norm);
const DEVSPACE_NAMES = ["andemu-devspace", "caos-devspace", "ecos-devspace", "enmibarrio-devspace", "pulso-devspace", "top-ups-devspace", "compass-chat-devspace", "navis-devspace", "wade-devspace"];
const DEVSPACE_FOLDERS = ["D:\\personal\\space-dev"].map(norm);
const CODE_NAMES = ["agent-plugins", "agent-skills", "herdr-config", "caos", "flutter_billing_app", "enmibarrio", "pulso-api", "pulso-web", "navis", "tree-sitter-navis", "wade", "firefox-devtools-mcp", "obscura"];
const CODE_FOLDERS = ["D:\\personal\\space-dev\\repos\\space-dev"].map(norm);
const CODE_UNDER = norm("D:\\work\\TreewInc\\repos");
const TEST_NAMES = ["pulso-e2e"];
const TEST_FOLDERS = ["D:\\work\\TreewInc\\qa-treew"].map(norm);
const NONE_NAMES = ["videos"];
const NONE_FOLDERS = ["D:\\bitallink\\logo"].map(norm);
// Open: the user hasn't said what it is.
const LEFT_OUT = ["D:\\work\\TreewInc\\dbs-treew"].map(norm);

function kindOf(folder) {
  const f = norm(folder), name = base(folder);
  if (WORKSPACE.includes(f)) return "workspace";
  if (DEVSPACE_FOLDERS.includes(f) || DEVSPACE_NAMES.includes(name)) return "devspace";
  if (TEST_FOLDERS.includes(f) || TEST_NAMES.includes(name)) return "test";
  if (NONE_FOLDERS.includes(f) || NONE_NAMES.includes(name)) return null;
  if (CODE_FOLDERS.includes(f) || CODE_NAMES.includes(name)) return "code";
  if (dirname(f.replace(/\\/g, "/")).replace(/\//g, "\\") === CODE_UNDER) return "code";
  return undefined;
}

// The main checkout of a linked worktree, or null.
function mainOf(folder) {
  try {
    const git = (arg) => execFileSync("git", ["rev-parse", "--path-format=absolute", arg], { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const top = git("--show-toplevel"), common = git("--git-common-dir");
    return norm(common) === norm(`${top}/.git`) ? null : common.replace(/[\\/]\.git$/, "");
  } catch { return null; }
}

const spaces = JSON.parse(execFileSync("herdr-app", ["ls"], { encoding: "utf8" })).spaces;
const shared = JSON.parse(readFileSync(join(home, "shared.json"), "utf8"));
const byFolder = new Map(spaces.map((s) => [norm(s.folder), s]));
const records = {}, rows = [], left = [];
for (const s of spaces) {
  const rec = { folder: s.folder.replace(/[\\/]+$/, ""), ...(s.machine ? { machine: s.machine } : {}) };
  const main = mainOf(s.folder);
  if (main) {
    const parent = byFolder.get(norm(main));
    if (parent) { records[s.id] = { of: parent.id, ...rec }; rows.push([s.id, `of ${parent.name}`, s.folder]); }
    else left.push([s.id, "worktree: no space at its repo", s.folder]);
    continue;
  }
  if (LEFT_OUT.includes(norm(s.folder))) { left.push([s.id, "open question", s.folder]); continue; }
  const kind = kindOf(s.folder);
  if (kind === undefined) { left.push([s.id, "no rule", s.folder]); continue; }
  records[s.id] = { kind, ...rec };
  rows.push([s.id, kind ?? "none", s.folder]);
}

// wade's space was reopened with a new id: it goes back under wade-devspace.
const subspaces = {};
const wade = byFolder.get(norm("D:\\bitallink\\wade-devspace\\repo\\wade")) ?? byFolder.get(norm("D:\\bitallink\\wade-devspace\\repos\\wade"));
const wadeDev = byFolder.get(norm("D:\\bitallink\\wade-devspace"));
if (wade && wadeDev && shared.subspaces?.[wade.id] !== wadeDev.id) subspaces[wade.id] = wadeDev.id;

const roots = {};
for (const w of shared.workspaces ?? []) if (w.name === "bitallink" && !(w.roots ?? []).length) roots[w.id] = ["D:\\bitallink"];

const out = { records, subspaces, roots, drop: ["space.types"] };
for (const [id, kind, folder] of rows) console.log(`${kind.padEnd(28)} ${folder}  ${id}`);
console.log(`\nleft out (${left.length}):`);
for (const [id, why, folder] of left) console.log(`  ${why.padEnd(30)} ${folder}  ${id}`);
console.log(`\nsubspaces: ${JSON.stringify(subspaces)}\nroots: ${JSON.stringify(roots)}`);
if (!process.argv.includes("--dry")) {
  const file = join(home, "data", "my-spaces", "kinds-import.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`\nwrote ${file}`);
}
