async function api(path, options = {}) {
  const response = await fetch(path, options);
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

function escapeMarkup(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
}

const viewLinks = [...document.querySelectorAll("[data-view]")];
const pages = [...document.querySelectorAll("[data-page]")];
const systemStatus = document.querySelector("#system-status");
const scenesStatus = document.querySelector("#scenes-status");
const connectionLabel = document.querySelector("#connection-label");

function currentView() {
  const hash = window.location.hash.slice(1);
  if (hash === "system" || hash === "speakers-section" || hash === "discovery-section") {
    return "system";
  }
  if (hash === "scenes" || hash === "scenes-section") return "scenes";
  if (hash === "favorites") return "favorites";
  if (hash === "lights") return "lights";
  if (hash === "swipe-mode" || hash === "album-view") return "swipe-mode";
  return "listen";
}

function showView(view) {
  const activeView = pages.some(page => page.dataset.page === view) ? view : "listen";
  document.body.dataset.view = activeView;
  for (const page of pages) page.hidden = page.dataset.page !== activeView;
  for (const link of viewLinks) {
    if (link.dataset.view === activeView ||
        (activeView === "swipe-mode" && link.closest("nav") && link.dataset.view === "listen")) {
      link.setAttribute("aria-current", "page");
    }
    else link.removeAttribute("aria-current");
  }
  window.dispatchEvent(new Event("view-changed"));
}

viewLinks.forEach(link => {
  link.addEventListener("click", event => {
    event.preventDefault();
    const view = link.dataset.view;
    if (window.location.hash !== `#${view}`) {
      window.history.pushState(null, "", `#${view}`);
    }
    showView(view);
  });
});

window.addEventListener("hashchange", () => showView(currentView()));
window.addEventListener("popstate", () => showView(currentView()));
showView(currentView());

const sourceNames = {tidal: "Tidal", spotify: "Spotify", airplay: "AirPlay", netRadio: "Radio", line: "Line in"};
let speakerList = [];

// The sub line says what the speaker plays; a speaker that follows another over
// Beolink has no source of its own to name. A pair or group also counts its speakers.
function speakerSubline(speaker) {
  if (!speaker.online) return "Offline";
  const source = speaker.source;
  let state = "Idle";
  if (source === "beolink") {
    state = speaker.following ? `Playing with ${speaker.following}` : "Following another speaker";
  }
  else if (source && source !== "No active source") state = `Playing ${sourceNames[source] || source}`;
  const members = speaker.members || [];
  if (!members.length) return state;
  const off = members.filter(member => !member.online).length;
  return off
    ? `${state} · ${off} of ${members.length} speakers offline`
    : `${state} · ${members.length} speakers`;
}

function speakerName(speaker) {
  return speaker.name || speaker.speaker_id;
}

// A speaker in a pair is not listed on its own; its sheet opens from the pair's sheet.
function speakerById(speakerId) {
  const listed = speakerList.find(speaker => speaker.speaker_id === speakerId);
  if (listed) return listed;
  for (const group of speakerList) {
    const member = (group.members || []).find(item => item.speaker_id === speakerId);
    if (member) return {...member, kind: "speaker", pairName: group.name};
  }
  return undefined;
}

const speakerSheet = document.querySelector("#speaker-sheet");
const speakerSheetStatus = document.querySelector("#speaker-sheet-status");
const addSpeakerSheet = document.querySelector("#add-speaker-sheet");
const addSpeakerStatus = document.querySelector("#add-speaker-status");

async function loadSpeakers() {
  try {
    speakerList = await api("/speakers");
    const speakers = speakerList.filter(speaker => speaker.kind !== "group");
    renderGroups(speakerList.filter(speaker => speaker.kind === "group"));
    document.querySelector("#speakers").innerHTML = speakers.map(speaker => {
      const id = escapeMarkup(speaker.speaker_id);
      return `
      <div class="settings-row speaker-device ${speaker.online ? "is-online" : "is-offline"}">
        <button type="button" class="speaker-row-main" data-speaker-open="${id}" aria-haspopup="dialog">
          <span class="status-dot" aria-hidden="true"></span>
          <span class="row-text">
            <span class="row-name" data-speaker-name="${id}">${escapeMarkup(speakerName(speaker))}</span>
            <span class="row-sub">${escapeMarkup(speakerSubline(speaker))}</span>
          </span>
        </button>
        ${speaker.online ? `<input type="range" min="0" max="100" value="${speaker.volume ?? 0}" data-speaker="${id}" aria-label="Volume for ${escapeMarkup(speakerName(speaker))}">` : ""}
      </div>`;
    }).join("") || '<p class="empty-note">No speakers yet. Use Add speaker to find them.</p>';
    return true;
  } catch (error) {
    connectionLabel.textContent = "Hub unavailable";
    systemStatus.textContent = `Could not load speakers: ${error.message}`;
    return false;
  }
}

function renderGroups(groups) {
  document.querySelector("#groups").innerHTML = groups.map(group => {
    const id = escapeMarkup(group.speaker_id);
    const names = (group.members || []).map(member => member.name).join(", ");
    return `
      <div class="settings-row group-row ${group.online ? "is-online" : "is-offline"}">
        <button type="button" class="speaker-row-main" data-group-open="${id}" aria-haspopup="dialog">
          <span class="status-dot" aria-hidden="true"></span>
          <span class="row-text">
            <span class="row-name">${escapeMarkup(speakerName(group))}</span>
            <span class="row-sub">${escapeMarkup(names)}</span>
          </span>
        </button>
      </div>`;
  }).join("") || '<p class="empty-note">No groups yet. Use New group to play on several speakers at once.</p>';
}

function openSpeakerSheet(speakerId) {
  const speaker = speakerById(speakerId);
  if (!speaker) return;
  const renameForm = document.querySelector("#speaker-rename-form");
  renameForm.dataset.renameForm = speaker.speaker_id;
  document.querySelector("#speaker-sheet-title").textContent = speakerName(speaker);
  document.querySelector("#speaker-sheet-sub").textContent = speaker.pairName
    ? `${speakerSubline(speaker)} · in ${speaker.pairName}`
    : speakerSubline(speaker);
  document.querySelector("#speaker-name-input").value = speakerName(speaker);
  document.querySelector("#speaker-sheet-host").textContent = speaker.host || "Unknown";
  speakerSheetStatus.textContent = "";
  document.querySelector("#speaker-remove-confirm").hidden = true;
  renderSpeakerSheetGroupParts(speaker);
  document.querySelector("#speaker-follows").hidden = !(speaker.following && speaker.source === "beolink");
  document.querySelector("#speaker-follows-text").textContent = `Playing with ${speaker.following || ""}.`;
  openSheet(speakerSheet);
}

// A pair or group lists each member with its own volume and can be split; a single
// speaker can be paired with another one and removed.
function renderSpeakerSheetGroupParts(speaker) {
  const members = speaker.members || [];
  const isGroup = members.length > 0;
  const partners = isGroup || speaker.pairName ? [] : speakerList.filter(other =>
    other.speaker_id !== speaker.speaker_id && !(other.members || []).length);
  document.querySelector("#speaker-members").hidden = !isGroup;
  const leaderId = members.find(member => member.online)?.speaker_id;
  document.querySelector("#speaker-members-list").innerHTML = members.map(member => `
    <div class="settings-row speaker-member-row ${member.online ? "is-online" : "is-offline"}">
      <button type="button" class="speaker-row-main" data-speaker-open="${escapeMarkup(member.speaker_id)}" aria-haspopup="dialog">
        <span class="row-text"><span class="row-name">${escapeMarkup(member.name)}</span>
          <span class="row-sub">${member.online ? (member.speaker_id === leaderId ? "Leads" : "Follows") : "Offline"}</span></span>
      </button>
      ${member.online ? `<input type="range" min="0" max="100" value="${member.volume ?? 0}" data-speaker="${escapeMarkup(member.speaker_id)}" aria-label="Volume for ${escapeMarkup(member.name)}">` : ""}
    </div>`).join("");
  const pairForm = document.querySelector("#speaker-pair-form");
  pairForm.dataset.pairLeader = speaker.speaker_id;
  pairForm.hidden = isGroup || !partners.length;
  document.querySelector("#speaker-pair-select").innerHTML = partners.map(other =>
    `<option value="${escapeMarkup(other.speaker_id)}">${escapeMarkup(speakerName(other))}</option>`).join("");
  const split = document.querySelector("#speaker-split");
  split.hidden = !isGroup;
  split.textContent = speaker.kind === "pair" ? "Split pair" : "Break up group";
  document.querySelector("#speaker-remove").hidden = isGroup;
  document.querySelector("#speaker-details").hidden = isGroup;
}

function openSheet(dialog) {
  if (!dialog.open) dialog.showModal();
}

document.addEventListener("change", async event => {
  const slider = event.target.closest("[data-speaker]");
  if (!slider) return;
  const token = await requestAccessCode();
  if (!token) {
    await loadSpeakers();
    return;
  }

  const inSheet = Boolean(slider.closest("#speaker-sheet"));
  slider.disabled = true;
  try {
    await api(`/speakers/${encodeURIComponent(slider.dataset.speaker)}/volume?level=${slider.value}`, {
      method: "POST",
      headers: {"X-BEO-TOKEN": token}
    });
    systemStatus.textContent = "";
    // The attribute holds the level the speaker last took, to go back to after a failure.
    slider.defaultValue = slider.value;
  } catch (error) {
    const message = `Could not update speaker volume: ${error.message}`;
    if (inSheet) {
      speakerSheetStatus.textContent = message;
      slider.value = slider.defaultValue;
    } else {
      systemStatus.textContent = message;
    }
    await loadSpeakers();
  } finally {
    slider.disabled = false;
  }
});

document.addEventListener("click", async event => {
  const sheetClose = event.target.closest("[data-sheet-close]");
  if (sheetClose) {
    sheetClose.closest("dialog").close();
    return;
  }
  // A click on the backdrop lands on the dialog element itself.
  if (event.target.matches && event.target.matches("dialog.sheet")) {
    event.target.close();
    return;
  }

  const groupOpen = event.target.closest("[data-group-open]");
  if (groupOpen) {
    openGroupSheet(groupOpen.dataset.groupOpen);
    return;
  }

  const speakerOpen = event.target.closest("[data-speaker-open]");
  if (speakerOpen) {
    openSpeakerSheet(speakerOpen.dataset.speakerOpen);
    return;
  }

  const applyButton = event.target.closest("[data-apply]");
  if (applyButton) {
    const result = applyButton.closest("[data-scene-card]").querySelector("[data-scene-result]");
    const token = await requestAccessCode();
    if (!token) return;
    applyButton.disabled = true;
    applyButton.textContent = "Starting...";
    try {
      const results = await api(`/scenes/${encodeURIComponent(applyButton.dataset.apply)}/apply`, {
        method: "POST",
        headers: {"X-BEO-TOKEN": token}
      });
      const outcome = describeSceneOutcome(results);
      showSceneResult(result, outcome.text, !outcome.ok);
    } catch (error) {
      showSceneResult(result, `Could not start: ${plainError(error)}`, true);
    } finally {
      applyButton.disabled = false;
      applyButton.textContent = "Start";
    }
    return;
  }

  const addButton = event.target.closest("[data-add-speaker]");
  if (!addButton) return;
  const token = await requestAccessCode();
  if (!token) return;
  addButton.disabled = true;
  try {
    await api("/speakers/discover/add", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-BEO-TOKEN": token
      },
      body: JSON.stringify({
        host: addButton.dataset.addSpeaker,
        name: addButton.dataset.speakerName
      })
    });
    addSpeakerStatus.textContent = `${addButton.dataset.speakerName || "Speaker"} added.`;
    addButton.textContent = "Added";
    await loadSpeakers();
    window.dispatchEvent(new Event("speakers-updated"));
  } catch (error) {
    addSpeakerStatus.textContent = `Could not add speaker: ${error.message}`;
    addButton.disabled = false;
  }
});

