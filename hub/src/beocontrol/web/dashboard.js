const favoriteScenes = document.querySelector("#favorite-scenes");
const favoritesStatus = document.querySelector("#favorites-status");
const musicSleepForm = document.querySelector("#music-sleep-form");
const musicSleepSpeaker = document.querySelector("#music-sleep-speaker");
const musicSleepMinutes = document.querySelector("#music-sleep-minutes");
const musicSleepCancel = document.querySelector("#music-sleep-cancel");
const musicSleepStatus = document.querySelector("#music-sleep-status");
const musicSleepLabel = document.querySelector("#open-sleep-label");
const musicSleepDialog = document.querySelector("#sleep-dialog");
let favoritesGeneration = 0;
let healthGeneration = 0;
let timerGeneration = 0;
let timerSaving = false;
let musicTimerActive = false;

function sceneRooms(scene, speakers) {
  // A scene saved on one speaker of a pair still names the pair.
  const names = new Map(speakers.flatMap(speaker => [speaker, ...(speaker.members || [])]
    .map(entry => [entry.speaker_id, speaker.name || speaker.speaker_id])));
  const ids = scene.actions.map(action => action.speaker_id);
  if (scene.music) ids.push(scene.music.speaker_id);
  const rooms = [...new Set(ids.map(id => names.get(id) || id))];
  if (scene.hue_scene_id) rooms.push("Lights");
  return rooms.join(", ");
}

function shelfItem(kind, item) {
  const sub = kind === "albums" ? item.artist : item.description;
  const art = item.artwork_url
    ? `<img src="${escapeMarkup(item.artwork_url)}" alt="" loading="lazy">`
    : "";
  return `
    <button type="button" class="shelf-item" data-dashboard-kind="${escapeMarkup(kind)}"
      data-dashboard-id="${escapeMarkup(item.id)}" data-dashboard-title="${escapeMarkup(item.title)}">
      <span class="shelf-art">${art}</span>
      <strong>${escapeMarkup(item.title)}</strong>
      ${sub ? `<span>${escapeMarkup(sub)}</span>` : ""}
    </button>`;
}

async function loadFavorites() {
  const generation = ++favoritesGeneration;
  favoritesStatus.textContent = "";
  const [scenes, speakers, status] = await Promise.allSettled([
    api("/scenes"), api("/speakers"), api("/tidal/status")
  ]);
  const tidalConnected = status.status !== "fulfilled" || status.value.connected;
  const [albums, playlists] = tidalConnected
    ? await Promise.allSettled([api("/tidal/library/albums"), api("/tidal/library/playlists")])
    : [null, null];
  if (generation !== favoritesGeneration) return;
  if (scenes.status === "fulfilled") {
    const names = speakers.status === "fulfilled" ? speakers.value : [];
    const items = scenes.value.filter(scene => scene.favorite);
    favoriteScenes.innerHTML = items.length ? items.map(scene => `
      <button type="button" class="scene-tile" data-favorite-scene-apply="${escapeMarkup(scene.id)}">
        <span class="scene-tile-text">
          <strong>${escapeMarkup(scene.name)}</strong>
          <span>${escapeMarkup(sceneRooms(scene, names))}</span>
        </span>
        <span class="scene-tile-play" aria-hidden="true"></span>
        <span class="scene-tile-status" role="status"></span>
      </button>`).join("")
      : '<p class="shelf-empty">No favorite scenes. Star a scene on <a href="#scenes">Scenes</a>.</p>';
  } else {
    favoriteScenes.innerHTML = `<p class="shelf-empty">Could not load scenes: ${escapeMarkup(scenes.reason.message)}</p>`;
  }
  document.querySelector("#favorites-connect").hidden = tidalConnected;
  for (const kind of ["albums", "playlists"]) {
    document.querySelector(`#favorite-${kind}-section`).hidden = !tidalConnected;
  }
  if (!tidalConnected) return;
  for (const [kind, result] of [["albums", albums], ["playlists", playlists]]) {
    const container = document.querySelector(`#favorite-${kind}`);
    container.innerHTML = result.status === "rejected"
      ? `<p class="shelf-empty">Could not load saved ${kind}: ${escapeMarkup(result.reason.message)}</p>`
      : result.value.items.length
        ? result.value.items.map(item => shelfItem(kind, item)).join("")
        : `<p class="shelf-empty">No saved ${kind}. Save music in Tidal.</p>`;
  }
}

