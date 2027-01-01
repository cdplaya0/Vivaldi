"use strict";
// Up Next edit mode (VIVA-49 queue_edit answer: edit mode, one rebuild at Done, 100 songs kept).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const {WEB_DIR} = require("./load_frontend.js");

const context = vm.createContext({});
vm.runInContext(
  fs.readFileSync(path.join(WEB_DIR, "tidal-queue-edit.js"), "utf8")
    + "\nthis.api = {QUEUE_KEEP_LIMIT, moveQueueItem, planQueueRebuild, keepLimitNotice, defaultPlaylistName, playlistSaveMessage};",
  context,
);
const {QUEUE_KEEP_LIMIT, moveQueueItem, planQueueRebuild, keepLimitNotice, defaultPlaylistName, playlistSaveMessage} = context.api;

const plain = value => JSON.parse(JSON.stringify(value));
const rows = ids => ids.map(id => ({queue_id: `q${id}`, track_id: String(id)}));

test("moving a row down, up and to the ends reorders without touching the input", () => {
  const original = ["a", "b", "c", "d"];
  assert.deepEqual(plain(moveQueueItem(original, 0, 2)), ["b", "c", "a", "d"]);
  assert.deepEqual(plain(moveQueueItem(original, 3, 0)), ["d", "a", "b", "c"]);
  assert.deepEqual(plain(moveQueueItem(original, 1, 1)), original);
  assert.deepEqual(plain(moveQueueItem(original, 0, -1)), original);
  assert.deepEqual(original, ["a", "b", "c", "d"]);
});

test("Done keeps the playing song first and the edited order after it", () => {
  const plan = planQueueRebuild(rows([5, 3, 4]), {
    current_found: true, current_track_id: "9", current_queue_id: "q9",
  });
  assert.deepEqual(plain(plan.trackIds), ["9", "5", "3", "4"]);
  assert.equal(plan.dropped, 0);
  assert.equal(plan.cutOff, 0);
});

test("when the playing song changed while editing, Done drops the songs before it", () => {
  const plan = planQueueRebuild(rows([1, 2, 3, 4]), {
    current_found: true, current_track_id: "2", current_queue_id: "q2",
  });
  assert.deepEqual(plain(plan.trackIds), ["2", "3", "4"]);
  assert.equal(plan.dropped, 2);
});

test("an edit of a long Up Next keeps the playing song plus 99 and counts what was cut", () => {
  const ids = Array.from({length: 130}, (_, index) => index + 10);
  const plan = planQueueRebuild(rows(ids), {
    current_found: true, current_track_id: "1", current_queue_id: "q1",
  });
  assert.equal(plan.trackIds.length, QUEUE_KEEP_LIMIT);
  assert.equal(plan.trackIds[0], "1");
  assert.equal(plan.trackIds[99], "108");
  assert.equal(plan.cutOff, 31);
});

test("Done refuses to rebuild when the playing song cannot be found", () => {
  const plan = planQueueRebuild(rows([1]), {current_found: false, current_track_id: null});
  assert.match(plan.error, /playing song could not be found/);
  assert.equal(plan.trackIds, undefined);
});

test("the keep-limit notice appears only when the queue exceeds what one rebuild keeps", () => {
  assert.equal(keepLimitNotice(99), "");
  assert.equal(
    keepLimitNotice(250),
    "Up Next has 250 songs. Only the playing song and the next 99 stay when you press Done.",
  );
});

test("the default playlist name is Up Next with the local date", () => {
  assert.equal(defaultPlaylistName(new Date(2027, 0, 5)), "Up Next, 2027-01-05");
});

test("the save result names what was saved, left out and lost to a failure", () => {
  assert.equal(
    playlistSaveMessage({playlist: {name: "Mix"}, added: 40, requested: 40, skipped: 0, truncated: false}),
    'Saved 40 songs to "Mix".',
  );
  assert.equal(
    playlistSaveMessage({playlist: {name: "Mix"}, added: 20, requested: 45, failure: "rate limited", skipped: 2, truncated: true}),
    'Saved 20 of 45 songs to "Mix" before Tidal stopped (rate limited). 2 non-Tidal items were left out. '
      + "The speaker queue was longer than the 1000 songs the hub reads, so the rest was left out.",
  );
});
