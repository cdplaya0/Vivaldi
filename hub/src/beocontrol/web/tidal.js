const tidalApi = async (path, options = {}) => {
  const response = await fetch(path, options);
  if (!response.ok) {
    const body = await response.text();
    const error = new Error(body || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return response.json();
};

const handleHubTokenError = error => {
  if (error.status === 401) {
    sessionStorage.removeItem("beocontrol-api-token");
    hubTokenInput.value = "";
    hubTokenStatus.textContent = "Token rejected. Check BEO_API_TOKEN in hub/.env and save it again.";
    return true;
  }
  return false;
};

const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  "\"": "&quot;",
  "'": "&#39;"
})[character]);

const getHubToken = () => {
  return sessionStorage.getItem("beocontrol-api-token");
};

const tidalStatus = document.querySelector("#tidal-status");
const connectButton = document.querySelector("#tidal-connect");
const focusModeToggle = document.querySelector("#focus-mode-toggle");
const focusModeExit = document.querySelector("#focus-mode-exit");
const player = document.querySelector("#tidal-player");
const speakerSelect = document.querySelector("#tidal-speaker");
const hubTokenForm = document.querySelector("#hub-token-form");
const hubTokenInput = document.querySelector("#hub-token");
const hubTokenStatus = document.querySelector("#hub-token-status");
const searchForm = document.querySelector("#tidal-search-form");
const resultsElement = document.querySelector("#tidal-results");
const artworkElement = document.querySelector("#tidal-artwork");
const artworkFrame = document.querySelector(".artwork-frame");
const backgroundArtwork = document.querySelector("#tidal-background");
const backgroundElement = document.querySelector(".listen-backdrop");
const volumeInput = document.querySelector("#tidal-volume");
const volumeValue = document.querySelector("#tidal-volume-value");
const progressInput = document.querySelector("#tidal-progress");
const elapsedTime = document.querySelector("#tidal-elapsed");
const durationTime = document.querySelector("#tidal-duration");
const currentTrackActions = document.querySelector(".current-track-actions");
const currentTrackFavorite = document.querySelector("#current-track-favorite");
const currentTrackPlaylist = document.querySelector("#current-track-playlist");
const playlistDialog = document.querySelector("#playlist-dialog");
const playlistSelect = document.querySelector("#playlist-select");
const playlistDialogTrack = document.querySelector("#playlist-dialog-track");
const playlistDialogStatus = document.querySelector("#playlist-dialog-status");
const playlistTokenSettings = document.querySelector("#playlist-token-settings");
const playlistAddButton = document.querySelector("#playlist-add-track");
const playlistCreateButton = document.querySelector("#create-playlist");
const newPlaylistName = document.querySelector("#new-playlist-name");
const resultTracks = new Map();
const playlists = new Map();
const favoritedTrackIds = new Set();
let activeQueue = [];
let activeQueueIndex = -1;
let currentVolume = 0;
let currentTrack = null;
let playlistTrackId = null;
let accountActionsEnabled = false;
let isSeeking = false;
let previousRestartedAt = 0;
let currentPositionMs = 0;
let currentDurationMs = 0;
let currentPlaybackState = "unknown";
let progressUpdatedAt = Date.now();
let focusControlsTimer = null;
let adjustingFocusVolume = false;

function showFocusControls() {
  if (document.body.dataset.focusMode !== "true") return;
  document.body.classList.add("focus-controls-visible");
  window.clearTimeout(focusControlsTimer);
  focusControlsTimer = window.setTimeout(() => {
    if (!adjustingFocusVolume) document.body.classList.remove("focus-controls-visible");
  }, 2800);
}

function setFocusMode(enabled) {
  document.body.dataset.focusMode = String(enabled);
  focusModeToggle.setAttribute("aria-pressed", String(enabled));
  window.clearTimeout(focusControlsTimer);
  if (enabled) {
    showFocusControls();
  } else {
    adjustingFocusVolume = false;
    document.body.classList.remove("focus-controls-visible");
  }
}