document.querySelector("#favorites-page").addEventListener("click", async event => {
  const scene = event.target.closest("[data-favorite-scene-apply]");
  if (scene) {
    const tileStatus = scene.querySelector(".scene-tile-status");
    const token = await requestAccessCode();
    if (!token) return;
    scene.disabled = true;
    tileStatus.textContent = "";
    try {
      const results = await api(`/scenes/${encodeURIComponent(scene.dataset.favoriteSceneApply)}/apply`, {
        method: "POST", headers: {"X-BEO-TOKEN": token}
      });
      const failed = results.find(result => result.status !== "ok");
      tileStatus.textContent = failed
        ? `Could not start: ${failed.message || failed.status}`
        : "Started";
    } catch (error) {
      tileStatus.textContent = `Could not start: ${error.message}`;
    } finally {
      scene.disabled = false;
    }
    return;
  }
  const collection = event.target.closest("[data-dashboard-id]");
  const browse = event.target.closest("[data-favorites-browse]");
  if (!collection && !browse) return;
  if (player.hidden) {
    favoritesStatus.textContent =
      "The Tidal player is not ready. Check the Tidal connection on Listen and try again.";
    return;
  }
  window.location.hash = "#listen";
  showView("listen");
  if (collection) {
    openCollection(collection.dataset.dashboardKind, collection.dataset.dashboardId, collection.dataset.dashboardTitle);
  } else {
    document.querySelector("#tidal-search").open = true;
    loadLibrary(browse.dataset.favoritesBrowse);
    document.querySelector("#tidal-library-heading").scrollIntoView();
  }
});

const attentionBanner = document.querySelector("#attention-banner");
const tidalRowState = document.querySelector("#tidal-row-state");
const hueRowState = document.querySelector("#hue-row-state");
const tidalSheet = document.querySelector("#tidal-sheet");
const hueSheet = document.querySelector("#hue-sheet");
let serviceState = {tidal: null, hue: null, hueReachable: true};

function pluralSpeakers(count) {
  return `${count} speaker${count === 1 ? "" : "s"}`;
}

// What the header says: the one thing wrong, or how many things are.
function headerStatus({hubDown, offline, hueIssue, tidalIssue}) {
  if (hubDown) return "Hub unavailable";
  const parts = [];
  if (offline) parts.push(`${pluralSpeakers(offline)} offline`);
  if (hueIssue) parts.push("Hue unreachable");
  if (tidalIssue) parts.push("Tidal not connected");
  if (!parts.length) return "Connected";
  return parts.length === 1 ? parts[0] : `${parts.length} things need attention`;
}

function tidalState(state, error) {
  if (error) return {label: "Couldn't check", issue: false};
  if (!state.configured) return {label: "Not set up", issue: false};
  if (!state.connected) return {label: "Not connected", issue: true};
  if (!state.account_actions_enabled) return {label: "Reconnect needed", issue: true};
  return {label: "Connected", issue: false};
}

function hueState(state, reachable, error) {
  if (error) return {label: "Couldn't check", issue: false};
  if (!state.paired) return {label: "Not connected", issue: false};
  if (!reachable) return {label: "Bridge unreachable", issue: true};
  return {label: state.last_error ? "Connected · sync problem" : "Connected", issue: false};
}

function attentionItem(text, fix, action, actionLabel) {
  return `
    <div class="attention-item">
      <div class="attention-text"><strong>${escapeMarkup(text)}</strong><span>${escapeMarkup(fix)}</span></div>
      ${action ? `<button type="button" class="outline-button" data-attention-open="${escapeMarkup(action)}">${escapeMarkup(actionLabel)}</button>` : ""}
    </div>`;
}

async function loadAttention() {
  const generation = ++healthGeneration;
  const [speakers, hue, tidal] = await Promise.allSettled([
    api("/speakers"), api("/hue/status"), api("/tidal/status")
  ]);
  const [hueProbe] = await Promise.allSettled([
    hue.status === "fulfilled" && hue.value.paired ? api("/hue/resources") : Promise.resolve(null)
  ]);
  if (generation !== healthGeneration) return;
  const hubDown = [speakers, hue, tidal].every(result => result.status === "rejected");
  const items = [];
  const offlineSpeakers = speakers.status === "fulfilled"
    ? speakers.value.filter(speaker => !speaker.online) : [];
  for (const speaker of offlineSpeakers) {
    items.push(attentionItem(`${speaker.name || speaker.speaker_id} is offline`,
      "Check that it is plugged in and on the same network.", `speaker:${speaker.speaker_id}`, "Details"));
  }
  const hueReachable = hueProbe.status === "fulfilled";
  const hueResult = hueState(hue.value, hueReachable, hue.status === "rejected");
  const tidalResult = tidalState(tidal.value, tidal.status === "rejected");
  if (hueResult.issue) {
    items.push(attentionItem("The Hue bridge can't be reached",
      "Check that it is powered on and connected to your network.", "hue", "Bridge details"));
  }
  if (tidalResult.issue) {
    items.push(attentionItem(tidalResult.label === "Not connected" ? "Tidal isn't connected" : "Tidal needs to be reconnected",
      "Connect your account to play music from your library.", "tidal",
      tidalResult.label === "Not connected" ? "Connect" : "Reconnect"));
  }
  if (hubDown) {
    items.push(attentionItem("Can't reach the hub",
      "Check that it is running and this device is on the same network.", "", ""));
  }
  serviceState = {tidal: tidal.status === "fulfilled" ? tidal.value : null,
    hue: hue.status === "fulfilled" ? hue.value : null, hueReachable};
  attentionBanner.innerHTML = items.join("");
  attentionBanner.hidden = !items.length;
  tidalRowState.textContent = tidalResult.label;
  hueRowState.textContent = hueResult.label;
  connectionLabel.textContent = headerStatus({
    hubDown, offline: offlineSpeakers.length, hueIssue: hueResult.issue, tidalIssue: tidalResult.issue
  });
}

