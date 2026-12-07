# herdr-config

My herdr setup in one repo: settings, keys, programs, my layout, my theme and my mods.

| Path | What it is |
| --- | --- |
| `settings.json` | Zoom, sounds, fonts, layout options, worktree folder |
| `keys.json` | Every key binding |
| `programs.json` | How programs show (name, icon, tile) |
| `layouts/my-main.json` | My layout, a clone of herdr's `main` |
| `themes/atom-one-dark.json` | My theme |
| `mods/` | My mods: `agent-launch`, `my-agents`, `my-menu`, `my-pane`, `my-spaces`, `my-tabs`, `space-anchor`, `subspace`, `workspace` |

## How herdr reads it

Herdr reads its config from `~/.config/herdr-app`. `link.ps1` makes that folder a junction to this repo, so herdr reads and writes these files directly.

Run it once, with herdr closed, from a terminal outside herdr:

```powershell
pwsh -File D:\personal\herdr-config\link.ps1
```

The script copies the live folder into the repo first (the live files win), keeps the old folder as `herdr-app.backup-<time>`, and then creates the junction. After that, herdr also keeps its own files in this folder: shipped mods and layouts, state, icons and the socket. `.gitignore` lists only what is mine, so git ignores the rest.

## Add a new mod

Herdr writes a new mod to `mods/<name>/`. Add a line `!/mods/<name>/` to `.gitignore`, then commit.

Herdr's own layouts and mods (`main`, `terminals`, `win98`, `files`, `spaces`...) are replaced on every start. Do not edit them. Clone one with `herdr-app do mod.clone` or `layout.clone` and edit the clone.
