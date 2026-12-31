"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "beocontrol", "web", "dashboard.js"), "utf8");

function createHarness() {
  const elements = new Map();
  const requests = [];
  const responses = new Map([
    ["/scenes", [{id: "night", name: "Night", favorite: true}, {id: "day", name: "Day", favorite: false}]],
    ["/tidal/library/albums", {items: [{id: "a1", title: "Album"}], next_cursor: "more"}],
    ["/tidal/library/playlists", {items: [{id: "p1", title: "Playlist"}], next_cursor: null}],
    ["/speakers", [{speaker_id: "s1", name: "Living room", online: true}]],
    ["/hue/status", {paired: true, last_error: null}],
    ["/hue/resources", {}],
    ["/tidal/status", {configured: true, connected: true, account_actions_enabled: true}],
    ["/speakers/s1/sleep-timer", null],
  ]);
  function element(selector) {
    if (!elements.has(selector)) {
      elements.set(selector, {
        listeners: {}, textContent: "", innerHTML: "", disabled: false, value: "",
        addEventListener(name, fn) { this.listeners[name] = fn; },
        querySelector: element, scrollIntoView() {},
      });
    }
    return elements.get(selector);
  }
  const document = {body: {dataset: {view: "listen"}}, querySelector: element};
  const window = {addEventListener() {}, setInterval() {}, location: {hash: ""}};
  const context = vm.createContext({
    document, window, Date, Promise,
    api: async (url, options = {}) => {
      requests.push({url, options});
      const response = responses.get(url);
      if (response instanceof Error) throw response;
      return response;
    },
    escapeMarkup: text => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;"),
    requireHubToken: () => "token",
    showView() {}, openCollection() {}, loadLibrary() {},
  });
  vm.runInContext(source, context);
  return {element, requests, responses, run: expression => vm.runInContext(expression, context)};
}

test("favorites show only marked scenes and saved library shortcuts", async () => {
  const h = createHarness();
  await h.run("loadFavorites()");
  assert.match(h.element("#favorite-scenes").innerHTML, /Night/);
  assert.doesNotMatch(h.element("#favorite-scenes").innerHTML, /Day/);
  assert.match(h.element("#favorite-albums").innerHTML, /Album/);
  assert.match(h.element("#favorite-playlists").innerHTML, /Playlist/);
  assert.match(h.element("#favorite-albums-status").textContent, /first page/);
});

test("health distinguishes connection failures from saved configuration", async () => {
  const h = createHarness();
  h.responses.set("/hue/resources", new Error("bridge offline"));
  h.responses.set("/tidal/library/albums", new Error("access denied"));
  await h.run("loadHealth()");
  const output = h.element("#health-results").innerHTML;
  assert.match(output, /Living room/);
  assert.match(output, /Bridge unreachable: bridge offline/);
  assert.match(output, /Library connection failed: access denied/);
  assert.doesNotMatch(output, /library access verified/);
});

test("sleep timer sends the selected speaker and reports cancellation", async () => {
  const h = createHarness();
  h.element("#music-sleep-speaker").value = "s1";
  h.element("#music-sleep-minutes").value = "30";
  h.responses.set("/speakers/s1/sleep-timer", {
    status: "waiting", ends_at: new Date(Date.now() + 1800000).toISOString()
  });
  await h.run('changeMusicTimer("PUT")');
  const request = h.requests.at(-1);
  assert.equal(request.options.body, JSON.stringify({minutes: 30}));
  assert.equal(request.options.headers["X-BEO-TOKEN"], "token");
  assert.equal(h.element("#music-sleep-cancel").disabled, false);
  h.responses.set("/speakers/s1/sleep-timer", {status: "cancelled"});
  await h.run('changeMusicTimer("DELETE")');
  assert.equal(h.element("#music-sleep-cancel").disabled, true);
  assert.match(h.element("#music-sleep-status").textContent, /cancelled/);
});
