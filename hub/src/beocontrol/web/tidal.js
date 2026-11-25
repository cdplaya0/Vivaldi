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
const repeatButton = document.querySelector("#repeat-song");
const repeatStatus = document.querySelector("#repeat-status");
const openQueueButton = document.querySelector("#open-queue");
const queueDialog = document.querySelector("#queue-dialog");
const queueClose = document.querySelector("#queue-close");
const queueShuffle = document.querySelector("#queue-shuffle");
const queueRepeatAll = document.querySelector("#queue-repeat-all");
const queueStatus = document.querySelector("#queue-status");
const queueList = document.querySelector("#queue-list");
const albumViewPage = document.querySelector("#swipe-mode-page");
const swipeGrid = albumViewPage.querySelector(".album-view-grid");
const albumViewSpeaker = document.querySelector("#album-view-speaker");
const albumViewStatus = document.querySelector("#album-view-status");
const albumPlaybackStatus = document.querySelector("#album-playback-status");
const currentTrackActions = document.querySelector(".current-track-actions");
const swipeFavorite = document.querySelector("#swipe-favorite");
const swipeRepeat = document.querySelector("#swipe-repeat");
const currentTrackFavorite = document.querySelector("#current-track-favorite");
const currentTrackPlaylist = document.querySelector("#current-track-playlist");
const currentArtist = document.querySelector("#tidal-artist");
const currentAlbum = document.querySelector("#tidal-album");
const musicInfoDialog = document.querySelector("#music-info-dialog");
const musicInfoTitle = document.querySelector("#music-info-title");
const musicInfoBody = document.querySelector("#music-info-body");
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
let repeatMode = null;
let repeatSpeaker = "";
let repeatGeneration = 0;
let repeatSaving = false;
let queueGeneration = 0;
let queueSaving = false;
let queueState = null;
let queueSpeaker = "";
let albumViewGeneration = 0;
let albumViewSpeakerId = "";
let albumViewTrackKey = "";
let albumStaleKey = "";
let albumStaleUntil = 0;
let albumViewLoaded = false;
let swipeStart = null;
let swipeInFlight = false;
let swipeSlide = null;
let albumQueue = null;
const SWIPE_SLIDE_MS = 560;
const SWIPE_MODES = ["dragging", "sliding", "returning", "resetting"];
let albumViewRequest = null;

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
  if (musicInfoDialog.open || playlistDialog.open || queueDialog.open) return;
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
    if (document.body.dataset.view === "swipe-mode") {
      albumPlaybackStatus.textContent = "Save the hub control token on System before using controls.";
    }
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
    if (document.body.dataset.view === "swipe-mode") {
      albumPlaybackStatus.textContent = `Could not restart track: ${error.message}`;
    }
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
      button.querySelector(".track-action-label").textContent = isFavorited
        ? "Favorited"
        : "Favorite";
      button.setAttribute(
        "aria-label",
        isFavorited ? "Remove track from Tidal favorites" : "Add track to Tidal favorites"
      );
      button.title = isFavorited ? "Remove from favorites" : "Add to favorites";
    } else if (button === swipeFavorite) {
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

function resetRepeatForSpeaker() {
  const speaker = speakerSelect.value;
  if (repeatSpeaker === speaker) return;
  repeatSpeaker = speaker;
  repeatMode = null;
  repeatGeneration += 1;
  repeatButton.disabled = true;
  repeatButton.setAttribute("aria-pressed", "false");
  repeatStatus.textContent = "";
}

async function loadRepeatMode() {
  resetRepeatForSpeaker();
  const speaker = speakerSelect.value;
  if (!speaker || repeatSaving) return;
  const generation = ++repeatGeneration;
  try {
    const state = await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/repeat`);
    if (generation !== repeatGeneration || speaker !== speakerSelect.value) return;
    if (!["none", "all", "track"].includes(state.repeat)) {
      throw new Error("Speaker returned an unknown repeat mode.");
    }
    repeatMode = state.repeat;
    repeatButton.setAttribute("aria-pressed", String(repeatMode === "track"));
    repeatButton.disabled = false;
    repeatStatus.textContent = "";
  } catch (error) {
    if (generation !== repeatGeneration || speaker !== speakerSelect.value) return;
    repeatMode = null;
    repeatButton.disabled = true;
    repeatStatus.textContent = `Could not read repeat setting: ${error.message}`;
  }
}

repeatButton.addEventListener("click", async () => {
  const token = getHubToken();
  if (!token) {
    repeatStatus.textContent = "Save the hub control token on System to change repeat.";
    return;
  }
  const speaker = speakerSelect.value;
  if (!speaker || repeatMode === null || repeatSaving) return;
  const enabled = repeatMode !== "track";
  repeatSaving = true;
  repeatGeneration += 1;
  repeatButton.disabled = true;
  repeatStatus.textContent = "";
  let failure = null;
  try {
    await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/repeat`, {
      method: "PUT",
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      body: JSON.stringify({enabled})
    });
  } catch (error) {
    handleHubTokenError(error);
    failure = error;
  } finally {
    repeatSaving = false;
    await loadRepeatMode();
    if (failure && speaker === speakerSelect.value) {
      repeatStatus.textContent = `Could not change repeat setting: ${failure.message}`;
    }
  }
});

// The swipe-mode repeat button drives the main one and mirrors its state.
function syncSwipeRepeat() {
  swipeRepeat.disabled = repeatButton.disabled;
  swipeRepeat.setAttribute("aria-pressed", repeatButton.getAttribute("aria-pressed") || "false");
}

swipeRepeat.addEventListener("click", () => repeatButton.click());
if (typeof MutationObserver === "function") {
  new MutationObserver(syncSwipeRepeat)
    .observe(repeatButton, {attributes: true, attributeFilter: ["disabled", "aria-pressed"]});
  new MutationObserver(() => {
    if (repeatStatus.textContent && document.body.dataset.view === "swipe-mode") {
      albumPlaybackStatus.textContent = repeatStatus.textContent;
    }
  }).observe(repeatStatus, {childList: true, characterData: true, subtree: true});
}

