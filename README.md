# herdr-config

My herdr setup in one repo: settings, keys, programs, my layout, my theme, my mods and the scripts around them.

| Path | What it is |
| --- | --- |
| `settings.json` | Zoom, sounds, fonts, layout options, worktree folder |
| `keys.json` | Every key binding |
| `programs.json` | How programs show (name, icon, tile) and how they start |
| `layouts/my-main.json` | My layout, a clone of herdr's `main` |
| `themes/atom-one-dark.json` | My theme |
| `mods/` | My 25 mods (below) |
| `scripts/` | Helpers for agents, Claude Code hooks, and the mod simulator (below) |
| `AGENTS.local.md` | Notes for agents that work on this setup: read it before a live test |
| `.space/` | What this repo is (`kind`) and, under `tasks`, the GitHub project the task board mirrors its tasks to |

## The layout

```
┌ sidebar ──────┬ work ───────────────────────────────┬ panel ────┐
│ my-brand      │ my-tabs                             │ my-files  │
│ my-spaces     ├─────────────────────────────────────┤    or     │
│ my-agents     │ panes, each under a my-pane header  │ my-changes│
│ my-footer     │ (first tab of a space: space-anchor)│           │
└───────────────┴─────────────────────────────────────┴───────────┘
  my-brand swaps the work area for the global task board or the inbox
```

The side panel shows Files or Changes, one choice per space (my-tabs keeps it). On the anchor tab it
closes, and its buttons float the panel over the board instead.

## Mods

| Where | Mod | What it does |
| --- | --- | --- |
| Sidebar | `my-brand` | Top bar: search, and the buttons that open the global task board and the inbox. Runs the inbox poller |
| | `my-spaces` | Workspaces and their spaces, with worktrees and subspaces under their parent |
| | `my-agents` | Agents or shells, grouped or by priority; later marks and done ones survive a restart |
| | `my-footer` | Settings and Add machine |
| Work area | `my-tabs` | The tab bar, the side panel's buttons, pull and push chips |
| | `my-pane` | A pane's header |
| | `space-anchor` | A space's first tab: its task board by stage, its agents with no task, and a search over closed sessions to resume. With `{ global: true }`, the board of every workspace |
| | `session-loader` | Shows a new tab at once while its program starts |
| | `inbox` | GitHub notifications with saved views |
| | `my-status` | The status bar, in two blocks: machine, branch and agents on the left, as wide as what it says; the palette hint at the right end |
| | `my-updates` | In the status bar, after the agent count: an icon per installed coding agent (Claude Code, Codex, Antigravity, Pi, HyperFrames, GitHub Copilot, which can also be installed from here), with a dot when it has a newer version and what is left of its plan where the agent tells: Claude Code's 5-hour and weekly limits (from the input `~/.claude/statusline.sh` keeps in `data/my-updates/claude-statusline.json`), Codex's (its app-server) and HyperFrames' credits (`updater.mjs limits`, every ten minutes). A click on an icon floats a card with the versions, the download's progress and each limit's reset; its button updates that agent. `updater.mjs` does the work and resumes a download that stopped |
| Side panel | `my-files` | File browser of the focused pane's folder |
| | `my-changes` | Uncommitted changes, the session's commits, the branch against its remote |
| Windows | `my-diff` | A file's changes side by side, with hunks to stage or revert |
| | `my-graph` | The repository's history as a graph |
| | `my-file-preview` | One file in the viewer for its kind |
| Automations | `automations`, `create-automation` | Prompts an agent runs by itself, once or repeated (the bolt above the sidebar): what waits for you, what runs next, what ran, and each answer as Markdown. New automation is in the command palette too |
| Dialogs | `create-task`, `task-detail` | New task from an issue or a description, or a backlog task started with an agent; a task's card in full |
| | `my-worktree`, `subspace`, `workspace` | New, open or remove a worktree; pick a folder for a space; edit a workspace |
| | `my-file-ops` | New file, new folder, delete |
| | `agent-launch`, `my-new-menu`, `my-picker`, `my-menu` | Start an agent; the + menu; go to a tab; context menus |
| | `my-toast` | How notifications look |

## Shared code

A mod can only import files from its own folder, but all mods run in one VM. Code that several mods
need lives in `mods/my-brand/lib/`: my-brand, whose bar always shows, imports it and publishes it on one
object, and the other mods call it from there.

```js
const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};
lib.remote.runRemote(action, where);
```

