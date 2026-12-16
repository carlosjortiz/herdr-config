// my-changes: the panel loads a repository with a modified and a new file, then the person discards
// the modified one and asks Claude for the commit message. Metrics: how long until the files show, and until the discarded one leaves.
import { agent, fixture, ok, pane, program, space, tab } from "./lib.mjs";

const ROOT = "D:/repo";
const VIEW = fixture("board-view.json");
const repo = { files: [" M src/a.txt", "?? b.txt"], numstat: "3\t1\tsrc/a.txt\0" };

// Process start under load: node is slow, git less so (measured live: node 0.2-1.7 s, git 0.05-0.3 s).
const latency = (kind, a) => (kind !== "exec" ? 20 : a.command === "node" ? 700 : 120);

function git(args) {
  const a = args.filter((x) => !["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", "diff.autoRefreshIndex=false"].includes(x));
  const has = (...words) => words.every((w) => a.includes(w));
  if (has("symbolic-ref", "refs/remotes/origin/HEAD")) return ok("origin/main\n");
  if (has("symbolic-ref", "HEAD")) return ok("main\n");
  if (has("status")) return ok(repo.files.map((f) => f + "\0").join(""));
  if (has("rev-parse", "--verify")) return ok("abc\n");
  if (has("rev-parse", "--show-toplevel")) return ok(ROOT + "\n");
  if (has("diff", "--numstat")) return ok(repo.numstat);
  if (has("rev-list", "--count")) return ok("1\t0\n");
  if (has("log", "-1")) return ok("last message\n");
  if (has("log")) return ok("abc1234\0Commit subject\0" + Math.floor(1_700_000_000) + "\n");
  if (has("cat-file")) return ok("");
  if (has("restore")) {
    const path = a[a.length - 1];
    repo.files = repo.files.filter((f) => f.slice(3) !== path);
    repo.numstat = "";
    return ok("");
  }
  if (has("fetch")) return ok("");
  return ok("");
}

export default {
  state: {
    spaces: [space("spA", 1, ROOT, [tab("tb1", 1, { active: true })], { active: true })],
    panes: [pane("p1", "tb1", { terminal: "t13f", cwd: ROOT, status: "working", prog: program("claude", { agent: true }), focused: true })],
    agents: [agent("t13f", "p1", "spA", "tb1", { status: "working" })],
    focused: { space: "spA", tab: "tb1", pane: "p1", terminal: "t13f", shown: null, agent: null, cwd: ROOT },
  },
  latency,
  readTextFile: (a) => (a.path.endsWith("b.txt") ? "one\ntwo\n" : null),
  exec(a) {
    if (a.command === "git") return git(a.args);
    if (a.command === "node" && a.args[0].endsWith("message.mjs")) return ok({ message: "feat: generated message" });
    if (a.command === "node" && a.args[0].endsWith("repos.mjs")) return ok({ current: ROOT, repos: [{ path: ROOT, name: "repo" }] });
    if (a.command === "node" && a.args[1] === "view") {
      const sessions = VIEW.sessions.map((x) => ({ ...x }));
      sessions[0].id = "S1";
      sessions[0].startedAt = 1_699_000_000_000;
      return ok({ ...VIEW, current: { sessionId: "S1" }, sessions });
    }
    return ok("");
  },
  async play(sim, View) {
    await sim.mount(View, {});
    sim.metric("ms until the files show", await sim.until((text) => text.includes("a.txt") && text.includes("b.txt")));
    await sim.advance(3000);
    sim.snapshot("loaded");
    sim.state.shared = { ...sim.state.shared };
    await sim.click("change-src/a.txt", "on_hover", true);
    await sim.click("discard-src/a.txt");
    if (sim.text().includes("Committing")) throw new Error("a discard reads as Committing…");
    sim.metric("ms until the discarded file leaves", await sim.until((text) => !text.includes("a.txt")));
    await sim.advance(3000);
    sim.snapshot("after discard");
    await sim.click("generate");
    const twinkles = () => { sim.snapshot("generate"); return JSON.stringify(sim.snapshots.pop().tree).includes("sparkles-star"); };
    if (!twinkles()) throw new Error("the icon doesn't twinkle while Claude writes");
    sim.metric("ms until the generated message shows", await sim.until(() => !twinkles()));
    sim.snapshot("after generate");
  },
};
