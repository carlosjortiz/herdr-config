#!/usr/bin/env node
// Create a task the way herdr's Create task button does: from a GitHub issue or from a description,
// in the backlog for later or in todo to start now. Starting now makes the branch (a worktree, or the
// main checkout for a story), completes the issue, puts the task on the board linked to its branch, and
// opens a Claude session there. Only the naming asks a model (claude -p); the rest is code.
//
//   node ~/.config/herdr-app/scripts/create-task.mjs --repo <checkout> (--issue <n> | --text "<description>" | --task <id>)
//        [--stage backlog|todo] [--folder <space folder>] [--space <herdr space id>] [--existing] [--dry-run]
//
//   --repo      a folder inside the code repository. Without it (--folder and --text only) the task
//               belongs to the folder: a space with no repository, such as a workspace's root. Started
//               now, its session opens there, with no branch
//   --task      start a task the board has in its backlog (looked up from --folder): its issue when it
//               has one, else its title and what was written about it; the same task moves to todo
//   --folder    the space the task belongs to, where the tasks section of .space/config.json is looked up (default: --repo)
//   --space     the herdr space of the main checkout, for a story's session (default: a new space)
//   --existing  the issue's branch exists: open it (no new branch, no reset)
//   --dry-run   read and name, then print the plan; change nothing
//   --background  open the session without showing it
//   --log <file>  also append each line printed to this file (the modal reads it while the run goes on)
//   --repos       print the code repository of --folder as JSON and stop: the folder itself when it
//                 is a checkout, else none (what it holds inside does not count)
//   --checkouts '<json list>'  print which of those folders are repositories as JSON and stop:
//                 { <folder>: "main" | "linked" (a worktree) | null }
//   --issues      print the open issues of --repo as JSON and stop, each with the branch and the
//                 worktree it already has (the dialog's list)
//   --agent <key> --agent-run '<json argv>'  the agent the session runs (default: Claude Code). Claude
//                 gets --name and its first message as arguments; another agent gets herdr's tab name
//                 and first message (tab.new task)
//   --model <m>   the model the agent runs with (its --model)
//   --where <w>   where a task with no issue starts (an issue always gets its branch):
//                 worktree  a branch and its worktree (default)
//                 space     a session in the folder, with no branch and no worktree: the main checkout of
//                           --repo, or --folder without one, for work over several repos or none. With
//                           --task it starts that backlog task there; with --text it makes the task for
//                           the folder. Claude's session holds the task from the start
//                 auto      the naming call says whether the work changes the repository's files:
//                           worktree when it does or it is unclear, else space
//
// Settings: the tasks section of .space/config.json from the folder up to its workspace root (shared.json's roots), the
// nearest file winning key by key. The workspace root must have one. Keys (all optional):
//   base         "origin/develop"          the branch new branches start from
//   project      { owner, number, scope }  the GitHub project ("org" or "user"); default: the nearest
//                                          .space/config.json (owner, projectNumber, projectScope)
//   assign       true                      assign the issue to the viewer
//   status       { field, from, to }       set the field to `to` when it is empty or in `from`
//   start        { on }                    the task waits in todo until `on` starts it: a command
//                                          (/aa:mode) a prompt in its session opens with, or the name
//                                          of the skill that runs `board stage <id> progress`
//   sync         { field, stages }         read by the board (lib/mirror.js), which sends each task of
//                                          an issue's column to its project item
//   sprint       { field }                 the current iteration when the item has none
//   storyPoints  { prefix, scale }         a `<prefix><n>` label when the issue has none
//   story        { field, value }          an issue whose field (or issue type) is `value` is a story:
//                                          branch story/<n> in the main checkout, no model call; its
//                                          sub-issues start from story/<n> once it exists
//   firstPrompt  "/issue-analyze {issue}"  an issue session's first message (a description's
//                                          session gets the description)
//
// Prints one JSON object per line: { step, label } as each step starts, then one of
//   { done: { task, title, branch, path, space, warnings } }   exit 0
//   { error: { step, label, output } }                          exit 1
//   { exists: { branch, path } }  a worktree has the branch     exit 2
//   { ask: { branch } }           the branch exists; rerun with --existing to open it   exit 3

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { openSpace, spaceOf, tabOf } from "./herdr-tabs.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BOARD = "D:/personal/agent-plugins/board/board.mjs";
const BOARD_SESSION = "herdr-create-task";
const MODEL = "haiku";

