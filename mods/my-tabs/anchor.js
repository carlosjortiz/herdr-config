// Every space keeps a space-anchor mod tab first. Herdr closes a space with its last
// tab, and a terminal tab closes when its program exits or its core terminal is lost;
// a mod pane does neither, so the space outlives its shells and agents.

import { spaces, panes, machines, focused, run, notify, shared, setShared } from "herdr";

export const ANCHOR = "space-anchor";

// Spaces made from my-menu's "Temporary space" get no anchor, so they close with
// their last tab. my-menu can't learn the new id (space.new reports none): it leaves
// the ids that existed before in PENDING, and the next new space found here is it.
export const TEMPORARY = "space.temporary";
const PENDING = "space.temporary.pending";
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
  }

  // False while a temporary space is still on its way: anchoring must wait, or the
  // new space would get an anchor before it is known to be temporary.
  claimTemporary(now) {
    const pending = shared(PENDING);
    if (!pending) return true;
    if (now - pending.at > PENDING_MS) {
      setShared(PENDING, null);
      return true;
    }
    const before = new Set(pending.before ?? []);
    const made = spaces().find((s) => !before.has(s.id));
    if (!made) return false;
    setShared(TEMPORARY, { ...(shared(TEMPORARY) ?? {}), [made.id]: true });
    setShared(PENDING, null);
    this.marked.add(made.id);
    return true;
  }

  ensure() {
    const now = Date.now();
    if (!this.claimTemporary(now)) return;
    // Before a machine's layout loads its spaces read as tab-less: never act on that.
    const ready = new Set(machines().filter((m) => m.layout === "ready").map((m) => m.name ?? null));
    const anchored = anchorTabs();
    for (const s of spaces()) {
      if (!ready.has(s.machine ?? null) || this.marked.has(s.id) || isTemporary(s.id)) continue;
      const anchor = s.tabs.find((c) => anchored.has(c.id));
      if (anchor) {
        delete this.creates[s.id];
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