focusModeToggle.addEventListener("click", () => setFocusMode(true));
focusModeExit.addEventListener("click", () => setFocusMode(false));
artworkFrame.addEventListener("click", showFocusControls);
volumeInput.addEventListener("pointerdown", () => {
  if (document.body.dataset.focusMode === "true") adjustingFocusVolume = true;
});
["pointerup", "pointercancel"].forEach(eventName => {
  document.addEventListener(eventName, () => {
    if (!adjustingFocusVolume) return;
    adjustingFocusVolume = false;
    showFocusControls();
  });
});
document.addEventListener("pointermove", showFocusControls);
document.addEventListener("pointerdown", showFocusControls);
document.addEventListener("keydown", event => {
  if (document.body.dataset.focusMode !== "true") return;
  if (event.key === "Escape") {
    setFocusMode(false);
    return;
  }
  if (!event.metaKey && !event.ctrlKey && !event.altKey) showFocusControls();
});

async function restartCurrentTrack() {
  const token = getHubToken();
  if (!token) {
    hubTokenStatus.textContent = "Enter BEO_API_TOKEN from hub/.env and select Save before using controls.";
    hubTokenInput.focus();
    return;
  }
  try {
    await tidalApi(`/speakers/${encodeURIComponent(speakerSelect.value)}/playback/seek`, {
      method: "POST",
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      body: JSON.stringify({position_ms: 0})
    });
    await loadNowPlaying();
  } catch (error) {
    handleHubTokenError(error);
    tidalStatus.textContent = `Could not restart track: ${error.message}`;
  }
}

