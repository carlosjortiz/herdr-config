// A fake Herdr host for one mod view: live data from a scenario, a virtual clock for timers,
// recorded exec/hc/run calls, and a recorded element tree for each render.

const clone = (v) => (v === undefined ? undefined : structuredClone(v));

class Sim {
  constructor(scenario) {
    this.scenario = scenario;
    this.state = {
      spaces: [], panes: [], agents: [], terminals: [], focused: null, machines: [{ name: null, layout: "ready" }],
      window: { platform: "windows", titlebar: "none", buttons: true, maximized: true, fullscreen: false, active: true, visible: true },
      settings: { zoom: 1, dark: true }, props: {}, layout: {}, shared: {}, ...clone(scenario.state ?? {}),
    };
    this.now = 1_700_000_000_000;
    this.timers = [];
    this.seq = 0;
    this.trace = [];
    this.watches = [];
    this.storage = new Map();
    this.notifies = 0;
    this.renders = 0;
    this.dirty = true;
    this.shown = true;
    this.tree = null;
    this.snapshots = [];
    this.errors = [];
    this.overlay = 0;
    this.metrics = {};
  }

  metric(name, value) { this.metrics[name] = value; }

  // The rendered text, in order: what a person reads on screen.
  text() {
    this.frame(true);
    const out = [];
    const walk = (v) => {
      if (typeof v === "string" || typeof v === "number") out.push(String(v));
      const n = v?.__node;
      if (n) n.children.forEach(walk);
    };
    walk(this.tree);
    return out.join(" / ");
  }

  // Advances in steps until `test(text)` holds; the time it took, or null within `limit` ms.
  async until(test, limit = 15000, step = 100) {
    const start = this.now;
    while (this.now - start <= limit) {
      if (test(this.text())) return this.now - start;
      await this.advance(step);
    }
    return null;
  }

  record(kind, detail) { this.trace.push({ t: this.now, kind, ...detail }); }

  // ---- clock ----
  addTimer(ms, fn, every, copy = null) {
    const timer = { id: ++this.seq, at: this.now + ms, ms, fn, every, alive: true, copy };
    this.timers.push(timer);
    const stop = () => { timer.alive = false; };
    return { cancel: stop, stop, clear: stop, drop: stop };
  }

  later(ms) { return new Promise((resolve) => this.addTimer(ms, () => resolve(), false)); }

