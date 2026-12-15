// Generated from mods/inbox/inbox.js by scripts/sync-inbox.py: edit that file.
// The inbox's core, with no Herdr in it: GitHub's notification threads as items, `gh api -i` answers,
// saved filters, and what is new since the last look.
//
// An item: { id, unread, reason, updatedAt, title, type, repo: "owner/name", org, number, url }.
// A filter: { id, name, rules: [{ field, op: "only" | "not", values }] }. An item passes when every
// rule lets it: "only" lists the values that may pass, "not" the values that may not.

export const FIELDS = ["org", "repo", "reason", "type"];
export const ALL = { id: "all", name: "All", rules: [] };

const PAGE = { pulls: "pull", issues: "issues", commits: "commit" };

export function toItem(thread) {
  const repo = thread.repository;
  const type = thread.subject?.type ?? "";
  const api = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/(pulls|issues|commits)\/([^/]+)$/.exec(thread.subject?.url ?? "");
  // A check suite has no page of its own: its runs are under the repository's Actions.
  const url = api ? `https://github.com/${api[1]}/${PAGE[api[2]]}/${api[3]}`
    : type === "CheckSuite" ? `https://github.com/${repo.full_name}/actions` : repo.html_url;
  return {
    id: String(thread.id),
    unread: Boolean(thread.unread),
    reason: thread.reason,
    updatedAt: Date.parse(thread.updated_at),
    title: thread.subject?.title ?? "",
    type,
    repo: repo.full_name,
    org: repo.owner.login,
    number: api && api[2] !== "commits" ? api[3] : null,
    url,
  };
}

// `gh api -i` prints the status line, the headers, a blank line, then the body (CRLF or LF).
export function parseResponse(stdout) {
  const text = stdout ?? "";
  const gap = /\r?\n\r?\n/.exec(text);
  const [first, ...lines] = (gap ? text.slice(0, gap.index) : text).split(/\r?\n/);
  const status = /^HTTP\/\S+\s+(\d{3})/.exec(first);
  const headers = {};
  for (const line of lines) {
    const at = line.indexOf(":");
    if (at > 0) headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
  }
  return { status: status ? Number(status[1]) : null, headers, body: gap ? text.slice(gap.index + gap[0].length) : "" };
}

