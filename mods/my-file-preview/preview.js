// The preview part: one file, shown by the viewer for its kind (viewers/), opened
// by my-files in a tab. props: { file: absolute path, on: machine or null, line?: 1-based line to show }.
// A local file reloads when it changes on disk, keeping the viewer's Code view or zoom.
// The file's name, folder and size show in the pane header (my-pane, from INFO). The row
// here: Back (after following a link), Save, the viewer's own controls, and the ⋯ menu.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, theme, notify, watchFolder, shared, setShared, exec, window, settings, appHome, readTextFile } from "herdr";
import { viewerFor, basename } from "./kinds.js";
import { dirname, localPath, samePath, changedFile } from "./paths.js";
import { VIEWERS } from "./viewers/index.js";
import { openMenu } from "./menu.js";
import { iconButton } from "./viewers/controls.js";
import { previewId, MOVED, INFO } from "./open-file.js";

const GOTO = `${appHome()}/data/my-file-preview/goto.json`;
import { programs } from "./programs.js";
import { systemOf } from "./system.js";
import { docOf, save, revert } from "./viewers/text.js";

export class Preview {
  init(_props, cx) {
    const { file, on = null } = props() ?? {};
    this.on = on;
    this.system = systemOf(window()?.platform, on, settings()?.wsl);
    this.history = [];
    this.size = { width: 900, height: 700 };
    this.line = props()?.line ?? null;
    this.show(file && localPath(file, this.system), cx);
    this.followGoto(cx);
  }

  // A click on `file:line` outside Herdr (the quick-peek-herdr Claude Code mod) that finds this
  // preview already open writes GOTO, { file, line, at }, and every preview of that file shows the line.
  followGoto(cx) {
    if (this.on) return;
    const token = this.gotoWatch = {}, since = Date.now();
    cx.spawn(async (cx) => {
      while (this.gotoWatch === token) {
        try {
          token.pending = watchFolder(dirname(GOTO));
          // Any change there: the watcher may name the folder by its real path, not appHome's link.
          await token.pending;
          if (this.gotoWatch !== token) continue;
          const ask = JSON.parse(await readTextFile(GOTO) ?? "null");
          if (!ask || ask.at <= (this.gotoAt ?? since) || !samePath(ask.file, this.file)) continue;
          this.gotoAt = ask.at;
          if (this.state) this.viewer?.goTo?.(this.state, ask.line, this.env(), cx);
          cx.notify();
        } catch {}
      }
    });
  }

  env() {
    return { file: this.file, on: this.on, anchor: this.anchor, size: this.size, navigate: (file, cx, anchor) => this.navigate(file, cx, anchor) };
  }

  // reload: the same file changed on disk; the old view stays until the new one is ready.
  // A reload can carry the shown editor into its new state (carryEditor), so reloads run one
  // at a time: one asked for while another loads runs after it, from the state it made.
  show(file, cx, reload = false) {
    if (reload && this.busy) { this.again = true; return; }
    const previous = reload ? this.state : null;
    if (!reload) this.release();
    this.file = file; this.error = null; this.again = false;
    if (!file) { this.error = "No file to show"; return; }
    if (!reload) this.watch(cx);
    const viewer = this.viewer = VIEWERS[viewerFor(file)];
    const env = this.env(), loading = this.loading = {};
    this.busy = true;
    cx.spawn(async (cx) => {
      const r = await exec(...programs(this.system).bytes(file), { on: this.on }).catch(() => null);
      if (this.loading === loading) { this.bytes = r?.code === 0 ? Number(r.stdout.trim()) : null; cx.notify(); }
    });
    cx.spawn(async (cx) => {
      try {
        const state = await viewer.load(file, env, previous);
        const shared = state.editor && state.editor === previous?.editor;
        if (this.loading !== loading) { if (shared) state.editor = null; viewer.release?.(state); return; }
        if (shared) previous.editor = null;
        this.release();
        this.state = state;
        viewer.start?.(state, env, cx);
        if (this.line && !reload) { viewer.goTo?.(state, this.line, env, cx); this.line = null; }
      } catch (e) {
        // A failed reload (the file mid-write, say) keeps what is shown, unsaved edits included.
        if (this.loading === loading && !(reload && this.state)) { this.release(); this.error = String(e?.message ?? e); }
      } finally {
        if (this.loading === loading) {
          this.busy = false;
          if (this.again) this.show(this.file, cx, true);
        }
        cx.notify();
      }
    });
  }

