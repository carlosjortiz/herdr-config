# Notes for agents on this setup

- Look at a side panel (Files, Changes) with `python scripts/shot.py <panel> <out.png> [--right 560]`.
  Never switch the panel by hand with `layout.select`: the person keeps their own panel open in each
  space (my-tabs records it in `data/my-tabs/store.json`), and the script puts that one back.
- Before a live test that moves focus (`space.select`, `pane.focus`), note the focused pane from a
  `herdr-app shot` or `focused()` and put focus back on that exact pane afterwards, not on a space you
  assume: the person may be working in another workspace while you test.
- `tab.select {index}` and `pane.focus` act on the space on screen, which may be one the person is working
  in, not the space of this session. Take a shot first; if the screen shows another space, don't switch
  tabs to look at a mod: check it with modsim, or ask the person to open it.
- A new mod: write its `mod.json` (with `"place": "none"` for an overlay or tab mod) BEFORE its `main.js`.
  Herdr loads a mod as soon as `main.js` appears; with no `mod.json` yet it places it as a 320 px column
  on the right of the layout and saves that in `layouts/my-main.json`. If it happened, drop that block
  (`git checkout -- layouts/my-main.json` when nothing else changed there).
- Writing `layouts/my-main.json` reloads the layout from the file, with the panel's `hidden` and each stack's
  `active` as saved there, not as on screen: the person's open panel closes and my-tabs records it closed
  for the space on screen. Note the panel shown (`python scripts/shot.py -`) before, and put it back after
  (`layout.select` panel-body + `layout.show` panel).
- A mod can only import files from its own folder. Code several mods use lives in `mods/my-brand/lib/`
  (`hunks.js`, `remote.js`, `folders.js` + `dirs.cmd`, `board-client.js`, `inbox.js`, `automations.js`, `spaces.js`, `improve.js`, `bubble.js`, `github.js`, `launches.js`; `index.js` lists them):
  my-brand, always shown, publishes it on `globalThis[Symbol.for("herdr.lib.v1")]`, and the other mods call
  `lib.remote.runRemote(...)`, `lib.hunks...`, `lib.folders...`, `lib.board...`, `lib.inbox...`, `lib.automations...`, `lib.spaces...`, `lib.improve...`, `lib.launches...`, `lib.github...` (the icon and color of a pull request, issue or run by its state: draw them from there). Call `lib` only
  inside functions; a view waits for `lib.rev` before it sets up (see any mod's `init`). Saving a file there
  reloads my-brand and strands the calls then running: save the mod whose panel stays busy.
  modsim loads `lib` before the mod (`lib: false` in a scenario starts without it).
- The panels read the board from `board serve` (127.0.0.1:47913), which herdr-core runs as the terminal
  `board-server`; the first read that finds it down starts it, and reads go through the CLI meanwhile.
  It exits when the board's code changes and comes back on the next read: never kill it to reload.
- A mod's `localStorage` is kept per props (`data/<mod>/store-<hash>.json`): an overlay gets a new id
  each time it opens, so what one dialog stored is gone in the next. Keep run-long state in a
  `globalThis[Symbol.for(...)]` map instead. And `fs/promises` reads only folders the manifest grants
  (`... is outside every granted read root`): read through `exec` or herdr's `readTextFile` instead.
- A virtual list's rows can't hold `on_click` or other handlers: the row function throws and the list
  draws nothing, with no error in `herdr-app status`. Use the list's `on_item_click`.
- `herdr-app do <command> '<json>'` drops one level of backslash escapes before it parses the JSON.
  `"D:\\third-party"` then reads as `D:\t...` with `\t` a tab: "The directory name is invalid.
  (os error 267)", no tab opens. `"D:\\personal"` fails with "invalid escape". Write Windows paths
  with forward slashes (`D:/third-party`) or use the flag form (`--folder 'D:\third-party'`).
- `scripts/worktree.mjs --argv '["claude"]'` starts Claude through `claude.ps1`, which loads the personal
  plugins (automata `/aa:*`) and `settings.personal.json` only under `D:\personal`, `D:\businet` and
  `D:\bitallink`. A worktree elsewhere (`--in global`, `D:\third-party`) answers `Unknown command: /aa:mode`.
  There, start it with `--argv '["pwsh","-NoExit","-File","<launcher.ps1>"]'`, a script that passes one
  `--plugin-dir` per folder of `D:\personal\agent-plugins\claude-code` plus `--settings <settings.personal.json>`.
- `hc send` to a terminal whose status app is `claude-code` arrives as an `<hc from=...>` message, not typed
  text, even after Claude has exited there: slash commands like `/exit` never run, and the shell left behind
  gets a parse error. Open a fresh tab with the right `argv` instead of typing into that one.
- Claude Code reports `working` while only its in-process sub-agents run. Hooks in `~/.claude/settings.json`
  (`Stop` -> `scripts/claude-main.mjs free`; `UserPromptSubmit`, `SessionStart` -> `busy`) label the terminal
  `main=free`; `working` + that label reads done, then idle once looked at (`my-agents` lists those in shared
  `main.seen`). `my-pane`, `my-tabs`, `my-spaces` and `space-anchor` each carry a copy of the rule: change them together.
- `scripts/claude-resume.mjs` brings Claude back after a lost terminal (reboot, logout): the SessionStart hook
  records `{session, cwd, pid}` in `data/claude-resume/<terminal>.json`, SessionEnd drops it, and my-tabs runs
  `resume` once per app start, which types the resume command into each terminal whose pid changed. What it
  did goes to `data/claude-resume/log.txt`.
- In a live test of the Inbox, a left click anywhere on a notification row opens it in the browser and marks
  it read on GitHub, which can't be undone. Leave the view with Esc, never with a click meant to drop focus,
  and click only on coordinates you read from a fresh shot. Move the pointer there first and wait a second
  before the click: herdr hit-tests a press against the last pointer move, so a click sent with its move can
  land on what was under the pointer before (a right-click opened All's menu instead of Treew's).
- A real click or key in the herdr window from a script: the window may be on a monitor with its own scale, so
  call `SetProcessDpiAwarenessContext(-4)` before `ClientToScreen` (with `SetProcessDPIAware` the click lands
  elsewhere, on another app), and check `WindowFromPoint` is herdr's window first. Only with herdr in front and
  `GetTickCount() - GetLastInputInfo().t` (both unsigned 32 bits, as Int64) saying nobody is at the computer.
- `cx` of a `render` can't refresh the view later: work a render needs is started from an event or a load, in
  `cx.spawn`, and that task's own `cx.notify()` shows it (see `draw` in mods/automations).
