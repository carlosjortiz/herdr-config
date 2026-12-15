// Context menus (Herdr's items). Opened as a popup with
// props { tab: "pane" | "tab" | "space" | "global", target }.
// ↑/↓ move, Enter runs, Esc closes. An item is [label, command, args];
// a command "worktree" opens the worktree dialog instead; "subspace.add" opens the
// subspace dialog, and "subspace.detach" moves a subspace back to the top level;
// "space.new.permanent" / "space.new.temporary" open that dialog to pick a new space's folder.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, terminals, spaces, panes, exec, shared, setShared } from "herdr";

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

function items(p, git) {
  p = p ?? {};
  const tg = p.target ?? {};
  switch (p.tab) {
    case "pane": {
      // A kept sub-agent can go back under its parent, still running.
      const all = terminals();
      const term = all.find((t) => t.address === tg.terminal);
      const parent = term?.parent && all.find((t) => t.address === term.parent);
      // Once they go to the program, Shift+right-click still opens this menu.
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      // A terminal shown outside a tab (a layout terminal block, a window) has
      // no pane to split, zoom or close: its pane is the block's id.
      const inTab = panes().some((pane) => pane.pane === tg.pane);
      return [
        ...(inTab
          ? [
              ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
              ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
              ["Zoom", "pane.zoom", { pane: tg.pane }],
            ]
          : []),
        ...(term
          ? [
              toProgram
                ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
                : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }],
            ]
          : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
        ...(inTab ? [["Close pane", "pane.close", { pane: tg.pane }]] : []),
      ];
    }
    case "tab":
      return [
        ["Rename", "tab.rename", { id: tg.id }],
        ["New tab", "tab.new", { space: tg.space, mod: "session-loader" }],
        // The anchor tab keeps its space open (see space-anchor): no Close.
        ...(panes().some((p) => p.tab === tg.id && p.mod === "space-anchor") ? [] : [["Close", "tab.close", { id: tg.id }]]),
      ];
    case "space": {
      // The folder picker is this computer's: subspaces stay on local spaces.
      const local = !spaces().find((s) => s.id === tg.id)?.machine;
      return [
        ["Rename", "space.rename", { id: tg.id }],
        ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
        ...(git === "linked" ? [["Remove worktree", "worktree", { space: tg.id, action: "remove" }]] : []),
        ...(local ? [["Add subspace", "subspace.add", { parent: tg.id }]] : []),
        ...(shared("subspaces")?.[tg.id] ? [["Detach subspace", "subspace.detach", { id: tg.id }]] : []),
        ["Type…", "space.types", { id: tg.id }],
        // A subspace goes wherever its parent is.
        ...(workspaces().length && !shared("subspaces")?.[tg.id] ? [["Move to workspace…", "space.workspaces", { id: tg.id }]] : []),
        ["Close", "space.close", { id: tg.id }],
      ];
    }
    // Items the opener made (the Files panel's menu); a fourth element true draws a line above.
    case "list":
      return p.items ?? [];
    case "space-new":
      return [
        ["Permanent space", "space.new.permanent", {}],
        ["Temporary space", "space.new.temporary", {}],
      ];
    case "space-workspace": {
      const at = shared("space.workspace")?.[tg.id]?.ws;
      return workspaces().map((w) => [`${w.name}${w.id === at ? " ✓" : ""}`, "space.workspace", { id: tg.id, ws: w.id }]);
    }
    case "workspace":
      return [
        ["Edit…", "workspace.edit", { ws: tg.ws }],
        ["Delete", "workspace.delete", { ws: tg.ws }],
      ];
    case "space-type": {
      // The my-spaces sidebar guesses a type; one picked here wins ("none": no type).
      const picked = (shared("space.kinds") ?? {})[tg.id] ?? null;
      const mark = (kind) => (kind === picked ? " ✓" : "");
      return [
        [`Auto${mark(null)}`, "space.kind", { id: tg.id, kind: null }],
        ...Object.keys(TYPE_ICONS).map((kind) => [`${kind[0].toUpperCase()}${kind.slice(1)}${mark(kind)}`, "space.kind", { id: tg.id, kind }]),
        [`None${mark("none")}`, "space.kind", { id: tg.id, kind: "none" }],
      ];
    }
    default:
      return [
        ["New space", "space.new", {}],
        ["Keybinds", "app.help", {}],
        ["Theme: graphite", "app.theme", { name: "graphite" }],
        ["Theme: ink", "app.theme", { name: "ink" }],
        ["Theme: moss", "app.theme", { name: "moss" }],
        ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }],
      ];
  }
}

