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

function getHubControlToken() {
  return localStorage.getItem("beocontrol-api-token");
}

function requireHubToken(statusElement) {
  const token = getHubControlToken();
  if (token) return token;
  statusElement.textContent = "Save the hub control token on System → Control access before making changes.";
  return null;
}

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
      <span class="speaker-play-together-host">${escapeMarkup(peer.host || "Not reachable")}</span>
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

function closePlayTogether(speakerId) {
  document.querySelector(`[data-play-together-form="${CSS.escape(speakerId)}"]`).hidden = true;
  document.querySelector(`[data-play-together-toggle="${CSS.escape(speakerId)}"]`).setAttribute("aria-expanded", "false");
}

function formatSceneResults(results) {
  return results.length
    ? results.map(result => `${result.hue_scene_id ? "Hue scene" : result.music_speaker_id ? `Music on ${result.music_speaker_id}` : result.speaker_id}: ${result.status}${result.message ? ` (${result.message})` : ""}`).join("; ")
    : "Scene has no actions.";
}

async function loadSpeakers() {
  try {
    const speakers = await api("/speakers");
    connectionLabel.textContent = "Connected";
    document.querySelector("#speakers").innerHTML = speakers.map(speaker => `
      <article class="card">
        <div class="speaker-card-heading">
          <div>
            <p class="speaker-state ${speaker.online ? "is-online" : "is-offline"}">
              <span class="status-dot" aria-hidden="true"></span>
              ${speaker.online ? "Online" : "Offline"}
            </p>
            <h2 data-speaker-name="${escapeMarkup(speaker.speaker_id)}">${escapeMarkup(speaker.name || speaker.speaker_id)}</h2>
          </div>
          <span class="speaker-source">${escapeMarkup(speaker.source || "No active source")}</span>
        </div>
        <div class="speaker-card-actions">
          <button type="button" class="outline-button" data-rename-toggle="${escapeMarkup(speaker.speaker_id)}" aria-expanded="false">Rename</button>
          <button type="button" class="outline-button" data-play-together-toggle="${escapeMarkup(speaker.speaker_id)}" aria-expanded="false">Play together</button>
        </div>
        <form class="speaker-rename-form" data-rename-form="${escapeMarkup(speaker.speaker_id)}" hidden>
          <label for="speaker-name-${escapeMarkup(speaker.speaker_id)}">Speaker name</label>
          <div class="speaker-rename-row">
            <input id="speaker-name-${escapeMarkup(speaker.speaker_id)}" name="name" type="text" maxlength="80" autocomplete="off" required value="${escapeMarkup(speaker.name || speaker.speaker_id)}">
            <button type="submit" class="primary-button">Save</button>
            <button type="button" class="speaker-rename-cancel text-button" data-rename-cancel="${escapeMarkup(speaker.speaker_id)}">Cancel</button>
          </div>
        </form>
        <form class="speaker-play-together-form" data-play-together-form="${escapeMarkup(speaker.speaker_id)}" hidden>
          <fieldset>
            <legend>Play together with</legend>
            <p class="speaker-play-together-hint">When Vivaldi starts music here, these speakers join in.</p>
            <div class="speaker-play-together-options" data-play-together-options></div>
          </fieldset>
          <div class="speaker-play-together-actions">
            <button type="submit" class="primary-button" disabled>Save</button>
            <button type="button" class="text-button" data-play-together-cancel="${escapeMarkup(speaker.speaker_id)}">Cancel</button>
          </div>
        </form>
        <div class="speaker-details">
          <p class="speaker-host">${escapeMarkup(speaker.host)}</p>
          ${playTogetherSummary(speaker.play_together)}
        </div>
        <label for="system-volume-${escapeMarkup(speaker.speaker_id)}">Volume <span data-volume-value="${escapeMarkup(speaker.speaker_id)}">${speaker.volume ?? 0}%</span></label>
        <input id="system-volume-${escapeMarkup(speaker.speaker_id)}" type="range" min="0" max="100" value="${speaker.volume ?? 0}" data-speaker="${escapeMarkup(speaker.speaker_id)}" aria-label="Volume for ${escapeMarkup(speaker.name || speaker.speaker_id)}" ${speaker.online ? "" : "disabled"}>
      </article>`).join("") || "<p>No speakers configured yet. Discover speakers below.</p>";
    return true;
  } catch (error) {
    connectionLabel.textContent = "Hub unavailable";
    systemStatus.textContent = `Could not load speakers: ${error.message}`;
    return false;
  }
}

document.addEventListener("change", async event => {
  const slider = event.target.closest("[data-speaker]");
  if (!slider) return;
  const token = requireHubToken(systemStatus);
  if (!token) return;

  slider.disabled = true;
  try {
    await api(`/speakers/${encodeURIComponent(slider.dataset.speaker)}/volume?level=${slider.value}`, {
      method: "POST",
      headers: {"X-BEO-TOKEN": token}
    });
    document.querySelector(`[data-volume-value="${CSS.escape(slider.dataset.speaker)}"]`).textContent =
      `${slider.value}%`;
    systemStatus.textContent = "Speaker volume updated.";
  } catch (error) {
    systemStatus.textContent = `Could not update speaker volume: ${error.message}`;
    await loadSpeakers();
  } finally {
    slider.disabled = false;
  }
});

