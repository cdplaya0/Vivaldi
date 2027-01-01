"use strict";
// Scenes page logic: the editor payload, card facts and the plain-words result on a card.
// Source: the Scenes page rebuild brief (keep source, sound, grouping and fade values on save; /scenes payloads unchanged).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "beocontrol", "web", "scenes.js"), "utf8");

const pairsSource = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "beocontrol", "web", "speaker-pairs.js"), "utf8");

function load() {
  const stub = () => ({
    addEventListener() {}, querySelectorAll: () => [], querySelector: () => stub(),
    elements: {}, classList: {toggle() {}}, textContent: "", innerHTML: "",
  });
  const context = vm.createContext({
    document: {querySelector: stub, addEventListener() {}},
    api: async () => [], escapeMarkup: String, scenesStatus: stub(),
    URLSearchParams, encodeURIComponent, clearTimeout, setTimeout,
  });
  vm.runInContext(pairsSource, context);
  vm.runInContext(source, context);
  return code => vm.runInContext(code, context);
}

const run = load();
const NOW = "2026-12-31T08:00:00.000Z";
const build = (state, name) => JSON.parse(JSON.stringify(
  run(`buildScenePayload(${JSON.stringify(state)}, ${JSON.stringify(name)}, "${NOW}")`)));

const dinner = {
  id: "dinner-party", name: "Dinner party", favorite: true,
  created_at: "2026-12-30T20:00:00Z", updated_at: "2026-12-30T20:00:00Z",
  hue_scene_id: "hs-0-7",
  music: {speaker_id: "living-room", kind: "playlists", collection_id: "pl1", title: "Dinner jazz"},
  actions: [{speaker_id: "living-room", volume: 28, source: "hdmi", fade_seconds: 5,
    sound: {bass: 2}, grouping: {leader_id: "living-room", member_ids: ["kitchen"]}}],
};

test("saving keeps source, sound, grouping and fade values and the scene's other fields", () => {
  const result = build({
    scene: dinner, hueSceneId: "hs-0-7", music: dinner.music,
    rows: [{speaker_id: "living-room", included: true, volume: 35, original: dinner.actions[0]}],
  }, "Dinner party");
  assert.equal(result.id, "dinner-party");
  assert.deepEqual(result.scene.actions, [{...dinner.actions[0], volume: 35}]);
  assert.equal(result.scene.favorite, true);
  assert.equal(result.scene.created_at, dinner.created_at);
  assert.equal(result.scene.updated_at, NOW);
});

test("a speaker that is switched off is dropped and an untouched volume stays null", () => {
  const result = build({
    scene: null, hueSceneId: "", music: null,
    rows: [
      {speaker_id: "kitchen", included: true, volume: null, original: {}},
      {speaker_id: "bedroom", included: false, volume: 40, original: {}},
    ],
  }, "Late snack!");
  assert.equal(result.id, "late-snack");
  assert.deepEqual(result.scene.actions, [{speaker_id: "kitchen", volume: null}]);
  assert.equal(result.scene.hue_scene_id, null);
  assert.equal(result.scene.music, null);
});

test("music with no saved speaker plays on the first included speaker", () => {
  const music = {kind: "albums", collection_id: "al9", title: "Carrie & Lowell", speaker_id: ""};
  const result = build({
    scene: null, hueSceneId: "", music,
    rows: [{speaker_id: "bedroom", included: true, volume: 15, original: {}}],
  }, "Wind down");
  assert.deepEqual(result.scene.music,
    {kind: "albums", speaker_id: "bedroom", collection_id: "al9", title: "Carrie & Lowell"});
});

test("the editor refuses an empty scene, a missing name and music with no speaker", () => {
  const empty = {scene: null, hueSceneId: "", music: null, rows: []};
  assert.match(build(empty, "Quiet").error, /lights, music or a speaker/);
  assert.match(build({...empty, hueSceneId: "hs-1"}, "  ").error, /name/);
  const music = {kind: "albums", collection_id: "al9", title: "Blue", speaker_id: ""};
  assert.match(build({...empty, music}, "Blue").error, /Include a speaker/);
});

