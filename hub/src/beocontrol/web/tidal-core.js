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
    forgetAccessCode();
    requestAccessCode(REJECTED_CODE_MESSAGE);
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

const tidalStatus = document.querySelector("#tidal-status");
const connectButton = document.querySelector("#tidal-connect");
const focusModeToggle = document.querySelector("#focus-mode-toggle");
const focusModeExit = document.querySelector("#focus-mode-exit");
const player = document.querySelector("#tidal-player");
const speakerSelect = document.querySelector("#tidal-speaker");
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
const swipeProgressInput = document.querySelector("#swipe-progress");
const swipeElapsedTime = document.querySelector("#swipe-elapsed");
const swipeDurationTime = document.querySelector("#swipe-duration");
const repeatButton = document.querySelector("#repeat-song");
const repeatStatus = document.querySelector("#repeat-status");
const openQueueButton = document.querySelector("#open-queue");
const queueDialog = document.querySelector("#queue-dialog");
const queueClose = document.querySelector("#queue-close");
const queueShuffle = document.querySelector("#queue-shuffle");
const queueRepeatAll = document.querySelector("#queue-repeat-all");
const queueStatus = document.querySelector("#queue-status");
const queueList = document.querySelector("#queue-list");
const queueEditButton = document.querySelector("#queue-edit");
const queueSavePlaylistButton = document.querySelector("#queue-save-playlist");
const queueCancelButton = document.querySelector("#queue-cancel");
const queueDoneButton = document.querySelector("#queue-done");
const queueSaveDialog = document.querySelector("#queue-save-dialog");
const queueSaveForm = document.querySelector("#queue-save-form");
const queueSaveName = document.querySelector("#queue-save-name");
const queueSaveCount = document.querySelector("#queue-save-count");
const queueSaveStatus = document.querySelector("#queue-save-status");
const queueSaveReconnect = document.querySelector("#queue-save-reconnect");
const queueSaveCancel = document.querySelector("#queue-save-cancel");
const queueSaveSubmit = document.querySelector("#queue-save-submit");
const albumViewPage = document.querySelector("#swipe-mode-page");
const swipeGrid = albumViewPage.querySelector(".album-view-grid");
const albumViewSpeaker = document.querySelector("#album-view-speaker");
const albumViewStatus = document.querySelector("#album-view-status");
const swipeQueueRetry = document.querySelector("#swipe-queue-retry");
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
let seekingInput = null;
let seekSaving = false;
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
