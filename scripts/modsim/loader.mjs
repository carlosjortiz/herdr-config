// Resolves the host modules a mod imports ("herdr", "gpui-kit", ...) to stubs whose exports come
// from the simulator runtime (runtime.mjs), so a mod's own code runs unchanged under Node.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const HOST = new Set(["herdr", "gpui-kit", "gpui-base", "gpui", "gpui-component", "gpui-shell"]);

function jsFiles(dir) {
  let out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { if (name !== "node_modules") out = out.concat(jsFiles(path)); }
    else if (name.endsWith(".js") || name.endsWith(".mjs")) out.push(path);
  }
  return out;
}

// Every name any scanned file imports from `spec`.
function importedNames(spec) {
  const names = new Set();
  const pattern = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*["']${spec}["']`, "g");
  for (const dir of (process.env.MODSIM_SCAN ?? "").split(";").filter(Boolean)) {
    for (const file of jsFiles(dir)) {
      for (const m of readFileSync(file, "utf8").matchAll(pattern)) {
        for (const part of m[1].split(",")) {
          const name = part.trim().split(/\s+as\s+/)[0].trim();
          if (name) names.add(name);
        }
      }
    }
  }
  return [...names];
}

export async function resolve(spec, context, next) {
  if (HOST.has(spec)) return { url: `modsim:${spec}`, shortCircuit: true };
  return next(spec, context);
}

export async function load(url, context, next) {
  if (!url.startsWith("modsim:")) return next(url, context);
  const spec = url.slice("modsim:".length);
  const source = importedNames(spec)
    .map((n) => `export const ${n} = globalThis.__modsim.bind(${JSON.stringify(spec)}, ${JSON.stringify(n)});`)
    .join("\n");
  return { format: "module", source, shortCircuit: true };
}
