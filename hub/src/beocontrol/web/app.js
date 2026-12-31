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

function listOfNames(names) {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function playTogetherSummary(peers = []) {
  if (!peers.length) return "";
  const names = peers.map(peer => escapeMarkup(peer.name || "another speaker"));
  return `<p class="speaker-play-together-summary">Plays together with ${listOfNames(names)}</p>`;
}

function playTogetherOptions(peers) {
  if (!peers.length) return "<p>No other multiroom speakers found on your network.</p>";
  return peers.map(peer => `
    <label class="speaker-play-together-option">
      <input type="checkbox" name="peer" value="${escapeMarkup(peer.jid)}" data-peer-name="${escapeMarkup(peer.name || "")}" ${peer.selected ? "checked" : ""}>
      <span>${escapeMarkup(peer.name || "Unnamed speaker")}</span>
      ${peer.host ? "" : '<span class="speaker-play-together-host">Not reachable</span>'}
    </label>`).join("");
}

async function openPlayTogether(form) {
  const container = form.querySelector("[data-play-together-options]");
  const saveButton = form.querySelector('button[type="submit"]');
  // Save stays off until the list loads, so a failed read cannot save an empty choice.
  saveButton.disabled = true;
  container.textContent = "Looking for speakers...";
  try {
    const result = await api(`/speakers/${encodeURIComponent(form.dataset.playTogetherForm)}/play-together`);
    container.innerHTML = playTogetherOptions(result.peers);
    saveButton.disabled = false;
  } catch (error) {
    container.textContent = `Could not find multiroom speakers: ${error.message}`;
  }
}

const sourceNames = {tidal: "Tidal", spotify: "Spotify", airplay: "AirPlay", netRadio: "Radio", line: "Line in"};
let speakerList = [];

// The sub line says what the speaker plays and with whom; a speaker that follows
// another over Beolink has no source of its own to name.
function speakerSubline(speaker) {
  if (!speaker.online) return "Offline";
  const peers = (speaker.play_together || []).map(peer => peer.name || "another speaker");
  const together = peers.length ? ` with ${listOfNames(peers)}` : "";
  const source = speaker.source;
  if (!source || source === "No active source") {
    return peers.length ? `Idle · plays together${together}` : "Idle";
  }
  if (source === "beolink") return "Following another speaker";
  return `Playing ${sourceNames[source] || source}${together}`;
}

function speakerName(speaker) {
  return speaker.name || speaker.speaker_id;
}

function speakerById(speakerId) {
  return speakerList.find(speaker => speaker.speaker_id === speakerId);
}

const speakerSheet = document.querySelector("#speaker-sheet");
const speakerSheetStatus = document.querySelector("#speaker-sheet-status");
const addSpeakerSheet = document.querySelector("#add-speaker-sheet");
const addSpeakerStatus = document.querySelector("#add-speaker-status");

async function loadSpeakers() {
  try {
    const speakers = await api("/speakers");
    speakerList = speakers;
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

function openSpeakerSheet(speakerId) {
  const speaker = speakerById(speakerId);
  if (!speaker) return;
  const renameForm = document.querySelector("#speaker-rename-form");
  const playForm = document.querySelector("#speaker-play-together-form");
  renameForm.dataset.renameForm = speaker.speaker_id;
  playForm.dataset.playTogetherForm = speaker.speaker_id;
  document.querySelector("#speaker-sheet-title").textContent = speakerName(speaker);
  document.querySelector("#speaker-sheet-sub").textContent = speakerSubline(speaker);
  document.querySelector("#speaker-name-input").value = speakerName(speaker);
  document.querySelector("#speaker-sheet-host").textContent = speaker.host || "Unknown";
  speakerSheetStatus.textContent = "";
  document.querySelector("#speaker-remove-confirm").hidden = true;
  document.querySelector("#speaker-remove").hidden = false;
  openSheet(speakerSheet);
  openPlayTogether(playForm);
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

  slider.disabled = true;
  try {
    await api(`/speakers/${encodeURIComponent(slider.dataset.speaker)}/volume?level=${slider.value}`, {
      method: "POST",
      headers: {"X-BEO-TOKEN": token}
    });
    systemStatus.textContent = "";
  } catch (error) {
    systemStatus.textContent = `Could not update speaker volume: ${error.message}`;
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
  const form = event.target.closest("[data-play-together-form]");
  if (!form) return;
  event.preventDefault();
  const token = await requestAccessCode();
  if (!token) return;
  const speakerId = form.dataset.playTogetherForm;
  const speaker = speakerById(speakerId);
  const speakerLabel = speaker ? speakerName(speaker) : "This speaker";
  const saveButton = form.querySelector('button[type="submit"]');
  const peers = [...form.querySelectorAll('input[name="peer"]:checked')]
    .map(input => ({jid: input.value, name: input.dataset.peerName || null}));

  saveButton.disabled = true;
  try {
    await api(`/speakers/${encodeURIComponent(speakerId)}/play-together`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-BEO-TOKEN": token
      },
      body: JSON.stringify({peers})
    });
    const names = peers.map(peer => peer.name || "another speaker");
    speakerSheetStatus.textContent = names.length
      ? `${speakerLabel} now plays together with ${listOfNames(names)}.`
      : `${speakerLabel} now plays on its own.`;
    await loadSpeakers();
  } catch (error) {
    speakerSheetStatus.textContent = `Could not save play together: ${error.message}`;
  } finally {
    saveButton.disabled = false;
  }
});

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
