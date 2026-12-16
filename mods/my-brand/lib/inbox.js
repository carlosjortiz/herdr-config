// The inbox's core, with no Herdr in it: GitHub's notification threads as items, `gh api -i` answers,
// saved filters, and what is new since the last look.
//
// An item: { id, unread, reason, updatedAt, title, type, repo: "owner/name", org, number, url, commentUrl }.
// `commentUrl` is the comment the notification is about, when GitHub names one.
// A detail (shared "inbox.details", by item id): what GitHub says of a pull request or issue now,
// { at, kind: "pr" | "issue", state, author, checks, review, last: { who, what, at, url } }, `at` being
// the item's updatedAt it was read for; { at } alone when GitHub gave nothing.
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
    commentUrl: api ? commentUrl(url, thread.subject?.latest_comment_url) : null,
  };
}

// The web address of a comment from its API one: a conversation comment or a review's line comment.
function commentUrl(page, api) {
  const m = /\/(issues|pulls)\/comments\/(\d+)$/.exec(api ?? "");
  return m ? `${page}#${m[1] === "issues" ? "issuecomment-" : "discussion_r"}${m[2]}` : null;
}

// A check suite's title says how its run ended: "CI workflow run failed for main branch".
export function ciRun(title) {
  const m = /^(.+) workflow run (.+) for (.+) branch$/.exec(title ?? "");
  return m ? { workflow: m[1], outcome: m[2], branch: m[3] } : null;
}

// The workflow run a check suite's notification is about, among the branch's runs (the Actions API's
// `workflow_runs`): the workflow's by name or file, the one that changed closest to the notification.
export function pickRun(runs, ci, updatedAt) {
  const mine = (runs ?? []).filter((r) => r.name === ci.workflow || r.path === ci.workflow);
  const far = (r) => Math.abs(Date.parse(r.updated_at) - updatedAt);
  return mine.sort((a, b) => far(a) - far(b))[0] ?? null;
}

const DETAILED = { PullRequest: true, Issue: true };
export const detailable = (it) => Boolean(DETAILED[it.type] && it.number);

// One GraphQL query for the items' pull requests and issues, one alias per item (a0, a1, …).
export function detailQuery(items) {
  const last = "comments(last:1){nodes{url createdAt author{login}}}";
  const one = (it, i) => {
    const [owner, name] = it.repo.split("/");
    return `a${i}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){item:issueOrPullRequest(number:${Number(it.number)}){__typename `
      + `...on PullRequest{prState:state isDraft reviewDecision author{login} ${last} reviews(last:1){nodes{url submittedAt state author{login}}} commits(last:1){nodes{commit{statusCheckRollup{state}}}}} `
      + `...on Issue{issueState:state stateReason author{login} ${last}}}}`;
  };
  return `query{${items.map(one).join(" ")}}`;
}

const REVIEWED = { APPROVED: "approved", CHANGES_REQUESTED: "requested changes", COMMENTED: "reviewed", DISMISSED: "had the review dismissed" };

// The query's `data` as details by item id; an item GitHub gave nothing for gets { at } alone.
export function parseDetails(items, data) {
  const out = {};
  items.forEach((it, i) => {
    const node = data?.[`a${i}`]?.item;
    out[it.id] = { at: it.updatedAt };
    if (!node) return;
    const pr = node.__typename === "PullRequest";
    const comment = node.comments?.nodes?.[0], review = node.reviews?.nodes?.[0];
    const events = [
      comment && { who: comment.author?.login ?? "ghost", what: "commented", at: Date.parse(comment.createdAt), url: comment.url },
      review && REVIEWED[review.state] && { who: review.author?.login ?? "ghost", what: REVIEWED[review.state], at: Date.parse(review.submittedAt), url: review.url },
    ].filter(Boolean).sort((a, b) => b.at - a.at);
    Object.assign(out[it.id], {
      kind: pr ? "pr" : "issue",
      state: pr ? (node.prState === "OPEN" && node.isDraft ? "draft" : node.prState.toLowerCase())
        : node.issueState === "CLOSED" && node.stateReason === "NOT_PLANNED" ? "not planned" : node.issueState.toLowerCase(),
      author: node.author?.login ?? "ghost",
      checks: node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state?.toLowerCase() ?? null,
      review: node.reviewDecision?.toLowerCase().replace(/_/g, " ") ?? null,
      last: events[0] ?? null,
    });
  });
  return out;
}