  async flush() { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); }

  async advance(ms) {
    // Work already queued (a spawn from the last render) starts now, before the clock moves.
    await this.flush();
    this.frame();
    const end = this.now + ms;
    for (;;) {
      const due = this.timers.filter((t) => t.alive && t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.now = due.at;
      if (due.every) due.at += due.ms; else due.alive = false;
      this.current = due.copy;
      try { await due.fn(this.cx(due.copy)); } catch (e) { this.errors.push(String(e?.stack ?? e)); }
      await this.flush();
      this.frame();
    }
    this.now = end;
    await this.flush();
    this.frame();
  }

  // ---- the view ----
  // `copy`: another copy of the mod (mountHidden), whose callbacks see its own props().
  cx(copy = null) {
    const sim = this;
    const base = {
      notify() { sim.notifies++; sim.dirty = true; },
      spawn(fn) {
        const cx = sim.cx(copy);
        let done = false;
        const task = Promise.resolve().then(() => { sim.current = copy; return fn(cx); }).catch((e) => sim.errors.push(String(e?.stack ?? e))).finally(() => { done = true; });
        task.is_done = () => done;
        task.cancel = () => {};
        return task;
      },
      timer: {
        every: (ms, fn) => sim.addTimer(ms, fn, true, copy),
        after: (ms, fn) => sim.addTimer(ms, fn, false, copy),
      },
      sleep: (ms) => sim.later(ms),
      focus_handle: () => ({ focus() {}, blur() {}, is_focused: () => false }),
      stop_propagation() {}, prevent_default() {},
      open_url(url) { sim.record("open-url", { url }); },
    };
    return new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => null) });
  }

  // More copies of the mod, never shown (anchors of other spaces): only their init and timers run.
  async mountHidden(ViewClass, props) {
    const copy = { props: clone(props) };
    copy.view = new ViewClass();
    this.current = copy;
    try { await copy.view.init(clone(props), this.cx(copy)); } catch (e) { this.errors.push(String(e?.stack ?? e)); }
    this.current = null;
    await this.flush();
    return copy;
  }

  async mount(ViewClass, props) {
    this.state.props = clone(props ?? this.state.props);
    this.view = new ViewClass();
    try { await this.view.init(clone(this.state.props), this.cx()); } catch (e) { this.errors.push(String(e?.stack ?? e)); }
    await this.flush();
    this.frame();
  }

  // Herdr renders a shown copy after notify() or a live-data change; a hidden one not at all.
  frame(force = false) {
    if (!this.shown || (!this.dirty && !force)) return;
    this.dirty = false;
    this.renders++;
    this.current = null;
    try { this.tree = this.view.render(this.cx()); } catch (e) { this.errors.push(String(e?.stack ?? e)); }
  }

  set(changes) { Object.assign(this.state, clone(changes)); this.dirty = true; }
  show(shown) { this.shown = shown; this.dirty = true; this.frame(); }

  snapshot(label) {
    this.frame(true);
    this.snapshots.push({ label, t: this.now, tree: serialize(this.tree) });
  }

  findById(id, node = this.tree) {
    const n = node?.__node;
    if (!n) return null;
    if (n.id === id) return n;
    for (const c of n.children) { const hit = this.findById(id, c); if (hit) return hit; }
    // Elements passed as props, such as a Popover's trigger and content.
    for (const [, args] of n.props) for (const a of args) if (a?.__node) { const hit = this.findById(id, a); if (hit) return hit; }
    return null;
  }

  async click(id, handler = "on_click", event = {}) {
    this.frame(true);
    const node = this.findById(id);
    if (!node?.handlers[handler]) { this.errors.push(`no ${handler} on #${id}`); return; }
    this.current = null;
    try { await node.handlers[handler]({ modifiers: {}, ...event }, this.cx()); } catch (e) { this.errors.push(String(e?.stack ?? e)); }
    await this.flush();
    this.frame();
  }

  // Resolves every pending watchFolder(dir) with these paths.
  fire(dir, paths) {
    const hits = this.watches.filter((w) => w.dir === dir && !w.done);
    for (const w of hits) { w.done = true; w.resolve(paths); }
    this.record("watch-fired", { dir, waiters: hits.length });
  }

  result() {
    return {
      trace: this.trace, snapshots: this.snapshots, metrics: this.metrics, notifies: this.notifies, renders: this.renders,
      errors: this.errors, storage: Object.fromEntries(this.storage), shared: this.state.shared,
    };
  }

  // ---- host modules ----
  bind(spec, name) {
    if (spec === "herdr") return this.herdr(name);
    if (name === "View") return class View {};
    return element(name);
  }

  herdr(name) {
    const sim = this, s = () => sim.state, scn = sim.scenario;
    const answer = (kind, args, fn, fallback) => {
      sim.record(kind, args);
      const latency = scn.latency?.(kind, args) ?? 50;
      const value = fn ? fn(args, sim) : fallback;
      return new Promise((resolve, reject) => sim.addTimer(latency, () => (value instanceof Error ? reject(value) : resolve(value)), false));
    };
    const table = {
      spaces: () => clone(s().spaces), panes: () => clone(s().panes), agents: () => clone(s().agents),
      terminals: () => clone(s().terminals), focused: () => clone(s().focused), machines: () => clone(s().machines),
      window: () => clone(s().window), settings: () => clone(s().settings), props: () => clone(sim.current ? sim.current.props : s().props),
      layout: () => clone(s().layout), layoutOptions: () => ({}), keys: () => [], commands: () => [], layouts: () => ["my-main"],
      theme: () => new Proxy({}, { get: (_t, k) => `#${String(k)}` }),
      shared: (k) => clone(s().shared[k]),
      setShared: (k, v) => { sim.record("setShared", { key: k, value: clone(v) }); s().shared[k] = clone(v); sim.dirty = true; return null; },
      exec: (command, args = [], options = {}) => answer("exec", { command, args, cwd: options.cwd ?? null, on: options.on ?? null }, scn.exec, { code: 0, stdout: "", stderr: "" }),
      hc: (args) => answer("hc", { args }, scn.hc, { code: 0, stdout: "", stderr: "" }),
      readTextFile: (path, options = {}) => answer("readTextFile", { path, on: options.on ?? null }, scn.readTextFile, null),
      writeTextFile: (path, text) => answer("writeTextFile", { path, text }, null, null),
      knownAgents: () => answer("knownAgents", {}, scn.knownAgents, []),
      watchFolder: (dir) => {
        let resolve;
        const p = new Promise((r) => { resolve = r; });
        const w = { dir, resolve, done: false };
        sim.watches.push(w);
        sim.record("watchFolder", { dir });
        p.cancel = () => { if (!w.done) { w.done = true; resolve([]); } };
        return p;
      },
      run: (command, args) => { sim.record("run", { command, args: clone(args) }); scn.onRun?.(command, args, sim); sim.dirty = true; return null; },
      openOverlay: (spec) => { sim.record("openOverlay", { spec: clone(spec) }); return `ov${++sim.overlay}`; },
      closeOverlay: (id) => { sim.record("closeOverlay", { id }); return null; },
      notify: (n) => { sim.record("notify", { n: clone(n) }); return null; },
      setAgentOrder: (list) => { sim.record("setAgentOrder", { list: clone(list) }); return null; },
      checking: () => false, home: () => "C:/Users/sim", appHome: () => "C:/Users/sim/.config/herdr-app",
      nextCommand: () => new Promise(() => {}),
      terminalRows: () => null, placement: () => null,
    };
    return table[name] ?? ((...args) => { sim.record("host", { name, args: clone(args) }); return null; });
  }
}