async function loadQueue() {
  const speaker = speakerSelect.value;
  const generation = ++queueGeneration;
  if (!queueDialog.open) return;
  if (queueSpeaker !== speaker) {
    queueSpeaker = speaker;
    queueList.innerHTML = "";
    queueShuffle.disabled = true;
    queueRepeatAll.disabled = true;
    queueStatus.textContent = "Loading the speaker queue...";
  }
  if (!speaker) {
    queueList.innerHTML = "";
    queueShuffle.disabled = true;
    queueRepeatAll.disabled = true;
    queueStatus.textContent = "Choose an online speaker first.";
    return;
  }
  try {
    const state = await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/queue`);
    if (generation !== queueGeneration || speaker !== speakerSelect.value || !queueDialog.open) return;
    queueShuffle.disabled = queueSaving || typeof state.shuffle !== "boolean";
    queueShuffle.setAttribute("aria-pressed", String(state.shuffle === true));
    queueRepeatAll.disabled = queueSaving;
    queueRepeatAll.setAttribute("aria-pressed", String(state.repeat === "all"));
    queueState = state.editable ? state : null;
    queueList.innerHTML = state.items.map((item, index) => {
      const title = item.track?.title || "Track details unavailable";
      const detail = item.track?.artist || [item.source, item.source_internal_id].filter(Boolean).join(" · ");
      const controls = state.editable ? `
        <div class="queue-actions">
          <button type="button" data-queue-edit="play" data-queue-index="${index}" aria-label="Play ${escapeHtml(title)} now" title="Play now">▶</button>
          <button type="button" data-queue-edit="up" data-queue-index="${index}" aria-label="Move up" title="Move up" ${index === 0 ? "disabled" : ""}>↑</button>
          <button type="button" data-queue-edit="down" data-queue-index="${index}" aria-label="Move down" title="Move down" ${index === state.items.length - 1 ? "disabled" : ""}>↓</button>
          <button type="button" data-queue-edit="remove" data-queue-index="${index}" aria-label="Remove from queue" title="Remove">✕</button>
        </div>` : "";
      return `<li><strong>${escapeHtml(title)}</strong><span>${escapeHtml(detail)}</span>${controls}</li>`;
    }).join("");
    const notes = [];
    if (!state.items.length && state.current_found) {
      notes.push(state.truncated ? "No upcoming tracks in the visible portion." : "Nothing queued next.");
    }
    if (!state.items.length && !state.current_found) notes.push("The speaker queue is empty.");
    if (state.items.length && !state.current_found) {
      notes.push("Showing the speaker queue; the current position could not be identified.");
    }
    if (state.truncated) notes.push("The speaker queue may be incomplete.");
    if (state.shuffle === true) notes.push("Shuffle is on; playback order may differ.");
    if (state.items.some(item => !item.track)) notes.push("Some track details are unavailable.");
    if (typeof state.shuffle !== "boolean") notes.push("Shuffle is unavailable on this speaker.");
    queueStatus.textContent = notes.join(" ");
  } catch (error) {
    if (generation !== queueGeneration || speaker !== speakerSelect.value || !queueDialog.open) return;
    queueShuffle.disabled = true;
    queueRepeatAll.disabled = true;
    queueList.innerHTML = "";
    queueStatus.textContent = `Could not load queue: ${error.message}`;
  }
}

openQueueButton.addEventListener("click", () => {
  queueStatus.textContent = "Loading the speaker queue...";
  queueList.innerHTML = "";
  queueShuffle.disabled = true;
  queueRepeatAll.disabled = true;
  queueDialog.showModal();
  loadQueue();
});
queueClose.addEventListener("click", () => queueDialog.close());

queueList.addEventListener("click", async event => {
  const button = event.target.closest("[data-queue-edit]");
  if (!button || !queueState || queueSaving) return;
  const token = getHubToken();
  const speaker = speakerSelect.value;
  if (!token || !speaker) {
    queueStatus.textContent = "Save the hub control token on System to edit the queue.";
    return;
  }
  const index = Number(button.dataset.queueIndex);
  const upcoming = queueState.items.map(item => item.source_internal_id);
  const current = queueState.current_track_id;
  let trackIds;
  let resume = true;
  switch (button.dataset.queueEdit) {
    case "play":
      trackIds = upcoming.slice(index);
      resume = false;
      break;
    case "remove":
      trackIds = [current, ...upcoming.filter((_, position) => position !== index)];
      break;
    case "up":
    case "down": {
      const target = index + (button.dataset.queueEdit === "up" ? -1 : 1);
      if (target < 0 || target >= upcoming.length) return;
      [upcoming[index], upcoming[target]] = [upcoming[target], upcoming[index]];
      trackIds = [current, ...upcoming];
      break;
    }
    default:
      return;
  }
  queueSaving = true;
  queueList.querySelectorAll("button").forEach(item => { item.disabled = true; });
  queueStatus.textContent = "Updating the queue...";
  try {
    await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/queue`, {
      method: "PUT",
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      body: JSON.stringify({track_ids: trackIds, resume})
    });
    if (!resume) setTimeout(() => loadNowPlaying(), 1500);
  } catch (error) {
    handleHubTokenError(error);
    queueStatus.textContent = `Could not update the queue: ${error.message}`;
  } finally {
    queueSaving = false;
    await loadQueue();
  }
});
queueDialog.addEventListener("close", () => { queueGeneration += 1; });

