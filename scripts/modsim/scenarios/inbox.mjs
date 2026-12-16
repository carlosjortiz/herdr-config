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
    check(all.includes('"merged"') && all.includes('"failed"') && all.includes('"ci activity"'), "state and reason pills");
    check(!all.includes("Open in browser"), "no details until a row is clicked");
    sim.snapshot("list");

    await sim.click("inbox-row-1");
    all = text();
    check(opened().length === 0, "a click on a row opens no browser");
    check(all.includes("@ana") && all.includes("checks failing") && all.includes("approved") && all.includes("@bob commented") && all.includes("You commented on it"), "a pull request's details");
    sim.snapshot("pr-open");
    await sim.click("inbox-open-1");
    check(JSON.stringify(sim.trace).includes("pull/58#issuecomment-77"), "Open in browser goes to the comment");

    await sim.click("inbox-row-2");
    all = text();
    check(all.includes("inbox-d-workflow-2") && all.includes("inbox-d-branch-2") && !all.includes("inbox-d-author-1"), "a check suite's details, the other row closed");
    await sim.advance(100);
    await sim.click("inbox-open-2");
    check(JSON.stringify(sim.trace).includes("actions/runs/9"), "Open in browser goes to the workflow run");

    await sim.click("inbox-row-3");
    check(text().includes("Reading its state from GitHub") && text().includes("You opened it"), "an issue not read yet says so");
    await sim.click("inbox-row-3");
    check(!text().includes("Open in browser"), "a second click hides the details");
  },
};
