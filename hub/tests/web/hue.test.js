"use strict";
// Intent: the Lights page rebuild (sentence-style automations, settings that save as they change).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "beocontrol", "web", "hue.js"), "utf8");

function createHarness({mic = false} = {}) {
  const elements = new Map();
  const requests = [];
  const timers = [];
  function element(selector) {
    if (!elements.has(selector)) {
      elements.set(selector, {
        listeners: {}, value: "", innerHTML: "", textContent: "", hidden: false, dataset: {},
        addEventListener(name, fn) { this.listeners[name] = fn; },
        setAttribute() {},
      });
    }
    return elements.get(selector);
  }
  const field = (value = "", checked = false) => ({value, checked});
  element("#hue-sync").elements = {
    enabled: field("on", true), speaker_id: {value: "sp1", selectedOptions: [{textContent: "Living room"}]}, brightness: field("70"), fade: field("2"),
    pulse: field("on", false), pulse_depth: field("40"), rotate: field("on", false), rotate_seconds: field("20"),
  };
  element("#hue-targets").querySelectorAll = () => [];
  const context = vm.createContext({
    document: {querySelector: element, body: {dataset: {}}},
    window: {
      addEventListener() {}, setInterval: () => 0, clearInterval() {}, clearTimeout() {},
      setTimeout: fn => { timers.push(fn); return timers.length; },
    },
    navigator: mic ? {mediaDevices: {getUserMedia: async () => ({})}} : {},
    api: async (url, options) => { requests.push({url, ...options}); return {}; },
    requestAccessCode: async () => "token",
    escapeMarkup: value => String(value),
  });
  vm.runInContext(source, context, {filename: "hue.js"});
  return {run: code => vm.runInContext(code, context), element, requests, timers};
}

test("describeHueDays names the common day sets and lists the rest", () => {
  const page = createHarness();
  assert.equal(page.run("describeHueDays([0,1,2,3,4,5,6])"), "Every day");
  assert.equal(page.run("describeHueDays([0,1,2,3,4])"), "Weekdays");
  assert.equal(page.run("describeHueDays([5,6])"), "Weekends");
  assert.equal(page.run("describeHueDays([0,2])"), "Mon, Wed");
});

test("automation rows read as sentences", () => {
  const page = createHarness();
  page.run(`hueRules.stop = {scene_id: "", delay: 120};
    hueRules.schedule = [{time: "07:00", scene_id: "a", days: [0,1,2,3,4]}, {time: "00:05", scene_id: "b", days: [5,6]}]`);
  assert.equal(page.run("hueRuleSentence('stop')"), "When music stops for 2 min");
  assert.equal(page.run("hueRuleSentence(0)"), "Weekdays at 7:00 AM");
  assert.equal(page.run("hueRuleSentence(1)"), "Weekends at 12:05 AM");
  page.run("hueRules.stop.delay = 45");
  assert.equal(page.run("hueRuleSentence('stop')"), "When music stops for 45 s");
});

test("the triggers payload keeps the /hue/triggers shape and drops rules without a scene", () => {
  const page = createHarness();
  page.run(`hueSceneOptions = [{id: "a", name: "Bright", group_name: "Kitchen"}, {id: "b", name: "Relax", group_name: "Den"}];
    hueRules.stop = {scene_id: "b", delay: 300};
    hueRules.schedule = [{time: "07:00", scene_id: "a", days: [0, 1]}, {time: "08:00", scene_id: "", days: [2]}]`);
  assert.deepEqual(JSON.parse(JSON.stringify(page.run("hueTriggersPayload()"))), {
    stop_scene_id: "b", stop_scene_name: "Relax", stop_delay_seconds: 300,
    schedule: [{time: "07:00", scene_id: "a", scene_name: "Bright", days: [0, 1]}],
  });
});

test("a sync change is saved once, after the debounce, with PUT /hue/sync", async () => {
  const page = createHarness();
  page.run("hueSync.listeners.input({target: {dataset: {}}})");
  page.run("hueSync.listeners.input({target: {dataset: {}}})");
  assert.equal(page.requests.length, 0);
  await page.timers.at(-1)();
  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0].url, "/hue/sync");
  assert.equal(page.requests[0].method, "PUT");
  assert.equal(JSON.parse(page.requests[0].body).brightness, 70);
  assert.equal(page.element("#hue-saved").textContent, "Saved");
});

test("changing a browser-only setting does not save the sync", () => {
  const page = createHarness();
  const before = page.timers.length;
  page.run("hueSync.listeners.input({target: {dataset: {local: ''}}})");
  assert.equal(page.timers.length, before);
});

test("the microphone note appears only when the browser cannot use the microphone", () => {
  const page = createHarness();
  assert.match(page.element("#hue-beat-status").textContent, /HTTPS/);
  assert.equal(page.element("#hue-beat-status").hidden, false);
  assert.equal(page.element("#hue-beat-toggle").disabled, true);
});

test("no microphone note is shown when the browser can use the microphone", () => {
  const page = createHarness({mic: true});
  assert.equal(page.element("#hue-beat-status").textContent, "");
  assert.notEqual(page.element("#hue-beat-toggle").disabled, true);
});
