#!/usr/bin/env node
// Draw a Mermaid diagram as a picture herdr can show, with mermaid-cli (`mmdc`, pnpm add -g
// @mermaid-js/mermaid-cli) and the computer's own Edge. A diagram is drawn once: its file is named
// after its source, in data/automations/diagrams (a mod's image() reads only herdr's folder).
//
//   node ~/.config/herdr-app/scripts/mermaid.mjs '<source>' [light]
//
// Prints { file, width, height }: the path from herdr's folder and the size it was drawn for, or { error }.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HOME = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = "data/automations/diagrams";
const SCALE = 2;
const BROWSERS = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe"];

const [source, theme] = process.argv.slice(2);
try {
  if (!source?.trim()) throw new Error("no diagram");
  const look = theme === "light" ? "default" : "dark";
  const name = createHash("sha256").update(`${look}\n${source}`).digest("hex").slice(0, 20);
  const file = `${DIR}/${name}.png`, path = join(HOME, file);
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    const input = path.replace(/png$/, "mmd"), config = path.replace(/png$/, "json");
    const browser = BROWSERS.find(existsSync);
    writeFileSync(input, source);
    writeFileSync(config, JSON.stringify({ ...(browser ? { executablePath: browser } : {}), headless: true }));
    try {
      // Through pwsh, which finds pnpm's mmdc.ps1; the paths are ours, with no quote in them.
      execFileSync("pwsh", ["-NoProfile", "-Command", `mmdc -i '${input}' -o '${path}' -p '${config}' -t ${look} -b transparent -s ${SCALE} -q; exit $LASTEXITCODE`], { encoding: "utf8", windowsHide: true, timeout: 60000, stdio: ["ignore", "pipe", "pipe"] });
    } finally {
      rmSync(input, { force: true });
      rmSync(config, { force: true });
    }
    if (!existsSync(path)) throw new Error("mmdc drew nothing");
  }
  // A PNG's size stands at bytes 16 to 23.
  const head = readFileSync(path).subarray(16, 24);
  console.log(JSON.stringify({ file, width: head.readUInt32BE(0) / SCALE, height: head.readUInt32BE(4) / SCALE }));
} catch (error) {
  console.log(JSON.stringify({ error: String(error.stderr || error.message).trim().split("\n").slice(0, 3).join(" ").slice(0, 300) }));
}
