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
    localStorage.setItem("beocontrol-api-token", token);
    hubTokenStatus.textContent = "Hub token verified and saved on this device.";
  } catch (error) {
    localStorage.removeItem("beocontrol-api-token");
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
  seekingInput = null;
  currentPositionMs = 0;
  currentDurationMs = 0;
  renderProgress();
  loadRepeatMode();
  loadNowPlaying();
  if (queueDialog.open) loadQueue();
  loadAlbumView();
});

async function seekPlayback(input) {
  const token = getHubToken();
  if (!token) {
    hubTokenStatus.textContent = "Save the hub control token on System before seeking.";
    if (document.body.dataset.view === "swipe-mode") {
      albumPlaybackStatus.textContent = "Save the hub control token on System before seeking.";
    }
    seekingInput = null;
    renderProgress();
    return;
  }
  const speaker = speakerSelect.value;
  if (!speaker || input.disabled || seekSaving) {
    seekingInput = null;
    renderProgress();
    return;
  }

  const positionMs = Number(input.value);
  seekSaving = true;
  renderProgress();
  try {
    await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/seek`, {
      method: "POST",
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      body: JSON.stringify({position_ms: positionMs})
    });
    if (document.body.dataset.view === "swipe-mode") albumPlaybackStatus.textContent = "";
  } catch (error) {
    handleHubTokenError(error);
    tidalStatus.textContent = `Could not seek playback: ${error.message}`;
    if (document.body.dataset.view === "swipe-mode") {
      albumPlaybackStatus.textContent = `Could not seek playback: ${error.message}`;
    }
  } finally {
    seekingInput = null;
    await loadNowPlaying();
    seekSaving = false;
    renderProgress();
  }
}

for (const input of [progressInput, swipeProgressInput]) {
  input.addEventListener("input", () => {
    seekingInput = input;
    renderProgress();
  });
  input.addEventListener("change", () => seekPlayback(input));
}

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

function collectionCards(items, kind) {
  return items.map(item => `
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
      </article>`).join("");
}

const libraryStatus = document.querySelector("#tidal-library-status");
const libraryResults = document.querySelector("#tidal-library-results");
const libraryMore = document.querySelector("#tidal-library-more");
const libraryButtons = document.querySelectorAll("[data-library-kind]");
let libraryKind = "";
let libraryCursor = null;
let libraryGeneration = 0;

async function loadLibrary(kind, cursor = null) {
  const generation = ++libraryGeneration;
  libraryKind = kind;
  libraryButtons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.libraryKind === kind)));
  if (!cursor) libraryResults.innerHTML = "";
  libraryMore.hidden = true;
  libraryStatus.textContent = "Loading your library...";
  try {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    const page = await tidalApi(`/tidal/library/${encodeURIComponent(kind)}${query}`);
    if (generation !== libraryGeneration) return;
    libraryResults.insertAdjacentHTML("beforeend", collectionCards(page.items, kind));
    libraryCursor = page.next_cursor;
    libraryMore.hidden = !libraryCursor;
    libraryStatus.textContent = libraryResults.children.length ? "" : `No favorite ${kind} found.`;
  } catch (error) {
    if (generation !== libraryGeneration) return;
    libraryStatus.textContent = `Could not load your library: ${error.message}`;
    if (cursor) {
      libraryCursor = cursor;
      libraryMore.hidden = false;
    }
  }
}

libraryButtons.forEach(button => button.addEventListener("click", () => loadLibrary(button.dataset.libraryKind)));
libraryMore.addEventListener("click", () => loadLibrary(libraryKind, libraryCursor));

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
      resultsElement.innerHTML = collectionCards(items, kind) || `<p>No ${escapeHtml(kind)} found.</p>`;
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