function openTidalSheet() {
  const state = serviceState.tidal;
  const connect = document.querySelector("#tidal-sheet-connect");
  const text = document.querySelector("#tidal-sheet-text");
  connect.hidden = false;
  if (!state) {
    text.textContent = "Tidal could not be checked right now. Try again in a moment.";
    connect.hidden = true;
  } else if (!state.configured) {
    text.textContent = "Tidal can't be connected yet because the hub has no Tidal app details. The README explains the setup.";
    connect.hidden = true;
  } else if (!state.connected) {
    text.textContent = "Connect your Tidal account to play music from your library.";
    connect.textContent = "Connect Tidal";
  } else if (!state.account_actions_enabled) {
    text.textContent = "Reconnect to turn on favorites, playlists and your library.";
    connect.textContent = "Reconnect Tidal";
  } else {
    text.textContent = "Your Tidal account is connected.";
    connect.textContent = "Reconnect Tidal";
  }
  openSheet(tidalSheet);
}

function openHueSheet() {
  const state = serviceState.hue;
  const paired = Boolean(state && state.paired);
  const text = document.querySelector("#hue-sheet-text");
  document.querySelector("#hue-sheet-status").textContent = "";
  document.querySelector("#hue-sheet-confirm").hidden = true;
  document.querySelector("#hue-sheet-details").hidden = !paired;
  document.querySelector("#hue-sheet-disconnect").hidden = !paired;
  document.querySelector("#hue-sheet-lights").textContent = paired ? "Open Lights" : "Connect a bridge";
  document.querySelector("#hue-sheet-host").textContent = paired ? state.bridge_host || "Unknown" : "";
  if (!state) text.textContent = "The Hue bridge could not be checked right now.";
  else if (!paired) text.textContent = "Connect a Hue bridge to match your lights to the music.";
  else if (!serviceState.hueReachable) text.textContent = "The bridge can't be reached. Check that it is powered on and connected to your network.";
  else text.textContent = "Your Hue bridge is connected.";
  openSheet(hueSheet);
}

async function disconnectHue() {
  const status = document.querySelector("#hue-sheet-status");
  const token = await requestAccessCode();
  if (!token) return;
  try {
    await api("/hue/pair", {method: "DELETE", headers: {"X-BEO-TOKEN": token}});
    hueSheet.close();
    await loadAttention();
  } catch (error) {
    status.textContent = `Could not disconnect: ${error.message}`;
  }
}

document.querySelector("#tidal-row").addEventListener("click", openTidalSheet);
document.querySelector("#hue-row").addEventListener("click", openHueSheet);
document.querySelector("#tidal-sheet-connect").addEventListener("click", () => {
  window.location.assign("/tidal/connect");
});
document.querySelector("#hue-sheet-lights").addEventListener("click", () => hueSheet.close());
document.querySelector("#hue-sheet-disconnect").addEventListener("click", () => {
  document.querySelector("#hue-sheet-confirm").hidden = false;
});
document.querySelector("#hue-sheet-confirm-no").addEventListener("click", () => {
  document.querySelector("#hue-sheet-confirm").hidden = true;
});
document.querySelector("#hue-sheet-confirm-yes").addEventListener("click", disconnectHue);
attentionBanner.addEventListener("click", event => {
  const button = event.target.closest("[data-attention-open]");
  if (!button) return;
  const target = button.dataset.attentionOpen;
  if (target === "tidal") openTidalSheet();
  else if (target === "hue") openHueSheet();
  else if (target.startsWith("speaker:")) openSpeakerSheet(target.slice("speaker:".length));
});

function sleepButtonLabel(state) {
  if (!state) return "Sleep timer";
  if (state.status === "fading") return "Sleep · fading";
  if (state.status !== "waiting") return "Sleep timer";
  const remaining = Math.max(1, Math.ceil((Date.parse(state.ends_at) - Date.now()) / 60000));
  return `Sleep in ${remaining} min`;
}

