const sceneSheet = document.querySelector("#scene-sheet");
const sceneEditor = document.querySelector("#scene-editor");
const sceneEditorStatus = document.querySelector("#scene-editor-status");
const sceneGrid = document.querySelector("#scenes");
let savedScenes = [];
let sceneSpeakers = [];
let sceneHue = {paired: false, scenes: []};
let sceneScheduledRuns = {};
const SCENE_MAX_SCHEDULES = 4;
let editor = null;
let sceneHueGeneration = 0;
let sceneMusicGeneration = 0;
let sceneMusicItems = [];
let sceneMusicCursor = null;
let sceneMusicKind = "albums";

// ---- Plain-language helpers (pure, covered by tests) ----

// The API answers errors as {"detail": "..."} text; show only the sentence.
function plainError(error) {
  const text = String(error?.message ?? error ?? "").trim();
  try {
    const detail = JSON.parse(text).detail;
    if (typeof detail === "string") return detail;
  } catch { /* not JSON: use the text */ }
  return text || "Something went wrong";
}

// A stable dot colour per Hue room, because the hub does not report scene colours.
function sceneDotColor(name) {
  if (!name) return "var(--line)";
  let hash = 0;
  for (const character of name) hash = (hash * 31 + character.codePointAt(0)) % 360;
  return `hsl(${hash} 55% 52%)`;
}

// A scene saved on one speaker of a pair still belongs to the pair.
function sceneSpeakerHolds(speaker, speakerId) {
  return speaker.speaker_id === speakerId || (speaker.members || []).some(member => member.speaker_id === speakerId);
}

function sceneSpeakerName(speakerId) {
  const speaker = sceneSpeakers.find(item => sceneSpeakerHolds(item, speakerId));
  return speaker?.name || speakerId;
}

// Card line such as "Weekdays 7:00 AM"; describeHueDays and formatHueTime come from hue.js.
function sceneScheduleLine(schedules) {
  return schedules.map(item => `${describeHueDays(item.days)} ${formatHueTime(item.time)}`).join(", ");
}

function sceneFacts(scene, hue = sceneHue, lastRun = null) {
  const facts = [];
  if (scene.hue_scene_id) {
    const found = hue.scenes.find(item => item.id === scene.hue_scene_id);
    facts.push(found
      ? {kind: "lights", text: found.group_name ? `${found.name} · ${found.group_name}` : found.name,
         color: sceneDotColor(found.group_name || found.name)}
      : {kind: "lights", text: hue.paired ? "Hue scene not found" : "Hue scene", color: sceneDotColor("")});
  }
  if (scene.music) {
    facts.push({kind: "music", text: `${scene.music.title} · ${sceneSpeakerName(scene.music.speaker_id)}`});
  }
  if (scene.actions.length) {
    facts.push({
      kind: "speakers",
      text: scene.actions.map(action => {
        const name = sceneSpeakerName(action.speaker_id);
        return action.volume == null ? name : `${name} ${action.volume}%`;
      }).join(", ")
    });
  }
  const schedule = sceneScheduleLine(scene.schedules || []);
  if (schedule) facts.push({kind: "schedule", text: schedule});
  if (lastRun?.status === "error") {
    const outcome = lastRun.results?.length ? describeSceneOutcome(lastRun.results) : null;
    facts.push({kind: "schedule-error",
      text: `Scheduled run failed: ${outcome?.text || lastRun.message || "something went wrong"}`});
  }
  return facts;
}

// The apply endpoint answers 200 with one result per part; say what went wrong in plain words.
function describeSceneOutcome(results, nameOf = sceneSpeakerName) {
  if (!results.length) return {ok: false, text: "Nothing to start: this scene has no lights, music or speakers."};
  const problems = results.filter(result => !["ok", "skipped"].includes(result.status)).map(result => {
    const who = result.hue_scene_id ? "The lights"
      : result.music_speaker_id ? nameOf(result.music_speaker_id) : nameOf(result.speaker_id);
    if (result.status === "offline") return `${who} is offline`;
    return result.message ? `${who} failed: ${result.message}` : `${who} did not respond`;
  });
  return problems.length ? {ok: false, text: problems.join(". ")} : {ok: true, text: "Started"};
}

