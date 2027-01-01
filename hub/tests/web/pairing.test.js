"use strict";
// The Settings speaker sheet for a stereo pair (VIVA-49, part stereo-pair): the pair row names
// its speakers, its sheet lists each member with its own volume and splits the pair, and a
// single speaker's sheet pairs it with another speaker.
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const {runScripts} = require("./load_frontend.js");

const PAIR = {
  speaker_id: "group-1", name: "Bedroom", online: true, kind: "pair", source: "tidal", volume: 20,
  members: [
    {speaker_id: "speaker-1", name: "Bedroom L", online: true, volume: 20},
    {speaker_id: "speaker-2", name: "Bedroom R", online: true, volume: 35},
  ],
};
const DEN = {speaker_id: "speaker-3", name: "Den <big>", online: true, kind: "speaker", source: null, volume: 10, host: "10.0.0.6"};

function harness(speakers) {
  const elements = new Map();
  const requests = [];
  const listeners = {};
  function element(selector) {
    if (!elements.has(selector)) {
      elements.set(selector, {
        dataset: {}, textContent: "", innerHTML: "", hidden: false, disabled: false, value: "",
        open: false, listeners: {},
        addEventListener(name, fn) { this.listeners[name] = fn; },
        setAttribute() {}, removeAttribute() {}, showModal() { this.open = true; },
        close() { this.open = false; }, querySelectorAll: () => [], querySelector: () => element("#submit"),
      });
    }
    return elements.get(selector);
  }
  const context = vm.createContext({
    requestAccessCode: async () => "token",
    document: {
      body: element("body"), querySelectorAll: () => [], querySelector: element,
      addEventListener(name, fn) { (listeners[name] ||= []).push(fn); },
    },
    window: {addEventListener() {}, dispatchEvent() {}, location: {hash: ""}, history: {pushState() {}}},
    Event: class {},
    fetch: async (url, options = {}) => {
      requests.push({url, method: options.method || "GET", headers: options.headers, body: options.body});
      return {ok: true, json: async () => (url === "/speakers" ? speakers : {})};
    },
    console,
  });
  runScripts(vm, context, file => ["app.js", "speaker-pairs.js"].includes(path.basename(file)));
  return {
    element, requests, run: code => vm.runInContext(code, context),
    fire: async (name, event) => { for (const fn of listeners[name] || []) await fn(event); },
  };
}

test("a pair row says what plays and how many speakers it holds", async () => {
  const h = harness([PAIR, DEN]);
  assert.equal(h.run("speakerSubline(" + JSON.stringify(PAIR) + ")"), "Playing Tidal · 2 speakers");
  const half = {...PAIR, members: [PAIR.members[0], {...PAIR.members[1], online: false}]};
  assert.equal(h.run("speakerSubline(" + JSON.stringify(half) + ")"), "Playing Tidal · 1 of 2 speakers offline");
  assert.equal(h.run("speakerSubline(" + JSON.stringify({...PAIR, online: false}) + ")"), "Offline");
  assert.equal(h.run("speakerSubline(" + JSON.stringify(DEN) + ")"), "Idle");
});

test("the Settings list shows the pair once, from what the hub lists", async () => {
  const h = harness([PAIR, DEN]);
  await h.run("loadSpeakers()");
  const markup = h.element("#speakers").innerHTML;
  assert.equal((markup.match(/data-speaker-open=/g) || []).length, 2);
  assert.match(markup, /data-speaker-open="group-1"/);
  assert.doesNotMatch(markup, /Bedroom L/);
});

test("the pair's sheet lists each member with its own volume and offers Split pair, not Remove", async () => {
  const h = harness([PAIR, DEN]);
  await h.run("loadSpeakers()");
  h.run('openSpeakerSheet("group-1")');

  const members = h.element("#speaker-members-list").innerHTML;
  assert.match(members, /Bedroom L[\s\S]*value="20" data-speaker="speaker-1"/);
  assert.match(members, /Bedroom R[\s\S]*value="35" data-speaker="speaker-2"/);
  assert.equal(h.element("#speaker-members").hidden, false);
  assert.equal(h.element("#speaker-split").hidden, false);
  assert.equal(h.element("#speaker-split").textContent, "Split pair");
  assert.equal(h.element("#speaker-remove").hidden, true);
  assert.equal(h.element("#speaker-pair-form").hidden, true);
  assert.equal(h.element("#speaker-name-input").value, "Bedroom");
});

test("a single speaker's sheet offers Pair with the other single speakers, escaped", async () => {
  const solo = {...DEN, speaker_id: "speaker-4", name: "Kitchen"};
  const h = harness([PAIR, DEN, solo]);
  await h.run("loadSpeakers()");
  h.run('openSpeakerSheet("speaker-4")');

  assert.equal(h.element("#speaker-pair-form").hidden, false);
  assert.equal(
    h.element("#speaker-pair-select").innerHTML,
    '<option value="speaker-3">Den &lt;big&gt;</option>'
  );
  assert.equal(h.element("#speaker-split").hidden, true);
  assert.equal(h.element("#speaker-remove").hidden, false);
});

