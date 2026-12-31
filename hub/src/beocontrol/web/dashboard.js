const favoriteScenes = document.querySelector("#favorite-scenes");
const favoriteScenesStatus = document.querySelector("#favorite-scenes-status");
const healthResults = document.querySelector("#health-results");
const musicSleepForm = document.querySelector("#music-sleep-form");
const musicSleepSpeaker = document.querySelector("#music-sleep-speaker");
const musicSleepMinutes = document.querySelector("#music-sleep-minutes");
const musicSleepCancel = document.querySelector("#music-sleep-cancel");
const musicSleepStatus = document.querySelector("#music-sleep-status");
let favoritesGeneration = 0;
let healthGeneration = 0;
let timerGeneration = 0;
let timerSaving = false;
let musicTimerActive = false;

async function loadFavorites() {
  const generation = ++favoritesGeneration;
  favoriteScenesStatus.textContent = "Loading scenes...";
  for (const kind of ["albums", "playlists"]) {
    document.querySelector(`#favorite-${kind}-status`).textContent = "Loading...";
  }
  const [scenes, albums, playlists] = await Promise.allSettled([
    api("/scenes"), api("/tidal/library/albums"), api("/tidal/library/playlists")
  ]);
  if (generation !== favoritesGeneration) return;
  if (scenes.status === "fulfilled") {
    const items = scenes.value.filter(scene => scene.favorite);
    favoriteScenes.innerHTML = items.map(scene => `
      <article class="card list-row">
        <strong class="row-name">${escapeMarkup(scene.name)}</strong>
        <button type="button" class="outline-button" data-favorite-scene-apply="${escapeMarkup(scene.id)}">Apply</button>
      </article>`).join("");
    favoriteScenesStatus.textContent = items.length ? "" : "Mark a scene as a favorite on the Scenes page.";
  } else {
    favoriteScenes.innerHTML = "";
    favoriteScenesStatus.textContent = `Could not load scenes: ${scenes.reason.message}`;
  }
  for (const [kind, result] of [["albums", albums], ["playlists", playlists]]) {
    const container = document.querySelector(`#favorite-${kind}`);
    const status = document.querySelector(`#favorite-${kind}-status`);
    if (result.status === "rejected") {
      container.innerHTML = "";
      status.textContent = `Could not load saved ${kind}: ${result.reason.message}`;
      continue;
    }
    container.innerHTML = result.value.items.map(item => `
      <article class="card list-row">
        <strong class="row-name">${escapeMarkup(item.title)}</strong>
        <button type="button" class="outline-button" data-dashboard-kind="${escapeMarkup(kind)}"
          data-dashboard-id="${escapeMarkup(item.id)}"
          data-dashboard-title="${escapeMarkup(item.title)}">Open</button>
      </article>`).join("");
    status.textContent = result.value.items.length
      ? (result.value.next_cursor ? "Showing the first page. Browse all for more." : "")
      : `No saved ${kind} found.`;
  }
}

