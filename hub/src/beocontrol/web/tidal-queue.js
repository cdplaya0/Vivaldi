let queueEditing = false;
let queueDraft = [];
let queueInfo = null;
let queueEditOriginal = "";
let queueNotice = "";
let queueDrag = null;

function queueRowDetails(item) {
  return {
    title: item.track?.title || "Track details unavailable",
    detail: item.track?.artist || [item.source, item.source_internal_id].filter(Boolean).join(" · "),
  };
}

function setQueueModeButtons() {
  const editable = Boolean(queueInfo?.editable) && !queueSaving;
  queueEditButton.hidden = queueEditing;
  queueEditButton.disabled = !editable;
  queueSavePlaylistButton.hidden = queueEditing;
  queueSavePlaylistButton.disabled = !queueInfo?.current_found || queueSaving;
  queueCancelButton.hidden = !queueEditing;
  queueDoneButton.hidden = !queueEditing;
  queueCancelButton.disabled = queueSaving;
  queueDoneButton.disabled = queueSaving;
  queueClose.hidden = queueEditing;
}

function renderQueueEditor(focus) {
  queueList.classList.add("editing");
  queueList.innerHTML = queueDraft.map((row, index) => `
    <li data-queue-id="${escapeHtml(row.queue_id)}">
      <span class="queue-handle" data-queue-handle role="img" aria-label="Drag to reorder ${escapeHtml(row.title)}" title="Drag to reorder">⋮⋮</span>
      <div class="queue-row-text"><strong>${escapeHtml(row.title)}</strong><span>${escapeHtml(row.detail)}</span></div>
      <div class="queue-actions">
        <button type="button" data-queue-edit="up" data-queue-id="${escapeHtml(row.queue_id)}" aria-label="Move ${escapeHtml(row.title)} up" title="Move up" ${index === 0 ? "disabled" : ""}>↑</button>
        <button type="button" data-queue-edit="down" data-queue-id="${escapeHtml(row.queue_id)}" aria-label="Move ${escapeHtml(row.title)} down" title="Move down" ${index === queueDraft.length - 1 ? "disabled" : ""}>↓</button>
        <button type="button" data-queue-edit="remove" data-queue-id="${escapeHtml(row.queue_id)}" aria-label="Remove ${escapeHtml(row.title)}" title="Remove">✕</button>
      </div>
    </li>`).join("");
  if (focus) {
    const id = CSS.escape(focus.id);
    const target = queueList.querySelector(`[data-queue-edit="${focus.action}"][data-queue-id="${id}"]:not(:disabled)`)
      || queueList.querySelector(`[data-queue-id="${id}"] button:not(:disabled)`);
    if (target) target.focus();
  }
}

function describeEditing() {
  const notes = [];
  const notice = keepLimitNotice(queueInfo?.upcoming_total || 0);
  if (notice) notes.push(notice);
  if (queueInfo?.shuffle === true) notes.push("Shuffle is on; playback order may differ.");
  queueStatus.textContent = notes.join(" ")
    || "Drag the handles, or use the arrows, to reorder. Nothing changes on the speaker until you press Done.";
}

async function loadQueue() {
  const speaker = speakerSelect.value;
  const generation = ++queueGeneration;
  if (!queueDialog.open) return;
  if (queueEditing) return;
  if (queueSpeaker !== speaker) {
    queueSpeaker = speaker;
    queueList.innerHTML = "";
    queueInfo = null;
    queueShuffle.disabled = true;
    queueRepeatAll.disabled = true;
    queueStatus.textContent = "Loading the speaker queue...";
    setQueueModeButtons();
  }
  if (!speaker) {
    queueList.innerHTML = "";
    queueInfo = null;
    queueShuffle.disabled = true;
    queueRepeatAll.disabled = true;
    queueStatus.textContent = "Choose an online speaker first.";
    setQueueModeButtons();
    return;
  }
  try {
    const state = await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/queue`);
    if (generation !== queueGeneration || speaker !== speakerSelect.value || !queueDialog.open || queueEditing) return;
    queueShuffle.disabled = queueSaving || typeof state.shuffle !== "boolean";
    queueShuffle.setAttribute("aria-pressed", String(state.shuffle === true));
    queueRepeatAll.disabled = queueSaving;
    queueRepeatAll.setAttribute("aria-pressed", String(state.repeat === "all"));
    queueInfo = state;
    queueState = state.editable ? state : null;
    queueList.classList.remove("editing");
    queueList.innerHTML = state.items.map((item, index) => {
      const {title, detail} = queueRowDetails(item);
      const controls = state.editable ? `
        <div class="queue-actions">
          <button type="button" data-queue-edit="play" data-queue-index="${index}" aria-label="Play ${escapeHtml(title)} now" title="Play now">▶</button>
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
    if (state.truncated) notes.push(`Showing the next ${state.items.length} of ${state.upcoming_total} songs.`);
    if (state.shuffle === true) notes.push("Shuffle is on; playback order may differ.");
    if (state.items.some(item => !item.track)) notes.push("Some track details are unavailable.");
    if (typeof state.shuffle !== "boolean") notes.push("Shuffle is unavailable on this speaker.");
    if (state.current_found && !state.editable) notes.push("Editing needs every visible song to be from Tidal.");
    queueStatus.textContent = [queueNotice, ...notes].filter(Boolean).join(" ");
    queueNotice = "";
    setQueueModeButtons();
  } catch (error) {
    if (generation !== queueGeneration || speaker !== speakerSelect.value || !queueDialog.open) return;
    queueShuffle.disabled = true;
    queueRepeatAll.disabled = true;
    queueInfo = null;
    queueList.innerHTML = "";
    queueStatus.textContent = `Could not load queue: ${error.message}`;
    setQueueModeButtons();
  }
}

