// node --test mods/my-brand/lib/inbox.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  toItem, parseResponse, nextLink, visible, matches, search, addRule, removeValue, parseFilters,
  move, describe, choices, toggleValue, flipRule, dropRule, pickValues, arrivals, news, groups, ago, ALL,
  ciRun, pickRun, detailable, detailQuery, parseDetails, detailOf, stateLabel, stateTone, summary, target, why,
} from "./inbox.js";

const thread = (over = {}) => ({
  id: "1",
  unread: true,
  reason: "mention",
  updated_at: "2026-12-14T13:48:47Z",
  subject: { title: "Fix it", type: "PullRequest", url: "https://api.github.com/repos/acme/tool/pulls/58" },
  repository: { full_name: "acme/tool", owner: { login: "acme" }, html_url: "https://github.com/acme/tool" },
  ...over,
});
const subject = (type, url) => thread({ subject: { title: "x", type, url } });

test("a GitHub thread becomes an item with its number and web page", () => {
  assert.deepEqual(toItem(thread()), {
    id: "1", unread: true, reason: "mention", updatedAt: Date.parse("2026-12-14T13:48:47Z"), title: "Fix it",
    type: "PullRequest", repo: "acme/tool", org: "acme", number: "58", url: "https://github.com/acme/tool/pull/58",
    commentUrl: null,
  });
  const issue = toItem(subject("Issue", "https://api.github.com/repos/acme/tool/issues/7"));
  assert.equal(issue.url, "https://github.com/acme/tool/issues/7");
  assert.equal(issue.number, "7");
  const commit = toItem(subject("Commit", "https://api.github.com/repos/acme/tool/commits/abc"));
  assert.equal(commit.url, "https://github.com/acme/tool/commit/abc");
  assert.equal(commit.number, null);
  // A check suite (subject.url null) opens the repository's Actions; a release by id, the repository.
  const checks = toItem(subject("CheckSuite", null));
  assert.equal(checks.url, "https://github.com/acme/tool/actions");
  assert.equal(checks.number, null);
  assert.equal(toItem(subject("Release", "https://api.github.com/repos/acme/tool/releases/99")).url, "https://github.com/acme/tool");
});

test("gh api -i output splits into status, lower-case headers and body, with CRLF or LF", () => {
  const body = '[{"id":"1"}]';
  for (const nl of ["\r\n", "\n"]) {
    const out = ["HTTP/2.0 200 OK", "Etag: W/\"abc\"", "X-Poll-Interval: 60", "Link: <https://api.github.com/notifications?page=2>; rel=\"next\"", "", body, ""].join(nl);
    const res = parseResponse(out);
    assert.equal(res.status, 200);
    assert.equal(res.headers.etag, 'W/"abc"');
    assert.equal(res.headers["x-poll-interval"], "60");
    assert.deepEqual(JSON.parse(res.body), [{ id: "1" }]);
  }
  const unchanged = parseResponse("HTTP/2.0 304 Not Modified\r\nEtag: W/\"abc\"\r\n\r\n");
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.body, "");
  assert.equal(parseResponse("").status, null);
});

test("the next page comes from the Link header as a gh api path, none on the last page", () => {
  const link = '<https://api.github.com/notifications?per_page=50&page=2>; rel="next", <https://api.github.com/notifications?per_page=50&page=4>; rel="last"';
  assert.equal(nextLink(link), "notifications?per_page=50&page=2");
  assert.equal(nextLink('<https://api.github.com/notifications?page=3>; rel="prev", <https://api.github.com/notifications?page=1>; rel="first"'), null);
  assert.equal(nextLink(undefined), null);
});

test("items read here stay hidden until GitHub changes them again", () => {
  const a = toItem(thread({ id: "a" })), b = toItem(thread({ id: "b" }));
  assert.deepEqual(visible([a, b], { a: a.updatedAt }).map((x) => x.id), ["b"]);
  assert.deepEqual(visible([{ ...a, updatedAt: a.updatedAt + 1 }], { a: a.updatedAt }).map((x) => x.id), ["a"]);
  assert.deepEqual(visible([a], undefined).map((x) => x.id), ["a"]);
});

