"use strict";
// Mocked-DOM/fetch test: no network or speaker traffic. Run: node --test "hub/tests/web/*.test.js"
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");

const {runScripts} = require("./load_frontend.js");

const RECTS = {
  "far-previous": {left: -320, width: 280},
  previous: {left: 0, width: 280},
  current: {left: 320, width: 360},
  next: {left: 720, width: 280},
  "far-next": {left: 1040, width: 280},
};

function createHarness({initialView = "listen", speaker = "spk"} = {}) {
  const elements = new Map();
  const makeElement = (id, rect) => {
    const listeners = {};
    const style = {};
    const classes = new Set();
    return {
      id, listeners, dataset: {}, style: {
        props: style,
        setProperty(name, value) { style[name] = value; },
        removeProperty(name) { delete style[name]; },
      },
      classes,
      classList: {
        add: name => classes.add(name), remove: name => classes.delete(name),
        toggle() {}, contains: name => classes.has(name),
      },
      textContent: "", value: "", hidden: false, disabled: false,
      selectedOptions: [{dataset: {name: "Kitchen"}}],
      addEventListener(name, fn) { (listeners[name] ||= []).push(fn); },
      setPointerCapture() {}, setAttribute() {}, removeAttribute() {},
      getAttribute: () => null, focus() {}, closest: () => null,
      showModal() { this.open = true; },
      close() { this.open = false; (listeners.close || []).forEach(fn => fn()); },
      getBoundingClientRect: () => ({top: 0, height: 360, ...(rect || {left: 0, width: 0})}),
      querySelector(selector) { return query(this.id, selector); },
      querySelectorAll: () => [],
    };
  };
  const slots = [];
  const query = (scope, selector) => {
    const slot = /data-album-slot="([\w-]+)"/.exec(selector)?.[1];
    if (slot && scope === "page") {
      // Slots keep their identity when the carousel rotates them between roles.
      if (!slots.length) {
        for (const role of Object.keys(RECTS)) {
          const el = makeElement(`slot-${role}`);
          el.dataset.albumSlot = role;
          el.getBoundingClientRect = () => ({top: 0, height: 360, ...RECTS[el.dataset.albumSlot]});
          slots.push(el);
        }
      }
      return slots.find(el => el.dataset.albumSlot === slot);
    }
    const key = `${scope}|${selector}`;
    if (!elements.has(key)) elements.set(key, makeElement(key));
    return elements.get(key);
  };
  const body = makeElement("body");
  body.dataset.view = initialView;
  const page = makeElement("page");
  const document = {
    body, addEventListener() {}, querySelectorAll: () => [],
    querySelector: selector => selector === "#swipe-mode-page" ? page : query("doc", selector),
  };
  const grid = query("page", ".album-view-grid");
  grid.append = () => {};
  const title = slot => query("page", `[data-album-slot="${slot}"]`).querySelector("h2");
  document.querySelector("#tidal-speaker").value = speaker;

  const timers = [];
  const windowListeners = {};
  const calls = [];
  const pending = [];
  const harness = {
    calls, pending, timers, grid, title, failCommand: false, commandDone: false, staleReads: 0,
    queueState: null, failQueue: false, token: "token",
    playbackState: null, requestOptions: [],
    element: selector => document.querySelector(selector),
  };
  const track = name => ({title: name});
  const fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    calls.push(`${method} ${url}`);
    harness.requestOptions.push({url, options});
    if (url === "/tidal/status") return {ok: true, json: async () => ({configured: false})};
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    pending.push({url, release});
    await gate;
    const failing = (harness.failCommand && method === "POST") ||
      (harness.failQueue && url.endsWith("/queue/context"));
    if (method === "POST" && !failing && !url.endsWith("/seek")) harness.commandDone = true;
    const stale = harness.commandDone && harness.staleReads > 0 && url.endsWith("/queue/context");
    if (stale) harness.staleReads -= 1;
    const [prev, cur, next] = harness.commandDone && !stale ? ["B", "C", "D"] : ["A", "B", "C"];
    return {
      ok: !failing, status: failing ? 500 : 200, text: async () => "boom",
      json: async () => url.endsWith("/queue/context")
        ? harness.queueState || {queue_id: "q", previous: track(prev), current: track(cur), next: track(next),
           position_known: true}
        : harness.playbackState || {title: cur},
    };
  };
  const window = {
    addEventListener(name, fn) { (windowListeners[name] ||= []).push(fn); },
    location: {hash: ""}, clearTimeout() {},
    setInterval: () => 0, setTimeout: fn => timers.push(fn),
  };
  const context = vm.createContext({
    document, window, fetch, console,
    localStorage: {getItem: () => harness.token, removeItem() { harness.token = null; }},
  });
  runScripts(vm, context);
  harness.loadNowPlaying = () => vm.runInContext("loadNowPlaying()", context);
  harness.viewChanged = () => {
    body.dataset.view = "swipe-mode";
    windowListeners["view-changed"].forEach(fn => fn());
  };
  harness.resize = () => windowListeners.resize.forEach(fn => fn());
  harness.settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
  };
  harness.release = async suffix => {
    for (const item of pending.filter(entry => entry.url.endsWith(suffix))) {
      pending.splice(pending.indexOf(item), 1);
      item.release();
    }
    await harness.settle();
  };
  harness.slots = slots;
  harness.swipe = async (dx, {dragTo = dx} = {}) => {
    grid.listeners.pointerdown[0](
      {isPrimary: true, pointerId: 1, clientX: 200, clientY: 0, pointerType: "touch"});
    grid.listeners.pointermove[0]({pointerId: 1, clientX: 200 + dragTo, clientY: 0});
    const done = grid.listeners.pointerup[0]({pointerId: 1, clientX: 200 + dx, clientY: 0});
    await harness.settle();
    return done;
  };
  return harness;
}

