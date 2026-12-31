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

if (document.body.dataset.view === "swipe-mode") {
  showSwipeChrome();
  resetSwipeVisuals();
  loadAlbumView();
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