test("a filter keeps what every rule allows: only lists what may pass, not what may not", () => {
  const item = toItem(thread());
  assert.ok(matches(ALL, item));
  const outsideWork = { id: "f", name: "Outside work", rules: [{ field: "org", op: "not", values: ["treew-inc"] }, { field: "reason", op: "only", values: ["mention", "author"] }] };
  assert.ok(matches(outsideWork, item));
  assert.ok(!matches(outsideWork, { ...item, org: "treew-inc" }));
  assert.ok(!matches(outsideWork, { ...item, reason: "subscribed" }));
});

test("search finds a title or a repo, in any case", () => {
  const a = { ...toItem(thread({ id: "a" })), title: "Crash on start" }, b = { ...toItem(thread({ id: "b" })), repo: "open-tools/inboxkit" };
  assert.deepEqual(search([a, b], "crash").map((x) => x.id), ["a"]);
  assert.deepEqual(search([a, b], "  INBOXKIT ").map((x) => x.id), ["b"]);
  assert.deepEqual(search([a, b], "").map((x) => x.id), ["a", "b"]);
});

test("adding a value to a rule moves it out of the opposite rule and drops emptied rules", () => {
  let f = { id: "f", name: "F", rules: [] };
  f = addRule(f, "org", "only", "acme");
  f = addRule(f, "org", "only", "acme");
  f = addRule(f, "org", "only", "other");
  assert.deepEqual(f.rules, [{ field: "org", op: "only", values: ["acme", "other"] }]);
  f = addRule(f, "org", "not", "acme");
  assert.deepEqual(f.rules, [{ field: "org", op: "only", values: ["other"] }, { field: "org", op: "not", values: ["acme"] }]);
  f = removeValue(f, "org", "only", "other");
  assert.deepEqual(f.rules, [{ field: "org", op: "not", values: ["acme"] }]);
});

test("saved filters are read defensively: bad entries are dropped, All always comes first", () => {
  assert.deepEqual(parseFilters(null), [ALL]);
  assert.deepEqual(parseFilters("not a list"), [ALL]);
  const saved = [{ id: "f", name: "Mine", rules: [{ field: "org", op: "not", values: ["x"] }, { field: "color", op: "only", values: ["red"] }] }, { name: "no id" }, { id: "all", name: "Fake", rules: [] }];
  assert.deepEqual(parseFilters(saved), [ALL, { id: "f", name: "Mine", rules: [{ field: "org", op: "not", values: ["x"] }] }]);
});

test("a saved filter moves one place up or down; at an end, or unknown, nothing changes", () => {
  const list = ["a", "b", "c"].map((id) => ({ id, name: id.toUpperCase(), rules: [] }));
  const ids = (l) => l.map((f) => f.id);
  assert.deepEqual(ids(move(list, "b", -1)), ["b", "a", "c"]);
  assert.deepEqual(ids(move(list, "b", 1)), ["a", "c", "b"]);
  assert.deepEqual(ids(move(list, "a", -1)), ["a", "b", "c"]);
  assert.deepEqual(ids(move(list, "c", 1)), ["a", "b", "c"]);
  assert.deepEqual(ids(move(list, "x", 1)), ["a", "b", "c"]);
  assert.deepEqual(ids(list), ["a", "b", "c"]);
});

test("a rule reads as a chip", () => {
  assert.equal(describe({ field: "org", op: "not", values: ["treew-inc"] }), "org ≠ treew-inc");
  assert.equal(describe({ field: "reason", op: "only", values: ["mention", "author"] }), "reason = mention | author");
});

test("a field's choices come most frequent first, with how many items have each", () => {
  const items = ["b", "a", "b", "c", "a", "b"].map((org, i) => ({ ...toItem(thread({ id: String(i) })), org }));
  assert.deepEqual(choices(items, "org"), [["b", 3], ["a", 2], ["c", 1]]);
});

test("arrivals are the unread items that are new or changed since the last look", () => {
  const a = toItem(thread({ id: "a" })), b = toItem(thread({ id: "b" }));
  const seen = { a: a.updatedAt };
  assert.deepEqual(arrivals(seen, [a, b]).map((x) => x.id), ["b"]);
  assert.deepEqual(arrivals(seen, [{ ...a, updatedAt: a.updatedAt + 1000 }]).map((x) => x.id), ["a"]);
  assert.deepEqual(arrivals(seen, [{ ...b, unread: false }]), []);
});