// Builds the /scenes payload from the editor; keeps every field the editor does not show.
function buildScenePayload(state, name, now = new Date().toISOString()) {
  const trimmed = name.trim();
  const id = state.scene?.id || trimmed.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!trimmed || !id) return {error: "Enter a scene name containing a letter or number."};
  const included = state.rows.filter(row => row.included);
  let music = null;
  if (state.music) {
    const speakerId = state.music.speaker_id || included[0]?.speaker_id;
    if (!speakerId) return {error: "Include a speaker to play the music on."};
    music = {kind: state.music.kind, speaker_id: speakerId,
      collection_id: state.music.collection_id, title: state.music.title};
  }
  if (!included.length && !state.hueSceneId && !music) {
    return {error: "Choose lights, music or a speaker for this scene."};
  }
  const schedules = (state.schedules || []).map(item => ({
    time: item.time, days: [...item.days].sort()}));
  if (schedules.some(item => !item.time)) return {error: "Enter a time for each scheduled start."};
  if (schedules.some(item => !item.days.length)) return {error: "Choose at least one day for each scheduled start."};
  const actions = included.map(row => ({...row.original, speaker_id: row.speaker_id, volume: row.volume}));
  return {
    id,
    scene: {...state.scene, id, name: trimmed, created_at: state.scene?.created_at || now, updated_at: now,
      actions, hue_scene_id: state.hueSceneId || null, music, schedules}
  };
}

function showSceneResult(element, text, isError = false) {
  element.textContent = text;
  element.classList.toggle("is-error", isError);
  clearTimeout(element.resultTimer);
  element.resultTimer = setTimeout(() => { element.textContent = ""; }, isError ? 8000 : 3500);
}

// ---- List ----

function renderFact(fact) {
  const icon = fact.kind === "lights"
    ? `<span class="fact-dot" style="background:${fact.color}"></span>`
    : `<span class="fact-icon fact-${fact.kind}" aria-hidden="true"></span>`;
  return `<li>${icon}<span>${escapeMarkup(fact.text)}</span></li>`;
}

function renderScenes() {
  sceneGrid.innerHTML = savedScenes.map(scene => {
    const id = escapeMarkup(scene.id);
    return `
      <article class="scene-card" data-scene-card="${id}">
        <header class="scene-card-head">
          <h2>${escapeMarkup(scene.name)}</h2>
          <button type="button" class="icon-button star-button" data-scene-favorite="${id}"
            aria-pressed="${scene.favorite ? "true" : "false"}"
            aria-label="${scene.favorite ? "Remove from favorites" : "Add to favorites"}"></button>
          <div class="scene-menu-wrap">
            <button type="button" class="icon-button menu-button" data-scene-menu="${id}"
              aria-haspopup="menu" aria-expanded="false" aria-label="More for ${escapeMarkup(scene.name)}"></button>
            <div class="scene-menu" role="menu" hidden>
              <button type="button" role="menuitem" data-scene-edit="${id}">Edit</button>
              <button type="button" role="menuitem" class="is-danger" data-scene-delete="${id}">Delete</button>
            </div>
          </div>
        </header>
        <ul class="scene-facts">${sceneFacts(scene, sceneHue, sceneScheduledRuns[scene.id]).map(renderFact).join("")}</ul>
        <footer class="scene-card-foot">
          <button type="button" class="start-button" data-apply="${id}">Start</button>
          <p class="scene-result" data-scene-result role="status"></p>
        </footer>
      </article>`;
  }).join("") || `<p class="scenes-empty">No scenes yet. Choose New scene to make your first one.</p>`;
}

async function loadSceneContext() {
  const [speakers, hue, runs] = await Promise.allSettled(
    [api("/speakers"), loadHueScenes(), api("/scenes/scheduled-runs")]);
  if (speakers.status === "fulfilled") sceneSpeakers = speakers.value;
  if (runs.status === "fulfilled") sceneScheduledRuns = runs.value;
  if (hue.status === "fulfilled") sceneHue = hue.value;
}