| On `lib` | File | Used by | What the code is |
| --- | --- | --- | --- |
| `hunks` | `hunks.js` | `my-changes`, `my-diff` | Parse a diff into hunks, stage and revert one |
| `remote` | `remote.js` | `my-changes`, `my-graph`, `my-tabs`, `my-spaces` | The branch against its remote: pull, push, PR and their buttons |
| `folders` | `folders.js` (+ `dirs.cmd`) | `subspace`, `my-worktree` | The folder browser |
| `board` | `board-client.js` | `space-anchor`, `my-changes` | Reads of the task board |
| `inbox` | `inbox.js` | `inbox`, `my-brand` | The inbox's core (`poll.js`, its poller, runs in my-brand) |

- Saving a file there reloads my-brand, and the other mods call the new code from then on. A call that
  was running at that moment never ends: if a panel stays busy after an edit, save that mod's `main.js`.
- A mod that uses `lib` waits for it: a view made before `lib.rev` is set draws nothing and sets up in a
  task once it is (see any of those mods' `init`). Call `lib` inside functions, never at the top of a file.
- To share something new, add the file to `lib/` and its name to `lib/index.js`.

## Other scripts

| Script | What it does |
| --- | --- |
| `worktree.mjs` | Makes a worktree where the New worktree dialog would and opens its space |
| `worktree-close.mjs` | Closes a worktree's space and removes its checkout once its pull request merged; the board runs it (`onMerged` in `~/.agent-board/config.json`) and it logs to `data/worktree-close/log.txt` |
| `worktree-sweep.mjs` | Once a day, closes every worktree of the repositories open in Herdr whose pull request merged, as `worktree-close.mjs` does (`--dry-run` only lists them); the last run is in `data/worktree-close/sweep.txt` |
| `worktree-sweep-task.ps1` | Registers the scheduled task that runs the sweep every day at 18:00 |
| `create-task.mjs` | Creates a task as the Create task button does: branch, board task, Claude session |
| `automations.mjs` | Starts the automations that are due, or one now, each in a tab of its own in its space; names and saves one (`--new`). my-brand runs it; what it did is in `data/automations/log.txt` |
| `mermaid.mjs` | Draws a Mermaid diagram as a picture for the Automations view, with `mmdc` (`pnpm add -g @mermaid-js/mermaid-cli`, with `PUPPETEER_SKIP_DOWNLOAD=true`) and the computer's Edge |
| `improve-prompt.mjs` | Rewrites the text of a new task or automation so an agent does it well (the Improve button of both dialogs, Alt+I) |
| `herdr-tabs.mjs` | Opens a session in a space, for the scripts that start agents |
| `claude-main.mjs` | Claude Code hook: labels a terminal `main=free` while only sub-agents run |
| `claude-resume.mjs` | Claude Code hook: brings sessions back into their terminals after a reboot |
| `shot.py` | Screenshot with a given side panel shown, then puts the person's panel back |
| `perf-sample.ps1` | Samples what the herdr window and its mods cost while it runs |
| `modsim/` | A fake herdr host: plays a scenario against one mod (`run.mjs`), or against the mod as committed and as it is now (`compare.mjs`) |

## The task board

Tasks come from the `board` CLI (`D:\personal\agent-plugins\board`): work put off, issues and features,
each in a stage from backlog to done. `space-anchor` shows them; `my-changes` asks the board which
session runs in a terminal. Claude Code's hooks report what each session does, so an agent writes
nothing to the board to show progress. The mods read through `board serve`, which herdr-core runs as
the terminal `board-server`.

## How herdr reads it

Herdr reads its config from `~/.config/herdr-app`. `link.ps1` makes that folder a junction to this repo, so herdr reads and writes these files directly.

Run it once, with herdr closed, from a terminal outside herdr:

```powershell
pwsh -File D:\personal\herdr-config\link.ps1
```

The script copies the live folder into the repo first (the live files win), keeps the old folder as `herdr-app.backup-<time>`, and then creates the junction. After that, herdr also keeps its own files in this folder: shipped mods and layouts, state, icons and the socket. `.gitignore` lists only what is mine, so git ignores the rest.

## Add a new mod

1. Add a line `!/mods/<name>/` to `.gitignore`.
2. Write `mods/<name>/mod.json` first (`"place": "none"` for an overlay or a tab mod), then `main.js`. Herdr loads a mod as soon as `main.js` appears; with no `mod.json` it places the mod as a column in the layout and saves that.
3. Commit.

Herdr's own layouts and mods (`main`, `terminals`, `win98`, `files`, `spaces`...) are replaced on every start. Do not edit them. Clone one with `herdr-app do mod.clone` or `layout.clone` and edit the clone.
