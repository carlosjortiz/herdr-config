// The inbox's poller: GitHub's unread notifications through gh, every X-Poll-Interval seconds (at least
// 60), into shared "inbox.state", with an alert for every new one (the Inbox's views change no alert).
// The alert comes out of the bell
// (mods/inbox-alert); with the sidebar folded to its rail there is no bell, and each is a toast. my-brand runs it, since a
// work-stack child (the Inbox view) only starts once shown; the view only reads what it writes, and
// writes "inbox.refresh" to ask for a poll now.
import { exec, shared, setShared, notify, checking, layout, settings, openOverlay, closeOverlay } from "herdr";
import { toItem, parseResponse, nextLink, visible, news, detailable, detailQuery, parseDetails } from "./inbox.js";

const FIRST = "notifications?per_page=50";
const PAGES = 10;
// Page 1 is asked with its last ETag; past this long a full read is due anyway, so threads read on
// github.com (page 1 unchanged) leave the list.
const FULL_EVERY = 5 * 60_000;
const ICON = "mods/inbox/toast-bell.svg";
const OPEN = { name: "layout.select", args: { stack: "work-stack", child: "inbox" } };
// The bell in my-brand's row, from the sidebar's right edge: the row's padding, two buttons and their
// gaps, half the bell. Its badge's centre from the bell's. Keep them with my-brand's render.
const BELL_FROM_RIGHT = 10 + 26 + 4 + 26 + 4 + 13;
const BADGE = { x: 10.5, y: -8.5 };
const CARD_W = 340, ROW = 50, MARGIN = 16;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Shows what is new: out of the bell when it is on screen, else as toasts.
export function announce(items) {
  if (!items.length) return;
  const side = find(layout(), "sidebar")?.size?.px, head = find(layout(), "brand")?.size?.px;
  if (!(side >= 160) || !head) {
    for (const t of items) notify({ ...t, level: "info", icon: ICON, action: OPEN });
    return;
  }
  const zoom = settings().zoom ?? 1;
  const bell = { x: side - BELL_FROM_RIGHT, y: head / 2 }, height = 16 + ROW * items.length;
  // The window: from the top of the header to under the notification, with room for its shadow.
  const cardX = Math.max(8, bell.x - CARD_W / 2), x = Math.max(0, cardX - MARGIN);
  if (loop.alert) closeOverlay(loop.alert);
  loop.alert = openOverlay({
    mod: "inbox-alert", kind: "window", frame: "none",
    width: cardX - x + CARD_W + MARGIN, height: head + 6 + height + MARGIN + 8, at: { x: x * zoom, y: 0 },
    props: {
      items,
      badge: { x: bell.x + BADGE.x - x, y: bell.y + BADGE.y },
      grow: bell.y + 13 + 4,
      card: { x: cardX - x, y: head + 6, w: CARD_W, h: height },
    },
  });
}

// One poller per VM: the last start owns it, and an older loop (a reloaded build's) stops at its next step.
const loop = globalThis[Symbol.for("herdr.inbox.poller.v1")] ??= { owner: null };

const short = (text) => String(text ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 140) ?? "";

async function gh(path, headers = []) {
  let r;
  try {
    r = await exec("gh", ["api", "-i", path, ...headers.flatMap((h) => ["-H", h])], { timeout: 30000 });
  } catch (e) {
    throw new Error(/not found|cannot start/i.test(String(e)) ? "gh is not installed" : short(e?.message ?? e) || "gh did not answer");
  }
  const res = parseResponse(r.stdout);
  // gh exits 1 on a 304: for us it means nothing changed.
  if (res.status === 304 || (res.status >= 200 && res.status < 300)) return res;
  throw new Error(short(r.stderr) || (res.status ? `GitHub answered ${res.status}` : "gh failed"));
}

async function poll(memo) {
  const full = !memo.etag || Date.now() - memo.fullAt >= FULL_EVERY;
  const first = await gh(FIRST, full ? [] : [`If-None-Match: ${memo.etag}`]);
  memo.interval = Math.max(60, Number(first.headers["x-poll-interval"]) || memo.interval);
  if (first.status === 304) return;
  const threads = JSON.parse(first.body);
  for (let page = 1, next = nextLink(first.headers.link); next && page < PAGES; page++) {
    const res = await gh(next);
    threads.push(...JSON.parse(res.body));
    next = nextLink(res.headers.link);
  }
  memo.items = threads.map(toItem).filter((it) => it.unread);
  memo.etag = first.headers.etag ?? null;
  memo.fullAt = Date.now();
}

