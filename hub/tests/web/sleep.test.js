"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "beocontrol", "web", "sleep.js"), "utf8"
);

function createHarness({saved = null, failWrite = false} = {}) {
  let now = 0;
  let nextTimer = 0;
  const timers = new Map();
  const elements = new Map();
  const listeners = {};
  const makeElement = () => ({
    listeners: {}, attributes: {}, textContent: "", checked: false, disabled: false, hidden: false,
    addEventListener(name, callback) { this.listeners[name] = callback; },
    getAttribute(name) { return this.attributes[name] ?? null; },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
  });
  const get = selector => {
    if (!elements.has(selector)) elements.set(selector, makeElement());
    return elements.get(selector);
  };
  const screen = get("#display-sleep-screen");
  screen.open = false;
  screen.showModal = () => { screen.open = true; };
  screen.close = () => { screen.open = false; };
  get("#tidal-title").textContent = "First track";
  get("#tidal-artist").textContent = "Artist";
  get("#tidal-artwork").hidden = true;
  let observerCallback;
  const context = {
    document: {
      hidden: false,
      querySelector: get,
      addEventListener(name, callback) { listeners[name] = callback; },
    },
    window: {
      setTimeout(callback, delay) {
        const id = ++nextTimer;
        timers.set(id, {callback, at: now + delay});
        return id;
      },
      clearTimeout(id) { timers.delete(id); },
    },
    Date: {now: () => now},
    localStorage: {
      getItem: () => saved,
      setItem(key, value) {
        if (failWrite) throw new Error("storage unavailable");
        saved = value;
      },
    },
    MutationObserver: class {
      constructor(callback) { observerCallback = callback; }
      observe() {}
    },
  };
  vm.runInNewContext(source, context);
  return {
    get, screen, listeners,
    saved: () => saved,
    update: () => observerCallback(),
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now && timers.delete(id)) timer.callback();
      }
    },
  };
}

test("sleep is opt-in, waits five minutes after activity, and tap wakes without another action", () => {
  const h = createHarness();
  h.advance(300000);
  assert.equal(h.screen.open, false);
  const setting = h.get("#display-sleep-enabled");
  setting.checked = true;
  setting.listeners.change();
  assert.equal(h.saved(), "true");
  h.advance(299999);
  assert.equal(h.screen.open, false);
  h.listeners.pointerdown();
  h.advance(299999);
  assert.equal(h.screen.open, false);
  h.advance(1);
  assert.equal(h.screen.open, true);
  assert.equal(h.get("#display-sleep-title-text").textContent, "First track");
  h.listeners.pointerdown();
  assert.equal(h.screen.open, true);
  h.get("#display-sleep-wake").listeners.click();
  assert.equal(h.screen.open, false);
  h.advance(300000);
  assert.equal(h.screen.open, true);
});

test("saved setting restores and now-playing metadata updates while sleeping", () => {
  const h = createHarness({saved: "true"});
  h.advance(300000);
  assert.equal(h.screen.open, true);
  h.get("#tidal-title").textContent = "Next track";
  h.get("#tidal-artist").textContent = "Another artist";
  h.get("#tidal-artwork").hidden = false;
  h.get("#tidal-artwork").setAttribute("src", "/cover");
  h.update();
  assert.equal(h.get("#display-sleep-title-text").textContent, "Next track");
  assert.equal(h.get("#display-sleep-artist").textContent, "Another artist");
  assert.equal(h.get("#display-sleep-artwork").getAttribute("src"), "/cover");
  h.get("#tidal-artwork").hidden = true;
  h.update();
  assert.equal(h.get("#display-sleep-artwork").hidden, true);
});

test("a failed preference save leaves sleep disabled and reports the error", () => {
  const h = createHarness({failWrite: true});
  const setting = h.get("#display-sleep-enabled");
  setting.checked = true;
  setting.listeners.change();
  assert.equal(setting.checked, false);
  assert.match(h.get("#display-sleep-status").textContent, /Could not save/);
  h.advance(300000);
  assert.equal(h.screen.open, false);
});