async function updateQueueSetting(setting) {
  const token = getHubToken();
  if (!token) {
    queueStatus.textContent = "Save the hub control token on System to change queue settings.";
    return;
  }
  const speaker = speakerSelect.value;
  if (!speaker || queueSaving) return;
  queueSaving = true;
  queueGeneration += 1;
  queueShuffle.disabled = true;
  queueRepeatAll.disabled = true;
  let failure = null;
  try {
    await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/queue/settings`, {
      method: "PUT",
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      body: JSON.stringify(setting)
    });
  } catch (error) {
    handleHubTokenError(error);
    failure = error;
  } finally {
    queueSaving = false;
    await loadQueue();
    await loadRepeatMode();
    if (failure && speaker === speakerSelect.value && queueDialog.open) {
      queueStatus.textContent = `Could not change queue settings: ${failure.message}`;
    }
  }
}

queueShuffle.addEventListener("click", () => {
  updateQueueSetting({shuffle: queueShuffle.getAttribute("aria-pressed") !== "true"});
});
queueRepeatAll.addEventListener("click", () => {
  updateQueueSetting({repeat: queueRepeatAll.getAttribute("aria-pressed") === "true" ? "none" : "all"});
});

function renderAlbumSlot(name, track, emptyLabel) {
  const slot = albumViewPage.querySelector(`[data-album-slot="${name}"]`);
  const image = slot.querySelector("img");
  const placeholder = slot.querySelector(".album-view-art span");
  slot.querySelector("h2").textContent = track?.title || emptyLabel;
  slot.querySelector(".album-view-artist").textContent = track ? (track.artist || "Artist unavailable") : "";
  slot.querySelector(".album-view-album").textContent = track ? (track.album || "Album unavailable") : "";
  const url = typeof track?.artwork_url === "string" && track.artwork_url.startsWith("https://")
    ? track.artwork_url
    : "";
  if (name === "current") {
    const background = albumViewPage.querySelector("#album-view-background");
    const backdrop = albumViewPage.querySelector(".listen-backdrop");
    if (url && background.getAttribute("src") !== url) background.src = url;
    if (!url) background.removeAttribute("src");
    backdrop.classList.toggle("has-artwork", Boolean(url));
  }
  if (url) {
    if (image.getAttribute("src") !== url) {
      delete image.dataset.failedUrl;
      image.src = url;
    }
    image.hidden = image.dataset.failedUrl === url;
    placeholder.hidden = !image.hidden;
  } else {
    image.hidden = true;
    image.removeAttribute("src");
    placeholder.hidden = false;
  }
}

function renderAlbumQueue(queue) {
  renderAlbumSlot("far-previous", queue.beforePrevious, "");
  renderAlbumSlot("previous", queue.previous, queue.labels.previous);
  renderAlbumSlot("current", queue.current, queue.labels.current);
  renderAlbumSlot("next", queue.next, queue.labels.next);
  renderAlbumSlot("far-next", queue.afterNext, "");
  if (document.body.dataset.view === "swipe-mode" && !swipeStart) applyCarousel();
}

function albumTrackKey(queueId, track) {
  return JSON.stringify([
    queueId || "", track?.source_internal_id || "",
    track?.title || "", track?.artist || "", track?.album || ""
  ]);
}

albumViewPage.querySelectorAll(".album-view-art img").forEach(image => {
  image.addEventListener("error", () => {
    image.dataset.failedUrl = image.getAttribute("src");
    image.hidden = true;
    image.parentElement.querySelector("span").hidden = false;
  });
});

function loadAlbumView({force = false} = {}) {
  const speaker = speakerSelect.value;
  if (!force && albumViewRequest && albumViewRequest.speaker === speaker) {
    return albumViewRequest.promise;
  }
  const request = {speaker, promise: null};
  request.promise = fetchAlbumView(speaker).finally(() => {
    if (albumViewRequest === request) albumViewRequest = null;
  });
  albumViewRequest = request;
  return request.promise;
}

async function fetchAlbumView(speaker) {
  if (document.body.dataset.view !== "swipe-mode") return false;
  const generation = ++albumViewGeneration;
  if (albumViewSpeakerId !== speaker) {
    albumViewSpeakerId = speaker;
    albumViewTrackKey = "";
    albumViewLoaded = false;
    albumQueue = null;
    renderAlbumSlot("far-previous", null, "");
    renderAlbumSlot("far-next", null, "");
    renderAlbumSlot("previous", null, "No previous track");
    renderAlbumSlot("current", null, "Nothing playing");
    renderAlbumSlot("next", null, "No next track");
  }
  albumViewPage.querySelectorAll("[data-playback]").forEach(button => {
    button.disabled = !speaker;
  });
  albumViewSpeaker.textContent = speaker
    ? `Playing on ${speakerSelect.selectedOptions[0]?.textContent.trim() || speaker}`
    : "";
  if (!speaker) {
    albumViewStatus.textContent = "Choose an online speaker in the player.";
    return false;
  }
  if (!albumViewLoaded) albumViewStatus.textContent = "Loading the speaker queue...";
  try {
    const state = await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/queue/context`);
        if (swipeSlide) await swipeSlide;
    if (generation !== albumViewGeneration || speaker !== speakerSelect.value ||
        document.body.dataset.view !== "swipe-mode") return false;
    const nextKey = albumTrackKey(state.queue_id, state.current);
    // Right after a swipe the speaker may still report the old track; keep the optimistic cards.
    if (albumStaleKey && nextKey === albumStaleKey && Date.now() < albumStaleUntil) return false;
    albumViewTrackKey = nextKey;
    albumViewLoaded = true;
    albumQueue = {
      previous: state.previous || null,
      beforePrevious: state.before_previous || null,
      current: state.current || null,
      next: state.next || null,
      afterNext: state.after_next || null,
      labels: {
        previous: state.position_known && !(state.truncated && state.repeat === "all")
          ? "No previous track" : "Previous unavailable",
        current: "Nothing playing",
        next: state.position_known && !state.truncated ? "No next track" : "Next unavailable"
      }
    };
    renderAlbumQueue(albumQueue);
    const notes = [];
    if (state.current && !state.position_known) {
      notes.push("The current position in the speaker queue is unavailable.");
    }
    if (state.shuffle === true) notes.push("Shuffle is on; playback order may differ.");
    if (state.repeat === "track") notes.push("Repeat song is on; this track will repeat.");
    if (state.repeat === "all" && state.shuffle === true) {
      notes.push("Repeat all is on; playback may wrap around the queue.");
    }
    if (state.truncated) notes.push("The speaker queue may be incomplete.");
    albumViewStatus.textContent = notes.join(" ");
    return true;
  } catch (error) {
    if (generation !== albumViewGeneration || speaker !== speakerSelect.value ||
        document.body.dataset.view !== "swipe-mode") return false;
    albumViewLoaded = false;
    albumQueue = null;
    renderAlbumSlot("far-previous", null, "");
    renderAlbumSlot("far-next", null, "");
    renderAlbumSlot("previous", null, "Previous unavailable");
    renderAlbumSlot("current", null, "Playback unavailable");
    renderAlbumSlot("next", null, "Next unavailable");
    albumViewStatus.textContent = `Could not load Swipe mode: ${error.message}`;
    return false;
  }
}