function formatTime(milliseconds) {
  const totalSeconds = Math.floor(Math.max(0, milliseconds) / 1000);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

function renderProgress() {
  const duration = currentDurationMs;
  const elapsed = currentPlaybackState === "started"
    ? Date.now() - progressUpdatedAt
    : 0;
  const position = Math.min(duration, Math.max(0, Math.round(currentPositionMs + elapsed)));
  progressInput.max = String(duration);
  progressInput.disabled = duration === 0;
  if (!isSeeking) progressInput.value = String(position);
  elapsedTime.textContent = formatTime(isSeeking ? Number(progressInput.value) : position);
  durationTime.textContent = formatTime(duration);
}

function updateFavoriteButtons(trackId) {
  const isFavorited = favoritedTrackIds.has(trackId);
  document.querySelectorAll("[data-favorite-track]").forEach(button => {
    if (button.dataset.favoriteTrack !== trackId) return;
    button.dataset.favorited = String(isFavorited);
    button.setAttribute("aria-pressed", String(isFavorited));
    if (button === currentTrackFavorite) {
      button.querySelector(".track-action-icon").textContent = isFavorited ? "♥" : "♡";
      button.querySelector(".track-action-label").textContent = isFavorited
        ? "Favorited"
        : "Favorite";
      button.setAttribute(
        "aria-label",
        isFavorited ? "Remove track from Tidal favorites" : "Add track to Tidal favorites"
      );
      button.title = isFavorited ? "Remove from favorites" : "Add to favorites";
    } else {
      button.textContent = isFavorited ? "Saved" : "Favorite";
    }
  });
}

async function loadPlaylists() {
  const result = await tidalApi("/tidal/playlists");
  playlists.clear();
  (result.playlists || []).forEach(playlist => playlists.set(playlist.id, playlist));
}

async function loadTidalSpeakers() {
  const speakers = await tidalApi("/speakers");
  const previous = speakerSelect.value;
  const available = speakers.filter(speaker => speaker.online);
  speakerSelect.innerHTML = available.map(speaker => `
    <option value="${escapeHtml(speaker.speaker_id)}">
      ${escapeHtml(speaker.name || speaker.speaker_id)}
    </option>`).join("");
  if (available.some(speaker => speaker.speaker_id === previous)) {
    speakerSelect.value = previous;
  }
  return available;
}

async function loadNowPlaying() {
  if (!speakerSelect.value) return;
  try {
    const state = await tidalApi(`/speakers/${encodeURIComponent(speakerSelect.value)}/tidal`);
    const trackId = state.source === "tidal" && /^\d+$/.test(String(state.source_internal_id || ""))
      ? String(state.source_internal_id)
      : null;
    currentTrack = trackId
      ? {
          id: trackId,
          title: state.title || "Unknown track",
          artist: state.artist || "",
          album: state.album || "",
          artwork_url: state.artwork_url || ""
        }
      : null;
    currentTrackActions.hidden = !accountActionsEnabled || !currentTrack;
    if (currentTrack) {
      currentTrackFavorite.dataset.favoriteTrack = trackId;
      currentTrackPlaylist.dataset.playlistTrack = trackId;
      updateFavoriteButtons(trackId);
    }
    document.querySelector("#tidal-title").textContent = state.title || "Nothing playing";
    document.querySelector("#tidal-artist").textContent = state.artist || "";
    document.querySelector("#tidal-album").textContent = state.album || "";
    currentPositionMs = Number.isFinite(state.position_ms) ? state.position_ms : 0;
    currentDurationMs = Number.isFinite(state.duration_ms) && state.duration_ms > 0
      ? Math.round(state.duration_ms)
      : 0;
    currentPlaybackState = state.state || "unknown";
    progressUpdatedAt = Date.now();
    renderProgress();
    if (Number.isFinite(state.volume)) {
      currentVolume = state.volume;
      volumeInput.value = String(state.volume);
      volumeValue.textContent = `${state.volume}%`;
    }
    if (state.artwork_url) {
      artworkElement.src = state.artwork_url;
      artworkElement.hidden = false;
      artworkFrame.classList.add("has-artwork");
      backgroundArtwork.src = state.artwork_url;
      backgroundElement.classList.add("has-artwork");
    } else {
      artworkElement.removeAttribute("src");
      artworkElement.hidden = true;
      artworkFrame.classList.remove("has-artwork");
      backgroundArtwork.removeAttribute("src");
      backgroundElement.classList.remove("has-artwork");
    }
  } catch (error) {
    tidalStatus.textContent = `Could not read playback state: ${error.message}`;
  }
}

async function initializeTidal() {
  try {
    const status = await tidalApi("/tidal/status");
    if (!status.configured) {
      tidalStatus.textContent = "Tidal search needs an API client ID in hub/.env. See README setup.";
      connectButton.hidden = true;
      return;
    }
    if (!status.connected) {
      tidalStatus.textContent = "Connect your Tidal account to search tracks.";
      connectButton.hidden = false;
      return;
    }
    accountActionsEnabled = status.account_actions_enabled === true;
    tidalStatus.textContent = accountActionsEnabled
      ? "Tidal connected"
      : "Reconnect Tidal to enable favorites and playlists.";
    connectButton.hidden = accountActionsEnabled;
    connectButton.textContent = accountActionsEnabled ? "Connect Tidal" : "Reconnect Tidal";
    player.hidden = false;
    try {
      await loadTidalSpeakers();
      await loadNowPlaying();
      if (accountActionsEnabled) await loadPlaylists();
    } catch (error) {
      tidalStatus.textContent = `Tidal connected, but speakers could not be loaded: ${error.message}`;
    }
  } catch (error) {
    tidalStatus.textContent = `Tidal unavailable: ${error.message}`;
  }
}

connectButton.addEventListener("click", () => {
  window.location.assign("/tidal/connect");
});

hubTokenInput.value = getHubToken() || "";
hubTokenForm.addEventListener("submit", async event => {
  event.preventDefault();
  const token = hubTokenInput.value.trim();
  if (!token) {
    hubTokenStatus.textContent = "Enter BEO_API_TOKEN from hub/.env.";
    return;
  }
  const saveButton = hubTokenForm.querySelector('button[type="submit"]');
  saveButton.disabled = true;
  hubTokenStatus.textContent = "Checking hub token...";
  try {
    await tidalApi("/control/validate-token", {
      headers: {"X-BEO-TOKEN": token}
    });
    sessionStorage.setItem("beocontrol-api-token", token);
    hubTokenStatus.textContent = "Hub token verified and saved for this browser tab.";
  } catch (error) {
    sessionStorage.removeItem("beocontrol-api-token");
    hubTokenStatus.textContent = error.status === 401
      ? "Token rejected. Copy the current BEO_API_TOKEN from hub/.env."
      : `Could not verify hub token: ${error.message}`;
  } finally {
    saveButton.disabled = false;
  }
});

async function playTidalTrack(track) {
  const token = getHubToken();
  if (!token) {
    hubTokenStatus.textContent = "Enter BEO_API_TOKEN from hub/.env and select Save before using controls.";
    hubTokenInput.focus();
    return false;
  }
  try {
    await tidalApi(`/speakers/${encodeURIComponent(speakerSelect.value)}/tidal/play`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-BEO-TOKEN": token
      },
      body: JSON.stringify(track)
    });
    await loadNowPlaying();
    tidalStatus.textContent = `Now playing: ${track.title} · ${track.artist}`;
    return true;
  } catch (error) {
    handleHubTokenError(error);
    tidalStatus.textContent = `Could not play track: ${error.message}`;
    return false;
  }
}

