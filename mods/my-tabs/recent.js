// Ctrl+Tab goes to the tab used before this one in the same space, as Alt+Tab does
// on Windows. A mod never sees Ctrl come up, so presses close together count as one
// hold: each goes one tab further down the order frozen at the first press.
const HOLD_MS = 1000;

export class RecentTabs {
  constructor() {
    this.order = {};
    this.walk = null;
  }

  // The space's tabs, most recently used first; tabs never shown follow in strip order.
  list(space) {
    const ids = space.tabs.map((t) => t.id);
    const used = (this.order[space.id] ?? []).filter((id) => ids.includes(id));
    return [...used, ...ids.filter((id) => !used.includes(id))];
  }

  shown(space, tabId) {
    if (!tabId) return;
    const rest = (this.order[space.id] ?? []).filter((id) => id !== tabId);
    this.order[space.id] = [tabId, ...rest];
  }

  // by: +1 one step back in time, -1 one step forward. Returns the tab to select.
  step(space, by, now = Date.now()) {
    const w = this.walk;
    if (!w || w.space !== space.id || now - w.at > HOLD_MS) {
      this.walk = { space: space.id, list: this.list(space), at: now, index: 0 };
    }
    const walk = this.walk;
    walk.list = walk.list.filter((id) => space.tabs.some((t) => t.id === id));
    walk.at = now;
    if (walk.list.length < 2) return null;
    walk.index = (walk.index + by + walk.list.length) % walk.list.length;
    const target = walk.list[walk.index];
    this.order[space.id] = [target, ...walk.list.filter((id) => id !== target)];
    return target;
  }
}
