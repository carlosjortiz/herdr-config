// node --test scripts/space-folder.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { busyReason, moveSpace } from "./space-folder.mjs";

const space = (id, folder, terminals = []) => ({
  id, folder, name: id,
  tabs: [{ id: `tb-${id}`, root: { type: "row", children: terminals.map((t) => ({ type: "block", content: { terminal: t } })) } }],
});
const shell = (pid, over = {}) => ({ state: "live", status: null, pid, foreground: { name: "pwsh.exe", pid }, ...over });

// A herdr-core that keeps the document, can lose a race `conflicts` times, and records what is sent.
function fakeCore({ spaces, conflicts = 0, terms = {}, screens = {}, dirs = ["D:\\new"], procs = [] }) {
  const core = { doc: { spaces }, version: 7, sets: 0, sent: [] };
  core.io = {
    isDir: (p) => dirs.includes(p),
    processes: () => procs,
    rpc(method, params) {
      if (method === "doc.get") return { result: { value: structuredClone(core.doc), version: core.version } };
      core.sets++;
      if (conflicts > 0) { conflicts--; core.version++; return { error: { message: "conflict", data: { kind: "conflict" } } }; }
      if (params.version !== core.version) return { error: { message: "conflict", data: { kind: "conflict" } } };
      core.doc = params.value; core.version++;
      return { result: { version: core.version } };
    },
    hc(args) {
      if (args[0] === "get") return terms[args[1]] ? { code: 0, stdout: JSON.stringify(terms[args[1]]) } : { code: 1, stdout: "" };
      if (args[0] === "read") return { code: 0, stdout: screens[args[1]] ?? "" };
      core.sent.push([args[1], args[2]]);
      return { code: 0, stdout: "" };
    },
  };
  return core;
}

test("only the space's folder changes, with the version read", () => {
  const core = fakeCore({ spaces: [space("spA", "D:\\old"), space("spB", "D:\\other")] });
  const before = structuredClone(core.doc);
  const got = moveSpace("spA", "D:/new/", {}, core.io);
  assert.equal(got.ok, true);
  assert.equal(got.from, "D:\\old");
  before.spaces[0].folder = "D:\\new";
  assert.deepEqual(core.doc, before);
});

test("a conflict reads again and retries; it never writes over a newer document", () => {
  const core = fakeCore({ spaces: [space("spA", "D:\\old")], conflicts: 2 });
  assert.equal(moveSpace("spA", "D:\\new", {}, core.io).ok, true);
  assert.equal(core.sets, 3);
  assert.equal(core.doc.spaces[0].folder, "D:\\new");
  const stuck = fakeCore({ spaces: [space("spA", "D:\\old")], conflicts: 99 });
  const got = moveSpace("spA", "D:\\new", {}, stuck.io);
  assert.equal(got.ok, false);
  assert.equal(stuck.doc.spaces[0].folder, "D:\\old");
});