speakerSelect.addEventListener("change", loadNowPlaying);

progressInput.addEventListener("input", () => {
  isSeeking = true;
  elapsedTime.textContent = formatTime(Number(progressInput.value));
});

progressInput.addEventListener("change", async () => {
  const token = getHubToken();
  if (!token) {
    hubTokenStatus.textContent = "Save the hub control token on System before seeking.";
    isSeeking = false;
    await loadNowPlaying();
    return;
  }
  if (!speakerSelect.value || progressInput.disabled) {
    isSeeking = false;
    return;
  }

  const positionMs = Number(progressInput.value);
  progressInput.disabled = true;
  try {
    await tidalApi(`/speakers/${encodeURIComponent(speakerSelect.value)}/playback/seek`, {
      method: "POST",
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      body: JSON.stringify({position_ms: positionMs})
    });
  } catch (error) {
    handleHubTokenError(error);
    tidalStatus.textContent = `Could not seek playback: ${error.message}`;
  } finally {
    isSeeking = false;
    await loadNowPlaying();
  }
});

window.addEventListener("speakers-updated", async () => {
  try {
    await loadTidalSpeakers();
    await loadNowPlaying();
  } catch (error) {
    tidalStatus.textContent = `Could not refresh speakers: ${error.message}`;
  }
});

window.setInterval(renderProgress, 250);

volumeInput.addEventListener("change", async () => {
  const token = getHubToken();
  if (!token) {
    hubTokenStatus.textContent = "Save the hub control token before changing volume.";
    volumeInput.value = String(currentVolume);
    hubTokenInput.focus();
    return;
  }
  if (!speakerSelect.value) return;
  const volume = Number(volumeInput.value);
  volumeInput.disabled = true;
  try {
    await tidalApi(
      `/speakers/${encodeURIComponent(speakerSelect.value)}/volume?level=${volume}`,
      {method: "POST", headers: {"X-BEO-TOKEN": token}}
    );
    currentVolume = volume;
    volumeValue.textContent = `${volume}%`;
    hubTokenStatus.textContent = "Volume updated.";
  } catch (error) {
    handleHubTokenError(error);
    volumeInput.value = String(currentVolume);
    hubTokenStatus.textContent = `Could not change volume: ${error.message}`;
  } finally {
    volumeInput.disabled = false;
  }
});

searchForm.addEventListener("submit", async event => {
  event.preventDefault();
  const query = document.querySelector("#tidal-query").value.trim();
  if (!query) return;
  resultsElement.textContent = "Searching Tidal...";
  resultTracks.clear();
  try {
    const result = await tidalApi(`/tidal/search?q=${encodeURIComponent(query)}`);
    const tracks = result.tracks || [];
    tracks.forEach(track => resultTracks.set(track.id, track));
    resultsElement.innerHTML = tracks.map(track => `
      <article class="card track-result">
        ${track.artwork_url
          ? `<img src="${escapeHtml(track.artwork_url)}" alt="" loading="lazy">`
          : "<span class=\"track-art-placeholder\" aria-hidden=\"true\"></span>"}
        <div>
          <strong>${escapeHtml(track.title)}</strong>
          <p>${escapeHtml(track.artist)}${track.album ? ` · ${escapeHtml(track.album)}` : ""}</p>
        </div>
        <div class="track-actions">
          <button type="button" data-play-track="${escapeHtml(track.id)}">Play</button>
          <button type="button" data-favorite-track="${escapeHtml(track.id)}" aria-pressed="false" ${accountActionsEnabled ? "" : "hidden"}>Favorite</button>
          <button type="button" data-playlist-track="${escapeHtml(track.id)}" ${accountActionsEnabled ? "" : "hidden"}>Playlist</button>
        </div>
      </article>`).join("") || "<p>No tracks found.</p>";
    tracks.forEach(track => updateFavoriteButtons(track.id));
  } catch (error) {
    resultsElement.textContent = `Search failed: ${error.message}`;
  }
});

