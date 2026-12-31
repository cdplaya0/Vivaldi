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
  for (const [input, elapsedLabel, durationLabel] of [
    [progressInput, elapsedTime, durationTime],
    [swipeProgressInput, swipeElapsedTime, swipeDurationTime]
  ]) {
    input.max = String(duration);
    input.disabled = duration === 0 || seekSaving;
    if (input !== seekingInput) input.value = String(position);
    elapsedLabel.textContent = formatTime(input === seekingInput ? Number(input.value) : position);
    durationLabel.textContent = formatTime(duration);
  }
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
