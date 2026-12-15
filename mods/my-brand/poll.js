// Generated from mods/inbox/poll.js by scripts/sync-inbox.py: edit that file.
// The inbox's poller: GitHub's unread notifications through gh, every X-Poll-Interval seconds (at least
// 60), into shared "inbox.state", with a toast for each new one that passes the default filter (the one
// the Inbox opens on: browsing other filters there changes no alert). my-brand runs it, since a
// work-stack child (the Inbox view) only starts once shown; the view only reads what it writes, and
// writes "inbox.refresh" to ask for a poll now.
import { exec, shared, setShared, notify, checking } from "herdr";
import { toItem, parseResponse, nextLink, visible, findFilter, news } from "./inbox.js";

const FIRST = "notifications?per_page=50";
const PAGES = 10;
// Page 1 is asked with its last ETag; past this long a full read is due anyway, so threads read on
// github.com (page 1 unchanged) leave the list.
const FULL_EVERY = 5 * 60_000;
const ICON = "mods/inbox/toast-bell.svg";
const OPEN = { name: "layout.select", args: { stack: "work-stack", child: "inbox" } };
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
      if (loop.owner !== me) return;
      setShared("inbox.state", { items: memo.items, checkedAt: Date.now(), interval: memo.interval, error });
      if (!error) {
        const filter = findFilter(shared("inbox.filters"), shared("inbox.default"));
        const { toasts, seen } = news(shared("inbox.seen"), visible(memo.items, shared("inbox.read")), filter);
        for (const t of toasts) notify({ ...t, level: "info", icon: ICON, action: OPEN });
        setShared("inbox.seen", seen);
      }
      // In one-second steps, so a newer "inbox.refresh" starts the next poll at once.
      const due = started + memo.interval * 1000;
      while (loop.owner === me && Date.now() < due && !((shared("inbox.refresh") ?? 0) > started)) await cx.sleep(1000);
    }
  });
}