// The next page from a Link header, as a path for `gh api`, or null on the last page.
export function nextLink(header) {
  const next = /<([^>]+)>\s*;\s*rel="next"/.exec(header ?? "");
  return next ? next[1].replace(/^https:\/\/api\.github\.com\//, "") : null;
}

// Drops the items read here ({ id: updatedAt }) that GitHub's answer may still hold; one that changed
// since it was read comes back.
export function visible(items, read) {
  return items.filter((it) => !(read?.[it.id] >= it.updatedAt));
}

export function matches(filter, item) {
  return filter.rules.every((r) => (r.op === "only") === r.values.includes(item[r.field]));
}

export function search(items, query) {
  const q = (query ?? "").trim().toLowerCase();
  return q ? items.filter((it) => it.title.toLowerCase().includes(q) || it.repo.toLowerCase().includes(q)) : items;
}

export function addRule(filter, field, op, value) {
  const other = op === "only" ? "not" : "only";
  const rules = filter.rules.map((r) => r.field === field && r.op === other ? { ...r, values: r.values.filter((v) => v !== value) } : r);
  const at = rules.findIndex((r) => r.field === field && r.op === op);
  if (at < 0) rules.push({ field, op, values: [value] });
  else if (!rules[at].values.includes(value)) rules[at] = { ...rules[at], values: [...rules[at].values, value] };
  return { ...filter, rules: rules.filter((r) => r.values.length) };
}

export function removeValue(filter, field, op, value) {
  const rules = filter.rules.map((r) => r.field === field && r.op === op ? { ...r, values: r.values.filter((v) => v !== value) } : r);
  return { ...filter, rules: rules.filter((r) => r.values.length) };
}

// A picker's toggle: a value already in `op`'s rule comes out; otherwise it goes in (and out of the other).
export function toggleValue(filter, field, op, value) {
  const on = filter.rules.some((r) => r.field === field && r.op === op && r.values.includes(value));
  return on ? removeValue(filter, field, op, value) : addRule(filter, field, op, value);
}

// A chip's is / is not: the rule takes the other op where it stands, its values joining that op's rule.
export function flipRule(filter, field, op) {
  const rule = filter.rules.find((r) => r.field === field && r.op === op);
  if (!rule) return filter;
  const other = op === "only" ? "not" : "only";
  const twin = filter.rules.find((r) => r.field === field && r.op === other);
  const values = twin ? [...twin.values, ...rule.values.filter((v) => !twin.values.includes(v))] : rule.values;
  return { ...filter, rules: filter.rules.flatMap((r) => (r === rule ? [{ field, op: other, values }] : r === twin ? [] : [r])) };
}

export function dropRule(filter, field, op) {
  return { ...filter, rules: filter.rules.filter((r) => !(r.field === field && r.op === op)) };
}

// A picker's values: the field's among the items, by count, then the filter's own that no item has.
export function pickValues(items, filter, field) {
  const list = choices(items, field);
  const known = new Set(list.map(([v]) => v));
  for (const r of filter.rules) if (r.field === field) for (const v of r.values) if (!known.has(v)) { known.add(v); list.push([v, 0]); }
  return list;
}

// Saved filters come from shared state: keep only well-formed ones, with All first.
export function parseFilters(saved) {
  const good = (Array.isArray(saved) ? saved : [])
    .filter((f) => f && typeof f.id === "string" && f.id !== ALL.id && typeof f.name === "string" && Array.isArray(f.rules))
    .map((f) => ({
      id: f.id,
      name: f.name,
      rules: f.rules.filter((r) => FIELDS.includes(r?.field) && (r.op === "only" || r.op === "not") && Array.isArray(r.values) && r.values.length)
        .map((r) => ({ field: r.field, op: r.op, values: r.values.map(String) })),
    }));
  return [ALL, ...good];
}

// The filter with this id among the saved ones (the active one, or the default), else All.
export function findFilter(saved, id) {
  return parseFilters(saved).find((f) => f.id === id) ?? ALL;
}

// The saved filters with one moved `delta` places; past either end, or unknown, the list as it was.
export function move(filters, id, delta) {
  const from = filters.findIndex((f) => f.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= filters.length) return filters;
  const out = [...filters];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}

// A rule as a chip says it: `org ≠ treew-inc`, `reason = mention | author`.
export function describe(rule) {
  return `${rule.field} ${rule.op === "only" ? "=" : "≠"} ${rule.values.join(" | ")}`;
}

export const reasonLabel = (reason) => String(reason ?? "").replace(/_/g, " ");

// A field's values among the items as [value, count], most frequent first.
export function choices(items, field) {
  const counts = new Map();
  for (const it of items) if (it[field]) counts.set(it[field], (counts.get(it[field]) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// Unread items GitHub changed since `seen` ({ id: updatedAt }) last recorded them.
export function arrivals(seen, items) {
  return items.filter((it) => it.unread && !(seen[it.id] >= it.updatedAt));
}

// What one poll tells the person: a toast per new item that passes the filter, or one for all of them
// past three; and the `seen` to keep, which is the items now. With no `seen` yet (the very first poll),
// everything already there is recorded without a toast.
export function news(seen, items, filter) {
  const next = Object.fromEntries(items.map((it) => [it.id, it.updatedAt]));
  if (!seen || typeof seen !== "object") return { toasts: [], seen: next };
  const fresh = arrivals(seen, items).filter((it) => matches(filter, it));
  const toasts = fresh.length > 3
    ? [{ title: `${fresh.length} new notifications`, body: [...new Set(fresh.map((it) => it.repo))].join(", ") }]
    : fresh.map((it) => ({ title: `${it.repo} · ${reasonLabel(it.reason)}`, body: it.title }));
  return { toasts, seen: next };
}

// Today, Yesterday (by the local calendar) and Earlier, newest first, empty groups left out.
export function groups(items, now) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const out = [{ name: "Today", items: [] }, { name: "Yesterday", items: [] }, { name: "Earlier", items: [] }];
  for (const it of [...items].sort((a, b) => b.updatedAt - a.updatedAt)) {
    out[it.updatedAt >= today.getTime() ? 0 : it.updatedAt >= yesterday.getTime() ? 1 : 2].items.push(it);
  }
  return out.filter((g) => g.items.length);
}

export function ago(ms, now) {
  const minutes = Math.floor(Math.max(0, now - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}