// Horizontal offset of the card currently in the center role.
function shift(h) {
  const transform = h.slots.find(el => el.dataset.albumSlot === "current").style.props.transform;
  return Number(/translateX\((-?[\d.]+)px\)/.exec(transform)[1]);
}

async function loaded(h) {
  h.viewChanged();
  await h.settle();
  await h.release("/queue/context");
  await h.release("/tidal");
  assert.equal(h.title("current").textContent, "B");
}

test("directly opening swipe mode positions cards before a speaker is selected", () => {
  const h = createHarness({initialView: "swipe-mode", speaker: ""});
  const previous = h.slots.find(el => el.dataset.albumSlot === "previous");
  const next = h.slots.find(el => el.dataset.albumSlot === "next");
  assert.match(previous.style.props.transform, /translateX\(-342px\)/);
  assert.match(next.style.props.transform, /translateX\(342px\)/);
  assert.match(h.element("#album-view-status").textContent, /Choose an online speaker/);
});

test("resizing swipe mode repositions the cards", async () => {
  const h = createHarness();
  await loaded(h);
  const current = h.slots.find(el => el.dataset.albumSlot === "current");
  current.getBoundingClientRect = () => ({width: 200});
  h.resize();
  const previous = h.slots.find(el => el.dataset.albumSlot === "previous");
  assert.match(previous.style.props.transform, /translateX\(-190px\)/);
});

test("next swipe tracks the pointer, slides one slot, shifts optimistically, then renders real data", async () => {
  const h = createHarness();
  await loaded(h);
  const style = h.grid.style.props;
  h.grid.listeners.pointerdown[0](
    {isPrimary: true, pointerId: 1, clientX: 200, clientY: 0, pointerType: "touch"});
  h.grid.listeners.pointermove[0]({pointerId: 1, clientX: 100, clientY: 0});
  assert.ok(Math.abs(shift(h) + 100) < 0.01);
  assert.ok(h.grid.classes.has("is-dragging"));
  h.grid.listeners.pointerup[0]({pointerId: 1, clientX: 100, clientY: 0});
  await h.settle();

  // Slide of exactly one card slot (center to center) runs while the command is in flight.
  assert.equal(shift(h), -342);
  assert.ok(h.grid.classes.has("is-sliding"));
  assert.deepEqual(h.calls.filter(call => call.startsWith("POST")),
    ["POST /speakers/spk/playback/next"]);
  await h.swipe(-100); // ignored while a command is in flight
  assert.equal(h.calls.filter(call => call.includes("/playback/next")).length, 1);

  await h.release("/playback/next");
  await h.release("/queue/context");
  await h.release("/tidal");
  assert.equal(h.title("current").textContent, "B"); // real data waits for the slide

  h.timers.at(-1)();
  await h.settle();
  assert.equal(h.calls.filter(call => call.endsWith("/playback/queue/context")).length, 2);
  assert.equal(h.grid.classes.size, 0);
  assert.equal(shift(h), 0);
  assert.equal(h.title("current").textContent, "C");
  assert.equal(h.title("previous").textContent, "B");
  assert.equal(h.title("next").textContent, "D");
});

