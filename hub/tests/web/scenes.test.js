"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "beocontrol", "web", "scenes.js"), "utf8");

function createHarness(respond) {
  const elements = new Map();
  function element(selector) {
    if (!elements.has(selector)) {
      elements.set(selector, {
        listeners: {}, value: "", innerHTML: "", textContent: "", hidden: false,
        addEventListener(name, fn) { this.listeners[name] = fn; },
        get selectedOptions() {
          const option = [...this.innerHTML.matchAll(/<option value="([^"]*)"([^>]*)>/g)]
            .find(match => match[1] === this.value);
          const title = option?.[2].match(/data-title="([^"]*)"/)?.[1];
          return option ? [{dataset: {title}}] : [];
        },
      });
    }
    return elements.get(selector);
  }
  const form = element("#scene-editor");
  form.elements = Object.fromEntries(
    ["music_kind", "music_speaker_id", "music_query", "music_collection_id"]
      .map(name => [name, element(name)]));
  const requests = [];
  const context = vm.createContext({
    document: {querySelector: element},
    URLSearchParams, encodeURIComponent,
    api: async url => {
      requests.push(url);
      if (url === "/scenes") return [];
      return respond(url);
    },
    escapeMarkup: String,
    scenesStatus: element("#scenes-status"),
  });
  vm.runInContext(source, context);
  return {element, form, requests, run: code => vm.runInContext(code, context)};
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test("music search on Enter preserves the speaker when switching types", async () => {
  const h = createHarness(url => url.startsWith("/tidal/search?")
    ? {playlists: [{id: "p1", title: "Focus"}]}
    : {items: [], next_cursor: null});
  h.run('sceneSpeakers = [{speaker_id: "s1", name: "Room"}]');
  h.form.elements.music_kind.value = "playlists";
  h.form.elements.music_speaker_id.value = "s1";
  h.form.elements.music_kind.listeners.change();
  await settle();
  assert.match(h.form.elements.music_speaker_id.innerHTML, /value="s1" selected/);
  h.form.elements.music_query.value = "focus";
  let prevented = false;
  h.form.elements.music_query.listeners.keydown({key: "Enter", preventDefault() { prevented = true; }});
  await settle();
  assert.equal(prevented, true);
  assert.ok(h.requests.includes("/tidal/search?q=focus&kind=playlists"));
  assert.match(h.form.elements.music_collection_id.innerHTML, /Focus/);
});

test("saved music remains selectable when library loading fails", async () => {
  const h = createHarness(() => { throw new Error("offline"); });
  h.form.elements.music_kind.value = "albums";
  h.run('setSceneMusicKind({speaker_id: "s1", collection_id: "a1", title: "Saved album"})');
  await settle();
  assert.equal(h.form.elements.music_collection_id.value, "a1");
  assert.match(h.form.elements.music_collection_id.innerHTML, /Saved album \(saved selection\)/);
  assert.match(h.element("#scene-music-status").textContent, /offline/);
  assert.equal(h.form.elements.music_collection_id.disabled, false);
});
