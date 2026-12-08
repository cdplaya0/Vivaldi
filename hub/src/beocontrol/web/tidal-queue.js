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