let swipeChromeTimer = 0;

function showSwipeChrome() {
  albumViewPage.classList.add("chrome-visible");
  window.clearTimeout(swipeChromeTimer);
  swipeChromeTimer = window.setTimeout(() => {
    albumViewPage.classList.remove("chrome-visible");
  }, 2800);
}

["pointermove", "pointerdown", "keydown"].forEach(name =>
  albumViewPage.addEventListener(name, showSwipeChrome));

window.addEventListener("view-changed", () => {
  if (document.body.dataset.view === "swipe-mode") showSwipeChrome();
  albumViewGeneration += 1;
  swipeStart = null;
  resetSwipeVisuals();
  if (document.body.dataset.view === "swipe-mode") loadAlbumView();
});

const swipeSlots = {
  "far-previous": albumViewPage.querySelector('[data-album-slot="far-previous"]'),
  previous: albumViewPage.querySelector('[data-album-slot="previous"]'),
  current: albumViewPage.querySelector('[data-album-slot="current"]'),
  next: albumViewPage.querySelector('[data-album-slot="next"]'),
  "far-next": albumViewPage.querySelector('[data-album-slot="far-next"]')
};

function prefersReducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function setSwipeMode(mode) {
  SWIPE_MODES.forEach(name => swipeGrid.classList.remove(`is-${name}`));
  if (mode) swipeGrid.classList.add(`is-${mode}`);
}

const SWIPE_ORDER = ["far-previous", "previous", "current", "next", "far-next"];
const SWIPE_STEP_RATIO = 0.95;
const COVERFLOW_TILT_DEG = 14;

// Coverflow pose for a card `k` slots from the center (fractional while dragging).
function coverflowPose(k, step) {
  const distance = Math.abs(k);
  const clamped = Math.max(-2, Math.min(2, k));
  const scale = 1 - 0.2 * Math.min(distance, 2);
  const opacity = distance <= 1 ? 1 - 0.45 * distance : Math.max(0, 0.55 * (2 - distance));
  return {
    transform: `translateX(${k * step}px) rotateY(${-clamped * COVERFLOW_TILT_DEG}deg) scale(${scale})`,
    opacity: String(opacity),
    zIndex: String(Math.round(100 - Math.min(distance, 3) * 30))
  };
}

// Places every card for a carousel shifted by `progress` slots (-1..1; positive moves toward next).
function applyCarousel(progress = 0, step = swipeStep()) {
  SWIPE_ORDER.forEach((name, index) => {
    const pose = coverflowPose(index - 2 - progress, step);
    const style = swipeSlots[name].style;
    style.setProperty("transform", pose.transform);
    style.setProperty("opacity", pose.opacity);
    style.setProperty("z-index", pose.zIndex);
  });
}

function resetSwipeVisuals() {
  setSwipeMode(null);
  applyCarousel();
}

function swipeStep() {
  // offsetWidth is the layout width, unaffected by the cards' transforms mid-animation.
  const slot = swipeSlots.current;
  const width = slot.offsetWidth || slot.getBoundingClientRect().width;
  return (width > 0 ? width : 360) * SWIPE_STEP_RATIO;
}

function canSlide(direction) {
  return Boolean(albumQueue && albumQueue[direction]);
}

function returnSwipeToRest() {
  if (prefersReducedMotion()) {
    resetSwipeVisuals();
    return;
  }
  setSwipeMode("returning");
  applyCarousel();
}

function cancelSwipe() {
  if (!swipeStart) return;
  swipeStart = null;
  returnSwipeToRest();
}

const SWIPE_LABELS = {
  "far-previous": "Previous", previous: "Previous", current: "Now playing", next: "Next", "far-next": "Next"
};

function assignSwipeSlot(slot, name) {
  swipeSlots[name] = slot;
  slot.dataset.albumSlot = name;
  slot.classList.toggle("album-view-current", name === "current");
  slot.classList.toggle("album-view-neighbor", name !== "current");
  slot.classList.toggle("album-view-far", name.startsWith("far-"));
  slot.setAttribute("aria-hidden", name.startsWith("far-") ? "true" : "false");
  const label = slot.querySelector(".album-view-label");
  if (label) label.textContent = SWIPE_LABELS[name];
}

// Rotates the existing card elements instead of re-rendering them, so the card that slid
// to the center keeps its loaded artwork and the swap is visually identical.
function rotateSwipeSlots(command) {
  const cards = SWIPE_ORDER.map(name => swipeSlots[name]);
  // Next moves every card one role toward the start; the first card wraps to the far end.
  const shifted = command === "next" ? [...cards.slice(1), cards[0]] : [cards[4], ...cards.slice(0, 4)];
  shifted.forEach((card, index) => assignSwipeSlot(card, SWIPE_ORDER[index]));
  swipeGrid.append(...shifted);
}