async function loadHueScenes() {
  const status = await api("/hue/status");
  return {paired: Boolean(status.paired), scenes: status.paired ? (await api("/hue/resources")).scenes : []};
}

async function loadScenes() {
  try {
    savedScenes = await api("/scenes");
    renderScenes();
  } catch (error) {
    scenesStatus.textContent = `Could not load scenes: ${plainError(error)}`;
    return false;
  }
  loadSceneContext().then(renderScenes);
  return true;
}

// ---- Editor sheet ----

function renderSceneHueChips() {
  const container = document.querySelector("#scene-hue-chips");
  const status = document.querySelector("#scene-hue-status");
  const scenes = [...sceneHue.scenes];
  if (editor.hueSceneId && !scenes.some(scene => scene.id === editor.hueSceneId)) {
    scenes.push({id: editor.hueSceneId, name: "Saved Hue scene (not found)", group_name: "Not found"});
  }
  const rooms = new Map();
  for (const scene of scenes) {
    const room = scene.group_name || "Other";
    rooms.set(room, [...(rooms.get(room) || []), scene]);
  }
  container.innerHTML = [...rooms].map(([room, items]) => `
    <div class="chip-group">
      <p class="chip-room"><span class="fact-dot" style="background:${sceneDotColor(room)}"></span>${escapeMarkup(room)}</p>
      <div class="chips">${items.map(scene => `
        <button type="button" class="chip" data-hue-chip="${escapeMarkup(scene.id)}"
          aria-pressed="${scene.id === editor.hueSceneId ? "true" : "false"}">${escapeMarkup(scene.name)}</button>`).join("")}
      </div>
    </div>`).join("");
  status.textContent = !sceneHue.paired
    ? "Connect a Hue bridge on the Lights page to choose a scene."
    : scenes.length ? "None selected keeps the lights as they are." : "No Hue scenes found. Create one in the Hue app.";
}

async function loadSceneHueChips() {
  const generation = ++sceneHueGeneration;
  document.querySelector("#scene-hue-status").textContent = "Loading Hue scenes...";
  try {
    const hue = await loadHueScenes();
    if (generation !== sceneHueGeneration) return;
    sceneHue = hue;
  } catch (error) {
    if (generation !== sceneHueGeneration) return;
    renderSceneHueChips();
    document.querySelector("#scene-hue-status").textContent =
      `Could not load Hue scenes: ${plainError(error)}. Any saved choice is kept.`;
    return;
  }
  renderSceneHueChips();
}

function renderSceneMusicChoice() {
  const container = document.querySelector("#scene-music-choice");
  const music = editor.music;
  if (!music) {
    container.innerHTML = `
      <div class="music-choice is-empty">
        <p>Keeps whatever is playing now.</p>
        <button type="button" class="outline-button" data-music-open>Choose music</button>
      </div>`;
    return;
  }
  const art = music.artwork_url
    ? `<img src="${escapeMarkup(music.artwork_url)}" alt="">`
    : `<span class="art-placeholder" aria-hidden="true"></span>`;
  container.innerHTML = `
    <div class="music-choice">
      <div class="music-art">${art}</div>
      <div class="music-text">
        <strong>${escapeMarkup(music.title)}</strong>
        <span>${music.kind === "playlists" ? "Playlist" : "Album"}${music.artist ? ` · ${escapeMarkup(music.artist)}` : ""}</span>
      </div>
      <button type="button" class="outline-button" data-music-open>Change</button>
      <button type="button" class="text-button" data-music-remove>Remove</button>
    </div>`;
}

function speakerRowMarkup(row) {
  const id = escapeMarkup(row.speaker_id);
  return `
    <div class="speaker-row" data-speaker-row="${id}">
      <label class="switch-row">
        <input type="checkbox" class="switch" data-speaker-include ${row.included ? "checked" : ""}>
        <span>${escapeMarkup(row.name)}</span>
      </label>
      <div class="slider-row">
        <input type="range" min="0" max="100" step="1" data-speaker-volume
          aria-label="Volume for ${escapeMarkup(row.name)}"
          value="${row.volume ?? 30}" ${row.included ? "" : "disabled"}>
        <output>${row.volume == null ? "As is" : `${row.volume}%`}</output>
      </div>
    </div>`;
}