test("optimistic shift places current in previous and a placeholder in next", async () => {
  const h = createHarness();
  await loaded(h);
  const done = h.swipe(-100);
  await h.settle();
  h.timers.at(-1)();
  assert.equal(h.title("previous").textContent, "B");
  assert.equal(h.title("current").textContent, "C");
  assert.equal(h.title("next").textContent, "Loading...");
  await h.release("/playback/next");
  await h.release("/queue/context");
  await h.release("/tidal");
  await done;
  assert.equal(h.title("next").textContent, "D");
});

test("a stale refresh right after a swipe keeps the optimistic cards until the speaker catches up", async () => {
  const h = createHarness();
  await loaded(h);
  h.staleReads = 1;
  const done = h.swipe(-100);
  await h.settle();
  h.timers.at(-1)(); // slide ends, optimistic shift
  await h.release("/playback/next");
  await h.release("/queue/context"); // speaker still reports the old track
  await h.release("/tidal");
  assert.equal(h.title("current").textContent, "C");
  assert.equal(h.title("previous").textContent, "B");
  h.timers.at(-1)(); // retry delay elapses
  await h.settle();
  await h.release("/queue/context"); // now reports the new track
  await h.release("/tidal");
  await done;
  assert.equal(h.title("current").textContent, "C");
  assert.equal(h.title("next").textContent, "D");
});

test("failed command rolls back to the original cards and shows the error", async () => {
  const h = createHarness();
  await loaded(h);
  h.failCommand = true;
  const done = h.swipe(100);
  await h.settle();
  assert.equal(shift(h), 342);
  await h.release("/playback/previous");
  h.timers.at(-1)(); // slide ends, optimistic shift
  await h.settle();
  h.timers.at(-1)(); // rollback animation ends
  await done;
  assert.equal(h.title("previous").textContent, "A");
  assert.equal(h.title("current").textContent, "B");
  assert.equal(h.title("next").textContent, "C");
  assert.equal(h.grid.classes.size, 0);
  assert.equal(shift(h), 0);
  assert.equal(h.calls.filter(call => call.endsWith("/queue/context")).length, 1);
});