// The Files panel's items: its my-files.* commands, and its dialogs by their action.
const FILE_ICONS = {
  "my-files.copy": "mods/my-menu/copy.svg",
  "my-files.paste": "mods/my-menu/clipboard-paste.svg",
  "my-files.reveal": "mods/workspace-chrome/folder.svg",
  "my-files.system": "mods/workspace-chrome/monitor.svg",
  "my-files.delete": "mods/my-menu/trash.svg",
  "my-files.refresh": "mods/my-menu/refresh.svg",
  "my-files.collapse": "mods/my-diff/icons/fold.svg",
  "new-file": "mods/workspace-chrome/file-text.svg",
  "new-folder": "mods/workspace-chrome/folder-plus.svg",
};

// Kept in step with TYPE_ICONS in my-spaces (a mod can't import another's code).
const TYPE_ICONS = { devspace: "brain", code: "code", test: "flask", docs: "book" };
// Workspaces: drawn and switched by my-spaces, edited by the workspace dialog.
const workspaces = () => (Array.isArray(shared("workspaces")) ? shared("workspaces") : []);

function menuIcon(command, args) {
  if (command.startsWith("inbox.")) {
    if (command === "inbox.read") return "mods/inbox/check.svg";
    if (command === "inbox.delete") return "mods/my-menu/trash.svg";
    if (command === "inbox.default") return "mods/workspace-chrome/pin.svg";
    if (command === "inbox.edit") return "mods/inbox/sliders.svg";
    if (command === "inbox.up" || command === "inbox.down") return `mods/inbox/arrow-${command.slice(6)}.svg`;
    if (args?.op) return args.op === "only" ? "mods/inbox/eye.svg" : "mods/inbox/eye-off.svg";
  }
  if (FILE_ICONS[command]) return FILE_ICONS[command];
  if (command === "file.dialog") return FILE_ICONS[args.action];
  if (command === "clipboard.text") return "mods/my-menu/link.svg";
  if (command === "file.diff") return "mods/workspace-chrome/git-compare.svg";
  if (command === "tab.new" && args?.props?.folder) return "mods/workspace-chrome/terminal.svg";
  if (command === "pane.split" && args?.direction === "down") return "mods/workspace-chrome/panel-bottom.svg";
  if (command === "workspace.edit") return "mods/workspace-chrome/square-pen.svg";
  if (command === "workspace.delete") return "mods/workspace-chrome/x.svg";
  if (command.startsWith("space.workspace")) return "mods/workspace-chrome/layers.svg";
  if (command === "space.kind") return TYPE_ICONS[args?.kind] ? `mods/my-spaces/icons/${TYPE_ICONS[args.kind]}.svg` : "mods/workspace-chrome/layers.svg";
  if (command === "space.types") return "mods/my-spaces/icons/brain.svg";
  if (command === "space.new.temporary") return "mods/workspace-chrome/clock.svg";
  if (command === "space.new.permanent") return "mods/workspace-chrome/plus.svg";
  const name = command.endsWith(".close") ? "x" : command.endsWith(".rename") ? "square-pen" : command.endsWith(".new") ? "plus" : command === "worktree" ? "git-branch" : command.startsWith("subspace.") ? "layers" : command === "app.help" ? "terminal" : command === "app.theme" ? "settings" : command === "pane.split" ? "panel-right" : command === "pane.zoom" ? "square" : "terminal";
  return `mods/workspace-chrome/${name}.svg`;
}

// The key bound to a command, for the hint on the right. A mod's command `<mod>.x` may be bound in
// that mod's own section.
function shortcut(name, args) {
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  const sections = ["global", `mod:${name.split(".")[0]}`];
  const k = keys().find((b) => sections.includes(b.section) && (b.action === name || b.action === `${name}:${value}`));
  return k ? k.keys : "";
}