test("a poll toasts everything new, one each up to three, then one for all", () => {
  const item = (id, over = {}) => ({ ...toItem(thread({ id })), ...over });
  const a = item("a"), b = item("b", { org: "treew-inc", repo: "treew-inc/api" });

  const first = news(undefined, [a, b]);
  assert.deepEqual(first.toasts, []);
  assert.deepEqual(first.seen, { a: a.updatedAt, b: b.updatedAt });

  const c = item("c", { title: "New one" });
  const next = news(first.seen, [a, b, c, item("d", { org: "treew-inc", repo: "treew-inc/api", title: "Work one" })]);
  assert.deepEqual(next.toasts, [{ title: "acme/tool · mention", body: "New one" }, { title: "treew-inc/api · mention", body: "Work one" }]);

  // Read items leave `seen`, so it never grows past what GitHub lists.
  assert.deepEqual(news({ a: 1, gone: 2 }, [a]).seen, { a: a.updatedAt });
  // An empty first poll still counts: what comes after it is new.
  assert.deepEqual(news({}, [item("e", { reason: "review_requested" })]).toasts, [{ title: "acme/tool · review requested", body: "Fix it" }]);

  const many = ["p", "q", "r", "s"].map((id) => item(id, { repo: id === "s" ? "acme/other" : "acme/tool" }));
  assert.deepEqual(news({}, many).toasts, [{ title: "4 new notifications", body: "acme/tool, acme/other" }]);
});

test("items group into Today, Yesterday and Earlier by the local calendar, newest first", () => {
  const noon = new Date(2026, 11, 14, 12, 0, 0).getTime();
  const at = (id, y, m, d, h) => ({ ...toItem(thread({ id })), updatedAt: new Date(y, m, d, h).getTime() });
  const list = [at("old", 2026, 11, 1, 9), at("late", 2026, 11, 13, 23), at("early", 2026, 11, 14, 0), at("morning", 2026, 11, 14, 9)];
  assert.deepEqual(groups(list, noon).map((g) => [g.name, g.items.map((x) => x.id)]),
    [["Today", ["morning", "early"]], ["Yesterday", ["late"]], ["Earlier", ["old"]]]);
  assert.deepEqual(groups([list[0]], noon).map((g) => g.name), ["Earlier"]);
});

test("ages read as just now, minutes, hours, then days", () => {
  const now = Date.parse("2026-12-14T12:00:00Z");
  assert.equal(ago(now - 30_000, now), "just now");
  assert.equal(ago(now - 60_000, now), "1m ago");
  assert.equal(ago(now - 3 * 3600_000, now), "3h ago");
  assert.equal(ago(now - 26 * 3600_000, now), "1d ago");
  assert.equal(ago(now + 5000, now), "just now");
});
test("a picked value goes into its rule, out of the opposite one, and a second pick takes it out", () => {
  let f = { id: "f", name: "F", rules: [{ field: "org", op: "not", values: ["acme"] }] };
  f = toggleValue(f, "org", "only", "acme");
  assert.deepEqual(f.rules, [{ field: "org", op: "only", values: ["acme"] }]);
  f = toggleValue(f, "org", "only", "acme");
  assert.deepEqual(f.rules, []);
});

test("flipping a rule keeps its place and merges into the opposite rule of its field", () => {
  const f = { id: "f", name: "F", rules: [
    { field: "reason", op: "only", values: ["mention"] },
    { field: "org", op: "not", values: ["acme", "beta"] },
    { field: "org", op: "only", values: ["beta", "zed"] },
  ] };
  assert.deepEqual(flipRule(f, "reason", "only").rules[0], { field: "reason", op: "not", values: ["mention"] });
  assert.deepEqual(flipRule(f, "org", "not").rules, [
    { field: "reason", op: "only", values: ["mention"] },
    { field: "org", op: "only", values: ["beta", "zed", "acme"] },
  ]);
  assert.equal(flipRule(f, "repo", "only"), f);
});

test("dropping a rule takes out only that field and op", () => {
  const f = { id: "f", name: "F", rules: [{ field: "org", op: "not", values: ["a"] }, { field: "org", op: "only", values: ["b"] }] };
  assert.deepEqual(dropRule(f, "org", "not").rules, [{ field: "org", op: "only", values: ["b"] }]);
});

