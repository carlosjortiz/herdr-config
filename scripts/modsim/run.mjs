// node scripts/modsim/run.mjs <scenario.mjs> <mod folder>
// Plays a scenario against one mod under the fake host and prints the recorded result as JSON.
// The code the mods share (mods/my-brand/lib) is loaded first, as my-brand does in the app; a scenario
// with `lib: false` starts without it and loads it with sim.loadLib().
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";

const [scenarioPath, modDir] = process.argv.slice(2);
if (!scenarioPath || !modDir) {
  console.error("usage: run.mjs <scenario.mjs> <mod folder>");
  process.exit(2);
}
const libDir = resolve(modDir, "..", "my-brand", "lib");
process.env.MODSIM_SCAN = [resolve(modDir), libDir].join(";");
register("./loader.mjs", import.meta.url);

const { install } = await import("./runtime.mjs");
const scenario = (await import(pathToFileURL(resolve(scenarioPath)).href)).default;
const sim = install(scenario);
sim.loadLib = () => import(pathToFileURL(join(libDir, "index.js")).href);
if (scenario.lib !== false) await sim.loadLib();
const mod = await import(pathToFileURL(join(resolve(modDir), scenario.entry ?? "main.js")).href);
try {
  await scenario.play(sim, mod.default);
} catch (e) {
  sim.errors.push(String(e?.stack ?? e));
}
sim.restore();
process.stdout.write(JSON.stringify(sim.result()));
process.exit(0);