// ---- elements ----
function element(kind) {
  const make = function (...args) { return node(kind, args); };
  // InputState.new(...), ScrollHandle.new(), TextView.markdown(...): statics give a state or an element.
  return new Proxy(make, {
    get(_t, key) {
      if (typeof key === "symbol") return undefined;
      if (key === "prototype") return function View() {}.prototype;
      return (...args) => (/State$|Handle$/.test(kind) ? state(kind, args) : node(`${kind}.${key}`, args));
    },
    construct() { return {}; },
  });
}

function state(kind, args) {
  const listeners = {};
  let value = args[0]?.value ?? "";
  const st = {
    __state: kind,
    value: () => value,
    set_value: (v) => { value = String(v); },
    on: (event, fn) => { (listeners[event] ??= []).push(fn); },
    emit: (event, payload, cx) => (listeners[event] ?? []).forEach((fn) => fn(payload, cx)),
    focus() {}, blur() {}, release() {}, is_focused: () => false,
    // A scroll handle before the first layout: everything reads zero.
    offset: () => ({ x: 0, y: 0 }), viewport_size: () => ({ width: 0, height: 0 }), content_size: () => ({ width: 0, height: 0 }),
  };
  return new Proxy(st, { get: (t, k) => (k in t ? t[k] : typeof k === "symbol" || k === "__node" || k === "then" ? undefined : () => null) });
}

function node(kind, args) {
  const n = { kind, args, id: null, children: [], handlers: {}, props: [] };
  const proxy = new Proxy(n, {
    get(_t, key) {
      if (key === "__node") return n;
      if (key === "__state") return undefined;
      if (typeof key === "symbol" || key === "then") return undefined;
      return (...a) => {
        if (key === "child") { n.children.push(a[0]); return proxy; }
        if (key === "children") { n.children.push(...(a[0] ?? [])); return proxy; }
        if (key === "id") { n.id = a[0]; return proxy; }
        if (key === "when") return a[0] ? (a[1](proxy) ?? proxy) : proxy;
        if (key === "when_some") return a[0] != null ? (a[1](proxy, a[0]) ?? proxy) : proxy;
        if (key.startsWith("on_")) { n.handlers[key] = a.find((x) => typeof x === "function"); return proxy; }
        n.props.push([key, a]);
        return proxy;
      };
    },
  });
  return proxy;
}

// A plain description of a rendered tree: kinds, ids, props, text, which handlers exist.
export function serialize(value) {
  if (value == null || typeof value !== "object" && typeof value !== "function") return value ?? null;
  const n = value.__node;
  if (!n) return value.__state ? `<${value.__state}>` : typeof value === "function" ? "fn" : safe(value);
  return {
    kind: n.kind, args: n.args.map(safe), id: n.id,
    props: n.props.map(([k, a]) => [k, a.map(safe)]),
    on: Object.keys(n.handlers).sort(),
    children: n.children.filter((c) => c !== null && c !== undefined && c !== false).map(serialize),
  };
}

function safe(v) {
  if (typeof v === "function") return "fn";
  if (v?.__node) return serialize(v);
  if (v?.__state) return `<${v.__state}>`;
  if (Array.isArray(v)) return v.map(safe);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, safe(x)]));
  return v;
}

export function install(scenario) {
  const sim = new Sim(scenario);
  globalThis.__modsim = sim;
  const realNow = Date.now, realRandom = Math.random;
  Date.now = () => sim.now;
  // Ids a mod makes up (Math.random) come out the same in both runs.
  let seed = 42;
  Math.random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  globalThis.localStorage = {
    getItem: (k) => (sim.storage.has(k) ? sim.storage.get(k) : null),
    setItem: (k, v) => { sim.storage.set(k, String(v)); },
    removeItem: (k) => { sim.storage.delete(k); },
  };
  // The window's own element (a path a mod draws); a scenario adds what else it needs, such as viewport_size.
  globalThis.window = { ...globalThis.window, paint_path: (...args) => node("paint_path", args) };
  // fetch reaches no network: the scenario's fetch(args, sim) gives the JSON body, or nothing (refused),
  // or a promise of the body: a long poll that answers when the scenario resolves it.
  const realFetch = globalThis.fetch;
  const response = (url, body) => ({ ok: true, status: 200, url, json: async () => JSON.parse(JSON.stringify(body)), text: async () => JSON.stringify(body) });
  globalThis.fetch = (url) => {
    sim.record("fetch", { url });
    const body = scenario.fetch?.({ url }, sim);
    if (typeof body?.then === "function") return body.then((b) => response(url, b));
    return new Promise((resolve, reject) => sim.addTimer(scenario.latency?.("fetch", { url }) ?? 5, () => body === undefined
      ? reject(new Error("connection refused"))
      : resolve(response(url, body)), false));
  };
  sim.restore = () => { Date.now = realNow; Math.random = realRandom; globalThis.fetch = realFetch; };
  return sim;
}