document.addEventListener("submit", async event => {
  const form = event.target.closest("[data-rename-form]");
  if (!form) return;
  event.preventDefault();
  const token = await requestAccessCode();
  if (!token) return;
  const speakerId = form.dataset.renameForm;
  const input = form.querySelector("input");
  const saveButton = form.querySelector('button[type="submit"]');
  const name = input.value.trim();
  if (!name) {
    speakerSheetStatus.textContent = "Enter a speaker name.";
    input.focus();
    return;
  }

  saveButton.disabled = true;
  try {
    await api(`/speakers/${encodeURIComponent(speakerId)}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "X-BEO-TOKEN": token
      },
      body: JSON.stringify({name})
    });
    speakerSheetStatus.textContent = `Renamed to ${name}.`;
    document.querySelector("#speaker-sheet-title").textContent = name;
    if (await loadSpeakers()) {
      window.dispatchEvent(new Event("speakers-updated"));
    }
  } catch (error) {
    speakerSheetStatus.textContent = `Could not rename speaker: ${error.message}`;
  } finally {
    saveButton.disabled = false;
  }
});

document.addEventListener("submit", async event => {
  const form = event.target.closest("#speaker-pair-form");
  if (!form) return;
  event.preventDefault();
  const partnerId = document.querySelector("#speaker-pair-select").value;
  if (!partnerId) return;
  const token = await requestAccessCode();
  if (!token) return;
  const saveButton = form.querySelector('button[type="submit"]');
  saveButton.disabled = true;
  try {
    await api("/speakers/groups", {
      method: "POST",
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      body: JSON.stringify({kind: "pair", speaker_ids: [form.dataset.pairLeader, partnerId]})
    });
    speakerSheet.close();
    await loadSpeakers();
    window.dispatchEvent(new Event("speakers-updated"));
  } catch (error) {
    speakerSheetStatus.textContent = `Could not pair speakers: ${error.message}`;
  } finally {
    saveButton.disabled = false;
  }
});

async function splitGroup() {
  const groupId = document.querySelector("#speaker-rename-form").dataset.renameForm;
  const token = await requestAccessCode();
  if (!token) return;
  try {
    await api(`/speakers/groups/${encodeURIComponent(groupId)}`, {
      method: "DELETE",
      headers: {"X-BEO-TOKEN": token}
    });
    speakerSheet.close();
    await loadSpeakers();
    window.dispatchEvent(new Event("speakers-updated"));
  } catch (error) {
    speakerSheetStatus.textContent = `Could not split: ${error.message}`;
  }
}

document.querySelector("#speaker-split").addEventListener("click", splitGroup);

async function leaveGroup() {
  const speakerId = document.querySelector("#speaker-rename-form").dataset.renameForm;
  const token = await requestAccessCode();
  if (!token) return;
  try {
    await api(`/speakers/${encodeURIComponent(speakerId)}/leave`, {
      method: "POST",
      headers: {"X-BEO-TOKEN": token}
    });
    speakerSheet.close();
    await loadSpeakers();
    window.dispatchEvent(new Event("speakers-updated"));
  } catch (error) {
    speakerSheetStatus.textContent = `Could not leave the group: ${error.message}`;
  }
}

document.querySelector("#speaker-leave").addEventListener("click", leaveGroup);

// A room group is chosen from the pair and the single speakers; a pair counts as one and is
// saved as its two speakers. The order of the ticks is the group's order, so the first leads.
const groupSheet = document.querySelector("#group-sheet");
const groupSheetStatus = document.querySelector("#group-sheet-status");
let groupEdit = {groupId: null, ticked: []};

function groupChoices() {
  return speakerList.filter(speaker => speaker.kind !== "group");
}

function choiceSpeakerIds(choice) {
  return choice.kind === "pair" ? (choice.members || []).map(member => member.speaker_id) : [choice.speaker_id];
}

function renderGroupChoices() {
  document.querySelector("#group-speaker-choices").innerHTML = groupChoices().map(choice => {
    const id = escapeMarkup(choice.speaker_id);
    const position = groupEdit.ticked.indexOf(choice.speaker_id);
    const note = position === 0 ? "Leads" : (choice.members || []).length ? `${choice.members.length} speakers` : "";
    return `
      <label class="settings-row switch-row">
        <input type="checkbox" class="switch" data-group-choice="${id}" ${position >= 0 ? "checked" : ""}>
        <span class="row-text"><span class="row-name">${escapeMarkup(speakerName(choice))}</span>
          <span class="row-sub">${escapeMarkup(note)}</span></span>
      </label>`;
  }).join("");
}

function openGroupSheet(groupId = null) {
  const group = groupId ? speakerList.find(speaker => speaker.speaker_id === groupId) : null;
  const memberIds = (group?.members || []).map(member => member.speaker_id);
  const order = choice => memberIds.indexOf(choiceSpeakerIds(choice)[0]);
  groupEdit = {
    groupId: group ? group.speaker_id : null,
    ticked: groupChoices().filter(choice => choiceSpeakerIds(choice).every(id => memberIds.includes(id)))
      .sort((a, b) => order(a) - order(b)).map(choice => choice.speaker_id)
  };
  document.querySelector("#group-sheet-title").textContent = group ? speakerName(group) : "New group";
  document.querySelector("#group-name-input").value = group ? speakerName(group) : "";
  document.querySelector("#group-delete").hidden = !group;
  groupSheetStatus.textContent = "";
  renderGroupChoices();
  openSheet(groupSheet);
}

document.querySelector("#new-group-open").addEventListener("click", () => openGroupSheet());

document.addEventListener("change", event => {
  const box = event.target.closest("[data-group-choice]");
  if (!box) return;
  const id = box.dataset.groupChoice;
  groupEdit.ticked = box.checked
    ? [...groupEdit.ticked.filter(item => item !== id), id]
    : groupEdit.ticked.filter(item => item !== id);
  renderGroupChoices();
});

async function saveGroup() {
  const name = document.querySelector("#group-name-input").value.trim();
  const speakerIds = groupEdit.ticked.flatMap(id =>
    choiceSpeakerIds(speakerList.find(item => item.speaker_id === id)));
  if (!name) {
    groupSheetStatus.textContent = "Enter a group name.";
    return;
  }
  if (speakerIds.length < 2) {
    groupSheetStatus.textContent = "Tick at least two speakers.";
    return;
  }
  const token = await requestAccessCode();
  if (!token) return;
  const editing = groupEdit.groupId;
  try {
    await api(editing ? `/speakers/groups/${encodeURIComponent(editing)}` : "/speakers/groups", {
      method: editing ? "PUT" : "POST",
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      body: JSON.stringify(editing ? {name, speaker_ids: speakerIds} : {kind: "group", name, speaker_ids: speakerIds})
    });
    groupSheet.close();
    await loadSpeakers();
    window.dispatchEvent(new Event("speakers-updated"));
  } catch (error) {
    groupSheetStatus.textContent = `Could not save the group: ${error.message}`;
  }
}

document.querySelector("#group-form").addEventListener("submit", event => {
  event.preventDefault();
  saveGroup();
});

async function deleteGroup() {
  const token = await requestAccessCode();
  if (!token) return;
  try {
    await api(`/speakers/groups/${encodeURIComponent(groupEdit.groupId)}`, {
      method: "DELETE",
      headers: {"X-BEO-TOKEN": token}
    });
    groupSheet.close();
    await loadSpeakers();
    window.dispatchEvent(new Event("speakers-updated"));
  } catch (error) {
    groupSheetStatus.textContent = `Could not delete the group: ${error.message}`;
  }
}

document.querySelector("#group-delete").addEventListener("click", deleteGroup);

async function scanForSpeakers() {
  const button = document.querySelector("#discover");
  const container = document.querySelector("#discovered");
  button.disabled = true;
  container.textContent = "";
  addSpeakerStatus.textContent = "Looking for speakers...";
  try {
    const items = await api("/speakers/discover");
    container.innerHTML = items.map(item => `
      <div class="settings-row">
        <span class="row-text"><span class="row-name">${escapeMarkup(item.name)}</span><span class="row-sub">Ready to add</span></span>
        <button type="button" class="outline-button" data-add-speaker="${escapeMarkup(item.host)}" data-speaker-name="${escapeMarkup(item.name)}">Add</button>
      </div>`).join("");
    addSpeakerStatus.textContent = items.length
      ? `Found ${items.length} new speaker${items.length === 1 ? "" : "s"}.`
      : "No new speakers found. Check that they are powered on and on your network.";
  } catch (error) {
    addSpeakerStatus.textContent = `Speaker search failed: ${error.message}`;
  } finally {
    button.disabled = false;
  }
}

async function removeSpeaker() {
  const speakerId = document.querySelector("#speaker-rename-form").dataset.renameForm;
  const token = await requestAccessCode();
  if (!token) return;
  try {
    await api(`/speakers/${encodeURIComponent(speakerId)}`, {
      method: "DELETE",
      headers: {"X-BEO-TOKEN": token}
    });
    speakerSheet.close();
    await loadSpeakers();
    window.dispatchEvent(new Event("speakers-updated"));
  } catch (error) {
    speakerSheetStatus.textContent = `Could not remove speaker: ${error.message}`;
  }
}

document.querySelector("#speaker-remove").addEventListener("click", event => {
  const speaker = speakerById(document.querySelector("#speaker-rename-form").dataset.renameForm);
  document.querySelector("#speaker-remove-text").textContent =
    `Remove ${speaker ? speakerName(speaker) : "this speaker"}? It disappears from Vivaldi and can be added again with Add speaker.`;
  document.querySelector("#speaker-remove-confirm").hidden = false;
  event.currentTarget.hidden = true;
});
document.querySelector("#speaker-remove-no").addEventListener("click", () => {
  document.querySelector("#speaker-remove-confirm").hidden = true;
  document.querySelector("#speaker-remove").hidden = false;
});
document.querySelector("#speaker-remove-yes").addEventListener("click", removeSpeaker);

document.querySelector("#add-speaker-open").addEventListener("click", () => {
  openSheet(addSpeakerSheet);
  scanForSpeakers();
});
document.querySelector("#discover").addEventListener("click", scanForSpeakers);
loadSpeakers();
