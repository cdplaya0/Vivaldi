"use strict";
// A stand-in hub for browser tests: it serves the real web files and answers the hub's read
// routes with one household's state, shaped as the hub's own routes return it. Writes and routes
// it does not know answer 404, which the pages already handle.
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const {WEB_DIR} = require("./load_frontend");

const member = (speaker_id, name, host, volume, source = null) =>
  ({speaker_id, name, host, online: true, source, volume});

// A stereo pair, a room group, two single speakers and one that is off, as /speakers lists them:
// the pair's own speakers appear only inside it.
const SPEAKERS = [
  {speaker_id: "group-1", host: "192.168.1.42", online: true, name: "Bedroom", volume: 24, source: null,
    kind: "pair", following: null,
    members: [member("speaker-3", "Bedroom L", "192.168.1.42", 24), member("speaker-4", "Bedroom R", "192.168.1.43", 24)]},
  {speaker_id: "group-2", host: "192.168.1.40", online: true, name: "Downstairs", volume: 32, source: "tidal",
    kind: "group", following: null,
    members: [member("speaker-1", "Living room Balance", "192.168.1.40", 32, "tidal"),
      member("speaker-2", "Kitchen Level", "192.168.1.41", 20)]},
  {speaker_id: "speaker-1", host: "192.168.1.40", online: true, name: "Living room Balance", volume: 32,
    source: "tidal", kind: "speaker", members: [], following: null},
  {speaker_id: "speaker-2", host: "192.168.1.41", online: true, name: "Kitchen Level", volume: 20,
    source: null, kind: "speaker", members: [], following: "Downstairs"},
  {speaker_id: "speaker-5", host: "192.168.1.44", online: false, name: "Study Emerge", volume: null,
    source: null, kind: "speaker", members: [], following: null},
];

const SCENES = [
  {id: "evening", name: "Evening", created_at: "2026-12-20T18:02:11Z", updated_at: "2026-12-28T19:40:03Z",
    favorite: true, hue_scene_id: "7f3c2a10-5b1e-4c61-9d7e-2f0a8b6c4d11",
    music: {speaker_id: "speaker-1", kind: "playlists", collection_id: "4b0f7d2e-1c3a-4e55-8a9b-6d2f1e0c7a35",
      title: "Sunday Jazz"},
    actions: [{speaker_id: "speaker-1", volume: 30, source: null, sound: null, grouping: null, fade_seconds: 0}],
    schedules: [{time: "19:00", days: [0, 1, 2, 3, 4]}]},
  {id: "morning", name: "Morning", created_at: "2026-12-21T07:15:40Z", updated_at: "2026-12-21T07:15:40Z",
    favorite: false, hue_scene_id: null, music: null,
    actions: [{speaker_id: "speaker-2", volume: 18, source: null, sound: null, grouping: null, fade_seconds: 0}],
    schedules: []},
];

const HUE_SCENES = [
  {id: "7f3c2a10-5b1e-4c61-9d7e-2f0a8b6c4d11", name: "Relax", group_name: "Living room"},
  {id: "c2d9e4f1-8a3b-4f7c-b6d5-1e9a0f2c3b48", name: "Dimmed", group_name: "Living room"},
  {id: "a81b5c3d-2e4f-4a6b-9c8d-7e0f1a2b3c59", name: "Concentrate", group_name: "Kitchen"},
];

const ROUTES = {
  "/speakers": SPEAKERS,
  "/scenes": SCENES,
  "/scenes/scheduled-runs": {},
  "/tidal/status": {configured: true, connected: true, account_actions_enabled: true},
  "/tidal/library/albums": {next_cursor: null, items: [
    {id: "1234567", kind: "albums", title: "Kind of Blue", track_count: 5, artwork_url: null, artist: "Miles Davis"}]},
  "/tidal/library/playlists": {next_cursor: null, items: [
    {id: "4b0f7d2e-1c3a-4e55-8a9b-6d2f1e0c7a35", kind: "playlists", title: "Sunday Jazz", track_count: 42,
      artwork_url: null, artist: "Slow records for the morning"}]},
  "/tidal/library/artists": {next_cursor: null, items: [
    {id: "3520", kind: "artists", title: "Miles Davis", track_count: null, artwork_url: null, artist: ""}]},
  "/tidal/playlists": {playlists: [
    {id: "4b0f7d2e-1c3a-4e55-8a9b-6d2f1e0c7a35", name: "Sunday Jazz", description: "Slow records for the morning"},
    {id: "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b", name: "Dinner", description: ""}]},
  "/hue/status": {paired: true, bridge_host: "192.168.1.20",
    sync: {enabled: true, speaker_id: "speaker-1", targets: [{type: "grouped_light", id: "5d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f40",
      name: "Living room"}], brightness: 80, transition_ms: 2000, pulse: false, pulse_depth: 40, rotate: false,
    rotate_seconds: 20},
    last_palette: ["#3a5a8c", "#c9a227", "#8c3a3a"], last_track: "So What", bpm: null,
    triggers: {stop_scene_id: HUE_SCENES[0].id, stop_scene_name: "Relax", stop_delay_seconds: 120,
      schedule: [{time: "18:30", scene_id: HUE_SCENES[1].id, scene_name: "Dimmed", days: [0, 1, 2, 3, 4]}]},
    last_trigger: null, last_error: null},
  "/hue/resources": {
    lights: [{id: "e1f2a3b4-c5d6-4e7f-8a9b-0c1d2e3f4a51", name: "Floor lamp", on: true, supports_color: true}],
    rooms: [{id: "b7c8d9e0-f1a2-4b3c-9d4e-5f6a7b8c9d02", grouped_light_id: "5d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f40",
      name: "Living room", light_count: 3}],
    zones: [],
    scenes: HUE_SCENES},
};

