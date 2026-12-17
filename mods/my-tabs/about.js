// What the place you look at is about, as chips of the tab bar: the board's task, the issue and the pull
// request of its branch, each only where there is one. The branch comes from the Changes panel's totals
// and its pull request from remote.js, which that panel asks; the tasks are read from the board here.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, home, openOverlay, run } from "herdr";

const lib = globalThis[Symbol.for("herdr.lib.v1")] ??= {};

const OPEN = ["backlog", "todo", "progress", "review"];
// A read that failed is tried again this soon; otherwise the board says when it changed.
const RETRY = 15000;

export class About {
  constructor(cx) {
    this.place = null; // the folder `tasks` is for
    this.tasks = [];
    this.due = 0; // when to read next: 0 now, Infinity once the board changes
    this.reading = false;
    cx.spawn((cx) => lib.board.onBoardChange(home().replace(/[\\/]+$/, "") + "/.agent-board", () => { this.due = 0; cx.notify(); }));
  }

  read(place, cx) {
    if (this.place !== place) Object.assign(this, { place, tasks: [], due: 0 });
    if (this.reading || Date.now() < this.due) return;
    this.reading = true;
    this.due = Infinity;
    cx.spawn(async (cx) => {
      let tasks = null;
      try { tasks = (await lib.board.boardRead("agents", { cwd: place })).tasks; } catch (e) { console.log(`my-tabs: board agents failed: ${e}`); }
      this.reading = false;
      if (this.place === place) {
        if (tasks) this.tasks = tasks;
        else {
          this.due = Date.now() + RETRY;
          cx.timer.after(RETRY, (cx) => cx.notify());
        }
      }
      cx.notify();
    });
  }

  // The tasks of `space` at `branch` (null on the main branch, which is nobody's): those its terminals
  // work on and those of the branch, the one of the terminal in focus alone when it has one. Ended ones
  // count only when the branch has no other.
  tasksOf(space, branch, terminal) {
    const tabs = new Set((space?.tabs ?? []).map((c) => c.id));
    const here = new Set(panes().filter((p) => p.terminal && tabs.has(p.tab)).map((p) => p.terminal));
    const working = (x) => (x.session?.open && x.stage !== "backlog" ? x.session.terminal : null);
    const open = this.tasks.filter((x) => OPEN.includes(x.stage) && (here.has(working(x)) || (branch && x.branch === branch)));
    const focus = terminal ? open.filter((x) => working(x) === terminal) : [];
    if (focus.length) return focus.slice(0, 1);
    return open.length ? open : this.tasks.filter((x) => x.stage === "done" && branch && x.branch === branch).slice(0, 1);
  }

  // { tasks, issue, pr } of where you look: `cwd` in `space`, inside the repository or worktree at `top`
  // when it is in git, with `repo` ({ root, branch, isMain }) once its branch is known.
  of({ space, cwd, on, top, repo, terminal }, cx) {
    const branch = repo && !repo.isMain ? repo.branch : null;
    // The board knows this computer's folders only.
    if (cwd && !on) this.read(top ?? cwd, cx);
    const tasks = cwd && !on ? this.tasksOf(space, branch, terminal) : [];
    const task = tasks.length === 1 ? tasks[0] : null;
    const pr = (branch && lib.remote.prOf(repo.root, branch)) || (task?.pr ? lib.remote.taskPr(task.pr) : null);
    return { tasks, pr, issue: task?.issue ?? pr?.issue ?? null };
  }
}

const openTask = (task) => openOverlay({ mod: "task-detail", kind: "dialog", width: 540, height: 480,
  props: { task, agent: task.session?.open && task.session.terminal ? { name: task.session.name, terminal: task.session.terminal } : null } });

// `anchor`: the id of the space's anchor tab, whose board the task's chip goes to. On that tab already, or
// in a space with none, it opens the task.
export function aboutChips(t, { tasks, issue, pr }, anchor) {
  const chip = (id, marks, label, tip, action) => h_flex().id(id).h(26).px(6).gap(4).flex_none().items_center().rounded(6).cursor_pointer()
    .text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
    .child(marks[0]).child(div().child(label)).when(Boolean(marks[1]), (el) => el.child(marks[1]));
  const [task] = tasks;
  const board = () => run("tab.select", { id: anchor });
  const go = anchor ? " · see it on the board" : " · open it";
  return [
    tasks.length === 1 && chip("about-task", [lib.board.stageIcon(t, task.stage, 13)], `#${task.id}`,
      `Task #${task.id} · ${lib.board.STAGES[task.stage][0]} · ${task.title}${go}`, () => (anchor ? board() : openTask(task))),
    // Several with none in focus: the board tells them apart.
    tasks.length > 1 && chip("about-task", [lib.board.stageIcon(t, "progress", 13)], `${tasks.length} tasks`,
      `${tasks.map((x) => `#${x.id} ${x.title}`).join("\n")}${anchor ? "\nSee them on the board" : ""}`, () => { if (anchor) board(); }),
    issue?.url && chip("about-issue", [lib.github.issueIcon(issue, 13)], `#${issue.number}`, `${lib.github.issueWords(issue)} · open in the browser`, (cx) => cx.open_url(issue.url)),
    pr?.url && chip("about-pr", [lib.github.prIcon(pr, 13), lib.github.checksIcon(pr, 12)], `#${pr.number}`, `${lib.github.prWords(pr)} · open in the browser`, (cx) => cx.open_url(pr.url)),
  ].filter(Boolean);
}