function finishSlide(command) {
  if (document.body.dataset.view !== "swipe-mode" || !albumQueue) return;
  const {beforePrevious, previous, current, next, afterNext, labels} = albumQueue;
  const placeholder = "Loading...";
  const shifted = command === "next"
    ? {beforePrevious: previous, previous: current, current: next, next: afterNext, afterNext: null}
    : {beforePrevious: null, previous: beforePrevious, current: previous, next: current,
       afterNext: next};
  const side = command === "next" ? "next" : "previous";
  setSwipeMode("resetting");
  rotateSwipeSlots(command);
  applyCarousel();
  // A neighbor beyond the old far card is unknown until the refresh lands.
  renderAlbumQueue({...shifted, labels: {...labels, [side]: shifted[side] ? labels[side] : placeholder}});
  void swipeGrid.offsetWidth;
  setSwipeMode(null);
}

function startSlide(command) {
  if (prefersReducedMotion()) {
    finishSlide(command);
    return null;
  }
  setSwipeMode("sliding");
  applyCarousel(command === "next" ? 1 : -1);
  swipeSlide = new Promise(resolve => {
    window.setTimeout(() => {
      swipeSlide = null;
      finishSlide(command);
      resolve();
    }, SWIPE_SLIDE_MS);
  });
  return swipeSlide;
}

async function rollbackSlide(command) {
  if (!albumQueue || document.body.dataset.view !== "swipe-mode") return;
  setSwipeMode("resetting");
  rotateSwipeSlots(command === "next" ? "previous" : "next");
  renderAlbumQueue(albumQueue);
  if (prefersReducedMotion()) {
    resetSwipeVisuals();
    return;
  }
  applyCarousel(command === "next" ? 1 : -1);
  void swipeGrid.offsetWidth;
  setSwipeMode("sliding");
  applyCarousel();
  await new Promise(resolve => window.setTimeout(resolve, SWIPE_SLIDE_MS));
  setSwipeMode(null);
}

swipeGrid.addEventListener("pointerdown", event => {
  if (!event.isPrimary) {
    cancelSwipe();
    return;
  }
  if (swipeInFlight || (event.pointerType === "mouse" && event.button !== 0)) return;
  swipeStart = {id: event.pointerId, x: event.clientX, y: event.clientY};
  swipeGrid.setPointerCapture(event.pointerId);
});

swipeGrid.addEventListener("pointermove", event => {
  if (!swipeStart || event.pointerId !== swipeStart.id) return;
  const dx = event.clientX - swipeStart.x;
  const dy = event.clientY - swipeStart.y;
  if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.25) {
    const direction = dx < 0 ? "next" : "previous";
    const step = swipeStep();
    const travelled = Math.min(Math.abs(dx), step) / step;
    setSwipeMode("dragging");
    // Without a neighbor the cards resist and snap back instead of sliding in.
    const progress = canSlide(direction) ? travelled : Math.min(0.12, travelled * 0.3);
    applyCarousel(direction === "next" ? progress : -progress);
  }
});

swipeGrid.addEventListener("pointerup", async event => {
  const start = swipeStart;
  if (!start || event.pointerId !== start.id) return;
  swipeStart = null;
  const dx = event.clientX - start.x;
  const dy = event.clientY - start.y;
  if (Math.abs(dx) < 60 || Math.abs(dx) <= Math.abs(dy) * 1.5 || swipeInFlight) {
    returnSwipeToRest();
    return;
  }
  const command = dx < 0 ? "next" : "previous";
  const slides = canSlide(command);
  previousRestartedAt = 0;
  swipeInFlight = true;
  albumPlaybackStatus.textContent = command === "next"
    ? "Moving to the next track..."
    : "Moving to the previous track...";
  let slide = null;
  if (slides) {
    slide = startSlide(command);
  } else {
    returnSwipeToRest();
  }
  try {
    const succeeded = await sendPlaybackCommand(command);
    if (slide) await slide;
    if (succeeded) {
      if (document.body.dataset.view === "swipe-mode") albumPlaybackStatus.textContent = "";
    } else if (slides) {
      await rollbackSlide(command);
    }
  } finally {
    swipeInFlight = false;
  }
});