function renderSceneSpeakerRows() {
  document.querySelector("#scene-speaker-rows").innerHTML = editor.rows.length
    ? editor.rows.map(speakerRowMarkup).join("")
    : `<p class="sheet-hint">No speakers found. Add one on the Settings page.</p>`;
  const online = sceneSpeakers.filter(speaker => speaker.online !== false);
  const row = document.querySelector("#scene-capture-row");
  const select = document.querySelector("#scene-capture-speaker");
  row.hidden = Boolean(editor.scene) || !online.length;
  select.hidden = online.length < 2;
  select.innerHTML = online.map(speaker =>
    `<option value="${escapeMarkup(speaker.speaker_id)}">${escapeMarkup(speaker.name || speaker.speaker_id)}</option>`).join("");
}

function sceneScheduleSentence(item) {
  return `${describeHueDays(item.days)} at ${formatHueTime(item.time)}`;
}

function renderSceneSchedules() {
  const rows = editor.schedules.map((item, index) => `
    <div class="schedule-row" data-schedule-row="${index}">
      <p class="schedule-sentence" data-schedule-sentence>${escapeMarkup(sceneScheduleSentence(item))}</p>
      <label class="schedule-time">Time
        <input type="time" data-schedule-time value="${escapeMarkup(item.time)}" required></label>
      <div class="chips schedule-days" role="group" aria-label="Days">
        ${HUE_DAY_LABELS.map((label, day) => `
          <button type="button" class="chip" data-schedule-day="${day}"
            aria-pressed="${item.days.includes(day) ? "true" : "false"}">${label}</button>`).join("")}
      </div>
      <button type="button" class="text-button is-danger" data-schedule-remove>Remove</button>
    </div>`).join("");
  document.querySelector("#scene-schedule-rows").innerHTML = rows;
  document.querySelector("#scene-schedule-add").hidden = editor.schedules.length >= SCENE_MAX_SCHEDULES;
}

function sceneEditorRows(scene) {
  const rows = sceneSpeakers.map(speaker => {
    const action = scene?.actions.find(item => sceneSpeakerHolds(speaker, item.speaker_id));
    return {speaker_id: speaker.speaker_id, name: speaker.name || speaker.speaker_id,
      included: Boolean(action), volume: action?.volume ?? null, original: action || {}};
  });
  for (const action of scene?.actions || []) {
    if (!sceneSpeakers.some(speaker => sceneSpeakerHolds(speaker, action.speaker_id))) {
      rows.push({speaker_id: action.speaker_id, name: `${action.speaker_id} (not configured)`,
        included: true, volume: action.volume ?? null, original: action});
    }
  }
  return rows;
}

function showSceneEditorView(view) {
  document.querySelector("#scene-editor-main").hidden = view !== "main";
  document.querySelector("#scene-editor-music").hidden = view !== "music";
}

async function openSceneEditor(scene = null) {
  try {
    sceneSpeakers = await api("/speakers");
  } catch (error) {
    scenesStatus.textContent = `Could not load speakers: ${plainError(error)}`;
    return;
  }
  editor = {
    scene, hueSceneId: scene?.hue_scene_id || "", rows: sceneEditorRows(scene),
    music: scene?.music ? {...scene.music} : null,
    schedules: (scene?.schedules || []).map(item => ({...item, days: [...item.days]}))
  };
  document.querySelector("#scene-editor-title").textContent = scene ? "Edit scene" : "New scene";
  sceneEditorStatus.textContent = "";
  sceneEditor.elements.name.value = scene?.name || "";
  showSceneEditorView("main");
  renderSceneHueChips();
  renderSceneMusicChoice();
  renderSceneSpeakerRows();
  renderSceneSchedules();
  if (!sceneSheet.open) sceneSheet.showModal();
  sceneSheet.scrollTop = 0;
  loadSceneHueChips();
  if (editor.music) findSceneMusicArtwork();
}

