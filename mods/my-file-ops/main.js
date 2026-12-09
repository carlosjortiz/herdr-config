// The Files panel's dialogs: new file and new folder, opened by my-menu with
// props { action, folder, on, sep }, and delete, opened by my-files with props { action, files, on, name }.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, props, closeOverlay, theme, window } from "herdr";

const localWindows = (on) => !on && window()?.platform === "windows";

// Each action as a PowerShell script for this Windows computer and a sh script elsewhere. Both get
// the path as $a ($1); delete gets every path ($a an array, sh's arguments).
const TAKEN_PS = "if (Test-Path -LiteralPath $a) { [Console]::Error.Write('That name is taken.'); exit 2 }";
const TAKEN_SH = 'if [ -e "$1" ] || [ -L "$1" ]; then echo "That name is taken." >&2; exit 2; fi';
const SCRIPTS = {
  "new-file": {
    ps: `${TAKEN_PS}; [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($a)); [IO.File]::Create($a).Dispose()`,
    sh: `${TAKEN_SH}; mkdir -p -- "$(dirname -- "$1")" && : > "$1"`,
  },
  "new-folder": {
    ps: `${TAKEN_PS}; [void][IO.Directory]::CreateDirectory($a)`,
    sh: `${TAKEN_SH}; mkdir -p -- "$1"`,
  },
  // On this computer the item goes to the Recycle Bin.
  delete: {
    ps: "Add-Type -AssemblyName Microsoft.VisualBasic; foreach ($f in @($a)) { if (Test-Path -LiteralPath $f -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($f, 'OnlyErrorDialogs', 'SendToRecycleBin') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f, 'OnlyErrorDialogs', 'SendToRecycleBin') } }",
    sh: 'rm -rf -- "$@"',
  },
};

async function act(action, a, on) {
  const script = SCRIPTS[action];
  // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
  const quote = (s) => `'${s.replace(/['‘’‚‛]/g, "$&$&")}'`, paths = [a].flat();
  const r = localWindows(on)
    ? await exec("powershell", ["-NoProfile", "-Command", `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; & { param($a) ${script.ps} } ${paths.map(quote).join(",")}`], { timeout: 600000 })
    : await exec("sh", ["-c", script.sh, action, ...paths], { on, timeout: 600000 });
  if (r.code !== 0) throw new Error(r.stderr.trim().split(/\r?\n/)[0] || "It didn't work.");
}

const TITLES = { "new-file": "New file", "new-folder": "New folder" };
const BUTTONS = { "new-file": "Create", "new-folder": "Create", delete: "Delete" };

export default class FileOps extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.handle = cx.focus_handle();
    if (p.action === "delete") {
      this.handle.focus();
      return;
    }
    this.input = InputState.new({ value: "" });
    this.input.on("change", (_e, cx) => { this.error = null; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.submit(cx));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
  }

  submit(cx) {
    const p = props() ?? {};
    if (this.busy) return;
    let a = p.files;
    if (p.action !== "delete") {
      const name = this.input.value().trim();
      if (!name) return;
      a = p.folder + p.sep + name.replace(/[\\/]/g, p.sep);
    }
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await act(p.action, a, p.on);
        closeOverlay(p.overlay);
      } catch (e) {
        this.busy = false;
        this.error = e?.message ?? String(e);
        cx.notify();
      }
    });
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const del = p.action === "delete";
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover(s => s.opacity(0.88)).on_click(action).child(text);
    return v_flex().id("file-ops").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { closeOverlay(p.overlay); cx.stop_propagation(); }
        else if (del && e.key === "enter") this.submit(cx);
      })
      .w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(del ? (p.files?.length > 1 ? `Delete ${p.files.length} items?` : `Delete ${p.name}?`) : TITLES[p.action] ?? ""))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(del
        ? div().pt(12).text_size(12.5).text_color(t.muted).child(localWindows(p.on) ? "It goes to the Recycle Bin." : "This can't be undone.")
        : v_flex()
          .child(div().pt(16).pb(7).text_size(11.5).text_color(t.dim).truncate().child(`In ${p.folder}`))
          .child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground)))
      .when(Boolean(this.error), el => el.child(div().pt(8).text_size(11.5).text_color(t.blocked).child(this.error)))
      .child(h_flex().pt(20).gap(8).justify_end()
        .child(button("fo-cancel", "Cancel", false, () => closeOverlay(p.overlay)))
        .child(button("fo-ok", this.busy ? "Working…" : BUTTONS[p.action] ?? "OK", true, (_e, cx) => this.submit(cx))));
  }
}
