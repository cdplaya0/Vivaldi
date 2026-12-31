"use strict";
// The Settings speaker sheet's Play together control: what a speaker says it plays with, the
// choices it offers (never showing an IP address), and that a failed read never leaves Save usable.
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const {runScripts} = require("./load_frontend.js");

function element() {
  const el = {
    dataset: {}, textContent: "", innerHTML: "", hidden: false, disabled: false,
    addEventListener() {}, setAttribute() {}, querySelectorAll: () => [], close() {},
  };
  el.querySelector = () => element();
  return el;
}

function loadApp(fetch, {formSpeaker} = {}) {
  const renameForm = element();
  renameForm.dataset.renameForm = formSpeaker;
  const context = vm.createContext({
    requestAccessCode: async () => "token",
    document: {
      body: element(), addEventListener() {}, querySelectorAll: () => [],
      querySelector: selector => selector === "#speaker-rename-form" ? renameForm : element(),
    },
    window: {addEventListener() {}, dispatchEvent() {}, location: {hash: ""}, history: {pushState() {}}},
    Event: class {},
    fetch, console,
    localStorage: {getItem: () => "token"},
  });
  runScripts(vm, context, file => path.basename(file) === "app.js");
  return code => vm.runInContext(code, context);
}

const noSpeakers = async () => ({ok: true, json: async () => []});

function playTogetherForm(speakerId) {
  const container = element();
  const saveButton = element();
  const form = element();
  form.dataset.playTogetherForm = speakerId;
  form.querySelector = selector => selector === "[data-play-together-options]" ? container : saveButton;
  return {form, container, saveButton};
}

test("a speaker sheet names every speaker it plays together with, escaped", () => {
  const run = loadApp(noSpeakers);
  assert.equal(run("playTogetherSummary([])"), "");
  assert.equal(run("playTogetherSummary(undefined)"), "");
  assert.equal(
    run(`playTogetherSummary([{name: "Den"}, {name: "Kitchen <left>"}, {name: null}])`),
    '<p class="speaker-play-together-summary">Plays together with Den, Kitchen &lt;left&gt; and another speaker</p>'
  );
});

test("choices tick the saved speakers and mark ones that cannot be reached", () => {
  const run = loadApp(noSpeakers);
  const markup = run(`playTogetherOptions([
    {jid: "a@products.bang-olufsen.com", name: "Den", host: "10.0.0.77", selected: true},
    {jid: "b@products.bang-olufsen.com", name: "Office", host: null, selected: false},
  ])`);
  const options = markup.split("</label>").filter(part => part.includes("<input"));
  assert.equal(options.length, 2);
  assert.match(options[0], /value="a@products\.bang-olufsen\.com"[^>]*checked/);
  assert.doesNotMatch(options[0], /10\.0\.0\.77/);
  assert.doesNotMatch(options[1], /checked/);
  assert.match(options[1], /Not reachable/);
  assert.match(run("playTogetherOptions([])"), /No other multiroom speakers/);
});

test("opening the control lists the speaker's peers and enables Save", async () => {
  const requests = [];
  const run = loadApp(async url => {
    requests.push(url);
    if (url === "/speakers") return noSpeakers();
    return {ok: true, json: async () => ({peers: [{jid: "a@x", name: "Den", host: "10.0.0.77", selected: false}]})};
  });
  const {form, container, saveButton} = playTogetherForm("speaker 1");
  await run("openPlayTogether")(form);

  assert.ok(requests.includes("/speakers/speaker%201/play-together"));
  assert.match(container.innerHTML, /Den/);
  assert.equal(saveButton.disabled, false);
});

test("a failed read keeps Save off so an empty choice cannot be saved", async () => {
  const run = loadApp(async url => url === "/speakers"
    ? noSpeakers()
    : {ok: false, text: async () => "speaker unreachable"});
  const {form, container, saveButton} = playTogetherForm("speaker-1");
  await run("openPlayTogether")(form);

  assert.equal(saveButton.disabled, true);
  assert.match(container.textContent, /Could not find multiroom speakers: speaker unreachable/);
});

test("a speaker row says what it plays and with whom, else Idle or Offline", () => {
  const run = loadApp(noSpeakers);
  const subline = speaker => run(`speakerSubline(${JSON.stringify(speaker)})`);
  assert.equal(subline({online: false, source: "tidal"}), "Offline");
  assert.equal(subline({online: true, source: null}), "Idle");
  assert.equal(subline({online: true, source: "tidal"}), "Playing Tidal");
  assert.equal(
    subline({online: true, source: "tidal", play_together: [{name: "Den"}, {name: "Kitchen"}]}),
    "Playing Tidal with Den and Kitchen");
  assert.equal(subline({online: true, source: "beolink"}), "Following another speaker");
});

test("removing a speaker sends an authenticated DELETE and reloads the list", async () => {
  const requests = [];
  const run = loadApp(async (url, options = {}) => {
    requests.push({url, method: options.method || "GET", token: options.headers && options.headers["X-BEO-TOKEN"]});
    return {ok: true, json: async () => (url === "/speakers" ? [] : {removed: "speaker 2"})};
  }, {formSpeaker: "speaker 2"});
  await run("removeSpeaker")();
  const remove = requests.find(request => request.method === "DELETE");
  assert.equal(remove.url, "/speakers/speaker%202");
  assert.equal(remove.token, "token");
  assert.ok(requests.filter(request => request.url === "/speakers").length >= 2);
});