function closeSceneEditor() {
  sceneHueGeneration += 1;
  sceneMusicGeneration += 1;
  if (sceneSheet.open) sceneSheet.close();
}

// Saved scenes keep only the music id and title, so look the artwork up in the saved library.
async function findSceneMusicArtwork() {
  const music = editor.music;
  try {
    const result = await api(`/tidal/library/${encodeURIComponent(music.kind)}`);
    const match = result.items.find(item => item.id === music.collection_id);
    if (match && editor?.music === music) {
      music.artwork_url = match.artwork_url;
      music.artist = match.artist;
      renderSceneMusicChoice();
    }
  } catch { /* the saved choice still shows without artwork */ }
}

// ---- Music picker ----

function renderSceneMusicResults() {
  document.querySelector("#scene-music-results").innerHTML = sceneMusicItems.map(item => `
    <button type="button" class="music-item" data-music-pick="${escapeMarkup(item.id)}">
      <span class="music-art">${item.artwork_url
        ? `<img src="${escapeMarkup(item.artwork_url)}" alt="" loading="lazy">`
        : `<span class="art-placeholder" aria-hidden="true"></span>`}</span>
      <span class="music-text"><strong>${escapeMarkup(item.title)}</strong>
        <span>${escapeMarkup(item.artist || (sceneMusicKind === "playlists" ? "Playlist" : "Album"))}</span></span>
    </button>`).join("");
  document.querySelector("#scene-music-more").hidden = !sceneMusicCursor;
}

async function loadSceneMusic({more = false} = {}) {
  const kind = sceneMusicKind;
  const query = document.querySelector("#scene-music-query").value.trim();
  const status = document.querySelector("#scene-music-status");
  const generation = ++sceneMusicGeneration;
  if (!more) {
    sceneMusicItems = [];
    sceneMusicCursor = null;
    renderSceneMusicResults();
  }
  status.textContent = query ? "Searching Tidal..." : "Loading saved music...";
  try {
    const path = query
      ? `/tidal/search?${new URLSearchParams({q: query, kind})}`
      : `/tidal/library/${encodeURIComponent(kind)}${more ? `?cursor=${encodeURIComponent(sceneMusicCursor)}` : ""}`;
    const result = await api(path);
    if (generation !== sceneMusicGeneration) return;
    const items = query ? result[kind] : result.items;
    sceneMusicItems = more ? [...sceneMusicItems, ...items] : items;
    sceneMusicCursor = query ? null : result.next_cursor;
    renderSceneMusicResults();
    status.textContent = sceneMusicItems.length ? "" : query ? "No matching music found." : "No saved music found. Search to find some.";
  } catch (error) {
    if (generation !== sceneMusicGeneration) return;
    status.textContent = `Could not load music: ${plainError(error)}`;
  }
}

function openSceneMusicPicker() {
  showSceneEditorView("music");
  document.querySelector("#scene-music-query").value = "";
  setSceneMusicKind(editor.music?.kind || "albums");
}

function setSceneMusicKind(kind) {
  sceneMusicKind = kind;
  for (const button of document.querySelectorAll("[data-music-kind]")) {
    button.setAttribute("aria-pressed", button.dataset.musicKind === kind ? "true" : "false");
  }
  loadSceneMusic();
}

function pickSceneMusic(id) {
  const item = sceneMusicItems.find(candidate => candidate.id === id);
  if (!item) return;
  editor.music = {
    kind: sceneMusicKind, speaker_id: editor.music?.speaker_id || "",
    collection_id: item.id, title: item.title, artist: item.artist, artwork_url: item.artwork_url
  };
  sceneMusicGeneration += 1;
  renderSceneMusicChoice();
  showSceneEditorView("main");
}

// ---- Editor events ----

document.querySelector("#scene-new").addEventListener("click", () => openSceneEditor());
document.querySelector("#scene-editor-cancel").addEventListener("click", closeSceneEditor);
sceneSheet.addEventListener("close", () => {
  sceneHueGeneration += 1;
  sceneMusicGeneration += 1;
});