document.querySelector("#favorites-refresh").addEventListener("click", loadFavorites);
document.querySelector("#favorites-page").addEventListener("click", async event => {
  const scene = event.target.closest("[data-favorite-scene-apply]");
  if (scene) {
    const token = requireHubToken(favoriteScenesStatus);
    if (!token) return;
    scene.disabled = true;
    try {
      const results = await api(`/scenes/${encodeURIComponent(scene.dataset.favoriteSceneApply)}/apply`, {
        method: "POST", headers: {"X-BEO-TOKEN": token}
      });
      favoriteScenesStatus.textContent = formatSceneResults(results);
    } catch (error) {
      favoriteScenesStatus.textContent = `Could not apply scene: ${error.message}`;
    } finally {
      scene.disabled = false;
    }
    return;
  }
  const collection = event.target.closest("[data-dashboard-id]");
  const browse = event.target.closest("[data-favorites-browse]");
  if (!collection && !browse) return;
  if (player.hidden) {
    const kind = collection ? collection.dataset.dashboardKind : browse.dataset.favoritesBrowse;
    document.querySelector(`#favorite-${kind}-status`).textContent =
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

function healthCard(name, message) {
  return `<article class="card list-row"><span class="row-text"><strong class="row-name">${escapeMarkup(name)}</strong><span class="row-sub">${escapeMarkup(message)}</span></span></article>`;
}

async function loadHealth() {
  const generation = ++healthGeneration;
  healthResults.textContent = "Checking connections...";
  const [speakers, hue, tidal] = await Promise.allSettled([
    api("/speakers"), api("/hue/status"), api("/tidal/status")
  ]);
  const [hueProbe, tidalProbe] = await Promise.allSettled([
    hue.status === "fulfilled" && hue.value.paired ? api("/hue/resources") : Promise.resolve(null),
    tidal.status === "fulfilled" && tidal.value.connected && tidal.value.account_actions_enabled
      ? api("/tidal/library/albums") : Promise.resolve(null)
  ]);
  if (generation !== healthGeneration) return;
  const reachable = [speakers, hue, tidal].some(result => result.status === "fulfilled");
  const cards = [healthCard("Hub", reachable
    ? "Reachable."
    : "Unavailable. Check that the hub is running and this device is on the same network.")];
  if (speakers.status === "fulfilled") {
    if (!speakers.value.length) cards.push(healthCard("Speakers", "No speakers configured. Use Discover speakers below."));
    for (const speaker of speakers.value) {
      cards.push(healthCard(speaker.name || speaker.speaker_id, speaker.online
        ? "Online."
        : "Offline. Check power, network, and the configured speaker IP."));
    }
  } else {
    cards.push(healthCard("Speakers", `Could not check: ${speakers.reason.message}`));
  }
  if (hue.status === "fulfilled") {
    const hueState = hue.value;
    cards.push(healthCard("Hue", !hueState.paired
      ? "Not paired. Connect a bridge on the Lights page."
      : hueProbe.status === "rejected"
        ? `Bridge unreachable: ${hueProbe.reason.message}. Check its power, network, and IP on the Lights page.`
      : hueState.last_error
        ? `Bridge reachable; last sync error: ${hueState.last_error}. Check the Lights page.`
        : "Bridge reachable."));
  } else {
    cards.push(healthCard("Hue", `Could not check: ${hue.reason.message}`));
  }
  if (tidal.status === "fulfilled") {
    const state = tidal.value;
    cards.push(healthCard("Tidal", !state.configured
      ? "Not configured. Set up a Tidal API client in the hub."
      : !state.connected
        ? "Not connected. Connect your account on the Listen page."
        : !state.account_actions_enabled
          ? "Account saved; reconnect on Listen to enable library access. Connection not tested."
          : tidalProbe.status === "rejected"
            ? `Library connection failed: ${tidalProbe.reason.message}. Check the network or reconnect on Listen.`
            : "Connected; library access verified."));
  } else {
    cards.push(healthCard("Tidal", `Could not check: ${tidal.reason.message}`));
  }
  healthResults.innerHTML = cards.join("");
}

document.querySelector("#health-refresh").addEventListener("click", loadHealth);

function renderMusicTimer(state) {
  const active = state && (state.status === "waiting" || state.status === "fading");
  musicTimerActive = Boolean(active);
  musicSleepCancel.disabled = !active || timerSaving;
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
  const token = requireHubToken(musicSleepStatus);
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
    const selected = musicSleepSpeaker.value;
    musicSleepSpeaker.innerHTML = speakers.map(speaker => `
      <option value="${escapeMarkup(speaker.speaker_id)}">${escapeMarkup(speaker.name || speaker.speaker_id)}${speaker.online ? "" : " (offline)"}</option>`).join("");
    if (speakers.some(speaker => speaker.speaker_id === selected)) musicSleepSpeaker.value = selected;
    await loadMusicTimer();
  } catch (error) {
    musicSleepStatus.textContent = `Could not load speakers: ${error.message}`;
  }
}
window.addEventListener("view-changed", () => {
  if (document.body.dataset.view === "favorites") loadFavorites();
  if (document.body.dataset.view === "system") {
    loadHealth();
    loadMusicTimerSpeakers();
  }
});
window.addEventListener("speakers-updated", loadMusicTimerSpeakers);
if (document.body.dataset.view === "favorites") loadFavorites();
if (document.body.dataset.view === "system") {
  loadHealth();
  loadMusicTimerSpeakers();
}
window.setInterval(() => {
  if (document.body.dataset.view === "system") loadMusicTimer();
}, 5000);