test("a picker lists the field's values by count, plus the filter's own values that no item has", () => {
  const items = [{ org: "a" }, { org: "b" }, { org: "b" }];
  const f = { id: "f", name: "F", rules: [{ field: "org", op: "not", values: ["gone", "a"] }] };
  assert.deepEqual(pickValues(items, f, "org"), [["b", 2], ["a", 1], ["gone", 0]]);
  // The person's account and organizations are offered with no item of theirs.
  assert.deepEqual(pickValues(items, f, "org", ["me", "b", "gone"]), [["b", 2], ["a", 1], ["me", 0], ["gone", 0]]);
  assert.deepEqual(pickValues(items, f, "repo", []), []);
});

test("an item names the comment its notification is about, when GitHub does", () => {
  const at = (latest) => toItem(thread({ subject: { title: "x", type: "PullRequest", url: "https://api.github.com/repos/acme/tool/pulls/58", latest_comment_url: latest } })).commentUrl;
  assert.equal(at("https://api.github.com/repos/acme/tool/issues/comments/77"), "https://github.com/acme/tool/pull/58#issuecomment-77");
  assert.equal(at("https://api.github.com/repos/acme/tool/pulls/comments/88"), "https://github.com/acme/tool/pull/58#discussion_r88");
  // GitHub names the pull request itself when the news is no comment.
  assert.equal(at("https://api.github.com/repos/acme/tool/pulls/58"), null);
  assert.equal(at(null), null);
});

test("a check suite's title says its workflow, how the run ended and the branch", () => {
  assert.deepEqual(ciRun("CI workflow run failed for main branch"), { workflow: "CI", outcome: "failed", branch: "main" });
  assert.deepEqual(ciRun(".github/workflows/sync.yml workflow run cancelled for feat/for-x branch"), { workflow: ".github/workflows/sync.yml", outcome: "cancelled", branch: "feat/for-x" });
  assert.equal(ciRun("Fix it"), null);
  assert.equal(stateLabel({ type: "CheckSuite", title: "CI workflow run failed for main branch" }, null), "failed");
});

test("the run of a check suite is its workflow's, closest in time", () => {
  const runs = [
    { name: "CI", path: ".github/workflows/ci.yml", updated_at: "2026-12-14T10:00:00Z", html_url: "old" },
    { name: "Deploy", path: ".github/workflows/deploy.yml", updated_at: "2026-12-14T13:48:40Z", html_url: "other" },
    { name: "CI", path: ".github/workflows/ci.yml", updated_at: "2026-12-14T13:48:30Z", html_url: "it" },
  ];
  const when = Date.parse("2026-12-14T13:48:47Z");
  assert.equal(pickRun(runs, { workflow: "CI" }, when).html_url, "it");
  assert.equal(pickRun(runs, { workflow: ".github/workflows/deploy.yml" }, when).html_url, "other");
  assert.equal(pickRun(runs, { workflow: "Lint" }, when), null);
  assert.equal(pickRun(undefined, { workflow: "CI" }, when), null);
});

