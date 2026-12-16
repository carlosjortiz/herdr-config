// node --test scripts/worktree-close.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "./worktree-close.mjs";
import { openFolders, orphans } from "./worktree-sweep.mjs";

const TREE = "D:/code/app/.worktrees/feat-x";
const term = (address, cwd, over = {}) => ({ address, cwd, state: "live", parent: null, labels: {}, status: null, ...over });
const pane = (address, cwd, space, over = {}) => term(address, cwd, { labels: { "herdr.space": space }, ...over });
const working = { app: "claude-code", state: "working" };

test("a space whose terminals all stand in the worktree is closed", () => {
  const got = decide(TREE, [
    pane("t1", "d:\\code\\app\\.worktrees\\feat-x", "spA", { status: { app: "claude-code", state: "done" } }),
    pane("t2", "D:\\code\\app\\.worktrees\\feat-x\\src", "spA"),
    pane("t3", "D:\\code\\app", "spMain"),
    pane("t4", "D:\\code\\app\\.worktrees\\feat-xy", "spOther"),
  ]);
  assert.deepEqual(got, { spaces: ["spA"], ends: ["t1", "t2"], busy: [], foreign: [] });
});

test("an agent at work in the space is busy, unless only its sub-agents run", () => {
  const got = decide(TREE, [
    pane("t1", TREE, "spA", { status: working }),
    pane("t2", TREE, "spA", { status: working, labels: { "herdr.space": "spA", main: "free" } }),
  ]);
  assert.deepEqual(got.busy, ["t1"]);
});

test("a helper of the space's agent ends with it, and counts when it works", () => {
  const got = decide(TREE, [
    pane("t1", TREE, "spA"),
    term("t2", "D:\\elsewhere", { parent: "t1", status: working }),
  ]);
  assert.deepEqual([got.spaces, got.ends, got.busy], [["spA"], ["t1", "t2"], ["t2"]]);
});

test("a terminal of another space standing in the worktree holds it", () => {
  const got = decide(TREE, [
    pane("t1", TREE, "spA"),
    pane("t5", TREE + "/docs", "spMain"),
    pane("t6", "D:\\code\\app", "spMain"),
    term("t7", TREE, { parent: "t6" }),
    term("t8", TREE),
  ]);
  assert.deepEqual([got.spaces, got.foreign], [["spA"], ["t5", "t7", "t8"]]);
});

test("a space Herdr ended the terminals of is known by them, when it still exists", () => {
  const ended = [
    pane("t1", TREE, "spA", { state: "finished", status: working }),
    pane("t2", TREE, "spGone", { state: "finished" }),
    term("t3", TREE, { state: "finished" }),
  ];
  assert.deepEqual(decide(TREE, ended, ["spA"]), { spaces: ["spA"], ends: [], busy: [], foreign: [] });
  assert.deepEqual(decide(TREE, ended).spaces, ["spA", "spGone"]);
});

test("live terminals say whose a space is, over the finished ones", () => {
  const old = pane("t1", "D:\\code\\app", "spA", { state: "finished" });
  assert.deepEqual(decide(TREE, [old, pane("t2", TREE, "spA")]).spaces, ["spA"]);
  assert.deepEqual(decide(TREE, [pane("t3", TREE, "spB", { state: "finished" }), pane("t4", "D:\\code\\app", "spB")]).spaces, []);
});

test("a space with no terminal yet is the worktree's by the folder it was made in", () => {
  const folders = [{ id: "spNew", folder: "D:\\code\\app\\.worktrees\\feat-x" }, { id: "spMain", folder: "D:\\code\\app" }, { id: "spGone", folder: TREE }];
  const all = [pane("t1", "D:\\code\\app", "spMain")];
  assert.deepEqual(decide(TREE, all, ["spNew", "spMain"], folders).spaces, ["spNew"]);
  // Its terminals, once it has some, say where it stands now.
  assert.deepEqual(decide(TREE, [pane("t2", "D:\\code\\app", "spNew")], ["spNew"], folders).spaces, []);
  assert.deepEqual(openFolders(all, ["spNew", "spMain"], folders), ["D:\\code\\app", "D:\\code\\app\\.worktrees\\feat-x"]);
});

test("a space whose folder is gone is left behind, unless it is away, on a missing drive or has a live terminal", () => {
  const there = new Set(["D:\\", "D:\\code\\app"]);
  const folders = [
    { id: "spGone", folder: "D:\\code\\app\\.worktrees\\old", machine: null },
    { id: "spHere", folder: "D:\\code\\app", machine: null },
    { id: "spAway", folder: "/home/me/old", machine: "server" },
    { id: "spDrive", folder: "E:\\usb\\repo", machine: null },
    { id: "spLive", folder: "D:\\code\\app\\.worktrees\\moved", machine: null },
    { id: "spClosed", folder: "D:\\code\\gone", machine: null },
  ];
  const all = [pane("t1", "D:\\code\\app", "spLive"), pane("t2", "D:\\x", "spGone", { state: "finished" })];
  const known = ["spGone", "spHere", "spAway", "spDrive", "spLive"];
  assert.deepEqual(orphans(folders, all, known, (p) => there.has(p)).map((s) => s.id), ["spGone"]);
  assert.deepEqual(orphans(null, all), []);
});

test("the sweep looks at each folder of an existing space's terminals once", () => {
  const all = [
    pane("t1", "D:\\code\\app", "spMain"),
    pane("t2", "d:/code/app/", "spMain", { state: "finished" }),
    pane("t3", TREE, "spA", { state: "finished" }),
    pane("t4", "D:\\gone", "spGone"),
    term("t5", "D:\\helper"),
  ];
  assert.deepEqual(openFolders(all, ["spMain", "spA"]), ["D:\\code\\app", TREE]);
});