let logFile = null;
const emit = (event) => {
  const line = JSON.stringify(event) + "\n";
  process.stdout.write(line);
  if (logFile) appendFileSync(logFile, line);
};
let current = { step: "start", label: "Starting…" };
const step = (id, label) => emit((current = { step: id, label }));

class Stop extends Error {
  constructor(event, code) {
    super("stop");
    Object.assign(this, { event, code });
  }
}
const fail = (output) => {
  throw new Stop({ error: { ...current, output: String(output).trim() } }, 1);
};

function run(cmd, args, { cwd, input } = {}) {
  try {
    return execFileSync(cmd, args, {
      cwd, input, encoding: "utf8", windowsHide: true, maxBuffer: 16 << 20,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    fail(`${cmd} ${args.slice(0, 2).join(" ")}: ${String(error.stderr || error.stdout || error.message).trim()}`);
  }
}
const git = (cwd, ...args) => run("git", args, { cwd });
const tryGit = (cwd, ...args) => {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim() || true;
  } catch {
    return null;
  }
};
const json = (text) => JSON.parse(text);
const norm = (p) => resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const under = (p, root) => norm(p) === norm(root) || norm(p).startsWith(norm(root) + "/");

// ---------- settings ----------

// A place's .space/config.json: its kind, a devspace's project, and the `tasks` section.
function configIn(dir) {
  const file = join(dir, ".space", "config.json");
  return existsSync(file) ? json(readFileSync(file, "utf8")) : null;
}
const tasksIn = (dir) => configIn(dir)?.tasks ?? null;

function settingsFor(folder) {
  const shared = json(readFileSync(join(HERE, "..", "shared.json"), "utf8"));
  const roots = (shared.workspaces ?? []).flatMap((w) => w.roots ?? []);
  // A workspace can have no root folder (its spaces were put there by hand): its root is then the
  // outermost folder above this one that has settings.
  let outermost = null;
  for (let dir = resolve(folder); ; dir = dirname(dir)) {
    if (tasksIn(dir)) outermost = dir;
    if (dirname(dir) === dir) break;
  }
  const root = roots.filter((r) => under(folder, r)).sort((a, b) => b.length - a.length)[0] ?? outermost;
  if (!root) fail(`${folder} is in no herdr workspace (shared.json roots) and no folder above it has a tasks section in .space/config.json`);
  if (!tasksIn(root)) fail(`the workspace ${root} has no tasks section in its .space/config.json`);
  const files = [];
  for (let dir = resolve(folder); ; dir = dirname(dir)) {
    const tasks = tasksIn(dir);
    if (tasks) files.unshift(tasks);
    if (norm(dir) === norm(root) || dirname(dir) === dir) break;
  }
  const settings = Object.assign({}, ...files);
  // A devspace names its project in its own .space/config.json.
  for (let dir = resolve(folder); !settings.project; dir = dirname(dir)) {
    const d = configIn(dir);
    if (d?.projectNumber) settings.project = { owner: d.owner, number: d.projectNumber, scope: d.projectScope };
    if (norm(dir) === norm(root) || dirname(dir) === dir) break;
  }
  return settings;
}

// ---------- GitHub ----------

const fieldValues = `fieldValues(first: 30) { nodes {
  ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2FieldCommon { name } } }
  ... on ProjectV2ItemFieldIterationValue { title field { ... on ProjectV2FieldCommon { name } } } } }`;

// The repo whose issues these are, as gh arguments. With an `upstream` remote gh reads upstream's issues:
// right for a fork, wrong for a product that only started from someone else's code. So origin is named,
// unless it is a GitHub fork or `gh repo set-default` already chose one.
function issueRepo(main) {
  if (tryGit(main, "config", "--get-regexp", "gh-resolved$") || !tryGit(main, "remote", "get-url", "upstream")) return [];
  const origin = tryGit(main, "remote", "get-url", "origin");
  if (!origin) return [];
  return json(run("gh", ["repo", "view", origin, "--json", "isFork"], { cwd: main })).isFork ? [] : [origin];
}

function readIssue(main, number, settings) {
  const repo = json(run("gh", ["repo", "view", ...issueRepo(main), "--json", "owner,name"], { cwd: main }));
  const project = settings.project;
  const projectQuery = project
    ? `${project.scope === "user" ? "user" : "organization"}(login: $powner) { projectV2(number: $pnumber) { id
        fields(first: 50) { nodes {
          ... on ProjectV2SingleSelectField { id name options { id name } }
          ... on ProjectV2IterationField { id name configuration { iterations { id title startDate duration } } } } } } }`
    : "";
  const query = `query($owner: String!, $name: String!, $number: Int!, $prefix: String!${project ? ", $powner: String!, $pnumber: Int!" : ""}) {
    viewer { id login }
    repository(owner: $owner, name: $name) {
      labels(first: 30, query: $prefix) { nodes { id name } }
      issue(number: $number) { id url title body state issueType { name }
        assignees(first: 20) { nodes { login } } labels(first: 50) { nodes { name } }
        parent { number title issueType { name } projectItems(first: 20) { nodes { project { number } ${fieldValues} } } }
        projectItems(first: 20) { nodes { id project { number } ${fieldValues} } } } }
    ${projectQuery} }`;
  const args = ["api", "graphql", "-f", `query=${query}`, "-f", `owner=${repo.owner.login}`, "-f", `name=${repo.name}`,
    "-F", `number=${number}`, "-f", `prefix=${settings.storyPoints?.prefix ?? "Story:"}`];
  if (project) args.push("-f", `powner=${project.owner}`, "-F", `pnumber=${project.number}`);
  const data = json(run("gh", args, { cwd: main })).data;
  const issue = data.repository.issue;
  if (!issue) fail(`issue #${number} not found in ${repo.owner.login}/${repo.name}`);
  const board = project ? (data.user ?? data.organization)?.projectV2 : null;
  if (project && !board) fail(`project ${project.owner}#${project.number} not found`);
  const item = board ? issue.projectItems.nodes.find((n) => n.project.number === project.number) : null;
  const valuesOf = (it) => Object.fromEntries((it?.fieldValues.nodes ?? []).filter((v) => v.field).map((v) => [v.field.name, v.name ?? v.title]));
  const values = valuesOf(item);
  // The parent's kind for the session's name: its GitHub issue type, else its project field that tells stories apart.
  const parentItem = issue.parent?.projectItems.nodes.find((n) => n.project.number === project?.number);
  const parentKind = issue.parent ? issue.parent.issueType?.name ?? valuesOf(parentItem)[settings.story?.field] ?? null : null;
  return { ...issue, number, viewer: data.viewer, storyLabels: data.repository.labels.nodes, board, item, values, parentKind };
}

function isStory(issue, settings) {
  const story = settings.story;
  return Boolean(story && (issue.values[story.field] === story.value || issue.issueType?.name === story.value));
}

function graphqlErrors(text) {
  try {
    return json(text).errors ?? [];
  } catch {
    return [];
  }
}

// The mutations that complete the issue, in one request. Returns warnings; never stops the run.
function completeIssue(main, issue, settings, points) {
  const warnings = [];
  const parts = [];
  const { board } = issue;
  let itemId = issue.item?.id;
  if (board && !itemId) {
    itemId = json(run("gh", ["project", "item-add", String(settings.project.number), "--owner", settings.project.owner, "--url", issue.url, "--format", "json"], { cwd: main })).id;
  }
  if (settings.assign !== false && !issue.assignees.nodes.some((a) => a.login === issue.viewer.login))
    parts.push(`assign: addAssigneesToAssignable(input: {assignableId: "${issue.id}", assigneeIds: ["${issue.viewer.id}"]}) { clientMutationId }`);
  if (points) {
    const label = issue.storyLabels.find((l) => l.name === settings.storyPoints.prefix + points);
    if (label) parts.push(`label: addLabelsToLabelable(input: {labelableId: "${issue.id}", labelIds: ["${label.id}"]}) { clientMutationId }`);
    else warnings.push(`no label ${settings.storyPoints.prefix}${points} in the repo`);
  }
  const field = (name) => board?.fields.nodes.find((f) => f.name === name);
  const set = (alias, f, value) =>
    parts.push(`${alias}: updateProjectV2ItemFieldValue(input: {projectId: "${board.id}", itemId: "${itemId}", fieldId: "${f.id}", value: ${value}}) { clientMutationId }`);
  // A card moved to its column goes first there.
  if (board && settings.status && setStatus(issue, settings.status, set, warnings))
    parts.push(`top: updateProjectV2ItemPosition(input: {projectId: "${board.id}", itemId: "${itemId}"}) { clientMutationId }`);
  if (board && settings.sprint && !issue.values[settings.sprint.field ?? "Sprint"]) {
    const name = settings.sprint.field ?? "Sprint";
    const today = new Date().toISOString().slice(0, 10);
    const sprint = field(name)?.configuration?.iterations.find((it) => {
      const end = new Date(Date.parse(it.startDate) + it.duration * 86400000).toISOString().slice(0, 10);
      return it.startDate <= today && today < end;
    });
    if (sprint) set("sprint", field(name), `{iterationId: "${sprint.id}"}`);
    else warnings.push(`no current ${name} in the project`);
  }
  return [...warnings, ...mutate(main, parts)];
}

// Set the status field to `rule.to` when it is empty or in `rule.from`. true when it does.
function setStatus(issue, { field: name = "Status", from = [], to }, set, warnings) {
  const now = issue.values[name];
  if (now && !from.includes(now)) return false;
  const field = issue.board.fields.nodes.find((f) => f.name === name);
  const option = field?.options?.find((o) => o.name === to);
  if (option) set("status", field, `{singleSelectOptionId: "${option.id}"}`);
  else warnings.push(`no ${name} option "${to}" in the project`);
  return Boolean(option);
}

// Send the mutations in one request. Returns warnings.
function mutate(main, parts) {
  const warnings = [];
  if (!parts.length) return warnings;
  try {
    const out = execFileSync("gh", ["api", "graphql", "-f", `query=mutation { ${parts.join("\n")} }`], { cwd: main, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    for (const e of graphqlErrors(out)) warnings.push(`${e.path?.join(".") ?? "issue"}: ${e.message}`);
  } catch (error) {
    const errors = graphqlErrors(String(error.stdout || ""));
    for (const e of errors) warnings.push(`${e.path?.join(".") ?? "issue"}: ${e.message}`);
    if (!errors.length) warnings.push(String(error.stderr || error.message).trim());
  }
  return warnings;
}

// ---------- naming ----------

const KINDS = ["feat", "fix", "refactor", "chore"];
const SLUG = "^[a-z0-9]+(-[a-z0-9]+)*$";

// The one model call: the branch type and slug, the title of a task with no issue, the story points
// an issue lacks. Validated by the JSON schema claude -p enforces, and again here.
// The agent skills a repository tracks, by name: the others live in the user's home folder.
function skillsIn(main) {
  const files = tryGit(main, "ls-files", ":(glob)**/SKILL.md");
  return typeof files === "string" ? files.split(/\r?\n/).map((f) => f.split("/").at(-2)).filter(Boolean) : [];
}

// With `repo` ({ name, path }) it also says whether the work changes that repository's files (`changes`).
function nameWork({ issue, text, points, titled, repo }) {
  const properties = {
    type: { enum: KINDS, description: "feat: new functionality; fix: a bug; refactor: restructuring without new behavior; chore: tooling, config, dependencies" },
    slug: { type: "string", pattern: SLUG, maxLength: 50, description: "short kebab-case branch name in English (translated if the work is described in another language), without the issue number" },
  };
  if (!issue && !titled) properties.title = { type: "string", maxLength: 80, description: "short task title, in the description's language" };
  if (points) properties.points = { enum: points, description: "story points from effort, uncertainty and risk (payments, credits, auth, permissions, stored data, contracts other systems consume)" };
  if (repo) properties.changes = { enum: ["repo", "elsewhere"], description: "where the files this work changes are. " +
    "elsewhere: it clearly changes nothing in the repository, such as a change to an agent's skill, prompt or settings in the user's home folder, to another repository or tool, or work that edits no file (check a deploy, write a comment on an issue, research). " +
    "repo: it changes the repository's code, tests, configuration or documents, or it is unclear. Improving or fixing an agent skill is elsewhere unless the skill is one of those kept in the repository; doing the work with a skill is not a change to that skill" };
  const schema = { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
  const subject = issue
    ? `GitHub issue #${issue.number}: ${issue.title}\nLabels: ${issue.labels.nodes.map((l) => l.name).join(", ") || "none"}\n` +
      (issue.parent ? `Parent: #${issue.parent.number} ${issue.parent.title}\n` : "") + `\n${(issue.body ?? "").slice(0, 6000)}`
    : (repo ? `Repository: ${repo.name} (${repo.path})\nAgent skills kept in this repository: ${skillsIn(repo.path).join(", ") || "none"}\n\n` : "") + `Task description:\n${text.slice(0, 6000)}`;
  const prompt = "Name the git branch for this work. The slug is English words only: translate a Spanish title, never copy its words. " +
    `Answer only with the requested fields.\n\n${subject}`;
  const args = ["-p", "--model", MODEL, "--setting-sources=", "--strict-mcp-config", "--tools", "", "--no-session-persistence",
    "--output-format", "json", "--json-schema", JSON.stringify(schema)];
  const out = json(run("claude", args, { cwd: tmpdir(), input: prompt }));
  const named = out.structured_output;
  if (out.is_error || !named) fail(out.result || "claude -p gave no structured output");
  if (!KINDS.includes(named.type) || !new RegExp(SLUG).test(named.slug) || (!issue && !titled && !named.title?.trim()))
    fail(`claude -p gave an invalid name: ${JSON.stringify(named)}`);
  return named;
}

// The session's name: what it works on, as get-session-name names it.
function sessionName(issue, title, story) {
  if (!issue) return `Task · ${title}`;
  if (story) return `Story #${issue.number} · ${issue.title}`;
  if (issue.parent) {
    const kind = issue.parentKind;
    return `#${issue.number} ↑${kind ? kind + " " : ""}#${issue.parent.number} · ${issue.title}`;
  }
  return `Issue #${issue.number} · ${issue.title}`;
}

// ---------- git ----------

function worktrees(dir) {
  const out = [];
  for (const block of git(dir, "worktree", "list", "--porcelain").split(/\r?\n\r?\n/)) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    if (path) out.push({ path, branch });
  }
  return out;
}

// The branch already made for this work, local or on origin: { branch, local, path } or null.
function existing(main, match) {
  git(main, "fetch", "--quiet", "origin");
  const refs = git(main, "for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes/origin").split(/\r?\n/).filter(Boolean);
  const names = [...new Set(refs.map((r) => r.replace(/^origin\//, "")).filter((r) => r !== "HEAD" && r !== "origin" && match(r)))];
  if (!names.length) return null;
  const tree = worktrees(main).find((w) => w.branch && names.includes(w.branch));
  if (tree) return { branch: tree.branch, local: true, path: tree.path };
  const branch = names.find((n) => refs.includes(n)) ?? names[0];
  return { branch, local: refs.includes(branch), path: null };
}

// The code repository of a space's folder: the folder itself when it is a checkout (a repository's
// main one or a worktree), as { name, path } of its main checkout. Nothing inside the folder counts: a
// space that only holds repositories has none of its own, and its tasks run in the space.
function reposOf(folder) {
  const at = tryGit(folder, "rev-parse", "--show-toplevel");
  if (typeof at !== "string" || norm(at) !== norm(folder)) return [];
  return [{ name: folder.replace(/[\\/]+$/, "").split(/[\\/]/).pop(), path: worktrees(folder)[0]?.path ?? folder }];
}

// The repo's open issues, newest first, each with the branch made for it (`<type>/<n>-...` or
// `story/<n>`, local or on origin) and the worktree holding that branch, from what git knows now.
function openIssues(main) {
  const [repo] = issueRepo(main);
  const list = json(run("gh", ["issue", "list", ...(repo ? ["--repo", repo] : []), "--state", "open", "--limit", "500", "--json", "number,title"], { cwd: main }));
  const refs = (tryGit(main, "for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes/origin") || "")
    .toString().split(/\r?\n/).map((r) => r.replace(/^origin\//, "")).filter((r) => r && r !== "HEAD" && r !== "origin");
  const trees = worktrees(main);
  const byIssue = new Map();
  for (const ref of refs) {
    const m = /^[a-z]+\/(\d+)(?:-|$)/.exec(ref);
    if (m && !byIssue.has(Number(m[1]))) byIssue.set(Number(m[1]), ref);
  }
  return list.sort((a, b) => b.number - a.number).map(({ number, title }) => {
    const branch = byIssue.get(number) ?? null;
    return { number, title, branch, worktree: (branch && trees.find((w) => w.branch === branch)?.path) || null };
  });
}

// Start a backlog task where it is: its session in its folder, as the folder stands.
function startInPlace(from, folder, how, background) {
  const prompt = from.detail?.startsWith(from.title) ? from.detail : [from.title, from.detail].filter(Boolean).join("\n\n");
  const session = sessionName(null, from.title, false);
  step("board", "Moving the task to To do…");
  // Claude's session is given its id here, so it holds the task before its first prompt.
  const sessionId = how.agent === "claude" ? randomUUID() : null;
  const op = sessionId ? { op: "take", id: from.id, auto: true } : { op: "stage", id: from.id, stage: "todo" };
  run(process.execPath, [BOARD, "ops", JSON.stringify([op]), "--session", sessionId ?? BOARD_SESSION], { cwd: folder });
  step("session", "Opening the session…");
  const space = spaceOf(folder) ?? openSpace(folder, !background);
  run("herdr-app", ["do", "tab.new", JSON.stringify({ space, folder, ...tabOf({ ...how, session, firstPrompt: prompt, sessionId }), focus: !background })]);
  emit({ done: { task: from.id, title: from.title, branch: null, path: folder, space, warnings: [] } });
  return 0;
}

// A new task for the folder itself, from its description: in the backlog, or started there.
function newInPlace({ title, text, folder }, how, opts) {
  step("board", "Adding the task to the board…");
  const id = /deferred (?:#\d+ )?as #?(\w+)/.exec(run(process.execPath, [BOARD, "defer", "--title", title, "--detail", text, "--session", BOARD_SESSION], { cwd: folder }))?.[1];
  if (!id) fail("board defer printed no task id");
  if (opts.stage === "todo") return startInPlace({ id, title, detail: text }, folder, how, opts.background);
  emit({ done: { task: id, title, branch: null, path: null, space: null, warnings: [] } });
  return 0;
}

// ---------- the run ----------

function main() {
  const { values: opts } = parseArgs({
    options: {
      repo: { type: "string" }, folder: { type: "string" }, space: { type: "string" },
      issue: { type: "string" }, text: { type: "string" }, task: { type: "string" }, stage: { type: "string", default: "todo" },
      existing: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false },
      background: { type: "boolean", default: false },
      log: { type: "string" }, repos: { type: "boolean", default: false }, issues: { type: "boolean", default: false }, checkouts: { type: "string" },
      agent: { type: "string" }, "agent-run": { type: "string" }, model: { type: "string" }, where: { type: "string" },
    },
  });
  if (opts.log) {
    mkdirSync(dirname(opts.log), { recursive: true });
    logFile = opts.log;
  }
  if (opts.checkouts) {
    // A checkout's .git is a folder, a worktree's a file.
    const kind = (folder) => statSync(join(folder, ".git"), { throwIfNoEntry: false });
    emit({ checkouts: Object.fromEntries(json(opts.checkouts).map((f) => [f, kind(f) ? (kind(f).isDirectory() ? "main" : "linked") : null])) });
    return 0;
  }
  if (opts.repos) {
    if (!opts.folder) fail("give --folder <space folder>");
    emit({ repos: reposOf(opts.folder) });
    return 0;
  }
  if (opts.issues) {
    if (!opts.repo) fail("give --repo <checkout>");
    emit({ issues: openIssues(worktrees(opts.repo)[0]?.path ?? opts.repo) });
    return 0;
  }
  if (!opts.repo && !opts.task && !(opts.folder && opts.text?.trim())) fail("give --repo <checkout>");
  // A backlog task starts as its issue when it has one, else as a description: its title and detail.
  let from = null;
  if (opts.task) {
    if (opts.issue || opts.text) fail("--task goes without --issue and --text");
    const id = String(opts.task).replace(/^#/, "");
    if (!opts.folder && !opts.repo) fail("give --folder <space folder> or --repo <checkout>");
    from = json(run(process.execPath, [BOARD, "agents", "--cwd", opts.folder ?? opts.repo])).tasks.find((t) => String(t.id) === id);
    if (!from) fail(`the board has no task #${id} in ${opts.folder ?? opts.repo}`);
    if (from.stage !== "backlog") fail(`task #${id} is not in the backlog (${from.stage})`);
    opts.stage = "todo";
  }
  // How to run it: Claude in a worktree unless the flags say otherwise.
  const how = {
    agent: opts.agent ?? "claude",
    agentRun: opts["agent-run"] ? json(opts["agent-run"]) : null,
    model: opts.model ?? null,
  };
  const where = opts.where ?? "worktree";
  if (!["auto", "worktree", "space"].includes(where)) fail("--where is auto, worktree or space");
  if (where === "space" && opts.issue) fail("an issue starts in its worktree, not with --where space");
  // In the space itself: no branch, in the repository's main checkout when there is one.
  if (where === "space") {
    if (opts.repo) opts.folder = worktrees(opts.repo)[0]?.path ?? opts.folder;
    opts.repo = undefined;
    if (from) return startInPlace(from, opts.folder ?? from.cwd, how, opts.background);
  }
  if (!opts.repo && from) fail("give --repo <checkout>");
  const asIssue = from ? from.issue?.number : opts.issue;
  const text = from ? (from.issue ? undefined : [from.title, from.detail].filter(Boolean).join("\n\n")) : opts.text?.trim();
  if (!asIssue === !text) fail("give --issue <n>, --text \"<description>\" or --task <id>, one of them");
  if (!["backlog", "todo"].includes(opts.stage)) fail("--stage is backlog or todo");
  // A folder with no repository: the task is the folder's, from its description.
  if (!opts.repo) {
    if (!opts.folder) fail("give --folder <space folder>");
    if (asIssue) fail("an issue needs --repo <checkout>");
    step("name", "Naming the task…");
    const title = nameWork({ text }).title.trim();
    if (opts["dry-run"]) {
      emit({ plan: { title, stage: opts.stage, branch: null, worktree: false, session: sessionName(null, title, false), firstPrompt: text, folder: opts.folder } });
      return 0;
    }
    return newInPlace({ title, text, folder: opts.folder }, how, opts);
  }
  const number = asIssue ? Number(String(asIssue).replace(/^#/, "")) : null;
  if (asIssue && !Number.isInteger(number)) fail(`--issue ${asIssue} is not a number`);
  const now = opts.stage === "todo";

  step("config", "Reading settings…");
  const settings = settingsFor(opts.folder ?? opts.repo);
  const main = worktrees(opts.repo)[0]?.path;
  if (!main) fail(`${opts.repo} is not in a git repository`);

  let issue = null;
  if (number) {
    step("read", "Reading the issue…");
    issue = readIssue(main, number, settings);
    if (issue.state !== "OPEN") fail(`issue #${number} is closed`);
  }
  const story = issue ? isStory(issue, settings) : false;

  let found = null;
  if (now && issue) {
    step("check", "Looking for earlier work…");
    found = existing(main, (b) => (story ? b === `story/${number}` : new RegExp(`^[a-z]+/${number}(-|$)`).test(b)));
    if (found?.path) throw new Stop({ exists: { branch: found.branch, path: found.path } }, 2);
    if (found && !opts.existing) throw new Stop({ ask: { branch: found.branch } }, 3);
  }

  const prefix = settings.storyPoints?.prefix;
  const needsPoints = Boolean(now && issue && prefix && !issue.labels.nodes.some((l) => l.name.startsWith(prefix)));
  let named = null;
  if (!issue || (now && !story && !found) || needsPoints) {
    step("name", issue ? "Naming the branch…" : "Naming the task…");
    const repo = now && !issue && where === "auto" ? { name: main.split(/[\\/]/).pop(), path: main } : null;
    named = nameWork({ issue, text, repo, titled: Boolean(from), points: needsPoints ? settings.storyPoints.scale ?? [1, 2, 3, 5, 8, 13, 21] : null });
  }
  const title = issue ? issue.title : from ? from.title : named.title.trim();
  if (named?.changes === "elsewhere") {
    if (opts["dry-run"]) {
      emit({ plan: { title, stage: opts.stage, branch: null, worktree: false, session: sessionName(null, title, false), firstPrompt: text, folder: main } });
      return 0;
    }
    return from ? startInPlace(from, main, how, opts.background) : newInPlace({ title, text, folder: main }, how, opts);
  }
  const branch = !now ? null
    : found ? found.branch
    : story ? `story/${number}`
    : issue ? `${named.type}/${number}-${named.slug}`
    : `${named.type}/${named.slug}`;
  // A story's sub-issue starts from the story's branch, local or on origin, once the story has one.
  const storyBase = issue?.parent && settings.story && issue.parentKind === settings.story.value
    ? [`story/${issue.parent.number}`, `origin/story/${issue.parent.number}`].find((ref) => tryGit(main, "rev-parse", "--verify", "--quiet", ref))
    : null;
  const base = storyBase ?? settings.base ?? "origin/develop";
  const firstPrompt = issue ? settings.firstPrompt?.replaceAll("{issue}", String(number)) : text;
  const session = sessionName(issue, title, story);

  if (opts["dry-run"]) {
    emit({ plan: { title, stage: opts.stage, branch, base, story, worktree: now && !story, points: named?.points ?? null, session, firstPrompt: firstPrompt ?? null, main } });
    return 0;
  }

  let path = null;
  if (now) {
    if (!issue && existing(main, (b) => b === branch)) fail(`the branch ${branch} exists already`);
    if (story) {
      step("branch", "Creating the branch…");
      if (git(main, "status", "--porcelain", "--untracked-files=no")) fail(`the main checkout ${main} has uncommitted changes`);
      if (!found) git(main, "switch", "--quiet", "--no-track", "-c", branch, base);
      else if (found.local) git(main, "switch", "--quiet", branch);
      else git(main, "switch", "--quiet", "--track", `origin/${branch}`);
      path = main;
    } else {
      step("worktree", "Creating the worktree…");
      if (!found) git(main, "branch", "--no-track", branch, base);
      else if (!found.local) git(main, "branch", "--track", branch, `origin/${branch}`);
      path = json(run(process.execPath, [join(HERE, "worktree.mjs"), branch, "--repo", main, "--no-space"], { cwd: main })).path;
    }
  }

  const warnings = [];
  if (now && issue) {
    step("issue", "Updating the issue…");
    warnings.push(...completeIssue(main, issue, settings, named?.points));
  }

  step("board", "Adding the task to the board…");
  const board = (args) => run(process.execPath, [BOARD, ...args, "--session", BOARD_SESSION], { cwd: main });
  // One task per piece of work: an open one for the same issue or branch in this repo is reused.
  const open = from ?? json(run(process.execPath, [BOARD, "agents", "--cwd", main], { cwd: main })).tasks
    .find((t) => !["done", "discarded"].includes(t.stage) && ((branch && t.branch === branch) || (issue && t.issue?.number === number)));
  const detail = issue ? `Issue #${number}: ${issue.url}` : text;
  const task = open?.id ?? /deferred (?:#\d+ )?as #?(\w+)/.exec(board(["defer", "--title", title, "--detail", detail]))?.[1];
  if (!task) fail("board defer printed no task id");
  const ops = [];
  if ((issue && open?.issue?.number !== number) || (branch && open?.branch !== branch))
    ops.push({ op: "link", id: task, ...(issue ? { issue: String(number) } : {}), ...(branch ? { branch } : {}) });
  if (now && (!open || open.stage === "backlog")) ops.push({ op: "stage", id: task, stage: "todo", ...(settings.start ? { startOn: settings.start.on } : {}) });
  if (ops.length) board(["ops", JSON.stringify(ops)]);

  let space = null;
  if (now) {
    step("session", "Opening the session…");
    const tab = tabOf({ ...how, session, firstPrompt });
    space = story && opts.space ? opts.space : openSpace(path, !opts.background);
    run("herdr-app", ["do", "tab.new", JSON.stringify({ space, folder: path, ...tab, focus: !opts.background })]);
  }

  emit({ done: { task, title, branch, path, space, warnings } });
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  emit(error instanceof Stop ? error.event : { error: { ...current, output: String(error.stack || error) } });
  process.exitCode = error instanceof Stop ? error.code : 1;
}