  watch(cx) {
    if (this.on) return;
    this.watching?.pending?.cancel();
    const file = this.file, token = this.watching = {};
    cx.spawn(async (cx) => {
      try {
        while (this.watching === token) {
          token.pending = watchFolder(dirname(file));
          const changed = await token.pending;
          if (this.watching === token && changedFile(changed, file)) this.show(file, cx, true);
        }
      } catch {}
    });
  }

  navigate(file, cx, anchor) {
    this.history.push(this.file);
    this.anchor = anchor;
    this.show(file, cx);
    this.moved();
    cx.notify();
  }

  back(cx) {
    const file = this.history.pop();
    if (file) { this.anchor = null; this.show(file, cx); this.moved(); cx.notify(); }
  }

  // Tells files-extended what this preview shows now, so it isn't reused for the file it opened with.
  moved() {
    const opened = props()?.file, id = previewId(opened, this.on);
    setShared(MOVED, { ...(shared(MOVED) ?? {}), [id]: samePath(this.file, opened) ? opened : this.file });
  }

  release() {
    if (this.state) this.viewer?.release?.(this.state);
    this.state = null;
  }

  // What the pane header shows besides the file: its size, and whether edits are unsaved.
  publish(doc) {
    const id = previewId(props()?.file, this.on), info = { bytes: this.bytes ?? null, dirty: Boolean(doc?.dirty) };
    const all = shared(INFO) ?? {};
    if (all[id]?.bytes !== info.bytes || all[id]?.dirty !== info.dirty) setShared(INFO, { ...all, [id]: info });
  }

  // Ctrl+S, or the Save button. `over`: replace a version that changed on disk.
  save(cx, over = false) {
    const editor = this.state?.editor, doc = docOf(editor);
    if (!doc || (!doc.dirty && !over)) return;
    cx.spawn(async (cx) => {
      try { await save(editor, over); }
      catch (e) { notify({ title: "Couldn't save", body: String(e?.message ?? e), level: "error" }); }
      cx.notify();
    });
  }

  // Closing the tab keeps unsaved edits: they are written unless the file changed on disk.
  close() {
    this.watching?.pending?.cancel(); this.watching = null;
    this.gotoWatch?.pending?.cancel(); this.gotoWatch = null;
    const editor = this.state?.editor, doc = docOf(editor);
    const saving = doc?.dirty && doc.external == null ? save(editor).catch(() => null) : null;
    return saving ? saving.finally(() => this.release()) : this.release();
  }

  render() {
    const t = theme(), env = this.env(), viewer = this.viewer, state = this.state, doc = docOf(state?.editor);
    this.publish(doc);
    const control = (id, label, tip, action) => div().id(id).h(24).px(8).flex().items_center().rounded(5).cursor_pointer().text_size(11.5)
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(action).child(label);
    return v_flex().id("my-file-preview").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .child(h_flex().h(36).flex_none().px(8).gap(6).items_center().border_b(1).border_color(t.border)
        .when(this.history.length > 0, (el) => el.child(control("my-file-preview-back", "←", `Back to ${basename(this.history.at(-1))}`, (_e, cx) => this.back(cx))))
        .when(Boolean(doc?.dirty), (el) => el.child(control("my-file-preview-save", "● Save", "Save the changes (Ctrl+S)", (_e, cx) => this.save(cx)).text_color(t.accent)))
        .child(div().flex_1())
        .when(Boolean(state && viewer?.toolbar), (el) => el.child(viewer.toolbar(state, env)))
        .when(Boolean(this.file), (el) => el.child(iconButton("more", "more", "Open in editor, reveal, copy the path…", false, () => openMenu(this.file, this.on)))))
      .when(doc?.external != null, (el) => el.child(h_flex().h(30).flex_none().px(12).gap(10).items_center().border_b(1).border_color(t.border)
        .bg(t.surface).text_size(12).text_color(t.ansi3)
        .child("The file changed on disk, and your edits are not saved.")
        .child(control("my-file-preview-revert", "Load the disk version", "Drop your edits", (_e, cx) => { revert(state.editor); cx.notify(); }))
        .child(control("my-file-preview-over", "Keep mine", "Save your version over the one on disk", (_e, cx) => this.save(cx, true)))))
      .child(v_flex().id("my-file-preview-body").flex_1().min_h(0).on_size_change((size, cx) => { this.size = size; cx.notify(); })
        .on_key_down((e, cx) => { if (e.keystroke === "ctrl-s" || e.keystroke === "cmd-s") { this.save(cx); cx.stop_propagation?.(); } })
        .child(state ? viewer.render(state, env) : div().p(14).text_color(this.error ? t.ansi1 : t.dim).child(this.error ?? "Loading…")));
  }
}
