// The graph's layout: which column each commit sits in and the lines each row draws.
// Commits come newest first (git log --date-order). A lane is a column waiting for one commit, the
// parent of a commit above; it keeps its column (and its color) until that commit arrives, so a line
// never moves sideways between rows. Only merges and forks bend, inside the row of their node.

// A row's lines, by the column where they run (x is a column index, not pixels):
//   { kind: "pass", col, color }          straight through the row
//   { kind: "in", from, to, color }       down from the top in `from`, then across into the node at `to`
//   { kind: "out", from, to, color }      out of the node at `from`, across to `to`, then down
// Colors are ids: 0 is HEAD's line (HEAD and its first parents, down to the root); the other lanes
// count up from 1 as they open.
// Returns { rows: [{ col, color, lines }], width }, width the most columns any row uses.
export function layout(commits, head) {
  const lanes = []; // { hash, color } | null
  let nextColor = 1;
  const byHash = new Map(commits.map((c) => [c.hash, c]));
  const headLine = new Set();
  for (let h = head; h && byHash.has(h) && !headLine.has(h); h = byHash.get(h).parents[0]) headLine.add(h);
  const free = (taken) => {
    for (let i = 0; ; i++) if (!lanes[i] && !taken.has(i)) return i;
  };
  let width = 0;
  const rows = commits.map((c) => {
    const ins = [];
    lanes.forEach((l, i) => { if (l?.hash === c.hash) ins.push(i); });
    // A tip: nothing below waits for it, so it opens a lane of its own.
    const col = ins.length ? ins[0] : free(new Set());
    const color = headLine.has(c.hash) ? 0 : ins.length ? lanes[col].color : nextColor++;
    const lines = [];
    lanes.forEach((l, i) => {
      if (!l) return;
      if (l.hash === c.hash) lines.push({ kind: "in", from: i, to: col, color: l.color });
      else lines.push({ kind: "pass", col: i, color: l.color });
    });
    // The columns that came into this node stay off limits for the row's new lanes, so a line
    // leaving the node never shares its corner with one arriving.
    const taken = new Set(ins);
    for (const i of ins) lanes[i] = null;
    c.parents.forEach((p, k) => {
      if (k === 0) {
        lanes[col] = { hash: p, color };
        lines.push({ kind: "out", from: col, to: col, color });
        return;
      }
      const waiting = lanes.findIndex((l) => l?.hash === p);
      if (waiting >= 0) { lines.push({ kind: "out", from: col, to: waiting, color: lanes[waiting].color }); return; }
      const lane = free(taken);
      taken.add(lane);
      lanes[lane] = { hash: p, color: nextColor++ };
      lines.push({ kind: "out", from: col, to: lane, color: lanes[lane].color });
    });
    while (lanes.length && !lanes[lanes.length - 1]) lanes.pop();
    width = Math.max(width, col + 1, lanes.length, ...lines.map((l) => (l.kind === "pass" ? l.col : Math.max(l.from, l.to)) + 1));
    return { col, color, lines };
  });
  return { rows, width };
}

// A commit's refs from git's %D: "HEAD -> sandbox, origin/sandbox, tag: v1".
// Each is { name, kind: "head" | "local" | "remote" | "tag", head } (head: HEAD points at it).
export function parseRefs(decoration, remotes) {
  const refs = [];
  for (const part of decoration.split(", ").filter(Boolean)) {
    if (part === "HEAD") { refs.push({ name: "HEAD", kind: "head", head: true }); continue; }
    if (part.startsWith("HEAD -> ")) { refs.push({ name: part.slice(8), kind: "local", head: true }); continue; }
    if (part.startsWith("tag: ")) { refs.push({ name: part.slice(5), kind: "tag", head: false }); continue; }
    const remote = remotes.find((r) => part.startsWith(r + "/"));
    if (remote && part === remote + "/HEAD") continue;
    refs.push({ name: part, kind: remote ? "remote" : "local", head: false, remote: remote ?? null });
  }
  return refs;
}

// The chips of a row: a local branch and the same branch on a remote make one chip, marked as being
// on the remote too. HEAD's branch comes first, then local branches, remote ones, tags.
// Each chip is { label, kind, head, synced, names } (names: every ref it stands for).
export function chips(refs) {
  const out = [], byName = new Map();
  for (const r of refs) {
    if (r.kind === "local" || r.kind === "head") {
      const chip = { label: r.name, kind: r.kind, head: r.head, synced: false, names: [r.name] };
      byName.set(r.name, chip);
      out.push(chip);
    }
  }
  for (const r of refs) {
    if (r.kind !== "remote") continue;
    const short = r.name.slice(r.remote.length + 1), local = byName.get(short);
    if (local) { local.synced = true; local.names.push(r.name); continue; }
    out.push({ label: r.name, kind: "remote", head: false, synced: false, names: [r.name] });
  }
  for (const r of refs) if (r.kind === "tag") out.push({ label: r.name, kind: "tag", head: false, synced: false, names: [r.name] });
  const rank = (c) => (c.head ? 0 : c.kind === "local" ? 1 : c.kind === "remote" ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b));
}
