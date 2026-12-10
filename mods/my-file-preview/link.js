// Ctrl+click on a file path in a terminal: shows it here, in the pane already showing it
// or a new tab in the clicked terminal's space. Folders and remote paths go to the next handler.
import { run, panes, shared, setShared, hc } from "herdr";
import { OPEN, MOVED, previewId, shownIn, openCommand } from "./open-file.js";

export async function handleLink({ link, source }) {
  if (link.kind !== "file" || !link.path) return "pass";
  const file = link.path, on = source.machine ?? null, id = previewId(file, on);
  const before = new Set(panes().map(p => p.pane)), pane = shownIn(shared(OPEN), shared(MOVED), file, on, before);
  if (pane) { run("pane.focus", { pane }); return "handled"; }
  const [name, args] = openCommand({ file, on });
  run(name, { ...args, space: source.space ?? undefined });
  // Remembers the new pane, so the next click on this file goes back to it. A handler has
  // no timer; each hc call is a short wait for the app to add the pane.
  for (let i = 0; i < 20; i++) {
    const made = panes().find(p => p.mod === "my-file-preview" && !before.has(p.pane));
    if (made) {
      const alive = new Set(panes().map(p => p.pane));
      setShared(OPEN, { ...Object.fromEntries(Object.entries(shared(OPEN) ?? {}).filter(([, p]) => alive.has(p))), [id]: made.pane });
      break;
    }
    await hc(["--version"]).catch(() => null);
  }
  return "handled";
}
