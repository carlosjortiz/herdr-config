// inbox: a row says its state in a pill (merged, failed), a click shows its details under it instead of
// leaving for the browser, and Open in browser goes to the comment or the workflow run it is about.
import { serialize } from "../runtime.mjs";

// The simulator's clock.
const NOW = 1_700_000_000_000;
const item = (over) => ({ unread: true, updatedAt: NOW - 60_000, repo: "acme/tool", org: "acme", commentUrl: null, ...over });
const items = [
  item({ id: "1", reason: "comment", title: "Fix the parser", type: "PullRequest", number: "58", url: "https://github.com/acme/tool/pull/58", commentUrl: "https://github.com/acme/tool/pull/58#issuecomment-77" }),
  item({ id: "2", reason: "ci_activity", title: "CI workflow run failed for main branch", type: "CheckSuite", number: null, url: "https://github.com/acme/tool/actions" }),
  item({ id: "3", reason: "author", title: "Crash on start", type: "Issue", number: "7", url: "https://github.com/acme/tool/issues/7" }),
  item({ id: "4", reason: "mention", title: "Slow list", type: "Issue", number: "8", url: "https://github.com/acme/tool/issues/8" }),
];
const details = {
  1: { at: items[0].updatedAt, kind: "pr", state: "merged", author: "ana", checks: "failure", review: "approved", last: { who: "bob", what: "commented", at: NOW - 60_000, url: "x" } },
};
const runs = { workflow_runs: [{ name: "CI", path: ".github/workflows/ci.yml", updated_at: new Date(NOW - 60_000).toISOString(), html_url: "https://github.com/acme/tool/actions/runs/9" }] };

export default {
  state: { props: {}, spaces: [], panes: [], agents: [], shared: { "inbox.state": { items, checkedAt: NOW }, "inbox.details": details } },
  exec: (a) => (a.args.some((x) => String(x).includes("actions/runs?branch=main")) ? { code: 0, stdout: JSON.stringify(runs), stderr: "" } : { code: 0, stdout: "", stderr: "" }),
  readTextFile: () => "",
  async play(sim, View) {
    const text = () => { sim.frame(true); return JSON.stringify(serialize(sim.tree)); };
    const check = (cond, msg) => { if (!cond) sim.errors.push(`check failed: ${msg}`); };
    const opened = () => sim.trace.filter((e) => e.kind === "open-url");
    await sim.mount(View, {});
    let all = text();
    check(all.includes("merge.svg") && all.includes("circle-x.svg") && all.includes('"Pull request"') && all.includes('"ci activity"'), "the state as the icon, the kind and the reason in words");
    check(!all.includes("Open in browser"), "no details until a row is clicked");
    sim.snapshot("list");

    await sim.click("inbox-row-1");
    check(text().includes("inbox-moving-1"), "the summary moves out of the row's icon");
    await sim.advance(1000);
    all = text();
    check(!all.includes("inbox-moving-1") && all.includes("inbox-summary-1") && all.includes('"Merged"') && all.includes("@bob commented"), "the summary at rest");
    check(opened().length === 0, "a click on a row opens no browser");
    check(all.includes("@ana") && all.includes("checks failing") && all.includes("approved") && all.includes("You commented on it"), "a pull request's details");
    sim.snapshot("pr-open");
    await sim.click("inbox-open-1");
    check(JSON.stringify(sim.trace).includes("pull/58#issuecomment-77"), "Open in browser goes to the comment");

    await sim.click("inbox-row-2");
    await sim.advance(1000);
    all = text();
    check(all.includes('"CI failed"') && all.includes("inbox-d-branch-2") && all.includes("inbox-d-run-2") && !all.includes("inbox-d-author-1"), "a check suite's details, the other row closed");
    await sim.click("inbox-open-2");
    check(JSON.stringify(sim.trace).includes("actions/runs/9"), "Open in browser goes to the workflow run");

    await sim.click("inbox-row-3");
    await sim.advance(1000);
    check(text().includes("reading its state from GitHub") && text().includes("You opened it"), "an issue not read yet says so");
    await sim.click("inbox-row-3");
    check(text().includes("inbox-moving-3"), "a second click sends the summary back");
    await sim.advance(1000);
    check(!text().includes("Open in browser") && !text().includes("inbox-moving-3"), "and hides the details");

    await sim.click("inbox-row-3");
    await sim.advance(1000);
    await sim.click("inbox-row-4");
    check(text().includes("inbox-moving-3") && text().includes("inbox-moving-4"), "opening another row closes the open one, both moving");
    await sim.advance(1000);
    check(!text().includes("inbox-details-3") && text().includes("inbox-summary-4"), "one row open at a time");
  },
};