export default class Menu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const p = props();
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    const folder = space && place(space);
    if (folder)
      cx.spawn(async (cx) => {
        this.git = await checkout(folder, space.machine).catch(() => null);
        cx.notify();
      });
  }

  // props.closed: a command run when the menu closes with nothing chosen (Esc or a click beside it),
  // so the mod that opened it can take the keyboard back.
  async close() {
    if (props()?.closed && !this.chosen) run(props().closed, {});
  }

  choose(i, cx) {
    const it = items(props(), this.git)[i];
    if (!it) return;
    this.chosen = true;
    if (it[1] === "clipboard.text") cx.write_to_clipboard(it[2].text);
    closeOverlay(props()?.overlay);
    if (it[1] === "clipboard.text") return;
    if (it[1] === "file.dialog") openOverlay({ mod: "my-file-ops", kind: "dialog", width: 440, height: 210, props: it[2] });
    // No size: the diff sets its own. One window: another file replaces it, where it was.
    else if (it[1] === "file.diff") openOverlay({ kind: "window", key: "my-diff", mod: "my-diff", props: it[2] });
    else if (it[1] === "worktree") openOverlay({ mod: "my-worktree", kind: "dialog", ...(it[2].action === "open" ? { width: 560, height: 480 } : it[2].action === "new" ? { width: 560 } : { width: 440, height: 260 }), props: it[2] });
    // The folder dialog picks where the new space opens, then makes it.
    else if (it[1] === "space.new.permanent" || it[1] === "space.new.temporary") openOverlay({ mod: "subspace", kind: "dialog", width: 560, height: 480, props: { space: it[1].split(".").pop() } });
    else if (it[1] === "space.workspaces") openOverlay({ mod: "my-menu", kind: "popup", width: 220, height: 260, props: { tab: "space-workspace", target: { id: it[2].id } } });
    else if (it[1] === "space.workspace") {
      setShared("space.workspace", { ...(shared("space.workspace") ?? {}), [it[2].id]: { ws: it[2].ws, manual: true } });
    } else if (it[1] === "workspace.edit") openOverlay({ mod: "workspace", kind: "dialog", width: 480, height: 680, props: { ws: it[2].ws } });
    else if (it[1] === "workspace.delete") {
      // Its spaces stay open; they join whichever workspace is active next.
      const rest = workspaces().filter((w) => w.id !== it[2].ws);
      setShared("workspaces", rest);
      if (shared("workspace.active") === it[2].ws) setShared("workspace.active", rest[0]?.id ?? null);
    } else if (it[1] === "space.types") openOverlay({ mod: "my-menu", kind: "popup", width: 200, height: 260, props: { tab: "space-type", target: { id: it[2].id } } });
    else if (it[1] === "space.kind") {
      const { [it[2].id]: _old, ...rest } = shared("space.kinds") ?? {};
      setShared("space.kinds", it[2].kind ? { ...rest, [it[2].id]: it[2].kind } : rest);
    } else if (it[1] === "subspace.add") openOverlay({ mod: "subspace", kind: "dialog", width: 560, height: 480, props: it[2] });
    else if (it[1] === "subspace.detach") {
      const { [it[2].id]: _gone, ...rest } = shared("subspaces") ?? {};
      setShared("subspaces", rest);
    } else run(it[1], it[2]);
  }

  render(cx) {
    const t = theme();
    const list = items(props(), this.git);
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(
        list.map((it, i) =>
          v_flex()
            .when(i > 0 && (it[3] === true || it[1].endsWith(".close") || it[1] === "app.help" || (it[1] === "app.theme" && list[i - 1][1] !== "app.theme")), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(h_flex()
            .id(`mi-${i}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .justify_between()
            .text_color(t.foreground)
            .when(i === this.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.choose(i, cx))
            .child(svg(menuIcon(it[1], it[2])).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().child(it[0]))
            .child(div().text_size(11).text_color(t.dim).child(shortcut(it[1], it[2])))),
        ),
      );
  }
}
