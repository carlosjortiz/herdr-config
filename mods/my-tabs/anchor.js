// Every space keeps a space-anchor mod tab first. Herdr closes a space with its last
// tab, and a terminal tab closes when its program exits or its core terminal is lost;
// a mod pane does neither, so the space outlives its shells and agents.

import { spaces, panes, machines, focused, run, notify, shared, setShared } from "herdr";

// The code several mods use (mods/my-brand/lib), published by my-brand.
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

export const ANCHOR = "space-anchor";

// The subspace dialog can't learn a new space's id (space.new reports none): it leaves
// { kind, before } in PENDING, and the next space found here that isn't in before is it. A spaceKind
// there (null included: none) is its kind, recorded through lib.spaces.
// A "temporary" space gets no anchor, so it closes with its last tab. Every other new space
// opens with the anchor only: the shell space.new always makes closes once the anchor is in.
export const TEMPORARY = "space.temporary";
const PENDING = "space.new.pending";
const PENDING_MS = 15000;

export function isTemporary(id) {
  return Boolean((shared(TEMPORARY) ?? {})[id]);
}

// Retry spacing and cap per space, so a failing tab.new/tab.move can't loop every tick.
const RETRY_MS = 5000;
const MAX_CREATES = 3;

export function anchorTabs() {
  return new Set(panes().filter((p) => p.mod === ANCHOR).map((p) => p.tab));
}

export class AnchorKeeper {
  constructor() {
    this.creates = {};
    this.moves = {};
    this.marked = new Set();
    this.bare = new Set();
    // Spaces already there when their machine's layout loaded, or seen since: any other is new.
    this.known = new Set();
    this.loaded = new Set();
  }

  // A space made since its machine loaded, still on the one shell tab space.new gives it
  // and with no anchor yet, gets the anchor alone. A tab that runs a program or a mod
  // (space.new {argv} or {tab}) stays.
  claimFresh(ready) {
    for (const m of ready) {
      if (this.loaded.has(m)) continue;
      this.loaded.add(m);
      for (const s of spaces()) if ((s.machine ?? null) === m) this.known.add(s.id);
    }
    const anchored = anchorTabs();
    for (const s of spaces()) {
      if (this.known.has(s.id) || !ready.has(s.machine ?? null)) continue;
      this.known.add(s.id);
      const shellOnly = s.tabs.length === 1 && !anchored.has(s.tabs[0].id)
        && panes().filter((p) => p.tab === s.tabs[0].id).every((p) => p.terminal && p.program?.shell);
      if (shellOnly) this.bare.add(s.id);
    }
  }

  // False while a new space is still on its way: anchoring must wait, or the new
  // space would get an anchor before its kind is known.
  claimNew(now) {
    const pending = shared(PENDING);
    if (!pending) return true;
    if (now - pending.at > PENDING_MS) {
      setShared(PENDING, null);
      return true;
    }
    const before = new Set(pending.before ?? []);
    const made = spaces().find((s) => !before.has(s.id));
    if (!made) return false;
    setShared(PENDING, null);
    if (pending.spaceKind !== undefined) lib.spaces?.setRecord(made.id, { kind: pending.spaceKind, folder: pending.folder ?? made.folder, machine: made.machine });
    if (pending.kind === "permanent") this.bare.add(made.id);
    else if (pending.kind === "temporary") {
      setShared(TEMPORARY, { ...(shared(TEMPORARY) ?? {}), [made.id]: true });
      this.marked.add(made.id);
    }
    return true;
  }

  ensure() {
    const now = Date.now();
    if (!this.claimNew(now)) return;
    // Before a machine's layout loads its spaces read as tab-less: never act on that.
    const ready = new Set(machines().filter((m) => m.layout === "ready").map((m) => m.name ?? null));
    this.claimFresh(ready);
    const anchored = anchorTabs();
    for (const s of spaces()) {
      if (!ready.has(s.machine ?? null) || this.marked.has(s.id) || isTemporary(s.id)) continue;
      const anchor = s.tabs.find((c) => anchored.has(c.id));
      if (anchor) {
        delete this.creates[s.id];
        if (this.bare.delete(s.id)) for (const c of s.tabs) if (c.id !== anchor.id) run("tab.close", { id: c.id });
        if (anchor.index !== 1 && now - (this.moves[s.id] ?? 0) >= RETRY_MS) {
          this.moves[s.id] = now;
          run("tab.move", { id: anchor.id, index: 1 });
        }
        continue;
      }
      const tried = this.creates[s.id] ?? { n: 0, at: 0 };
      if (tried.n >= MAX_CREATES || now - tried.at < RETRY_MS) continue;
      this.creates[s.id] = { n: tried.n + 1, at: now };
      run("tab.new", { space: s.id, mod: ANCHOR, props: { space: s.id }, name: "⚓", focus: false });
    }
  }
}

function refuse() {
  notify({ title: "Anchor tab", body: "The anchor keeps this space open. Close the space instead.", level: "info", timeout: 3000 });
}

export function closeActiveTab() {
  const tab = spaces().find((s) => s.active)?.tabs.find((c) => c.active);
  if (!tab) return;
  if (anchorTabs().has(tab.id)) return refuse();
  run("tab.close", { id: tab.id });
}

export function closeFocusedPane() {
  const pane = focused()?.pane;
  if (!pane) return;
  if (panes().find((p) => p.pane === pane)?.mod === ANCHOR) return refuse();
  run("pane.close", { pane });
}