test("unknown queue position explains the problem and retry refreshes the neighbors", async () => {
  const h = createHarness();
  h.queueState = {current: {title: "B"}, position_known: false, truncated: false};
  h.viewChanged();
  await h.settle();
  await h.release("/queue/context");
  assert.equal(h.title("previous").textContent, "Previous unavailable");
  assert.equal(h.title("next").textContent, "Next unavailable");
  assert.match(h.element("#album-view-status").textContent, /Can't locate the current track/);
  const retry = h.element("#swipe-queue-retry");
  assert.equal(retry.hidden, false);

  h.queueState = null;
  retry.listeners.click[0]();
  await h.settle();
  await h.release("/queue/context");
  assert.equal(h.title("previous").textContent, "A");
  assert.equal(h.title("next").textContent, "C");
  assert.equal(retry.hidden, true);
});

test("queue errors offer a retry and incomplete queues explain missing neighbors", async () => {
  const h = createHarness();
  h.failQueue = true;
  h.viewChanged();
  await h.settle();
  await h.release("/queue/context");
  assert.match(h.element("#album-view-status").textContent, /Could not load Swipe mode: boom/);
  const retry = h.element("#swipe-queue-retry");
  assert.equal(retry.hidden, false);
  h.failQueue = false;
  h.queueState = {current: {title: "B"}, position_known: true, truncated: true};
  retry.listeners.click[0]();
  await h.settle();
  await h.release("/queue/context");
  assert.match(h.element("#album-view-status").textContent, /queue may be incomplete/);
  assert.equal(h.title("next").textContent, "Next unavailable");
  assert.equal(retry.hidden, false);
});

test("swipe progress reflects playback and seeks with the shared control", async () => {
  const h = createHarness();
  await loaded(h);
  h.playbackState = {title: "B", position_ms: 12000, duration_ms: 180000, state: "paused"};
  const nowPlaying = h.loadNowPlaying();
  await h.settle();
  await h.release("/tidal");
  await nowPlaying;
  const progress = h.element("#swipe-progress");
  assert.equal(progress.max, "180000");
  assert.equal(progress.value, "12000");
  assert.equal(h.element("#swipe-elapsed").textContent, "0:12");
  assert.equal(h.element("#swipe-duration").textContent, "3:00");
  progress.value = "45000";
  progress.listeners.input[0]();
  assert.equal(h.element("#swipe-elapsed").textContent, "0:45");
  const seeking = progress.listeners.change[0]();
  await h.settle();
  assert.equal(progress.disabled, true);
  const request = h.requestOptions.find(entry => entry.url.endsWith("/playback/seek"));
  assert.equal(request.options.body, JSON.stringify({position_ms: 45000}));
  assert.equal(request.options.headers["X-BEO-TOKEN"], "token");
  await h.release("/playback/seek");
  await h.release("/tidal");
  await seeking;
  assert.equal(progress.disabled, false);
});

test("swipe seeking asks for the access code, skips the seek when it is dismissed, and reports seek errors", async () => {
  const h = createHarness();
  await loaded(h);
  h.playbackState = {title: "B", position_ms: 12000, duration_ms: 180000, state: "paused"};
  const nowPlaying = h.loadNowPlaying();
  await h.settle();
  await h.release("/tidal");
  await nowPlaying;
  const progress = h.element("#swipe-progress");
  h.token = null;
  progress.value = "45000";
  progress.listeners.input[0]();
  const seekWithoutCode = progress.listeners.change[0]();
  await h.settle();
  const dialog = h.element("#access-code-dialog");
  assert.equal(dialog.open, true);
  dialog.close();
  await seekWithoutCode;
  assert.equal(progress.value, "12000");
  assert.equal(h.calls.filter(call => call.endsWith("/playback/seek")).length, 0);

  h.token = "token";
  h.failCommand = true;
  progress.value = "45000";
  progress.listeners.input[0]();
  const seeking = progress.listeners.change[0]();
  await h.settle();
  await h.release("/playback/seek");
  await h.release("/tidal");
  await seeking;
  assert.match(h.element("#album-playback-status").textContent, /Could not seek playback: boom/);
  assert.equal(progress.disabled, false);
});

test("the player progress control still seeks and both controls disable without a duration", async () => {
  const h = createHarness();
  await loaded(h);
  h.playbackState = {title: "B", queue_id: "q", position_ms: 10000, duration_ms: 100000, state: "paused"};
  let nowPlaying = h.loadNowPlaying();
  await h.settle();
  await h.release("/tidal");
  await nowPlaying;
  const progress = h.element("#tidal-progress");
  progress.value = "30000";
  progress.listeners.input[0]();
  const seeking = progress.listeners.change[0]();
  await h.settle();
  assert.equal(h.element("#swipe-progress").disabled, true);
  const request = h.requestOptions.find(entry => entry.url.endsWith("/playback/seek"));
  assert.equal(request.options.body, JSON.stringify({position_ms: 30000}));
  await h.release("/playback/seek");
  await h.release("/tidal");
  await seeking;
  h.playbackState.duration_ms = null;
  nowPlaying = h.loadNowPlaying();
  await h.settle();
  await h.release("/tidal");
  await nowPlaying;
  assert.equal(progress.disabled, true);
  assert.equal(h.element("#swipe-progress").disabled, true);
});