// What the Inbox's filter picker always offers, with or without a notification of theirs: the person's
// account, then their organizations (shared "inbox.owners"), and the repositories they own, belong to
// through an organization or collaborate on, last pushed first (shared "inbox.repos"). Read again every
// hour; a failed read keeps the last lists.
const OWNERS_EVERY = 60 * 60_000;
const REPO_PAGES = 5;

async function owners(memo) {
  if (Date.now() - (memo.ownersAt ?? 0) < OWNERS_EVERY) return;
  try {
    const me = JSON.parse((await gh("user")).body).login;
    const orgs = JSON.parse((await gh("user/orgs?per_page=100")).body).map((o) => o.login);
    const repos = [];
    for (let page = 0, next = "user/repos?per_page=100&sort=pushed"; next && page < REPO_PAGES; page++) {
      const res = await gh(next);
      repos.push(...JSON.parse(res.body).map((r) => r.full_name));
      next = nextLink(res.headers.link);
    }
    setShared("inbox.owners", [me, ...orgs].filter(Boolean));
    setShared("inbox.repos", repos);
    memo.ownersAt = Date.now();
  } catch {}
}

// What GitHub says of each item's pull request or issue (shared "inbox.details"), which a notification
// doesn't: one GraphQL query per DETAILS_AT items, only for those not read yet as they are now. A query
// that fails whole waits DETAILS_RETRY before the next try; one item GitHub refuses leaves the rest.
const DETAILS_AT = 25;
const DETAILS_RETRY = 10 * 60_000;

async function details(memo) {
  const have = shared("inbox.details") ?? {};
  const kept = Object.fromEntries(memo.items.filter((it) => have[it.id]?.at === it.updatedAt).map((it) => [it.id, have[it.id]]));
  const todo = memo.items.filter((it) => detailable(it) && !kept[it.id]);
  const dropped = Object.keys(have).length - Object.keys(kept).length;
  if (!todo.length || Date.now() - (memo.detailsFailedAt ?? 0) < DETAILS_RETRY) {
    if (dropped) setShared("inbox.details", kept);
    return;
  }
  for (let i = 0; i < todo.length; i += DETAILS_AT) {
    const some = todo.slice(i, i + DETAILS_AT);
    try {
      // gh exits 1 when any item failed, with the others' data still on stdout.
      const r = await exec("gh", ["api", "graphql", "-f", `query=${detailQuery(some)}`], { timeout: 30000 });
      const data = JSON.parse(r.stdout).data;
      if (!data) throw new Error("no data");
      Object.assign(kept, parseDetails(some, data));
    } catch {
      memo.detailsFailedAt = Date.now();
      break;
    }
  }
  setShared("inbox.details", kept);
}

export function startInbox(cx) {
  if (checking()) return;
  const me = {};
  loop.owner = me;
  cx.spawn(async (cx) => {
    const memo = { etag: null, fullAt: 0, items: shared("inbox.state")?.items ?? [], interval: 60 };
    while (loop.owner === me) {
      const started = Date.now();
      let error = null;
      try {
        await poll(memo);
      } catch (e) {
        error = short(e?.message ?? e) || "GitHub could not be read";
      }
      await owners(memo);
      if (loop.owner !== me) return;
      setShared("inbox.state", { items: memo.items, checkedAt: Date.now(), interval: memo.interval, error });
      if (!error) {
        const { toasts, seen } = news(shared("inbox.seen"), visible(memo.items, shared("inbox.read")));
        announce(toasts);
        setShared("inbox.seen", seen);
        await details(memo);
        if (loop.owner !== me) return;
      }
      // In one-second steps, so a newer "inbox.refresh" starts the next poll at once.
      const due = started + memo.interval * 1000;
      while (loop.owner === me && Date.now() < due && !((shared("inbox.refresh") ?? 0) > started)) await cx.sleep(1000);
    }
  });
}
