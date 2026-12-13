// The todo editor git runs during the graph's rebases (sequence.editor), so no editor window opens.
// Git adds the todo file as the last argument.
//   todo.mjs reword <hash> <message> <todo>        the commit gets the message in the file <message>
//   todo.mjs squash <h1,h2,...> <message> <todo>   the others move right under the oldest as fixups:
//                                                  one commit, with the message in <message>
// The message is set by an exec line that amends the commit, not by git's commit editor, which
// GIT_EDITOR in the environment would override. Exits 1 when a commit is not in the todo: git then
// stops before rewriting anything.
import { readFileSync, writeFileSync } from "node:fs";

const [mode, arg, message, file] = process.argv.slice(2);
const hashes = arg.split(",");
const lines = readFileSync(file, "utf8").split("\n");
// A todo line names its commit by an abbreviated hash: "pick 1a2b3c4 subject".
const at = (hash) => lines.findIndex((l) => {
  const [command, abbrev] = l.trim().split(/\s+/);
  return /^(pick|p)$/.test(command) && abbrev && hash.startsWith(abbrev);
});
const found = hashes.map(at);
if (!["reword", "squash"].includes(mode) || found.some((i) => i < 0)) process.exit(1);

const first = Math.min(...found);
const fixups = found.filter((i) => i !== first).sort((a, b) => a - b).map((i) => lines[i].replace(/^\s*\S+/, "fixup"));
const amend = `exec git commit --amend --only --no-verify --allow-empty -F '${message.replace(/\\/g, "/")}'`;
const kept = lines.filter((_l, i) => !found.includes(i) || i === first);
kept.splice(kept.indexOf(lines[first]) + 1, 0, ...fixups, amend);
writeFileSync(file, kept.join("\n"));