swipeGrid.addEventListener("dragstart", event => event.preventDefault());
swipeGrid.addEventListener("pointercancel", cancelSwipe);
swipeGrid.addEventListener("lostpointercapture", cancelSwipe);
async function loadNowPlaying({refreshAlbum = true} = {}) {
  const speaker = speakerSelect.value;
  if (!speaker) return;
  try {
    const state = await tidalApi(`/speakers/${encodeURIComponent(speaker)}/tidal`);
    if (speaker !== speakerSelect.value) return;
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
    const libraryHidden = !accountActionsEnabled || !currentTrack;
    currentTrackActions.hidden = !currentTrack;
    currentTrackPlaylist.hidden = libraryHidden;
    swipeFavorite.hidden = libraryHidden;
    currentTrackFavorite.hidden = libraryHidden;
    if (currentTrack) {
      currentTrackFavorite.dataset.favoriteTrack = trackId;
      swipeFavorite.dataset.favoriteTrack = trackId;
      currentTrackPlaylist.dataset.playlistTrack = trackId;
      updateFavoriteButtons(trackId);
    }
    document.querySelector("#tidal-title").textContent = state.title || "Nothing playing";
    for (const [button, name] of [[currentArtist, state.artist], [currentAlbum, state.album]]) {
      button.textContent = name || "";
      button.disabled = !trackId || !name;
      button.dataset.infoTrack = trackId || "";
    }
    currentPositionMs = Number.isFinite(state.position_ms) ? state.position_ms : 0;
    currentDurationMs = Number.isFinite(state.duration_ms) && state.duration_ms > 0
      ? Math.round(state.duration_ms)
      : 0;
    currentPlaybackState = state.state || "unknown";
    updatePlayPauseButtons();
    const trackKey = albumTrackKey(state.queue_id, state);
    if (refreshAlbum && document.body.dataset.view === "swipe-mode" &&
        (!albumViewLoaded || albumViewSpeakerId !== speaker || trackKey !== albumViewTrackKey)) {
      loadAlbumView();
    }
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
      await loadRepeatMode();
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

speakerSelect.addEventListener("change", () => {
  loadRepeatMode();
  loadNowPlaying();
  if (queueDialog.open) loadQueue();
  loadAlbumView();
});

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
    await loadRepeatMode();
    await loadNowPlaying();
    if (queueDialog.open) await loadQueue();
    await loadAlbumView();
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
  const kind = new FormData(searchForm).get("kind") || "tracks";
  resultsElement.textContent = "Searching Tidal...";
  resultTracks.clear();
  try {
    const result = await tidalApi(`/tidal/search?q=${encodeURIComponent(query)}&kind=${encodeURIComponent(kind)}`);
    if (kind !== "tracks") {
      const items = result[kind] || [];
      resultsElement.innerHTML = items.map(item => `
      <article class="card track-result">
        ${item.artwork_url
          ? `<img src="${escapeHtml(item.artwork_url)}" alt="" loading="lazy">`
          : "<span class=\"track-art-placeholder\" aria-hidden=\"true\"></span>"}
        <div>
          <strong>${escapeHtml(item.title)}</strong>
          <p>${escapeHtml(item.artist || "")}${item.artist && item.track_count ? " · " : ""}${item.track_count ? `${item.track_count} tracks` : ""}</p>
        </div>
        <div class="track-actions">
          ${kind === "artists" ? "" : `
          <button type="button" data-collection-kind="${escapeHtml(kind)}" data-collection-id="${escapeHtml(item.id)}" data-collection-mode="play" data-collection-title="${escapeHtml(item.title)}">Play</button>
          <button type="button" data-collection-kind="${escapeHtml(kind)}" data-collection-id="${escapeHtml(item.id)}" data-collection-mode="queue" data-collection-title="${escapeHtml(item.title)}">Queue</button>`}
          <button type="button" data-open-kind="${escapeHtml(kind)}" data-open-id="${escapeHtml(item.id)}" data-open-title="${escapeHtml(item.title)}">${kind === "artists" ? "Albums" : "Tracks"}</button>
        </div>
      </article>`).join("") || `<p>No ${escapeHtml(kind)} found.</p>`;
      return;
    }
    const tracks = result.tracks || [];
    tracks.forEach(track => resultTracks.set(track.id, track));
    resultsElement.innerHTML = tracks.map(track => `
      <article class="card track-result">
        ${track.artwork_url
          ? `<img src="${escapeHtml(track.artwork_url)}" alt="" loading="lazy">`
          : "<span class=\"track-art-placeholder\" aria-hidden=\"true\"></span>"}
        <div>
          <strong>${escapeHtml(track.title)}</strong>
          <p>${track.artist ? `<button type="button" class="music-info-link" data-info-type="artist" data-info-track="${escapeHtml(track.id)}">${escapeHtml(track.artist)}</button>` : ""}${track.artist && track.album ? " · " : ""}${track.album ? `<button type="button" class="music-info-link" data-info-type="album" data-info-track="${escapeHtml(track.id)}">${escapeHtml(track.album)}</button>` : ""}</p>
        </div>
        <div class="track-actions">
          <button type="button" data-play-track="${escapeHtml(track.id)}">Play</button>
          <button type="button" data-queue-track="${escapeHtml(track.id)}">Queue</button>
          <button type="button" data-favorite-track="${escapeHtml(track.id)}" aria-pressed="false" ${accountActionsEnabled ? "" : "hidden"}>Favorite</button>
          <button type="button" data-playlist-track="${escapeHtml(track.id)}" ${accountActionsEnabled ? "" : "hidden"}>Playlist</button>
        </div>
      </article>`).join("") || "<p>No tracks found.</p>";
    tracks.forEach(track => updateFavoriteButtons(track.id));
  } catch (error) {
    resultsElement.textContent = `Search failed: ${error.message}`;
  }
});

// Album, playlist and artist detail dialog opened from search results.
const collectionDialog = document.querySelector("#collection-dialog");
const collectionTitle = document.querySelector("#collection-title");
const collectionActions = document.querySelector("#collection-actions");
const collectionStatus = document.querySelector("#collection-status");
const collectionList = document.querySelector("#collection-list");
let collectionTracks = [];
let collectionBack = null;
let collectionRequest = 0;

document.querySelector("#collection-close").addEventListener("click", () => collectionDialog.close());

async function openCollection(kind, id, title, back = null) {
  const request = ++collectionRequest;
  collectionBack = back;
  collectionTracks = [];
  collectionTitle.textContent = title;
  collectionList.innerHTML = "";
  collectionStatus.textContent = "Loading...";
  const backButton = back
    ? `<button type="button" data-open-back>← ${escapeHtml(back.title)}</button>`
    : "";
  collectionActions.innerHTML = backButton + (kind === "artists" ? "" : `
    <button type="button" data-collection-kind="${escapeHtml(kind)}" data-collection-id="${escapeHtml(id)}" data-collection-mode="play" data-collection-title="${escapeHtml(title)}">Play all</button>
    <button type="button" data-collection-kind="${escapeHtml(kind)}" data-collection-id="${escapeHtml(id)}" data-collection-mode="queue" data-collection-title="${escapeHtml(title)}">Queue all</button>`);
  if (!collectionDialog.open) collectionDialog.showModal();
  try {
    if (kind === "artists") {
      const {albums} = await tidalApi(`/tidal/artists/${encodeURIComponent(id)}/albums`);
      if (request !== collectionRequest) return;
      collectionList.innerHTML = albums.map(album => `
        <li><strong>${escapeHtml(album.title)}</strong>
          <span>${album.track_count ? `${album.track_count} tracks` : ""}</span>
          <div class="queue-actions">
            <button type="button" data-open-kind="albums" data-open-id="${escapeHtml(album.id)}" data-open-title="${escapeHtml(album.title)}" data-open-parent="${escapeHtml(id)}|${escapeHtml(title)}">Tracks</button>
          </div></li>`).join("");
      collectionStatus.textContent = albums.length ? "" : "No albums found.";
      return;
    }
    const {tracks} = await tidalApi(`/tidal/${kind}/${encodeURIComponent(id)}/tracks`);
    if (request !== collectionRequest) return;
    collectionTracks = tracks;
    collectionList.innerHTML = tracks.map((track, index) => `
      <li><strong>${escapeHtml(track.title)}</strong>
        <span>${escapeHtml(track.artist || "")}</span>
        <div class="queue-actions">
          <button type="button" data-collection-track="play" data-collection-index="${index}" aria-label="Play ${escapeHtml(track.title)} and the rest" title="Play from here">▶</button>
          <button type="button" data-collection-track="queue" data-collection-index="${index}" aria-label="Queue ${escapeHtml(track.title)}" title="Add to queue">+</button>
        </div></li>`).join("");
    collectionStatus.textContent = tracks.length ? "" : "No tracks found.";
  } catch (error) {
    if (request === collectionRequest) collectionStatus.textContent = `Could not load: ${error.message}`;
  }
}