document.addEventListener("click", async event => {
  const renameToggle = event.target.closest("[data-rename-toggle]");
  if (renameToggle) {
    const form = document.querySelector(`[data-rename-form="${CSS.escape(renameToggle.dataset.renameToggle)}"]`);
    form.hidden = !form.hidden;
    renameToggle.setAttribute("aria-expanded", String(!form.hidden));
    if (!form.hidden) form.querySelector("input").focus();
    return;
  }

  const playTogetherToggle = event.target.closest("[data-play-together-toggle]");
  if (playTogetherToggle) {
    const form = document.querySelector(`[data-play-together-form="${CSS.escape(playTogetherToggle.dataset.playTogetherToggle)}"]`);
    form.hidden = !form.hidden;
    playTogetherToggle.setAttribute("aria-expanded", String(!form.hidden));
    if (!form.hidden) await openPlayTogether(form);
    return;
  }

  const playTogetherCancel = event.target.closest("[data-play-together-cancel]");
  if (playTogetherCancel) {
    closePlayTogether(playTogetherCancel.dataset.playTogetherCancel);
    return;
  }

  const renameCancel = event.target.closest("[data-rename-cancel]");
  if (renameCancel) {
    const speakerId = renameCancel.dataset.renameCancel;
    const form = document.querySelector(`[data-rename-form="${CSS.escape(speakerId)}"]`);
    const currentName = document.querySelector(`[data-speaker-name="${CSS.escape(speakerId)}"]`).textContent;
    form.querySelector("input").value = currentName;
    form.hidden = true;
    document.querySelector(`[data-rename-toggle="${CSS.escape(speakerId)}"]`).setAttribute("aria-expanded", "false");
    return;
  }

  const applyButton = event.target.closest("[data-apply]");
  if (applyButton) {
    const result = applyButton.closest("[data-scene-card]").querySelector("[data-scene-result]");
    const token = requireHubToken(result);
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
  const token = requireHubToken(systemStatus);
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
    systemStatus.textContent = `${addButton.dataset.speakerName || "Speaker"} added to your system.`;
    await loadSpeakers();
    window.dispatchEvent(new Event("speakers-updated"));
  } catch (error) {
    systemStatus.textContent = `Could not add speaker: ${error.message}`;
    addButton.disabled = false;
  }
});

document.addEventListener("submit", async event => {
  const form = event.target.closest("[data-rename-form]");
  if (!form) return;
  event.preventDefault();
  const token = requireHubToken(systemStatus);
  if (!token) return;
  const speakerId = form.dataset.renameForm;
  const input = form.querySelector("input");
  const saveButton = form.querySelector('button[type="submit"]');
  const name = input.value.trim();
  if (!name) {
    systemStatus.textContent = "Enter a speaker name.";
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
    systemStatus.textContent = `Speaker renamed to ${name}.`;
    if (await loadSpeakers()) {
      window.dispatchEvent(new Event("speakers-updated"));
    }
  } catch (error) {
    systemStatus.textContent = `Could not rename speaker: ${error.message}`;
    saveButton.disabled = false;
  }
});

document.addEventListener("submit", async event => {
  const form = event.target.closest("[data-play-together-form]");
  if (!form) return;
  event.preventDefault();
  const token = requireHubToken(systemStatus);
  if (!token) return;
  const speakerId = form.dataset.playTogetherForm;
  const speakerName = document.querySelector(`[data-speaker-name="${CSS.escape(speakerId)}"]`).textContent;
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
    systemStatus.textContent = names.length
      ? `${speakerName} now plays together with ${listOfNames(names)}.`
      : `${speakerName} now plays on its own.`;
    await loadSpeakers();
  } catch (error) {
    systemStatus.textContent = `Could not save play together: ${error.message}`;
    saveButton.disabled = false;
  }
});

document.querySelector("#discover").addEventListener("click", async event => {
  const button = event.currentTarget;
  const container = document.querySelector("#discovered");
  button.disabled = true;
  button.textContent = "Scanning...";
  container.textContent = "";
  systemStatus.textContent = "Scanning your local network for speakers...";
  try {
    const items = await api("/speakers/discover");
    container.innerHTML = items.map(item => `
      <article class="card discovered-card">
        <div>
          <strong>${escapeMarkup(item.name)}</strong>
          <p>${escapeMarkup(item.host)}${item.port ? `:${escapeMarkup(item.port)}` : ""} · ${escapeMarkup(item.source)}</p>
        </div>
        <button type="button" data-add-speaker="${escapeMarkup(item.host)}" data-speaker-name="${escapeMarkup(item.name)}">Add speaker</button>
      </article>`).join("") || "<p>No new speakers found.</p>";
    systemStatus.textContent = items.length
      ? `Found ${items.length} speaker${items.length === 1 ? "" : "s"}.`
      : "No new speakers found.";
  } catch (error) {
    systemStatus.textContent = `Speaker discovery failed: ${error.message}`;
  } finally {
    button.disabled = false;
    button.textContent = "Find speakers";
  }
});

loadSpeakers();