test("pull requests and issues get a detail from one query", () => {
  const pr = toItem(thread()), issue = toItem(thread({ id: "2", subject: { title: "x", type: "Issue", url: "https://api.github.com/repos/acme/tool/issues/7" } }));
  const checks = toItem(thread({ id: "3", subject: { title: "x", type: "CheckSuite", url: null } }));
  assert.deepEqual([pr, issue, checks].map(detailable), [true, true, false]);
  const query = detailQuery([pr, issue]);
  assert.ok(query.includes('a0:repository(owner:"acme",name:"tool"){item:issueOrPullRequest(number:58)'));
  assert.ok(query.includes("a1:repository") && query.includes("issueOrPullRequest(number:7)"));
  const details = parseDetails([pr, issue, checks], {
    a0: { item: {
      __typename: "PullRequest", prState: "MERGED", isDraft: false, reviewDecision: "CHANGES_REQUESTED", author: { login: "ana" },
      comments: { nodes: [{ url: "c", createdAt: "2026-12-14T10:00:00Z", author: { login: "bob" } }] },
      reviews: { nodes: [{ url: "r", submittedAt: "2026-12-14T13:48:30Z", state: "APPROVED", author: null }] },
      commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
    } },
    a1: { item: { __typename: "Issue", issueState: "CLOSED", stateReason: "NOT_PLANNED", author: { login: "eve" }, comments: { nodes: [] } } },
    a2: null,
  });
  assert.deepEqual(details["1"], {
    at: pr.updatedAt, kind: "pr", state: "merged", author: "ana", checks: "failure", review: "changes requested",
    last: { who: "ghost", what: "approved", at: Date.parse("2026-12-14T13:48:30Z"), url: "r" },
  });
  assert.deepEqual(details["2"], { at: issue.updatedAt, kind: "issue", state: "not planned", author: "eve", checks: null, review: null, last: null });
  // Nothing from GitHub: remembered as read, with no detail.
  assert.deepEqual(details["3"], { at: checks.updatedAt });
  assert.equal(detailOf(details, pr).state, "merged");
  assert.equal(detailOf(details, checks), null);
  // A detail read before the item changed no longer counts.
  assert.equal(detailOf(details, { ...pr, updatedAt: pr.updatedAt + 1 }), null);
  assert.equal(stateLabel(pr, details["1"]), "merged");
  assert.equal(stateLabel(pr, null), null);
  const draft = parseDetails([pr], { a0: { item: { __typename: "PullRequest", prState: "OPEN", isDraft: true, author: null } } })["1"];
  assert.equal(draft.state, "draft");
  assert.equal(draft.author, "ghost");
});

test("Open in browser goes to the comment, else to a review just made, else to the page", () => {
  const it = { url: "page", commentUrl: null, updatedAt: 1_000_000 };
  assert.equal(target({ ...it, commentUrl: "comment" }, { last: { url: "last", at: 1_000_000 } }), "comment");
  assert.equal(target(it, { last: { url: "last", at: 1_000_000 - 30_000 } }), "last");
  assert.equal(target(it, { last: { url: "last", at: 1_000_000 - 3_600_000 } }), "page");
  assert.equal(target(it, null), "page");
});

test("a reason says why the notification came", () => {
  assert.equal(why("review_requested"), "Your review was requested");
  assert.equal(why("some_new_reason"), "some new reason");
});

test("a state's tone: resolved, open, failed, cancelled, passed, or neither good nor bad", () => {
  const pr = { type: "PullRequest" }, issue = { type: "Issue" }, ci = { type: "CheckSuite" };
  assert.deepEqual(["merged", "closed", "open", "draft"].map((s) => stateTone(pr, s)), ["done", "quiet", "open", "quiet"]);
  assert.deepEqual(["closed", "not planned", "open"].map((s) => stateTone(issue, s)), ["done", "quiet", "open"]);
  assert.deepEqual(["failed", "timed out", "cancelled", "succeeded", "skipped"].map((s) => stateTone(ci, s)), ["bad", "bad", "warn", "good", "quiet"]);
});

test("a row's summary says what happened, then the last thing done on it", () => {
  const now = Date.parse("2026-12-14T15:48:47Z"), at = now - 2 * 3_600_000;
  const pr = { type: "PullRequest", reason: "comment", updatedAt: at };
  const last = { who: "bob", what: "commented", at };
  assert.deepEqual(summary(pr, { kind: "pr", state: "merged", author: "ana", last }, now), { lead: "Merged", rest: "@bob commented · 2h ago" });
  assert.deepEqual(summary(pr, { kind: "pr", state: "closed", author: "ana", last: null }, now), { lead: "Closed without merging", rest: "opened by @ana" });
  assert.equal(summary(pr, { kind: "issue", state: "closed", author: "ana", last: null }, now).lead, "Closed");
  assert.equal(summary(pr, { kind: "issue", state: "not planned", author: "ana", last: null }, now).lead, "Closed as not planned");
  assert.deepEqual(summary({ type: "CheckSuite", title: "CI workflow run failed for main branch", updatedAt: at }, null, now), { lead: "CI failed", rest: "on main · 2h ago" });
  // Not read from GitHub yet: why it came.
  assert.deepEqual(summary(pr, null, now), { lead: "You commented on it", rest: "" });
});