collectionDialog.addEventListener("click", async event => {
  const back = event.target.closest("[data-open-back]");
  if (back && collectionBack) {
    openCollection("artists", collectionBack.id, collectionBack.title);
    return;
  }
  const trackButton = event.target.closest("[data-collection-track]");
  if (!trackButton) return;
  const token = getHubToken();
  const speaker = speakerSelect.value;
  if (!speaker || !token) {
    collectionStatus.textContent = speaker
      ? "Save the hub control token on System to play music."
      : "Choose an online speaker first.";
    return;
  }
  const index = Number(trackButton.dataset.collectionIndex);
  const track = collectionTracks[index];
  const play = trackButton.dataset.collectionTrack === "play";
  trackButton.disabled = true;
  collectionStatus.textContent = play ? "Starting..." : "Adding...";
  try {
    if (play) {
      await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/queue`, {
        method: "PUT",
        headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
        body: JSON.stringify({track_ids: collectionTracks.slice(index).map(item => item.id), resume: false})
      });
      setTimeout(() => loadNowPlaying(), 1500);
    } else {
      await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/queue/tracks`, {
        method: "POST",
        headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
        body: JSON.stringify({id: track.id})
      });
    }
    collectionStatus.textContent = play ? `Playing ${track.title}` : `Queued ${track.title}`;
  } catch (error) {
    handleHubTokenError(error);
    collectionStatus.textContent = `Could not ${play ? "play" : "queue"} ${track.title}: ${error.message}`;
  } finally {
    trackButton.disabled = false;
  }
});

function tidalInfoLink(url) {
  return typeof url === "string" && url.startsWith("https://tidal.com/")
    ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open in Tidal ↗</a>`
    : "";
}

async function showMusicInfo(trackId, type) {
  const requestId = `${trackId}:${type}:${Date.now()}`;
  musicInfoDialog.dataset.requestId = requestId;
  musicInfoTitle.textContent = type === "artist" ? "Artist info" : "Album info";
  musicInfoBody.textContent = "Loading from Tidal…";
  if (!musicInfoDialog.open) musicInfoDialog.showModal();
  try {
    const details = await tidalApi(`/tidal/tracks/${encodeURIComponent(trackId)}/details`);
    if (!musicInfoDialog.open || musicInfoDialog.dataset.requestId !== requestId) return;
    if (type === "artist") {
      musicInfoBody.innerHTML = details.artists.length
        ? details.artists.map(artist => `
            <section class="music-info-artist">
              <h3>${escapeHtml(artist.name)}</h3>
              ${Number.isInteger(artist.followers) ? `<p>${artist.followers.toLocaleString()} followers on Tidal</p>` : ""}
              ${tidalInfoLink(artist.url)}
            </section>`).join("")
        : "<p>Artist information is not available for this track.</p>";
      if (details.artists.length) {
        musicInfoBody.insertAdjacentHTML("beforeend", "<p>Artist biographies are not available through this Tidal connection.</p>");
      }
    } else {
      const album = details.album;
      if (!album) {
        musicInfoBody.textContent = "Album information is not available for this track.";
        return;
      }
      const trackCount = Number.isInteger(album.track_count) ? album.track_count : null;
      musicInfoBody.innerHTML = `
        <div class="music-info-album">
          ${album.artwork_url ? `<img src="${escapeHtml(album.artwork_url)}" alt="">` : ""}
          <div>
            <h3>${escapeHtml(album.title || "Untitled album")}</h3>
            ${album.release_date ? `<p>Released ${escapeHtml(album.release_date)}</p>` : ""}
            ${album.album_type ? `<p>${escapeHtml(album.album_type.replaceAll("_", " ").toLowerCase())}${trackCount !== null ? ` · ${trackCount} tracks` : ""}</p>` : ""}
            ${tidalInfoLink(album.url)}
          </div>
        </div>
        ${album.tracks.length ? `<h3>Tracks${trackCount !== null && album.tracks.length < trackCount ? ` (showing ${album.tracks.length} of ${trackCount})` : ""}</h3><ol class="music-info-tracks">${album.tracks.map(track => `<li>${escapeHtml(track.title)}</li>`).join("")}</ol>` : ""}
      `;
    }
  } catch (error) {
    if (musicInfoDialog.open && musicInfoDialog.dataset.requestId === requestId) {
      musicInfoBody.textContent = `Could not load information: ${error.message}`;
    }
  }
}

document.querySelector("#music-info-close").addEventListener("click", () => musicInfoDialog.close());
musicInfoDialog.addEventListener("close", showFocusControls);

document.addEventListener("click", async event => {
  const infoButton = event.target.closest("[data-info-track][data-info-type]");
  if (infoButton && infoButton.dataset.infoTrack) {
    await showMusicInfo(infoButton.dataset.infoTrack, infoButton.dataset.infoType);
    return;
  }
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

  const openButton = event.target.closest("[data-open-kind]");
  if (openButton) {
    const {openKind, openId, openTitle, openParent} = openButton.dataset;
    let back = null;
    if (openParent) {
      const [parentId, ...parentTitle] = openParent.split("|");
      back = {id: parentId, title: parentTitle.join("|")};
    }
    openCollection(openKind, openId, openTitle, back);
    return;
  }

  const collectionButton = event.target.closest("[data-collection-id]");
  if (collectionButton) {
    const token = getHubToken();
    const speaker = speakerSelect.value;
    if (!speaker) {
      tidalStatus.textContent = "Choose an online speaker first.";
      return;
    }
    if (!token) {
      tidalStatus.textContent = "Save the hub control token on System to play music.";
      return;
    }
    const {collectionKind, collectionId, collectionMode, collectionTitle} = collectionButton.dataset;
    collectionButton.disabled = true;
    tidalStatus.textContent = `${collectionMode === "play" ? "Starting" : "Queueing"} ${collectionTitle}...`;
    try {
      const result = await tidalApi(
        `/speakers/${encodeURIComponent(speaker)}/tidal/${collectionKind}/${encodeURIComponent(collectionId)}/${collectionMode}`,
        {method: "POST", headers: {"X-BEO-TOKEN": token}}
      );
      tidalStatus.textContent = `${collectionMode === "play" ? "Playing" : "Queued"} ${collectionTitle} (${result.tracks} tracks)`;
      if (collectionMode === "play") setTimeout(() => loadNowPlaying(), 1500);
      if (queueDialog.open && speaker === speakerSelect.value) await loadQueue();
    } catch (error) {
      handleHubTokenError(error);
      tidalStatus.textContent = `Could not ${collectionMode} ${collectionTitle}: ${error.message}`;
    } finally {
      collectionButton.disabled = false;
    }
    return;
  }

  const queueTrackButton = event.target.closest("[data-queue-track]");
  if (queueTrackButton) {
    const track = resultTracks.get(queueTrackButton.dataset.queueTrack);
    const token = getHubToken();
    const speaker = speakerSelect.value;
    if (!track || !speaker) {
      tidalStatus.textContent = "Choose an online speaker first.";
      return;
    }
    if (!token) {
      tidalStatus.textContent = "Save the hub control token on System to add tracks to the queue.";
      return;
    }
    queueTrackButton.disabled = true;
    try {
      await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/queue/tracks`, {
        method: "POST",
        headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
        body: JSON.stringify({id: track.id})
      });
      tidalStatus.textContent = `Added to speaker queue: ${track.title}`;
      if (queueDialog.open && speaker === speakerSelect.value) await loadQueue();
    } catch (error) {
      handleHubTokenError(error);
      tidalStatus.textContent = `Could not add track to queue: ${error.message}`;
    } finally {
      queueTrackButton.disabled = false;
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
      await playTidalTrack(track);
    } finally {
      trackButton.disabled = false;
    }
    return;
  }

  const playbackButton = event.target.closest("[data-playback]");
  if (!playbackButton || !speakerSelect.value) return;
  if (document.body.dataset.view === "swipe-mode") albumPlaybackStatus.textContent = "";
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

  playbackButton.disabled = true;
  try {
    await sendPlaybackCommand(command);
  } finally {
    playbackButton.disabled = false;
  }
});

