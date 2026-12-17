// How GitHub's things look, the same wherever one shows: the Inbox's icons and colors for a pull
// request, an issue or a run by its state, and for a pull request's checks. The Inbox (mods/inbox), the
// Spaces sidebar, the task cards and the task dialog, and the Changes panel and graph's PR button all
// draw them from here; the icon files are the Inbox's.
import { svg } from "gpui-kit";
import { stateTone } from "./inbox.js";

// A type's icon and its color, for one whose state isn't known: one color per type, fixed and saturated
// like the graph's lanes (the theme's terminal colors are too pale to tell eight apart).
export const TYPE_ICON = {
  PullRequest: ["pr", "#4cc38a"], Issue: ["issue", "#22b8d8"], CheckSuite: ["workflow", "#f2bf3b"], WorkflowRun: ["workflow", "#f2bf3b"],
  Commit: ["commit", "#9789f7"], Release: ["tag", "#c3e04b"], Discussion: ["discussion", "#e571ab"],
  RepositoryVulnerabilityAlert: ["shield", "#eb7478"], RepositoryDependabotAlertsThread: ["shield", "#eb7478"], RepositoryAdvisory: ["shield", "#eb7478"],
  RepositoryInvitation: ["mail", "#b57ef3"],
};
// [text, fill, border] by what a state means (stateTone in inbox.js): purple for what was resolved, red
// only for what failed; closed without merging is neither, so it stays gray.
export const TONE = {
  done: ["#c6abff", "#2a2142", "#51407c"], open: ["#8ab8f5", "#182a40", "#34527b"], bad: ["#f18d90", "#3a1c1f", "#6f3437"],
  warn: ["#e9bf60", "#33290f", "#5f4e1f"], good: ["#72d49c", "#15301f", "#2e5c40"], quiet: ["#aab0b9", "#2a2d33", "#4a4f58"],
};
// A state's icon by type; a state with none here keeps its type's.
const STATE_ICON = {
  PullRequest: { merged: "merge", draft: "draft", closed: "pr-closed" },
  Issue: { closed: "circle-check", "not planned": "circle-slash" },
  CheckSuite: { failed: "circle-x", "timed out": "circle-x", cancelled: "circle-slash", succeeded: "circle-check" },
};
// A pull request's checks: [words, tone], and a tone's icon.
export const CHECKS = { success: ["passing", "good"], failure: ["failing", "bad"], error: ["failing", "bad"], pending: ["running", "warn"], expected: ["running", "warn"] };
export const CHECKS_ICON = { good: "circle-check", bad: "circle-x", warn: "clock" };

export const iconPath = (name) => `mods/inbox/${name}.svg`;

// The icon, color and tone of `it` ({ type }) in `state`: the state's when it has one (a pull request
// merged, a run that failed), else the type's. The color is null for a type with none.
export function look(it, state) {
  const [type, color] = TYPE_ICON[it.type] ?? ["bell", null];
  if (!state) return [type, color, "quiet"];
  const tone = stateTone(it, state);
  return [STATE_ICON[it.type]?.[state] ?? type, TONE[tone][0], tone];
}

// A board task's issue, { number, state } with the state as the board keeps it (none until it asked).
const ISSUE_STATE = { OPEN: "open", COMPLETED: "closed", NOT_PLANNED: "not planned", DUPLICATE: "not planned" };
export function issueIcon(issue, size) {
  const [icon, color] = look({ type: "Issue" }, ISSUE_STATE[issue.state] ?? null);
  return svg(iconPath(icon)).size(size).flex_none().text_color(color);
}

// A pull request here is { number, url, state: "open" | "draft" | "closed" | "merged" | null, checks:
// "success" | "failure" | "pending" | null } (remote.js reads it). Its icon says its state.
export function prIcon(pr, size) {
  const [icon, color] = look({ type: "PullRequest" }, pr.state);
  return svg(iconPath(icon)).size(size).flex_none().text_color(color);
}

// Its checks, while it is open: [words, tone], or [] when it has none or they no longer matter.
const checksOf = (pr) => (pr.state === "open" || pr.state === "draft" ? CHECKS[pr.checks] : null) ?? [];

// An icon for checks that failed or still run; null when they pass, which needs no one.
export function checksIcon(pr, size) {
  const [, tone] = checksOf(pr);
  return tone && tone !== "good" ? svg(iconPath(CHECKS_ICON[tone])).size(size).flex_none().text_color(TONE[tone][0]) : null;
}

export const issueWords = (issue) => [`Issue #${issue.number}`, ISSUE_STATE[issue.state]].filter(Boolean).join(" · ");

// The same in words, for a tooltip: "PR #57 · open · checks failing".
export function prWords(pr) {
  const [checks] = checksOf(pr);
  return [`PR #${pr.number}`, pr.state, checks && `checks ${checks}`].filter(Boolean).join(" · ");
}
