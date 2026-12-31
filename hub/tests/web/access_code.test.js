"use strict";
// Intent: one shared dialog asks for the access code in place, verifies it, and lets the
// waiting action continue; a rejected code stays in the dialog; the Settings row forgets it.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const {WEB_DIR} = require("./load_frontend.js");

const source = fs.readFileSync(path.join(WEB_DIR, "access-code.js"), "utf8");
const KEY = "beocontrol-api-token";

function createHarness({saved = null, validCode = "right-code", offline = false} = {}) {
  const storage = new Map(saved ? [[KEY, saved]] : []);
  const elements = new Map();
  const makeElement = () => {
    const listeners = {};
    return {
      listeners, textContent: "", value: "", hidden: false, disabled: false, open: false, attributes: {},
      addEventListener(name, fn) { (listeners[name] ||= []).push(fn); },
      setAttribute(name, value) { this.attributes[name] = value; },
      focus() {},
      showModal() { this.open = true; },
      close() { this.open = false; (listeners.close || []).forEach(fn => fn()); },
    };
  };
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, makeElement());
    return elements.get(selector);
  };
  const fetches = [];
  const context = vm.createContext({
    document: {querySelector: element},
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    fetch: async (url, options) => {
      fetches.push({url, code: options.headers["X-BEO-TOKEN"]});
      if (offline) throw new TypeError("network down");
      const ok = options.headers["X-BEO-TOKEN"] === validCode;
      return {ok, status: ok ? 200 : 401};
    },
  });
  vm.runInContext(source, context);
  const submit = async code => {
    element("#access-code-input").value = code;
    await element("#access-code-form").listeners.submit[0]({preventDefault() {}});
  };
  return {
    element, storage, fetches, submit,
    request: () => vm.runInContext("requestAccessCode()", context),
  };
}

test("a saved access code is used without opening the dialog", async () => {
  const h = createHarness({saved: "right-code"});
  assert.equal(await h.request(), "right-code");
  assert.equal(h.element("#access-code-dialog").open, false);
  assert.equal(h.fetches.length, 0);
});

test("without a saved code the dialog opens, verifies the code and lets the waiting action continue", async () => {
  const h = createHarness();
  const events = [];
  const action = (async () => {
    const code = await h.request();
    events.push(`run with ${code}`);
  })();
  await Promise.resolve();
  assert.equal(h.element("#access-code-dialog").open, true);
  assert.deepEqual(events, []);
  await h.submit("right-code");
  await action;
  assert.deepEqual(h.fetches, [{url: "/control/validate-token", code: "right-code"}]);
  assert.equal(h.storage.get(KEY), "right-code");
  assert.equal(h.element("#access-code-dialog").open, false);
  assert.deepEqual(events, ["run with right-code"]);
});

test("a rejected code shows 'That code did not work' in the dialog, saves nothing, and a right code then succeeds", async () => {
  const h = createHarness();
  const pending = h.request();
  await h.submit("wrong");
  assert.equal(h.element("#access-code-status").textContent, "That code did not work");
  assert.equal(h.element("#access-code-dialog").open, true);
  assert.equal(h.storage.has(KEY), false);
  await h.submit("right-code");
  assert.equal(await pending, "right-code");
});

test("an unreachable hub is reported in the dialog without calling the code wrong", async () => {
  const h = createHarness({offline: true});
  h.request();
  await h.submit("right-code");
  assert.equal(h.element("#access-code-status").textContent, "Could not reach the hub. Try again.");
  assert.equal(h.storage.has(KEY), false);
});

test("closing the dialog ends the request with no code and saves nothing", async () => {
  const h = createHarness();
  const pending = h.request();
  h.element("#access-code-cancel").listeners.click[0]();
  assert.equal(await pending, null);
  assert.equal(h.storage.has(KEY), false);
});

test("simultaneous requests share one dialog and one answer", async () => {
  const h = createHarness();
  const first = h.request();
  const second = h.request();
  await h.submit("right-code");
  assert.deepEqual(await Promise.all([first, second]), ["right-code", "right-code"]);
  assert.equal(h.fetches.length, 1);
});

test("the Settings row reports whether this device can make changes and Forget clears the code", () => {
  const h = createHarness({saved: "right-code"});
  assert.match(h.element("#access-code-state").textContent, /can make changes/);
  assert.equal(h.element("#access-code-forget").hidden, false);
  h.element("#access-code-forget").listeners.click[0]();
  assert.equal(h.storage.has(KEY), false);
  assert.match(h.element("#access-code-state").textContent, /only look/);
  assert.equal(h.element("#access-code-forget").hidden, true);
  assert.equal(h.element("#access-code-open").textContent, "Enter access code");
  h.element("#access-code-open").listeners.click[0]();
  assert.equal(h.element("#access-code-dialog").open, true);
});

test("the info mark toggles where to find the code", () => {
  const h = createHarness();
  h.request();
  assert.equal(h.element("#access-code-help").hidden, true);
  h.element("#access-code-info").listeners.click[0]();
  assert.equal(h.element("#access-code-help").hidden, false);
  assert.equal(h.element("#access-code-info").attributes["aria-expanded"], "true");
});