const PLAY_ICON = "M8 5.5v13l11-6.5z";
const PAUSE_ICON = "M7 5h3.6v14H7zM13.4 5H17v14h-3.4z";

function updatePlayPauseButtons() {
  const playing = /^(play|playing|started|buffering)$/i.test(currentPlaybackState);
  document.querySelectorAll(".primary-control[data-playback]").forEach(button => {
    button.dataset.playback = playing ? "pause" : "play";
    button.setAttribute("aria-label", playing ? "Pause" : "Play");
    button.title = playing ? "Pause" : "Play";
    button.querySelector("path").setAttribute("d", playing ? PAUSE_ICON : PLAY_ICON);
  });
}

async function sendPlaybackCommand(command) {
  const speaker = speakerSelect.value;
  if (!speaker) {
    if (document.body.dataset.view === "swipe-mode") {
      albumPlaybackStatus.textContent = "Choose an online speaker before using controls.";
    }
    return false;
  }
  const token = getHubToken();
  if (!token) {
    hubTokenStatus.textContent = "Enter BEO_API_TOKEN from hub/.env and select Save before using controls.";
    if (document.body.dataset.view === "swipe-mode") {
      albumPlaybackStatus.textContent = "Save the hub control token on System before using controls.";
    }
    hubTokenInput.focus();
    return false;
  }
  const swipeMode = document.body.dataset.view === "swipe-mode" &&
    (command === "next" || command === "previous");
  if (swipeMode && albumViewLoaded) {
    albumStaleKey = albumViewTrackKey;
    albumStaleUntil = Date.now() + 8000;
  }
  try {
    await tidalApi(
      `/speakers/${encodeURIComponent(speaker)}/playback/${command}`,
      {method: "POST", headers: {"X-BEO-TOKEN": token}}
    );
    for (let attempt = 0; attempt < 8; attempt++) {
      await Promise.all([
        loadNowPlaying({refreshAlbum: !swipeMode}),
        swipeMode ? loadAlbumView({force: true}) : null
      ]);
      if (!swipeMode || !albumStaleKey || albumViewTrackKey !== albumStaleKey) break;
      await new Promise(resolve => window.setTimeout(resolve, 600));
    }
    const stillStale = swipeMode && albumStaleKey && albumViewTrackKey === albumStaleKey;
    albumStaleKey = "";
    if (stillStale) await loadAlbumView({force: true});
    return true;
  } catch (error) {
    albumStaleKey = "";
    handleHubTokenError(error);
    tidalStatus.textContent = `Playback command failed: ${error.message}`;
    if (document.body.dataset.view === "swipe-mode") {
      albumPlaybackStatus.textContent = `Playback command failed: ${error.message}`;
    }
    return false;
  }
}

initializeTidal();
window.setInterval(() => {
  loadNowPlaying();
  loadRepeatMode();
}, 5000);
window.setInterval(() => {
  if (queueDialog.open && !queueSaving) loadQueue();
  if (document.body.dataset.view === "swipe-mode") loadAlbumView();
}, 15000);