test("card facts name the Hue scene and room, the music and speaker, and speakers with volume", () => {
  const facts = JSON.parse(JSON.stringify(run(`
    sceneSpeakers = [{speaker_id: "living-room", name: "Living room"}, {speaker_id: "kitchen", name: "Kitchen"}];
    sceneFacts(${JSON.stringify({
      ...dinner,
      actions: [{speaker_id: "living-room", volume: 28}, {speaker_id: "kitchen", volume: null}],
    })}, {paired: true, scenes: [{id: "hs-0-7", name: "Savanna sunset", group_name: "Living room"}]})`)));
  assert.deepEqual(facts.map(fact => [fact.kind, fact.text]), [
    ["lights", "Savanna sunset · Living room"],
    ["music", "Dinner jazz · Living room"],
    ["speakers", "Living room 28%, Kitchen"],
  ]);
  assert.match(facts[0].color, /^hsl\(/);
});

test("a scene with only a speaker shows one fact line", () => {
  const facts = run(`sceneFacts({actions: [{speaker_id: "kitchen", volume: 22}], hue_scene_id: null, music: null},
    {paired: false, scenes: []})`);
  assert.equal(facts.length, 1);
});

test("the result on a card says Started or what failed in plain words", () => {
  const names = id => ({bedroom: "Bedroom"}[id] || id);
  const outcome = results => JSON.parse(JSON.stringify(
    run(`describeSceneOutcome(${JSON.stringify(results)}, id => (${names.toString()})(id))`)));
  assert.deepEqual(outcome([{speaker_id: "bedroom", status: "ok"}, {hue_scene_id: "hs", status: "ok"}]),
    {ok: true, text: "Started"});
  assert.deepEqual(outcome([{speaker_id: "bedroom", status: "offline"}, {hue_scene_id: "hs", status: "error", message: "bridge busy"}]),
    {ok: false, text: "Bedroom is offline. The lights failed: bridge busy"});
  assert.deepEqual(outcome([{music_speaker_id: "bedroom", status: "error"}]),
    {ok: false, text: "Bedroom did not respond"});
  assert.equal(outcome([]).ok, false);
});

test("API error text shows only its detail sentence", () => {
  assert.equal(run(`plainError(new Error('{"detail":"Scene already exists"}'))`), "Scene already exists");
  assert.equal(run(`plainError(new Error("offline"))`), "offline");
});

// Source: VIVA-49 scene schedules (card line "Weekdays 7:00 AM", Schedule rows saved with the scene).
const hueSource = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "beocontrol", "web", "hue.js"), "utf8");
for (const piece of [/const HUE_DAY_LABELS = .*;/, /function formatHueTime[\s\S]*?\r?\n}\r?\n/, /function describeHueDays[\s\S]*?\r?\n}\r?\n/]) {
  run(hueSource.match(piece)[0].replace(/^const /, "var "));
}
const weekdays = {time: "07:00", days: [0, 1, 2, 3, 4]};

test("the card reads the schedule as Weekdays 7:00 AM and shows a failed scheduled run", () => {
  const scene = {...dinner, hue_scene_id: null, music: null, actions: [], schedules: [weekdays]};
  const facts = lastRun => JSON.parse(JSON.stringify(run(
    `sceneFacts(${JSON.stringify(scene)}, {paired: false, scenes: []}, ${JSON.stringify(lastRun)})`)));
  assert.deepEqual(facts(null).map(fact => fact.text), ["Weekdays 7:00 AM"]);
  const failed = facts({status: "error", results: [{hue_scene_id: "hs", status: "error", message: "bridge busy"}]});
  assert.equal(failed[1].text, "Scheduled run failed: The lights failed: bridge busy");
  assert.deepEqual(facts({status: "ok", results: []}).length, 1);
});

test("saving keeps the schedule times and refuses a time with no day", () => {
  const state = {scene: null, hueSceneId: "hs-1", music: null, rows: [], schedules: [weekdays]};
  assert.deepEqual(build(state, "Wake").scene.schedules, [weekdays]);
  const noDay = {...state, schedules: [{time: "07:00", days: []}]};
  assert.match(build(noDay, "Wake").error, /at least one day/);
});

test("a scene saved on one speaker of a pair shows the pair's name and one included row", () => {
  run(`sceneSpeakers = [
    {speaker_id: "group-1", kind: "pair", name: "Bedroom", online: true,
     members: [{speaker_id: "speaker-1"}, {speaker_id: "speaker-2"}]},
    {speaker_id: "group-2", kind: "group", name: "Upstairs", online: true,
     members: [{speaker_id: "speaker-3"}]},
    {speaker_id: "speaker-3", kind: "speaker", name: "Den", online: true}]`);
  const saved = {actions: [{speaker_id: "speaker-1", volume: 30}, {speaker_id: "speaker-3", volume: 10}], music: null};

  assert.equal(run('sceneSpeakerName("speaker-2")'), "Bedroom");
  const rows = JSON.parse(JSON.stringify(run(`sceneEditorRows(${JSON.stringify(saved)})`)));
  // Speaker 3 is in a room group but listed on its own: only its own row is ticked.
  assert.deepEqual(rows.map(row => [row.speaker_id, row.name, row.included, row.volume]),
    [["group-1", "Bedroom", true, 30], ["group-2", "Upstairs", false, null], ["speaker-3", "Den", true, 10]]);
});