function endQueueEditing() {
  queueEditing = false;
  queueDraft = [];
  queueDrag = null;
  queueList.classList.remove("editing");
  queueShuffle.disabled = false;
  queueRepeatAll.disabled = false;
}

openQueueButton.addEventListener("click", () => {
  queueStatus.textContent = "Loading the speaker queue...";
  queueList.innerHTML = "";
  queueInfo = null;
  queueShuffle.disabled = true;
  queueRepeatAll.disabled = true;
  setQueueModeButtons();
  queueDialog.showModal();
  loadQueue();
});
queueClose.addEventListener("click", () => queueDialog.close());

queueEditButton.addEventListener("click", () => {
  if (!queueInfo?.editable || queueSaving) return;
  queueEditing = true;
  queueGeneration += 1;
  queueDraft = queueInfo.items.map(item => ({
    queue_id: item.queue_id,
    track_id: item.source_internal_id,
    ...queueRowDetails(item),
  }));
  queueEditOriginal = queueDraft.map(row => row.queue_id).join(",");
  queueShuffle.disabled = true;
  queueRepeatAll.disabled = true;
  renderQueueEditor();
  describeEditing();
  setQueueModeButtons();
});

queueCancelButton.addEventListener("click", () => {
  endQueueEditing();
  setQueueModeButtons();
  loadQueue();
});

queueDoneButton.addEventListener("click", async () => {
  if (!queueEditing || queueSaving) return;
  const speaker = speakerSelect.value;
  if (!speaker) return;
  if (queueDraft.map(row => row.queue_id).join(",") === queueEditOriginal) {
    endQueueEditing();
    setQueueModeButtons();
    loadQueue();
    return;
  }
  const token = await requestAccessCode();
  if (!token) return;
  queueSaving = true;
  setQueueModeButtons();
  queueList.querySelectorAll("button").forEach(item => { item.disabled = true; });
  queueStatus.textContent = "Updating the queue...";
  let failed = false;
  try {
    const latest = await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/queue`);
    const plan = planQueueRebuild(queueDraft, latest);
    if (plan.error) throw new Error(plan.error);
    await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/queue`, {
      method: "PUT",
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      body: JSON.stringify({track_ids: plan.trackIds, resume: true})
    });
    const notes = [];
    if (plan.dropped) notes.push(`The speaker moved on while you edited, so ${plan.dropped} earlier ${plan.dropped === 1 ? "song was" : "songs were"} dropped.`);
    if (plan.cutOff) notes.push(`${plan.cutOff} ${plan.cutOff === 1 ? "song" : "songs"} past the first ${QUEUE_KEEP_LIMIT} did not stay.`);
    queueNotice = notes.join(" ");
  } catch (error) {
    failed = true;
    handleHubTokenError(error);
    queueStatus.textContent = `Could not update the queue: ${error.message}. Your edits are still here; press Done to try again.`;
  } finally {
    queueSaving = false;
    if (failed) {
      renderQueueEditor();
      setQueueModeButtons();
    } else {
      endQueueEditing();
      setQueueModeButtons();
      await loadQueue();
    }
  }
});

