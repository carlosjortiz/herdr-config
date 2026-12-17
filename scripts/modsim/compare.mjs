// node scripts/modsim/compare.mjs <scenario.mjs> <mod> [--ref HEAD]
// Plays the scenario against mods/<mod> as committed at <ref> and as it is now, then reports
// whether what the person sees and what the mod does differ, and what each run cost.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const args = process.argv.slice(2);
const [scenario, mod] = args;
const ref = args.includes("--ref") ? args[args.indexOf("--ref") + 1] : "HEAD";
const json = args.includes("--json");

// Effects a person or another mod can observe. exec/hc are cost, listed apart.
const EFFECTS = new Set(["run", "openOverlay", "closeOverlay", "notify", "setShared", "writeTextFile", "setAgentOrder", "host"]);

function git(...a) {
  const r = spawnSync("git", a, { cwd: root, encoding: "buffer", maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function exportRef() {
  const dir = mkdtempSync(join(tmpdir(), "modsim-"));
  // With the code the mods share, which run.mjs loads from the folder next to the mod's.
  const files = git("ls-tree", "-r", "--name-only", ref, `mods/${mod}`, "mods/my-brand/lib").toString().split("\n").filter(Boolean);
  for (const f of files) {
    const out = join(dir, f.slice("mods/".length));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, git("show", `${ref}:${f}`));
  }
  return dir;
}

function play(modDir) {
  const r = spawnSync(process.execPath, [join(here, "run.mjs"), scenario, modDir], { encoding: "utf8", maxBuffer: 256 << 20 });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}

const signature = (e) => (e.kind === "exec" ? `${e.command} ${e.args.slice(0, 3).join(" ")}` : `hc ${e.args.slice(0, 2).join(" ")}`);
function cost(result) {
  const calls = {};
  for (const e of result.trace) if (e.kind === "exec" || e.kind === "hc") calls[signature(e)] = (calls[signature(e)] ?? 0) + 1;
  return { calls, notifies: result.notifies, renders: result.renders };
}

const effects = (result) => result.trace.filter((e) => EFFECTS.has(e.kind)).map(({ t, ...rest }) => JSON.stringify(rest));

function firstDiff(a, b, path = "") {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a && b && typeof a === "object" && typeof b === "object") {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const d = firstDiff(a[k], b[k], `${path}/${k}`);
      if (d) return d;
    }
  }
  return { path, before: JSON.stringify(a)?.slice(0, 200), after: JSON.stringify(b)?.slice(0, 200) };
}

const refDir = exportRef();
let before, after;
try {
  before = play(join(refDir, mod));
  after = play(join(root, "mods", mod));
} finally {
  rmSync(refDir, { recursive: true, force: true });
}

const report = { scenario, mod, ref, views: [], effects: null, errors: { before: before.errors, after: after.errors } };
const labels = [...new Set([...before.snapshots, ...after.snapshots].map((s) => s.label))];
for (const label of labels) {
  const a = before.snapshots.find((s) => s.label === label)?.tree;
  const b = after.snapshots.find((s) => s.label === label)?.tree;
  report.views.push({ label, same: JSON.stringify(a) === JSON.stringify(b), diff: firstDiff(a, b) });
}
const ea = effects(before), eb = effects(after);
report.effects = { same: JSON.stringify(ea) === JSON.stringify(eb), before: ea.length, after: eb.length,
  onlyBefore: ea.filter((x) => !eb.includes(x)).slice(0, 5), onlyAfter: eb.filter((x) => !ea.includes(x)).slice(0, 5) };
report.cost = { before: cost(before), after: cost(after) };
report.metrics = Object.fromEntries([...new Set([...Object.keys(before.metrics ?? {}), ...Object.keys(after.metrics ?? {})])]
  .map((k) => [k, { before: before.metrics?.[k] ?? null, after: after.metrics?.[k] ?? null }]));

if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const same = report.views.every((v) => v.same) && report.effects.same;
  console.log(`${mod} / ${scenario.split(/[\\/]/).pop()}: behavior ${same ? "SAME" : "DIFFERS"} (ref ${ref})`);
  for (const v of report.views) console.log(`  view ${v.same ? "same " : "DIFF "} ${v.label}${v.diff ? `  ${v.diff.path}: ${v.diff.before} -> ${v.diff.after}` : ""}`);
  console.log(`  effects ${report.effects.same ? "same" : "DIFF"} (${report.effects.before} -> ${report.effects.after})`);
  for (const x of report.effects.onlyBefore) console.log(`    only before: ${x.slice(0, 160)}`);
  for (const x of report.effects.onlyAfter) console.log(`    only after:  ${x.slice(0, 160)}`);
  for (const [k, m] of Object.entries(report.metrics)) console.log(`  metric ${k}: ${m.before} -> ${m.after}`);
  const total = (c) => Object.values(c.calls).reduce((n, x) => n + x, 0);
  console.log(`  cost: processes ${total(report.cost.before)} -> ${total(report.cost.after)}, notifies ${report.cost.before.notifies} -> ${report.cost.after.notifies}, renders ${report.cost.before.renders} -> ${report.cost.after.renders}`);
  for (const k of new Set([...Object.keys(report.cost.before.calls), ...Object.keys(report.cost.after.calls)]))
    console.log(`    ${String(report.cost.before.calls[k] ?? 0).padStart(4)} -> ${String(report.cost.after.calls[k] ?? 0).padEnd(4)} ${k.slice(0, 110)}`);
  for (const [side, errs] of Object.entries(report.errors)) for (const e of errs.slice(0, 3)) console.log(`  error (${side}): ${e.split("\n")[0]}`);
}
