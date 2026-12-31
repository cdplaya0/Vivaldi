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
    swipeQueueRetry.hidden = true;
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
    swipeQueueRetry.hidden = true;
    return false;
  }
  if (!albumViewLoaded) albumViewStatus.textContent = "Loading the speaker queue...";
  swipeQueueRetry.hidden = true;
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
    if (!state.position_known) {
      notes.push(state.current
        ? "Can't locate the current track in the speaker queue. Try playing an album or playlist, then retry."
        : "No current track was reported. Start playback, then retry.");
    }
    if (state.shuffle === true) notes.push("Shuffle is on; playback order may differ.");
    if (state.repeat === "track") notes.push("Repeat song is on; this track will repeat.");
    if (state.repeat === "all" && state.shuffle === true) {
      notes.push("Repeat all is on; playback may wrap around the queue.");
    }
    if (state.truncated) notes.push("The speaker queue may be incomplete; some neighbors may be unavailable.");
    albumViewStatus.textContent = notes.join(" ");
    swipeQueueRetry.hidden = state.position_known && !state.truncated;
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
    swipeQueueRetry.hidden = false;
    return false;
  }
}

swipeQueueRetry.addEventListener("click", () => loadAlbumView({force: true}));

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

window.addEventListener("resize", () => {
  if (document.body.dataset.view === "swipe-mode" && !swipeStart && !swipeSlide) {
    applyCarousel();
  }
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
