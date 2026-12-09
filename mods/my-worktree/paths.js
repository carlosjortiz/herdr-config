// Where a new worktree goes. Pure, so scripts/worktree.mjs imports it too.
//   "repo":   <the repo's checkout>/.worktrees/<branch>
//   "global": <worktrees.directory>/<repo>/<branch> (Herdr's setting, default ~/.herdr/worktrees)
//   "custom": <a folder the person picked>/<branch>

export const GLOBAL_DEFAULT = "~/.herdr/worktrees";

// The branch as one folder name: "feat/x" -> "feat-x".
export function slug(branch) {
  const normalized = branch.normalize("NFC");
  const name = normalized.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "");
  if (name) return name;
  // Hash the original name so symbol-only branches do not share a folder.
  let hash = 2166136261;
  for (const char of normalized) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  return `branch-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

// "~/x" or "D:\x\" -> an absolute path with forward slashes and no trailing one.
export function absolute(path, userHome) {
  let p = String(path ?? "").trim().replace(/\\/g, "/");
  if (!p) throw new Error("The folder is empty.");
  if (p === "~" || p.startsWith("~/")) p = userHome.replace(/\\/g, "/").replace(/\/$/, "") + p.slice(1);
  if (!p.startsWith("/") && !/^[A-Za-z]:\//.test(p)) throw new Error(`${path} must be an absolute path or start with ~/.`);
  return p.replace(/\/+$/, "") || "/";
}

// The folder that gets the branch's folder. `root`: the folder holding the
// repo's checkout (its main checkout, or the project of a hidden .bare repo).
export function folderFor(place, { root, name, global, custom, userHome }) {
  if (place === "repo") return `${root}/.worktrees`;
  if (place === "global") return `${absolute(global || GLOBAL_DEFAULT, userHome)}/${name}`;
  if (place === "custom") {
    if (!custom) throw new Error("Pick a folder for the worktree.");
    return absolute(custom, userHome);
  }
  throw new Error(`Unknown place "${place}": use repo, global or a folder.`);
}