const nowPlaying = speaker_id => ({speaker_id, online: true, source: "tidal", state: "playing", title: "So What",
  artist: "Miles Davis", album: "Kind of Blue", source_internal_id: "1234568", queue_id: "1",
  artwork_url: null, position_ms: 74000, duration_ms: 562000, volume: 32});

const track = (id, title, duration_ms) => ({id, title, artist: "Miles Davis", album: "Kind of Blue", duration_ms,
  explicit: false, artwork_url: null, uri: `tidal://track/${id}`});

const upNext = speaker_id => ({speaker_id, current_found: true, current_track_id: "1234568", editable: true,
  current_queue_id: "1", upcoming_total: 2, keep_limit: 100, truncated: false,
  items: [
    {queue_id: "2", source: "tidal", source_internal_id: "1234569", track: track("1234569", "Freddie Freeloader", 589000)},
    {queue_id: "3", source: "tidal", source_internal_id: "1234570", track: track("1234570", "Blue in Green", 337000)}],
  repeat: "none", shuffle: false});

// The hub before a Hue bridge is connected: /hue/status reports defaults and /hue/resources fails.
const NO_BRIDGE = {
  "/hue/status": {paired: false, bridge_host: null,
    sync: {enabled: false, speaker_id: null, targets: [], brightness: 80, transition_ms: 2000, pulse: false,
      pulse_depth: 40, rotate: false, rotate_seconds: 20},
    last_palette: [], last_track: null, bpm: null,
    triggers: {stop_scene_id: null, stop_scene_name: "", stop_delay_seconds: 120, schedule: []},
    last_trigger: null, last_error: null},
  "/hue/resources": undefined,
};

function apiResponse(pathname, routes) {
  if (pathname in routes) return routes[pathname];
  let match = pathname.match(/^\/speakers\/([^/]+)\/tidal$/);
  if (match) return nowPlaying(decodeURIComponent(match[1]));
  match = pathname.match(/^\/speakers\/([^/]+)\/playback\/queue$/);
  if (match) return upNext(decodeURIComponent(match[1]));
  match = pathname.match(/^\/speakers\/([^/]+)\/playback\/repeat$/);
  if (match) return {speaker_id: decodeURIComponent(match[1]), repeat: "none"};
  if (/^\/speakers\/[^/]+\/sleep-timer$/.test(pathname)) return null;
  return undefined;
}

const TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png",
  ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json"};

function staticFile(pathname) {
  const name = pathname === "/" ? "index.html" : pathname.startsWith("/static/") ? pathname.slice(8) : null;
  if (name === null) return null;
  const file = path.resolve(WEB_DIR, name);
  if (!file.startsWith(path.resolve(WEB_DIR) + path.sep) || !fs.existsSync(file)) return null;
  return file;
}

function startStandInHub({huePaired = true} = {}) {
  const routes = huePaired ? ROUTES : {...ROUTES, ...NO_BRIDGE};
  const server = http.createServer((request, response) => {
    const {pathname} = new URL(request.url, "http://hub");
    const file = request.method === "GET" ? staticFile(pathname) : null;
    if (file) {
      response.writeHead(200, {"content-type": TYPES[path.extname(file)] || "application/octet-stream"});
      response.end(fs.readFileSync(file));
      return;
    }
    const body = request.method === "GET" ? apiResponse(pathname, routes) : undefined;
    if (body === undefined) {
      response.writeHead(404, {"content-type": "application/json"});
      response.end(JSON.stringify({detail: "Not Found"}));
      return;
    }
    response.writeHead(200, {"content-type": "application/json"});
    response.end(JSON.stringify(body));
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve({
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(done => server.close(done)),
  })));
}

module.exports = {startStandInHub};
