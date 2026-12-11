// Small builders for scenario state: a space with tabs, panes and agents shaped like herdr.d.ts.
import { readFileSync } from "node:fs";

export const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

export const program = (key, { shell = false, agent = false } = {}) =>
  ({ key, name: key, icon: null, tint: false, tile: null, color: null, shell, agent });

export function tab(id, index, { active = false, name = id, status = null } = {}) {
  return { id, index, name, named: false, active, status, panes: 1, zoomed: false, settled: true, settled_at: null, changed_at: null, working_since: null };
}

export function space(id, index, folder, tabs, { active = false, name = id, machine = null } = {}) {
  return { id, index, name, named: true, folder, machine, branch: "main", active, status: null, tabs };
}

export function pane(id, tabId, { terminal = null, mod, cwd = null, status = null, prog = program("pwsh", { shell: true }), focused = false } = {}) {
  return { pane: id, terminal, mod, tab: tabId, title: id, name: null, cwd, branch: "main", status, app: prog.key, program: prog, focused, zoomed: false, movable: true, scroll: null, program_background: null };
}

export function agent(address, paneId, spaceId, tabId, { status = "working", app = "claude", seq = 1, since = null } = {}) {
  return { address, pane: paneId, space: spaceId, space_name: spaceId, tab: tabId, tab_index: 2, tab_name: tabId, status, since, app, program: program(app, { agent: true }), title: app, pane_name: null, seq, pinned: false, focused: false };
}

export const ok = (stdout) => ({ code: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout), stderr: "" });