// A detail only counts for the item as it was when read.
export const detailOf = (details, it) => (details?.[it.id]?.at === it.updatedAt && details[it.id].kind ? details[it.id] : null);

// A row's state, as its pill says it: how a check suite's run ended, or the pull request's or issue's.
export function stateLabel(it, detail) {
  return it.type === "CheckSuite" ? ciRun(it.title)?.outcome ?? null : detail?.state ?? null;
}

// What a state means, which the pill's color says: "done" (merged, or an issue closed: it was resolved),
// "open", "bad" (a run that failed), "warn" (one cancelled), "good" (one that passed), else "quiet" (a
// draft, a pull request closed without merging, an issue not planned: neither good nor bad).
export function stateTone(it, state) {
  if (it.type === "CheckSuite") return /fail|timed out|error/.test(state) ? "bad" : state === "cancelled" ? "warn" : state === "succeeded" ? "good" : "quiet";
  if (state === "merged" || (state === "closed" && it.type === "Issue")) return "done";
  return state === "open" ? "open" : "quiet";
}

// A row's details in a sentence: what happened in `lead`, and the last thing done on it in `rest`.
const LEAD = { merged: "Merged", open: "Open", draft: "Draft", "not planned": "Closed as not planned" };
export function summary(it, detail, now) {
  const ci = it.type === "CheckSuite" ? ciRun(it.title) : null;
  if (ci) return { lead: `${ci.workflow} ${ci.outcome}`, rest: `on ${ci.branch} · ${ago(it.updatedAt, now)}` };
  if (!detail) return { lead: why(it.reason), rest: "" };
  const lead = LEAD[detail.state] ?? (detail.kind === "pr" ? "Closed without merging" : "Closed");
  const last = detail.last;
  return { lead, rest: last ? `@${last.who} ${last.what} · ${ago(last.at, now)}` : `opened by @${detail.author}` };
}

// Where Open in browser goes: the comment GitHub names; else the last comment or review when that is
// what the notification is about (made within a minute of it); else the page.
export function target(it, detail) {
  const last = detail?.last;
  return it.commentUrl ?? (last?.url && Math.abs(last.at - it.updatedAt) <= 60_000 ? last.url : null) ?? it.url;
}

const WHY = {
  author: "You opened it", comment: "You commented on it", mention: "You were mentioned", team_mention: "Your team was mentioned",
  review_requested: "Your review was requested", assign: "You were assigned", state_change: "You changed its state",
  subscribed: "You watch the repository", manual: "You subscribed to it", ci_activity: "A workflow run you triggered ended",
  security_alert: "A security alert of the repository", invitation: "You accepted an invitation to the repository",
  approval_requested: "A deployment waits for your approval",
};
export const why = (reason) => WHY[reason] ?? reasonLabel(reason);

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

// A picker's values: the field's among the items, by count, then the ones always offered (`extra`: the
// person's account and organizations) and the filter's own that no item has.
export function pickValues(items, filter, field, extra = []) {
  const list = choices(items, field);
  const known = new Set(list.map(([v]) => v));
  const more = [...extra, ...filter.rules.filter((r) => r.field === field).flatMap((r) => r.values)];
  for (const v of more) if (!known.has(v)) { known.add(v); list.push([v, 0]); }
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

// What one poll tells the person: a toast per new item, whatever the saved views hide, or one for all
// of them past three; and the `seen` to keep, which is the items now. With no `seen` yet (the very first
// poll), everything already there is recorded without a toast.
export function news(seen, items) {
  const next = Object.fromEntries(items.map((it) => [it.id, it.updatedAt]));
  if (!seen || typeof seen !== "object") return { toasts: [], seen: next };
  const fresh = arrivals(seen, items);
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