function renderMusicTimer(state) {
  const active = state && (state.status === "waiting" || state.status === "fading");
  musicTimerActive = Boolean(active);
  musicSleepCancel.disabled = !active || timerSaving;
  musicSleepLabel.textContent = sleepButtonLabel(state);
  if (!state) {
    musicSleepStatus.textContent = "No sleep timer is set for this speaker.";
  } else if (active) {
    const remaining = Math.max(0, Math.ceil((Date.parse(state.ends_at) - Date.now()) / 60000));
    musicSleepStatus.textContent = state.status === "fading"
      ? "Fading volume before stopping playback."
      : `Playback will stop in about ${remaining} minute${remaining === 1 ? "" : "s"}.`;
  } else {
    musicSleepStatus.textContent = state.status === "error"
      ? `Sleep timer failed: ${state.message}`
      : state.status === "completed" ? "Playback stopped; volume restored." : "Sleep timer cancelled.";
  }
}

async function loadMusicTimer() {
  if (timerSaving) return;
  const speaker = musicSleepSpeaker.value;
  const generation = ++timerGeneration;
  if (!speaker) {
    musicTimerActive = false;
    musicSleepCancel.disabled = true;
    musicSleepLabel.textContent = sleepButtonLabel(null);
    musicSleepStatus.textContent = "Choose an online speaker.";
    return;
  }
  try {
    const state = await api(`/speakers/${encodeURIComponent(speaker)}/sleep-timer`);
    if (generation === timerGeneration && speaker === musicSleepSpeaker.value && !timerSaving) renderMusicTimer(state);
  } catch (error) {
    if (generation === timerGeneration && speaker === musicSleepSpeaker.value) {
      musicSleepCancel.disabled = true;
      musicSleepStatus.textContent = `Could not load sleep timer: ${error.message}`;
    }
  }
}

async function changeMusicTimer(method) {
  const speaker = musicSleepSpeaker.value;
  if (!speaker) {
    musicSleepStatus.textContent = "Choose an online speaker.";
    return;
  }
  const token = await requestAccessCode();
  if (!token || timerSaving) return;
  timerSaving = true;
  timerGeneration += 1;
  musicSleepForm.querySelector('button[type="submit"]').disabled = true;
  musicSleepCancel.disabled = true;
  try {
    const state = await api(`/speakers/${encodeURIComponent(speaker)}/sleep-timer`, {
      method,
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      ...(method === "PUT" ? {body: JSON.stringify({minutes: Number(musicSleepMinutes.value)})} : {})
    });
    if (speaker === musicSleepSpeaker.value) renderMusicTimer(state);
  } catch (error) {
    if (speaker === musicSleepSpeaker.value) musicSleepStatus.textContent = `Could not update sleep timer: ${error.message}`;
  } finally {
    timerSaving = false;
    musicSleepForm.querySelector('button[type="submit"]').disabled = false;
    if (speaker !== musicSleepSpeaker.value) loadMusicTimer();
    else musicSleepCancel.disabled = !musicTimerActive;
  }
}

musicSleepForm.addEventListener("submit", event => {
  event.preventDefault();
  changeMusicTimer("PUT");
});
musicSleepCancel.addEventListener("click", () => changeMusicTimer("DELETE"));
musicSleepSpeaker.addEventListener("change", loadMusicTimer);
async function loadMusicTimerSpeakers() {
  try {
    const speakers = await api("/speakers");
    const selected = musicSleepSpeaker.value || document.querySelector("#tidal-speaker").value;
    musicSleepSpeaker.innerHTML = speakers.map(speaker => `
      <option value="${escapeMarkup(speaker.speaker_id)}">${escapeMarkup(speaker.name || speaker.speaker_id)}${speaker.online ? "" : " (offline)"}</option>`).join("");
    if (speakers.some(speaker => speaker.speaker_id === selected)) musicSleepSpeaker.value = selected;
    await loadMusicTimer();
  } catch (error) {
    musicSleepStatus.textContent = `Could not load speakers: ${error.message}`;
  }
}
document.querySelector("#open-sleep").addEventListener("click", async () => {
  const playOn = document.querySelector("#tidal-speaker").value;
  if (playOn && [...musicSleepSpeaker.options].some(option => option.value === playOn)) {
    musicSleepSpeaker.value = playOn;
  }
  openSheet(musicSleepDialog);
  await loadMusicTimer();
});
window.addEventListener("view-changed", () => {
  if (document.body.dataset.view === "favorites") loadFavorites();
  if (document.body.dataset.view === "system") loadAttention();
  if (document.body.dataset.view === "listen") loadMusicTimerSpeakers();
});
window.addEventListener("speakers-updated", () => {
  loadMusicTimerSpeakers();
  loadAttention();
});
if (document.body.dataset.view === "favorites") loadFavorites();
loadAttention();
loadMusicTimerSpeakers();
window.setInterval(() => {
  if (document.body.dataset.view === "system") loadAttention();
  loadMusicTimer();
}, 30000);