document.querySelector("#scene-hue-chips").addEventListener("click", event => {
  const chip = event.target.closest("[data-hue-chip]");
  if (!chip) return;
  editor.hueSceneId = editor.hueSceneId === chip.dataset.hueChip ? "" : chip.dataset.hueChip;
  renderSceneHueChips();
});

document.querySelector("#scene-music-choice").addEventListener("click", event => {
  if (event.target.closest("[data-music-open]")) openSceneMusicPicker();
  if (event.target.closest("[data-music-remove]")) {
    editor.music = null;
    renderSceneMusicChoice();
  }
});
document.querySelector("#scene-music-back").addEventListener("click", () => {
  sceneMusicGeneration += 1;
  showSceneEditorView("main");
});
document.querySelector("#scene-editor-music").addEventListener("click", event => {
  const kind = event.target.closest("[data-music-kind]");
  if (kind) setSceneMusicKind(kind.dataset.musicKind);
  const pick = event.target.closest("[data-music-pick]");
  if (pick) pickSceneMusic(pick.dataset.musicPick);
});
document.querySelector("#scene-music-more").addEventListener("click", () => loadSceneMusic({more: true}));
document.querySelector("#scene-music-query").addEventListener("keydown", event => {
  if (event.key === "Enter") {
    event.preventDefault();
    loadSceneMusic();
  }
});
document.querySelector("#scene-music-query").addEventListener("search", () => {
  if (!document.querySelector("#scene-music-query").value) loadSceneMusic();
});

document.querySelector("#scene-speaker-rows").addEventListener("input", event => {
  const rowElement = event.target.closest("[data-speaker-row]");
  if (!rowElement) return;
  const row = editor.rows.find(item => item.speaker_id === rowElement.dataset.speakerRow);
  const slider = rowElement.querySelector("[data-speaker-volume]");
  if (event.target.matches("[data-speaker-include]")) {
    row.included = event.target.checked;
    slider.disabled = !row.included;
  } else if (event.target === slider) {
    row.volume = Number(slider.value);
    rowElement.querySelector("output").textContent = `${row.volume}%`;
  }
});

const sceneScheduleRows = document.querySelector("#scene-schedule-rows");
document.querySelector("#scene-schedule-add").addEventListener("click", () => {
  if (editor.schedules.length >= SCENE_MAX_SCHEDULES) return;
  editor.schedules.push({time: "07:00", days: [0, 1, 2, 3, 4]});
  renderSceneSchedules();
});
sceneScheduleRows.addEventListener("click", event => {
  const rowElement = event.target.closest("[data-schedule-row]");
  if (!rowElement) return;
  const index = Number(rowElement.dataset.scheduleRow);
  const item = editor.schedules[index];
  const day = event.target.closest("[data-schedule-day]");
  if (day) {
    const value = Number(day.dataset.scheduleDay);
    item.days = item.days.includes(value) ? item.days.filter(other => other !== value) : [...item.days, value].sort();
    day.setAttribute("aria-pressed", item.days.includes(value) ? "true" : "false");
    rowElement.querySelector("[data-schedule-sentence]").textContent = sceneScheduleSentence(item);
  } else if (event.target.closest("[data-schedule-remove]")) {
    editor.schedules.splice(index, 1);
    renderSceneSchedules();
  }
});
sceneScheduleRows.addEventListener("change", event => {
  const rowElement = event.target.closest("[data-schedule-row]");
  if (!rowElement || !event.target.matches("[data-schedule-time]")) return;
  if (!event.target.value) return;
  const item = editor.schedules[Number(rowElement.dataset.scheduleRow)];
  item.time = event.target.value;
  rowElement.querySelector("[data-schedule-sentence]").textContent = sceneScheduleSentence(item);
});