test("Pair asks the hub to pair with the chosen speaker, this speaker leading", async () => {
  const h = harness([PAIR, DEN, {...DEN, speaker_id: "speaker-4", name: "Kitchen"}]);
  await h.run("loadSpeakers()");
  h.run('openSpeakerSheet("speaker-4")');
  h.element("#speaker-pair-select").value = "speaker-3";
  const form = h.element("#speaker-pair-form");

  let prevented = false;
  await h.fire("submit", {target: {closest: selector => selector === "#speaker-pair-form" ? form : null}, preventDefault: () => { prevented = true; }});

  assert.equal(prevented, true);
  const post = h.requests.find(request => request.method === "POST");
  assert.equal(post.url, "/speakers/groups");
  assert.equal(post.headers["X-BEO-TOKEN"], "token");
  assert.deepEqual(JSON.parse(post.body), {kind: "pair", speaker_ids: ["speaker-4", "speaker-3"]});
});

test("Split pair deletes the group and a failure keeps the sheet open with the reason", async () => {
  const h = harness([PAIR]);
  await h.run("loadSpeakers()");
  h.run('openSpeakerSheet("group-1")');
  h.element("#speaker-sheet").open = true;

  await h.run("splitGroup()");
  const del = h.requests.find(request => request.method === "DELETE");
  assert.equal(del.url, "/speakers/groups/group-1");
  assert.equal(h.element("#speaker-sheet").open, false);

  const failing = harness([PAIR]);
  await failing.run("loadSpeakers()");
  failing.run('openSpeakerSheet("group-1")');
  failing.element("#speaker-sheet").open = true;
  failing.run("api = async () => { throw new Error('Group not found'); }");
  await failing.run("splitGroup()");
  assert.equal(failing.element("#speaker-sheet").open, true);
  assert.equal(failing.element("#speaker-sheet-status").textContent, "Could not split: Group not found");
});

test("the pair's sheet marks who leads and opens a member's own sheet with Details and Remove", async () => {
  const withHosts = {...PAIR, members: PAIR.members.map((m, i) => ({...m, host: `10.0.0.${4 + i}`, source: i ? "beolink" : "tidal"}))};
  const h = harness([withHosts, DEN]);
  await h.run("loadSpeakers()");
  h.run('openSpeakerSheet("group-1")');

  const rows = h.element("#speaker-members-list").innerHTML;
  assert.match(rows, /data-speaker-open="speaker-1"[\s\S]*Leads/);
  assert.match(rows, /data-speaker-open="speaker-2"[\s\S]*Follows/);

  h.run('openSpeakerSheet("speaker-2")');
  assert.equal(h.element("#speaker-sheet-title").textContent, "Bedroom R");
  assert.equal(h.element("#speaker-sheet-host").textContent, "10.0.0.5");
  assert.equal(h.element("#speaker-remove").hidden, false);
  assert.equal(h.element("#speaker-split").hidden, true);
  assert.equal(h.element("#speaker-pair-form").hidden, true);
  assert.equal(h.element("#speaker-details").hidden, false);
  assert.equal(h.element("#speaker-sheet-sub").textContent, "Following another speaker · in Bedroom");
});

test("a failed member volume change in the sheet shows its reason there and puts the slider back", async () => {
  const h = harness([PAIR]);
  await h.run("loadSpeakers()");
  h.run(`api = async url => {
    if (url.includes("/volume")) throw new Error("Speaker unreachable");
    return [${JSON.stringify(PAIR)}];
  }`);
  const slider = {
    dataset: {speaker: "speaker-2"}, value: "80", defaultValue: "35", disabled: false,
    closest: selector => (selector === "#speaker-sheet" ? {} : selector === "[data-speaker]" ? slider : null),
  };

  await h.fire("change", {target: slider});

  assert.equal(h.element("#speaker-sheet-status").textContent, "Could not update speaker volume: Speaker unreachable");
  assert.equal(slider.value, "35");
  assert.equal(h.element("#system-status").textContent, "");
});

test("the sheet says the first online member leads when the first listed one is off", async () => {
  const lOff = {...PAIR, members: [{...PAIR.members[0], online: false}, PAIR.members[1]]};
  const h = harness([lOff]);
  await h.run("loadSpeakers()");
  h.run('openSpeakerSheet("group-1")');

  const rows = h.element("#speaker-members-list").innerHTML;
  assert.match(rows, /Bedroom L<\/span>\s*<span class="row-sub">Offline/);
  assert.match(rows, /Bedroom R<\/span>\s*<span class="row-sub">Leads/);
});

// Saved room groups (VIVA-49, part room-groups): the Groups list, its sheet, Leave group and
// the Play on picker.
const KITCHEN = {...DEN, speaker_id: "speaker-4", name: "Kitchen", source: "beolink", following: "Downstairs"};
const DOWNSTAIRS = {
  speaker_id: "group-2", name: "Downstairs", online: true, kind: "group", source: "tidal",
  members: [
    {speaker_id: "speaker-3", name: "Den", online: true, volume: 10},
    {speaker_id: "speaker-4", name: "Kitchen", online: true, volume: 40},
    {speaker_id: "speaker-1", name: "Bedroom L", online: true, volume: 20},
  ],
};

