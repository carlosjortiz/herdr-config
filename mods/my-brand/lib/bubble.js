// A notification that comes out of a button of my-brand's bar (mods/inbox-alert draws it): the button's
// badge drops, opens into a card with what is new, and goes back. The bell and the automations' bolt use
// it. One is out at a time: the next waits for it to go back. With the sidebar folded to its rail there
// are no buttons, and each is a toast. While a button's bubble is out, the shared key it was given holds
// a recent time (isOut), and my-brand draws that button without its number.
import { notify, layout, settings, shared, openOverlay } from "herdr";

// The buttons with a badge, by how many buttons stand between each and the sidebar's right edge.
const PLACE = { inbox: 2, automations: 3 };
// A button, the gap after it, the row's padding; a badge's centre from its button's. Keep them with
// my-brand's render.
const BUTTON = 26, GAP = 4, PAD = 10;
const BADGE = { x: 10.5, y: -8.5 };
const CARD_W = 340, ROW = 50, MARGIN = 16;
// How long a time in the shared key counts: a window closed under a bubble can't hide the badge for good.
const FRESH = 12_000;

const state = globalThis[Symbol.for("herdr.bubbles.v1")] ??= { queue: [], opened: 0, key: null };

export const isOut = (key) => Date.now() - (shared(key) ?? 0) < FRESH;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// `ask`: { key, button, icon, toast, open, items: [{ title, body, color?, show? }] }. `show`: a shared
// [key, value] set when that item is clicked, for the view that `open` brings.
export function bubble(ask) {
  if (!ask.items.length) return;
  const waiting = state.queue.find((q) => q.key === ask.key);
  if (waiting) waiting.items.push(...ask.items);
  else state.queue.push({ ...ask, items: [...ask.items] });
  next();
}

// Where a card that hangs from a button of the bar goes, in script px: { x, y } of its top left, `width`
// wide, centered under the button as far as the window lets it. Null with the sidebar folded to its rail.
export function under(button, width) {
  const side = find(layout(), "sidebar")?.size?.px, head = find(layout(), "brand")?.size?.px;
  if (!(side >= 160) || !head) return null;
  const x = side - (PAD + PLACE[button] * (BUTTON + GAP) + BUTTON / 2);
  return { x: Math.max(8, x - width / 2), y: head + 6 };
}

// Open the first bubble that waits, once none is out. my-brand calls it a few times a second.
export function next() {
  if (!state.queue.length) return;
  // Just opened: its window has not said so yet.
  if (Date.now() - state.opened < 1500 || (state.key && isOut(state.key))) return;
  const ask = state.queue.shift();
  const side = find(layout(), "sidebar")?.size?.px, head = find(layout(), "brand")?.size?.px;
  if (!(side >= 160) || !head) {
    for (const it of ask.items) notify({ title: it.title, body: it.body, level: "info", icon: ask.toast, action: ask.open });
    return;
  }
  const zoom = settings().zoom ?? 1;
  const at = { x: side - (PAD + PLACE[ask.button] * (BUTTON + GAP) + BUTTON / 2), y: head / 2 }, height = 16 + ROW * ask.items.length;
  // The window: from the top of the header to under the notification, with room for its shadow.
  const cardX = Math.max(8, at.x - CARD_W / 2), x = Math.max(0, cardX - MARGIN);
  Object.assign(state, { opened: Date.now(), key: ask.key });
  openOverlay({
    mod: "inbox-alert", kind: "window", frame: "none",
    width: cardX - x + CARD_W + MARGIN, height: head + 6 + height + MARGIN + 8, at: { x: x * zoom, y: 0 },
    props: {
      items: ask.items, icon: ask.icon, open: ask.open, key: ask.key,
      badge: { x: at.x + BADGE.x - x, y: at.y + BADGE.y },
      grow: at.y + 13 + 4,
      card: { x: cardX - x, y: head + 6, w: CARD_W, h: height },
    },
  });
}