document.querySelector("#scene-capture").addEventListener("click", async event => {
  const token = await requestAccessCode();
  if (!token) return;
  const name = sceneEditor.elements.name.value.trim();
  if (!name) {
    sceneEditorStatus.textContent = "Enter a name first, then start from what is playing.";
    return;
  }
  const select = document.querySelector("#scene-capture-speaker");
  const speakerId = select.value;
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const params = new URLSearchParams({name, speaker_id: speakerId});
    const scene = await api(`/scenes/capture?${params}`, {method: "POST", headers: {"X-BEO-TOKEN": token}});
    editor.scene = scene;
    const action = scene.actions[0];
    const row = editor.rows.find(item => item.speaker_id === action.speaker_id);
    if (row) Object.assign(row, {included: true, volume: action.volume ?? null, original: action});
    document.querySelector("#scene-editor-title").textContent = "Edit scene";
    renderSceneSpeakerRows();
    sceneEditorStatus.textContent = `Took ${sceneSpeakerName(speakerId)}'s volume and source. The scene is saved; keep editing or press Save.`;
    loadScenes();
  } catch (error) {
    sceneEditorStatus.textContent = `Could not start from what is playing: ${plainError(error)}`;
  } finally {
    button.disabled = false;
  }
});

sceneEditor.addEventListener("submit", async event => {
  event.preventDefault();
  const token = await requestAccessCode();
  if (!token) return;
  const built = buildScenePayload(editor, sceneEditor.elements.name.value);
  if (built.error) {
    sceneEditorStatus.textContent = built.error;
    return;
  }
  const button = sceneEditor.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    await api(editor.scene ? `/scenes/${encodeURIComponent(built.id)}` : "/scenes", {
      method: editor.scene ? "PUT" : "POST",
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      body: JSON.stringify(built.scene)
    });
    closeSceneEditor();
    scenesStatus.textContent = "";
    await loadScenes();
  } catch (error) {
    sceneEditorStatus.textContent = `Could not save scene: ${plainError(error)}`;
  } finally {
    button.disabled = false;
  }
});

// ---- Card events ----

function closeSceneMenus() {
  for (const menu of sceneGrid.querySelectorAll(".scene-menu")) menu.hidden = true;
  for (const button of sceneGrid.querySelectorAll("[data-scene-menu]")) button.setAttribute("aria-expanded", "false");
}
document.addEventListener("click", event => {
  if (!event.target.closest(".scene-menu-wrap")) closeSceneMenus();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") closeSceneMenus();
});

sceneGrid.addEventListener("click", async event => {
  const menuButton = event.target.closest("[data-scene-menu]");
  if (menuButton) {
    const menu = menuButton.nextElementSibling;
    const open = menu.hidden;
    closeSceneMenus();
    menu.hidden = !open;
    menuButton.setAttribute("aria-expanded", open ? "true" : "false");
    return;
  }
  const favorite = event.target.closest("[data-scene-favorite]");
  if (favorite) {
    const token = await requestAccessCode();
    if (!token) return;
    favorite.disabled = true;
    try {
      await api(`/scenes/${encodeURIComponent(favorite.dataset.sceneFavorite)}/favorite`, {
        method: "PUT",
        headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
        body: JSON.stringify({favorite: favorite.getAttribute("aria-pressed") !== "true"})
      });
      scenesStatus.textContent = "";
      await loadScenes();
    } catch (error) {
      scenesStatus.textContent = `Could not update favorite: ${plainError(error)}`;
      favorite.disabled = false;
    }
    return;
  }
  const edit = event.target.closest("[data-scene-edit]");
  if (edit) {
    closeSceneMenus();
    const scene = savedScenes.find(item => item.id === edit.dataset.sceneEdit);
    if (scene) await openSceneEditor(scene);
    return;
  }
  const remove = event.target.closest("[data-scene-delete]");
  if (!remove) return;
  closeSceneMenus();
  const token = await requestAccessCode();
  if (!token) return;
  const scene = savedScenes.find(item => item.id === remove.dataset.sceneDelete);
  if (!scene || !window.confirm(`Delete "${scene.name}"?`)) return;
  try {
    await api(`/scenes/${encodeURIComponent(scene.id)}`, {method: "DELETE", headers: {"X-BEO-TOKEN": token}});
    scenesStatus.textContent = "";
    await loadScenes();
  } catch (error) {
    scenesStatus.textContent = `Could not delete scene: ${plainError(error)}`;
  }
});

loadScenes();