queueList.addEventListener("click", async event => {
  const button = event.target.closest("[data-queue-edit]");
  if (!button || queueSaving) return;
  if (queueEditing) {
    const index = queueDraft.findIndex(row => row.queue_id === button.dataset.queueId);
    if (index < 0) return;
    const action = button.dataset.queueEdit;
    if (action === "remove") {
      const neighbor = queueDraft[index + 1] || queueDraft[index - 1];
      queueDraft.splice(index, 1);
      renderQueueEditor(neighbor ? {id: neighbor.queue_id, action: "remove"} : null);
    } else if (action === "up" || action === "down") {
      const id = queueDraft[index].queue_id;
      queueDraft = moveQueueItem(queueDraft, index, index + (action === "up" ? -1 : 1));
      renderQueueEditor({id, action});
    }
    return;
  }
  if (button.dataset.queueEdit !== "play" || !queueState) return;
  const speaker = speakerSelect.value;
  if (!speaker) return;
  const token = await requestAccessCode();
  if (!token) return;
  const trackIds = queueState.items
    .map(item => item.source_internal_id)
    .slice(Number(button.dataset.queueIndex), QUEUE_KEEP_LIMIT);
  queueSaving = true;
  setQueueModeButtons();
  queueList.querySelectorAll("button").forEach(item => { item.disabled = true; });
  queueStatus.textContent = "Updating the queue...";
  try {
    await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/queue`, {
      method: "PUT",
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      body: JSON.stringify({track_ids: trackIds, resume: false})
    });
    setTimeout(() => loadNowPlaying(), 1500);
  } catch (error) {
    handleHubTokenError(error);
    queueStatus.textContent = `Could not update the queue: ${error.message}`;
  } finally {
    queueSaving = false;
    await loadQueue();
  }
});

// Dragging uses pointer events so touch works. The list holds the capture because
// moving a row in the DOM would drop a capture held by the row's own handle.
queueList.addEventListener("pointerdown", event => {
  const handle = event.target.closest("[data-queue-handle]");
  if (!handle || !queueEditing || queueSaving) return;
  const row = handle.closest("li");
  queueDrag = {row, pointerId: event.pointerId};
  queueList.setPointerCapture(event.pointerId);
  row.classList.add("dragging");
  event.preventDefault();
});
queueList.addEventListener("pointermove", event => {
  if (!queueDrag || event.pointerId !== queueDrag.pointerId) return;
  const {row} = queueDrag;
  const others = [...queueList.children].filter(item => item !== row);
  const before = others.find(item => {
    const box = item.getBoundingClientRect();
    return event.clientY < box.top + box.height / 2;
  });
  if (before !== row.nextElementSibling) queueList.insertBefore(row, before || null);
});
function finishQueueDrag(event) {
  if (!queueDrag || event.pointerId !== queueDrag.pointerId) return;
  const byId = new Map(queueDraft.map(row => [row.queue_id, row]));
  const id = queueDrag.row.dataset.queueId;
  queueDraft = [...queueList.children].map(item => byId.get(item.dataset.queueId));
  queueDrag = null;
  renderQueueEditor({id, action: "up"});
}
queueList.addEventListener("pointerup", finishQueueDrag);
queueList.addEventListener("pointercancel", finishQueueDrag);
queueDialog.addEventListener("close", () => {
  queueGeneration += 1;
  if (queueEditing) endQueueEditing();
});

queueSavePlaylistButton.addEventListener("click", () => {
  if (!queueInfo?.current_found) return;
  queueSaveName.value = defaultPlaylistName(new Date());
  queueSaveCount.textContent = `${queueInfo.upcoming_total + 1} songs: the playing song and everything in Up Next.`;
  queueSaveStatus.textContent = accountActionsEnabled
    ? ""
    : "Your Tidal login can't create playlists yet. Reconnect Tidal to allow it.";
  queueSaveReconnect.hidden = accountActionsEnabled;
  queueSaveSubmit.hidden = !accountActionsEnabled;
  queueSaveSubmit.disabled = false;
  queueSaveName.disabled = !accountActionsEnabled;
  queueSaveDialog.showModal();
});
queueSaveCancel.addEventListener("click", () => queueSaveDialog.close());
queueSaveForm.addEventListener("submit", async event => {
  event.preventDefault();
  const speaker = speakerSelect.value;
  const name = queueSaveName.value.trim();
  if (!speaker || !name || queueSaveSubmit.disabled) return;
  const token = await requestAccessCode();
  if (!token) return;
  queueSaveSubmit.disabled = true;
  queueSaveStatus.textContent = "Saving the playlist...";
  try {
    const result = await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/queue/playlist`, {
      method: "POST",
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      body: JSON.stringify({name})
    });
    queueSaveStatus.textContent = playlistSaveMessage(result);
    queueSaveSubmit.hidden = true;
    queueSaveCancel.focus();
    if (accountActionsEnabled) loadPlaylists();
  } catch (error) {
    handleHubTokenError(error);
    queueSaveSubmit.disabled = false;
    if (error.status === 403) {
      queueSaveStatus.textContent = "Your Tidal login can't create playlists yet. Reconnect Tidal to allow it.";
      queueSaveReconnect.hidden = false;
      queueSaveSubmit.hidden = true;
    } else {
      queueSaveStatus.textContent = `Could not save the playlist: ${error.message}`;
    }
  }
});

async function updateQueueSetting(setting) {
  const speaker = speakerSelect.value;
  if (!speaker || queueSaving) return;
  const token = await requestAccessCode();
  if (!token) return;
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
