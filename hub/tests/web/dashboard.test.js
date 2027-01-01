"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "beocontrol", "web", "dashboard.js"), "utf8");

const pairsSource = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "beocontrol", "web", "speaker-pairs.js"), "utf8");

function createHarness() {
  const elements = new Map();
  const requests = [];
  const responses = new Map([
    ["/scenes", [{id: "night", name: "Night", favorite: true, actions: []}, {id: "day", name: "Day", favorite: false, actions: []}]],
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
    requestAccessCode: async () => "token", openSheet() {}, openSpeakerSheet() {},
    connectionLabel: element("#connection-label"),
    showView() {}, openCollection() {}, loadLibrary() {},
  });
  vm.runInContext(pairsSource, context);
  vm.runInContext(source, context);
  return {element, requests, responses, run: expression => vm.runInContext(expression, context)};
}

test("favorites show scene tiles with rooms and artwork shelves", async () => {
  const h = createHarness();
  h.responses.set("/scenes", [
    {id: "night", name: "Night", favorite: true, hue_scene_id: "h1", music: null, actions: [{speaker_id: "s1"}]},
    {id: "day", name: "Day", favorite: false, actions: []},
  ]);
  h.responses.set("/tidal/library/albums", {items: [
    {id: "a1", title: "Album", artist: "Band", artwork_url: "https://img.example/a1.jpg"}], next_cursor: "more"});
  h.responses.set("/tidal/library/playlists", {items: [
    {id: "p1", title: "Playlist", description: "Evening mix", artwork_url: null}], next_cursor: null});
  await h.run("loadFavorites()");
  const scenes = h.element("#favorite-scenes").innerHTML;
  assert.match(scenes, /Night/);
  assert.match(scenes, /Living room, Lights/);
  assert.doesNotMatch(scenes, /Day/);
  const albums = h.element("#favorite-albums").innerHTML;
  assert.match(albums, /src="https:\/\/img\.example\/a1\.jpg"/);
  assert.match(albums, /Band/);
  assert.match(h.element("#favorite-playlists").innerHTML, /Evening mix/);
  assert.equal(h.element("#favorites-connect").hidden, true);
});

test("favorites hide the shelves and offer Connect Tidal when Tidal is not connected", async () => {
  const h = createHarness();
  h.responses.set("/tidal/status", {configured: true, connected: false});
  await h.run("loadFavorites()");
  assert.equal(h.element("#favorites-connect").hidden, false);
  assert.equal(h.element("#favorite-albums-section").hidden, true);
  assert.equal(h.requests.some(request => request.url.startsWith("/tidal/library")), false);
});

test("an empty favorites shelf is one line with the action that fills it", async () => {
  const h = createHarness();
  h.responses.set("/scenes", [{id: "day", name: "Day", favorite: false, actions: []}]);
  h.responses.set("/tidal/library/albums", {items: [], next_cursor: null});
  await h.run("loadFavorites()");
  assert.match(h.element("#favorite-scenes").innerHTML, /Star a scene on/);
  assert.match(h.element("#favorite-albums").innerHTML, /Save music in Tidal/);
});

test("a scene tile shows Started, or the failure, on the tile", async () => {
  const h = createHarness();
  const tileStatus = {textContent: ""};
  const tile = {dataset: {favoriteSceneApply: "night"}, disabled: false, querySelector: () => tileStatus};
  const target = {closest: selector => selector === "[data-favorite-scene-apply]" ? tile : null};
  const click = h.element("#favorites-page").listeners.click;
  h.responses.set("/scenes/night/apply", [{speaker_id: "s1", status: "ok"}]);
  await click({target});
  assert.equal(tileStatus.textContent, "Started");
  h.responses.set("/scenes/night/apply", [{speaker_id: "s1", status: "offline"}]);
  await click({target});
  assert.equal(tileStatus.textContent, "Could not start: offline");
});

test("the banner names each thing needing attention in plain words, and the header counts it", async () => {
  const h = createHarness();
  h.responses.set("/speakers", [
    {speaker_id: "s1", name: "Living room", online: true},
    {speaker_id: "s2", name: "Kitchen", online: false},
  ]);
  h.responses.set("/hue/resources", new Error("bridge offline"));
  h.responses.set("/tidal/status", {configured: true, connected: false});
  await h.run("loadAttention()");
  const banner = h.element("#attention-banner");
  assert.equal(banner.hidden, false);
  assert.match(banner.innerHTML, /Kitchen is offline/);
  assert.doesNotMatch(banner.innerHTML, /Living room/);
  assert.match(banner.innerHTML, /The Hue bridge can&#39;t be reached|The Hue bridge can't be reached/);
  assert.match(banner.innerHTML, /Tidal isn.{1,5}t connected/);
  assert.equal(h.element("#connection-label").textContent, "3 things need attention");
  assert.equal(h.element("#tidal-row-state").textContent, "Not connected");
  assert.equal(h.element("#hue-row-state").textContent, "Bridge unreachable");
});

test("one offline speaker reads 1 speaker offline in the header", async () => {
  const h = createHarness();
  h.responses.set("/speakers", [{speaker_id: "s2", name: "Kitchen", online: false}]);
  await h.run("loadAttention()");
  assert.equal(h.element("#connection-label").textContent, "1 speaker offline");
});

test("the banner stays hidden when every speaker and service is fine", async () => {
  const h = createHarness();
  await h.run("loadAttention()");
  assert.equal(h.element("#attention-banner").hidden, true);
  assert.equal(h.element("#connection-label").textContent, "Connected");
  assert.equal(h.element("#hue-row-state").textContent, "Connected");
});

test("sleep timer sends the selected speaker and reports cancellation", async () => {
  const h = createHarness();
  h.element("#music-sleep-speaker").value = "s1";
  h.element("#music-sleep-minutes").value = "30";
  h.responses.set("/speakers/s1/sleep-timer", {
    status: "waiting", ends_at: new Date(Date.now() + 1800000).toISOString()
  });
  await h.run('changeMusicTimer("PUT")');
  const request = h.requests.find(entry => entry.options.method === "PUT");
  assert.equal(request.options.body, JSON.stringify({minutes: 30}));
  assert.equal(request.options.headers["X-BEO-TOKEN"], "token");
  assert.equal(h.element("#music-sleep-cancel").disabled, false);
  h.responses.set("/speakers/s1/sleep-timer", {status: "cancelled"});
  await h.run('changeMusicTimer("DELETE")');
  assert.equal(h.element("#music-sleep-cancel").disabled, true);
  assert.match(h.element("#music-sleep-status").textContent, /cancelled/);
  assert.equal(h.element("#open-sleep-label").textContent, "Sleep timer");
});

test("a scene saved on one speaker of a pair names the pair on its card", () => {
  const h = createHarness();
  const speakers = [
    {speaker_id: "group-1", kind: "pair", name: "Bedroom", members: [{speaker_id: "speaker-1"}, {speaker_id: "speaker-2"}]},
    {speaker_id: "group-2", kind: "group", name: "Upstairs", members: [{speaker_id: "speaker-3"}, {speaker_id: "speaker-4"}]},
    {speaker_id: "speaker-3", kind: "speaker", name: "Den"},
  ];
  const scene = {actions: [{speaker_id: "speaker-1"}, {speaker_id: "speaker-3"}], music: {speaker_id: "speaker-2"}};

  // A room group's members stay listed on their own, so the group does not take their name.
  assert.equal(h.run(`sceneRooms(${JSON.stringify(scene)}, ${JSON.stringify(speakers)})`), "Bedroom, Den");
});