test("Settings lists a group with its member names under Groups, not among the speakers", async () => {
  const h = harness([PAIR, DEN, KITCHEN, DOWNSTAIRS]);
  await h.run("loadSpeakers()");

  assert.doesNotMatch(h.element("#speakers").innerHTML, /data-speaker-open="group-2"/);
  const groups = h.element("#groups").innerHTML;
  assert.match(groups, /data-group-open="group-2"[\s\S]*Downstairs[\s\S]*Den, Kitchen, Bedroom L/);
});

test("a speaker that follows a group says Playing with it and its sheet offers Leave group", async () => {
  const h = harness([DEN, KITCHEN, DOWNSTAIRS]);
  await h.run("loadSpeakers()");
  assert.equal(h.run("speakerSubline(" + JSON.stringify(KITCHEN) + ")"), "Playing with Downstairs");

  h.run('openSpeakerSheet("speaker-4")');
  assert.equal(h.element("#speaker-follows").hidden, false);
  h.run('openSpeakerSheet("speaker-3")');
  assert.equal(h.element("#speaker-follows").hidden, true);
});

test("Leave group posts to the speaker's leave route", async () => {
  const h = harness([DEN, KITCHEN, DOWNSTAIRS]);
  await h.run("loadSpeakers()");
  h.run('openSpeakerSheet("speaker-4")');

  await h.run("leaveGroup()");

  const post = h.requests.find(request => request.method === "POST");
  assert.equal(post.url, "/speakers/speaker-4/leave");
  assert.equal(post.headers["X-BEO-TOKEN"], "token");
});

test("a new group saves its ticked speakers in tick order, a pair as its two speakers", async () => {
  const h = harness([PAIR, DEN, KITCHEN]);
  await h.run("loadSpeakers()");
  h.run("openGroupSheet()");
  h.element("#group-name-input").value = " Evening ";
  for (const id of ["speaker-4", "group-1", "speaker-3"]) {
    await h.fire("change", {target: {closest: selector => selector === "[data-group-choice]" ? {dataset: {groupChoice: id}, checked: true} : null}});
  }
  assert.match(h.element("#group-speaker-choices").innerHTML, /Kitchen<\/span>\s*<span class="row-sub">Leads/);

  await h.run("saveGroup()");

  const post = h.requests.find(request => request.method === "POST");
  assert.equal(post.url, "/speakers/groups");
  assert.deepEqual(JSON.parse(post.body), {
    kind: "group", name: "Evening", speaker_ids: ["speaker-4", "speaker-1", "speaker-2", "speaker-3"],
  });
});

test("a group needs a name and two speakers before it saves", async () => {
  const h = harness([DEN, KITCHEN]);
  await h.run("loadSpeakers()");
  h.run("openGroupSheet()");
  await h.run("saveGroup()");
  assert.equal(h.element("#group-sheet-status").textContent, "Enter a group name.");
  h.element("#group-name-input").value = "Solo";
  await h.run("saveGroup()");
  assert.equal(h.element("#group-sheet-status").textContent, "Tick at least two speakers.");
  assert.equal(h.requests.filter(request => request.method === "POST").length, 0);
});

test("an existing group's sheet ticks its members in its order, saves with PUT and can be deleted", async () => {
  const h = harness([PAIR, DEN, KITCHEN, DOWNSTAIRS]);
  await h.run("loadSpeakers()");
  h.run('openGroupSheet("group-2")');
  assert.equal(h.element("#group-delete").hidden, false);
  assert.equal(h.element("#group-name-input").value, "Downstairs");
  assert.equal(h.run("JSON.stringify(groupEdit.ticked)"), '["speaker-3","speaker-4"]');

  await h.run("saveGroup()");
  const put = h.requests.find(request => request.method === "PUT");
  assert.equal(put.url, "/speakers/groups/group-2");
  assert.deepEqual(JSON.parse(put.body), {name: "Downstairs", speaker_ids: ["speaker-3", "speaker-4"]});

  await h.run("deleteGroup()");
  assert.equal(h.requests.find(request => request.method === "DELETE").url, "/speakers/groups/group-2");
});

test("Play on lists the pair and the groups as Rooms with their speaker counts, then single speakers", () => {
  const h = harness([]);
  const markup = h.run(`playOnMarkup(${JSON.stringify([DEN, DOWNSTAIRS, PAIR, KITCHEN])}, value => String(value).replace(/</g, "&lt;"))`);
  assert.equal(
    markup,
    '<optgroup label="Rooms">' +
      '<option value="group-1" data-name="Bedroom">Bedroom · 2 speakers</option>' +
      '<option value="group-2" data-name="Downstairs">Downstairs · 3 speakers</option></optgroup>' +
      '<optgroup label="Speakers"><option value="speaker-3" data-name="Den &lt;big>">Den &lt;big></option>' +
      '<option value="speaker-4" data-name="Kitchen">Kitchen</option></optgroup>'
  );
});
