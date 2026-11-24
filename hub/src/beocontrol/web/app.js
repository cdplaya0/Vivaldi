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
  return "listen";
}

function showView(view) {
  const activeView = pages.some(page => page.dataset.page === view) ? view : "listen";
  document.body.dataset.view = activeView;
  for (const page of pages) page.hidden = page.dataset.page !== activeView;
  for (const link of viewLinks) {
    if (link.dataset.view === activeView) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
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
  return sessionStorage.getItem("beocontrol-api-token");
}

function requireHubToken(statusElement) {
  const token = getHubControlToken();
  if (token) return token;
  statusElement.textContent = "Save the hub control token on System → Control access before making changes.";
  return null;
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
        <button type="button" class="speaker-rename-toggle" data-rename-toggle="${escapeMarkup(speaker.speaker_id)}" aria-expanded="false">Rename</button>
        <form class="speaker-rename-form" data-rename-form="${escapeMarkup(speaker.speaker_id)}" hidden>
          <label for="speaker-name-${escapeMarkup(speaker.speaker_id)}">SPEAKER NAME</label>
          <div class="speaker-rename-row">
            <input id="speaker-name-${escapeMarkup(speaker.speaker_id)}" name="name" type="text" maxlength="80" autocomplete="off" required value="${escapeMarkup(speaker.name || speaker.speaker_id)}">
            <button type="submit">Save</button>
            <button type="button" class="speaker-rename-cancel" data-rename-cancel="${escapeMarkup(speaker.speaker_id)}">Cancel</button>
          </div>
        </form>
        <p class="speaker-host">${escapeMarkup(speaker.host)}</p>
        <label for="system-volume-${escapeMarkup(speaker.speaker_id)}">VOLUME <span data-volume-value="${escapeMarkup(speaker.speaker_id)}">${speaker.volume ?? 0}%</span></label>
        <input id="system-volume-${escapeMarkup(speaker.speaker_id)}" type="range" min="0" max="100" value="${speaker.volume ?? 0}" data-speaker="${escapeMarkup(speaker.speaker_id)}" aria-label="Volume for ${escapeMarkup(speaker.name || speaker.speaker_id)}" ${speaker.online ? "" : "disabled"}>
      </article>`).join("") || "<p>No speakers configured yet. Discover speakers below.</p>";
    return true;
  } catch (error) {
    connectionLabel.textContent = "Hub unavailable";
    systemStatus.textContent = `Could not load speakers: ${error.message}`;
    return false;
  }
}

async function loadScenes() {
  try {
    const scenes = await api("/scenes");
    document.querySelector("#scenes").innerHTML = scenes.map(scene => `
      <article class="card">
        <div class="card-row">
          <strong>${escapeMarkup(scene.name)}</strong>
          <button type="button" data-apply="${escapeMarkup(scene.id)}">Apply</button>
        </div>
      </article>`).join("") || "<p>No scenes configured yet.</p>";
  } catch (error) {
    scenesStatus.textContent = `Could not load scenes: ${error.message}`;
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
    const token = requireHubToken(scenesStatus);
    if (!token) return;
    applyButton.disabled = true;
    try {
      await api(`/scenes/${encodeURIComponent(applyButton.dataset.apply)}/apply`, {
        method: "POST",
        headers: {"X-BEO-TOKEN": token}
      });
      scenesStatus.textContent = "Scene applied.";
    } catch (error) {
      scenesStatus.textContent = `Could not apply scene: ${error.message}`;
    } finally {
      applyButton.disabled = false;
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
    button.textContent = "Detect speakers on Wi-Fi/LAN";
  }
});

loadSpeakers();
loadScenes();