document.addEventListener("click", async event => {
  const favoriteButton = event.target.closest("[data-favorite-track]");
  if (favoriteButton) {
    const trackId = favoriteButton.dataset.favoriteTrack;
    const favorited = favoritedTrackIds.has(trackId);
    const token = getHubToken();
    if (!token) {
      hubTokenStatus.textContent = "Save BEO_API_TOKEN from hub/.env on System → Control access before saving favorites.";
      window.location.hash = "#system";
      window.setTimeout(() => hubTokenInput.focus(), 0);
      return;
    }
    favoriteButton.disabled = true;
    try {
      await tidalApi(`/tidal/favorites/${encodeURIComponent(trackId)}`, {
        method: favorited ? "DELETE" : "POST",
        headers: {"X-BEO-TOKEN": token}
      });
      if (favorited) {
        favoritedTrackIds.delete(trackId);
      } else {
        favoritedTrackIds.add(trackId);
      }
      updateFavoriteButtons(trackId);
      tidalStatus.textContent = favorited ? "Removed from Tidal favorites." : "Saved to Tidal favorites.";
    } catch (error) {
      if (handleHubTokenError(error)) {
        tidalStatus.textContent = "Hub token rejected. Update it on System → Control access.";
      } else {
        tidalStatus.textContent = `Could not update favorite: ${error.message}`;
      }
    } finally {
      favoriteButton.disabled = false;
    }
    return;
  }

  const playlistButton = event.target.closest("[data-playlist-track]");
  if (playlistButton) {
    playlistTrackId = playlistButton.dataset.playlistTrack;
    const track = resultTracks.get(playlistTrackId)
      || (currentTrack?.id === playlistTrackId ? currentTrack : null);
    playlistDialogTrack.textContent = track ? `${track.title} · ${track.artist}` : "";
    playlistDialogStatus.textContent = "";
    playlistTokenSettings.hidden = true;
    playlistDialog.showModal();
    try {
      await loadPlaylists();
      playlistSelect.innerHTML = [...playlists.values()].map(playlist => `
        <option value="${escapeHtml(playlist.id)}">${escapeHtml(playlist.name)}</option>`
      ).join("");
      playlistAddButton.disabled = playlists.size === 0;
      if (!playlists.size) {
        playlistDialogStatus.textContent = "Create a playlist to add this track.";
      }
    } catch (error) {
      playlistDialogStatus.textContent = `Could not load playlists: ${error.message}`;
    }
    return;
  }

  if (event.target.closest("#playlist-dialog-cancel")) {
    playlistDialog.close();
    return;
  }

  if (event.target.closest("#playlist-token-settings")) {
    playlistDialog.close();
    window.location.hash = "#system";
    window.setTimeout(() => {
      hubTokenInput.focus();
      hubTokenInput.scrollIntoView({block: "center", behavior: "smooth"});
    }, 0);
    return;
  }

  if (event.target.closest("#create-playlist")) {
    const token = getHubToken();
    const name = newPlaylistName.value.trim();
    if (!token) {
      playlistDialogStatus.textContent =
        "Save BEO_API_TOKEN from hub/.env on System → Control access, then try again.";
      playlistTokenSettings.hidden = false;
      return;
    }
    if (!name) {
      playlistDialogStatus.textContent = "Enter a playlist name.";
      newPlaylistName.focus();
      return;
    }
    playlistCreateButton.disabled = true;
    try {
      const result = await tidalApi("/tidal/playlists", {
        method: "POST",
        headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
        body: JSON.stringify({name})
      });
      const playlist = result.playlist;
      playlists.set(playlist.id, playlist);
      playlistSelect.innerHTML = [...playlists.values()].map(item => `
        <option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`
      ).join("");
      playlistSelect.value = playlist.id;
      newPlaylistName.value = "";
      playlistAddButton.disabled = false;
      playlistDialogStatus.textContent = `Created "${playlist.name}".`;
    } catch (error) {
      if (handleHubTokenError(error)) {
        playlistDialogStatus.textContent =
          "The saved hub token was rejected. Update it from hub/.env, then try again.";
        playlistTokenSettings.hidden = false;
      } else {
        playlistDialogStatus.textContent = `Could not create playlist: ${error.message}`;
      }
    } finally {
      playlistCreateButton.disabled = false;
    }
    return;
  }

  if (event.target.closest("#playlist-add-track")) {
    const token = getHubToken();
    if (!token) {
      playlistDialogStatus.textContent =
        "Save BEO_API_TOKEN from hub/.env on System → Control access, then try again.";
      playlistTokenSettings.hidden = false;
      return;
    }
    const playlistId = playlistSelect.value;
    if (!playlistTrackId || !playlistId) return;
    playlistAddButton.disabled = true;
    try {
      await tidalApi(
        `/tidal/playlists/${encodeURIComponent(playlistId)}/tracks?track_id=${encodeURIComponent(playlistTrackId)}`,
        {method: "POST", headers: {"X-BEO-TOKEN": token}}
      );
      playlistDialogStatus.textContent = `Added to "${playlists.get(playlistId).name}".`;
    } catch (error) {
      if (handleHubTokenError(error)) {
        playlistDialogStatus.textContent =
          "The saved hub token was rejected. Update it from hub/.env, then try again.";
        playlistTokenSettings.hidden = false;
      } else {
        playlistDialogStatus.textContent = `Could not add track: ${error.message}`;
      }
    } finally {
      playlistAddButton.disabled = false;
    }
    return;
  }

  const trackButton = event.target.closest("[data-play-track]");
  if (trackButton) {
    const track = resultTracks.get(trackButton.dataset.playTrack);
    if (!track || !speakerSelect.value) {
      resultsElement.textContent = "Choose an online speaker first.";
      return;
    }
    trackButton.disabled = true;
    try {
      activeQueue = [...resultTracks.values()];
      activeQueueIndex = activeQueue.findIndex(item => item.id === track.id);
      if (!await playTidalTrack(track)) activeQueueIndex = -1;
    } finally {
      trackButton.disabled = false;
    }
    return;
  }

  const playbackButton = event.target.closest("[data-playback]");
  if (!playbackButton || !speakerSelect.value) return;
  const command = playbackButton.dataset.playback;
  if (command === "previous") {
    if (Date.now() - previousRestartedAt < 3000 && previousRestartedAt > 0) {
      previousRestartedAt = 0;
    } else {
      previousRestartedAt = Date.now();
      await restartCurrentTrack();
      return;
    }
  } else {
    previousRestartedAt = 0;
  }

  if (command === "next" || command === "previous") {
    const nextIndex = activeQueueIndex + (command === "next" ? 1 : -1);
    if (nextIndex >= 0 && nextIndex < activeQueue.length) {
      playbackButton.disabled = true;
      try {
        if (await playTidalTrack(activeQueue[nextIndex])) activeQueueIndex = nextIndex;
      } finally {
        playbackButton.disabled = false;
      }
      return;
    }
    activeQueue = [];
    activeQueueIndex = -1;
  }

  const token = getHubToken();
  if (!token) {
    hubTokenStatus.textContent = "Enter BEO_API_TOKEN from hub/.env and select Save before using controls.";
    hubTokenInput.focus();
    return;
  }
  playbackButton.disabled = true;
  try {
    await tidalApi(
      `/speakers/${encodeURIComponent(speakerSelect.value)}/playback/${command}`,
      {method: "POST", headers: {"X-BEO-TOKEN": token}}
    );
    await loadNowPlaying();
  } catch (error) {
    handleHubTokenError(error);
    tidalStatus.textContent = `Playback command failed: ${error.message}`;
  } finally {
    playbackButton.disabled = false;
  }
});

initializeTidal();
window.setInterval(loadNowPlaying, 5000);
