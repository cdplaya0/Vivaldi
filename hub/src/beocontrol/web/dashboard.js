const favoriteScenes = document.querySelector("#favorite-scenes");
const favoritesStatus = document.querySelector("#favorites-status");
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

function sceneRooms(scene, speakers) {
  const names = new Map(speakers.map(speaker => [speaker.speaker_id, speaker.name || speaker.speaker_id]));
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
    const token = requireHubToken(tileStatus);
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
