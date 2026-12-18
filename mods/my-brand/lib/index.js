// The code several mods use. A mod can only import files from its own folder, so my-brand, whose bar
// always shows, imports these files and publishes them on one object that every mod reaches:
//
//   const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};
//   lib.remote.runRemote(action, where);
//
// Whichever mod loads first creates the object, and it stays the same one when my-brand reloads, so the
// others call the code saved last. `rev` says the code is there: a view made before then waits for it
// in a task started from its init.
import * as automations from "./automations.js";
import * as board from "./board-client.js";
import * as folders from "./folders.js";
import * as github from "./github.js";
import * as hunks from "./hunks.js";
import * as improve from "./improve.js";
import * as inbox from "./inbox.js";
import * as launches from "./launches.js";
import * as remote from "./remote.js";
import * as spaces from "./spaces.js";

const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};
Object.assign(lib, { automations, board, folders, github, hunks, improve, inbox, launches, remote, spaces, rev: Date.now() });

export default lib;
