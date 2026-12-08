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