test("nothing is written when the folder, the space or its folder field is wrong", () => {
  for (const [spaces, folder, error] of [
    [[space("spA", "D:\\old")], "D:\\missing", /No folder/],
    [[space("spB", "D:\\old")], "D:\\new", /isn't in/],
    [[space("spA", "D:\\old"), space("spA", "D:\\old")], "D:\\new", /more than once/],
    [[{ ...space("spA", "D:\\old"), folder: 3 }], "D:\\new", /no folder/],
  ]) {
    const core = fakeCore({ spaces });
    const got = moveSpace("spA", folder, {}, core.io);
    assert.equal(got.ok, false);
    assert.match(got.error, error);
    assert.equal(core.sets, 0);
  }
});

test("--cd goes only to shells at a bare prompt with no process under them", () => {
  const core = fakeCore({
    spaces: [space("spA", "D:\\old", ["t1", "t2", "t3", "t4", "t5", "t6", "t7"])],
    // herdr-core shows the shell in front while it runs ping (Windows): its child gives it away.
    procs: [{ pid: 71, ppid: 70, name: "PING.EXE" }, { pid: 99, ppid: 1, name: "other.exe" }],
    terms: {
      t1: shell(10),
      t2: shell(20, { foreground: { name: "node.exe", pid: 21 } }),
      t3: shell(30, { status: { app: "claude-code", state: "idle" } }),
      t4: shell(40),
      t5: shell(50, { foreground: { name: "bash.exe", pid: 50 } }),
      t7: shell(70),
    },
    screens: { t1: "PS D:\\old> echo hi\nhi\n❯\n\n", t2: "❯ node x.js\n", t3: "❯\n", t4: "❯ git sta", t5: "$ \n", t7: "Reply from 127.0.0.1\n❯" },
  });
  const got = moveSpace("spA", "D:\\new", { cd: true }, core.io);
  assert.deepEqual(got.moved, ["t1", "t5"]);
  assert.deepEqual(got.skipped.map((s) => [s.t, s.why]), [["t2", "a program in front"], ["t3", "an agent"], ["t4", "not at a bare prompt"], ["t6", "not live"], ["t7", "running PING.EXE"]]);
  assert.deepEqual(core.sent, [["t1", "Set-Location -LiteralPath 'D:\\new'"], ["t5", "cd 'D:\\new'"]]);
});

test("a cd quotes the folder for its shell", () => {
  const core = fakeCore({ spaces: [space("spA", "D:\\old", ["t1"])], terms: { t1: shell(10) }, screens: { t1: "❯" }, dirs: ["D:\\it's"] });
  moveSpace("spA", "D:\\it's", { cd: true }, core.io);
  assert.deepEqual(core.sent, [["t1", "Set-Location -LiteralPath 'D:\\it''s'"]]);
});

test("a busy reason for anything that isn't surely idle", () => {
  assert.equal(busyReason(null, "❯", []), "not live");
  assert.equal(busyReason(shell(1, { foreground: { name: "vim", pid: 2 } }), "❯", []), "a program in front");
  assert.equal(busyReason(shell(1, { foreground: { name: "python.exe", pid: 1 } }), ">>>", []), "not a known shell");
  assert.equal(busyReason(shell(1), ">>>", ["python.exe"]), "running python.exe");
  assert.equal(busyReason(shell(1), "❯", null), "can't see its processes");
  assert.equal(busyReason(shell(1), "", []), "not at a bare prompt");
  assert.equal(busyReason(shell(1), "❯", []), null);
});

test("no process list: no terminal gets a cd", () => {
  const core = fakeCore({ spaces: [space("spA", "D:\\old", ["t1"])], terms: { t1: shell(10) }, screens: { t1: "❯" }, procs: null });
  const got = moveSpace("spA", "D:\\new", { cd: true }, core.io);
  assert.equal(got.ok, true);
  assert.deepEqual(core.sent, []);
  assert.deepEqual(got.skipped, [{ t: "t1", why: "can't see its processes" }]);
});

test("numbers go back as herdr-core wrote them", () => {
  const line = '{"id":1,"result":{"version":3,"value":{"spaces":[{"id":"spA","folder":"D:\\\\old","tabs":[{"root":{"children":[{"size":{"weight":1.0}}]}}]}]}}}';
  const keep = (_k, v, ctx) => (typeof v === "number" ? JSON.rawJSON(ctx.source) : v);
  let sent = null;
  const io = {
    isDir: () => true, processes: () => [], hc: () => ({ code: 1, stdout: "" }),
    rpc: (method, params) => {
      if (method === "doc.set") { sent = JSON.stringify(params.value); return { result: { version: 4 } }; }
      return { ...JSON.parse(line), preserved: JSON.parse(line, keep) };
    },
  };
  assert.equal(moveSpace("spA", "D:\\new", {}, io).ok, true);
  assert.equal(sent, '{"spaces":[{"id":"spA","folder":"D:\\\\new","tabs":[{"root":{"children":[{"size":{"weight":1.0}}]}}]}]}');
});
