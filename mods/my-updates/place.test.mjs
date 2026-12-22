// node --test mods/my-updates/place.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unpack, swapIn } from "./place.mjs";

const SYSTEM = join(process.env.SystemRoot ?? "C:\\Windows", "System32");

function sandbox(t) {
  const folder = mkdtempSync(join(tmpdir(), "my-updates-"));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return folder;
}

test("the program comes out of a zip named .part", (t) => {
  const box = sandbox(t);
  writeFileSync(join(box, "tool.exe"), "new");
  const made = spawnSync(join(SYSTEM, "tar.exe"), ["-a", "-cf", join(box, "tool.zip"), "-C", box, "tool.exe"]);
  assert.equal(made.status, 0);
  copyFileSync(join(box, "tool.zip"), join(box, "tool-1.0.0.part"));
  assert.equal(readFileSync(unpack(join(box, "tool-1.0.0.part"), "tool.exe", join(box, "out")), "utf8"), "new");
  assert.throws(() => unpack(join(box, "tool-1.0.0.part"), "other.exe", join(box, "out")), /could not unpack/);
});

test("a first install has nothing to step aside", (t) => {
  const box = sandbox(t);
  writeFileSync(join(box, "fresh"), "new");
  swapIn(join(box, "bin", "tool.exe"), join(box, "fresh"));
  assert.deepEqual(readdirSync(join(box, "bin")), ["tool.exe"]);
});

test("a program that is running is replaced, and its old copy goes at a later update", async (t) => {
  const box = sandbox(t), exe = join(box, "tool.exe");
  copyFileSync(join(SYSTEM, "PING.EXE"), exe);
  const child = spawn(exe, ["-n", "30", "127.0.0.1"], { stdio: "ignore", windowsHide: true });
  await once(child, "spawn");
  try {
    writeFileSync(join(box, "fresh"), "second");
    swapIn(exe, join(box, "fresh"));
    assert.equal(readFileSync(exe, "utf8"), "second");
    assert.equal(readdirSync(box).filter((n) => n.startsWith("tool.exe.old.")).length, 1);
  } finally {
    child.kill();
    await once(child, "exit");
  }
  writeFileSync(join(box, "fresh"), "third");
  swapIn(exe, join(box, "fresh"));
  assert.equal(readFileSync(exe, "utf8"), "third");
  assert.deepEqual(readdirSync(box), ["tool.exe"]);
});

test("when the new one can't be put in, the old one stays", (t) => {
  const box = sandbox(t), exe = join(box, "tool.exe");
  writeFileSync(exe, "old");
  assert.throws(() => swapIn(exe, join(box, "missing")));
  assert.equal(readFileSync(exe, "utf8"), "old");
  assert.equal(existsSync(exe), true);
});
