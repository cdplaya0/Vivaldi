const hueStatus = document.querySelector("#hue-status");
const hueConnect = document.querySelector("#hue-connect");
const hueMain = document.querySelector("#hue-main");
const hueSync = document.querySelector("#hue-sync");
const hueTargets = document.querySelector("#hue-targets");
const huePalette = document.querySelector("#hue-palette");
const hueTrack = document.querySelector("#hue-track");
let hueRefreshTimer = null;
let hueFormDirty = false;

function hueHeaders() {
  const token = requireHubToken(hueStatus);
  return token ? {"X-BEO-TOKEN": token, "Content-Type": "application/json"} : null;
}

async function hueRequest(path, method, body) {
  const headers = hueHeaders();
  if (!headers) return null;
  return api(path, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)});
}

function hueErrorMessage(error) {
  try {
    return JSON.parse(error.message).detail || error.message;
  } catch {
    return error.message;
  }
}

function renderHuePalette(status) {
  huePalette.innerHTML = (status.last_palette || []).map(color =>
    `<span class="hue-swatch" style="background:${escapeMarkup(color)}" title="${escapeMarkup(color)}"></span>`
  ).join("");
  const tempo = status.last_track && status.sync.pulse
    ? (status.bpm ? ` · ${Math.round(status.bpm)} BPM` : " · no tempo data, not pulsing")
    : "";
  hueTrack.textContent = status.last_error
    ? `Some lights failed: ${status.last_error}`
    : status.last_track
      ? `${status.last_track}${tempo}`
      : (status.sync.enabled ? "Waiting for a track with album art…" : "");
}

function renderHueTargets(resources, selected) {
  const chosen = new Set(selected.map(target => `${target.type}:${target.id}`));
  const option = (type, id, label) => `
    <label class="hue-target">
      <input type="checkbox" value="${type}:${escapeMarkup(id)}" data-name="${escapeMarkup(label)}"
        ${chosen.has(`${type}:${id}`) ? "checked" : ""}>
      ${escapeMarkup(label)}
    </label>`;
  const groups = [
    ["Rooms", [...resources.rooms, ...resources.zones].map(group =>
      option("grouped_light", group.grouped_light_id, `${group.name} (${group.light_count} lights)`))],
    ["Lights", resources.lights.map(light =>
      option("light", light.id, light.supports_color ? light.name : `${light.name} (white only)`))]
  ];
  hueTargets.innerHTML = `<legend>Rooms and lights to sync</legend>` + groups.map(([title, items]) =>
    items.length ? `<p class="hue-group">${title}</p>${items.join("")}` : "").join("");
}

function renderHueScenes(scenes) {
  document.querySelector("#hue-scenes").innerHTML = scenes.map(scene => `
    <article class="card">
      <strong>${escapeMarkup(scene.name)}</strong>
      <span>${escapeMarkup(scene.group_name)}</span>
      <div class="scene-toolbar">
        <button type="button" data-hue-scene="${escapeMarkup(scene.id)}">Activate</button>
      </div>
    </article>`).join("") || "<p>No Hue scenes found. Create them in the Hue app.</p>";
}

function updateHueSliderLabels() {
  document.querySelector("#hue-brightness-value").textContent = `${hueSync.elements.brightness.value}%`;
  document.querySelector("#hue-fade-value").textContent = `${hueSync.elements.fade.value} s`;
  document.querySelector("#hue-depth-value").textContent = `${hueSync.elements.pulse_depth.value}%`;
  document.querySelector("#hue-rotate-value").textContent = `${hueSync.elements.rotate_seconds.value} s`;
}

async function loadHue({full = true} = {}) {
  try {
    const status = await api("/hue/status");
    hueConnect.hidden = status.paired;
    hueMain.hidden = !status.paired;
    if (!status.paired) {
      hueStatus.textContent = "";
      return;
    }
    renderHuePalette(status);
    if (!full || hueFormDirty) return;
    const [resources, speakers] = await Promise.all([api("/hue/resources"), api("/speakers")]);
    hueSync.elements.enabled.checked = status.sync.enabled;
    hueSync.elements.speaker_id.innerHTML = speakers.map(speaker => `
      <option value="${escapeMarkup(speaker.speaker_id)}"
        ${speaker.speaker_id === status.sync.speaker_id ? "selected" : ""}>
        ${escapeMarkup(speaker.name || speaker.speaker_id)}
      </option>`).join("");
    hueSync.elements.brightness.value = status.sync.brightness;
    hueSync.elements.fade.value = status.sync.transition_ms / 1000;
    hueSync.elements.pulse.checked = status.sync.pulse;
    hueSync.elements.pulse_depth.value = status.sync.pulse_depth;
    hueSync.elements.rotate.checked = status.sync.rotate;
    hueSync.elements.rotate_seconds.value = status.sync.rotate_seconds;
    updateHueSliderLabels();
    renderHueTargets(resources, status.sync.targets);
    renderHueScenes(resources.scenes);
    hueStatus.textContent = `Connected to bridge ${status.bridge_host}`;
  } catch (error) {
    hueStatus.textContent = `Could not load Hue: ${hueErrorMessage(error)}`;
  }
}

function hueSyncPayload() {
  const form = hueSync.elements;
  return {
    enabled: form.enabled.checked,
    speaker_id: form.speaker_id.value || null,
    brightness: Number(form.brightness.value),
    transition_ms: Math.round(Number(form.fade.value) * 1000),
    pulse: form.pulse.checked,
    pulse_depth: Number(form.pulse_depth.value),
    rotate: form.rotate.checked,
    rotate_seconds: Number(form.rotate_seconds.value),
    targets: [...hueTargets.querySelectorAll("input:checked")].map(input => {
      const [type, ...rest] = input.value.split(":");
      return {type, id: rest.join(":"), name: input.dataset.name};
    })
  };
}

async function saveHueSync() {
  await hueRequest("/hue/sync", "PUT", hueSyncPayload());
  hueFormDirty = false;
}

hueSync.addEventListener("input", () => {
  hueFormDirty = true;
  updateHueSliderLabels();
});

hueSync.addEventListener("submit", async event => {
  event.preventDefault();
  try {
    await saveHueSync();
    hueStatus.textContent = "Saved. Lights will follow the album art.";
    await loadHue();
  } catch (error) {
    hueStatus.textContent = `Could not save: ${hueErrorMessage(error)}`;
  }
});

document.querySelector("#hue-sync-now").addEventListener("click", async () => {
  try {
    await saveHueSync();
    await hueRequest("/hue/sync/apply", "POST");
    hueStatus.textContent = "Lights updated.";
    await loadHue({full: false});
  } catch (error) {
    hueStatus.textContent = `Could not sync lights: ${hueErrorMessage(error)}`;
  }
});

document.querySelector("#hue-disconnect").addEventListener("click", async () => {
  if (!window.confirm("Disconnect the Hue Bridge and clear the light sync settings?")) return;
  try {
    await hueRequest("/hue/pair", "DELETE");
    hueFormDirty = false;
    await loadHue();
  } catch (error) {
    hueStatus.textContent = `Could not disconnect: ${hueErrorMessage(error)}`;
  }
});

document.querySelector("#hue-find").addEventListener("click", async () => {
  hueStatus.textContent = "Looking for a bridge…";
  try {
    const bridges = await api("/hue/discover");
    if (bridges.length) {
      hueConnect.elements.host.value = bridges[0].host;
      hueStatus.textContent = `Found a bridge at ${bridges[0].host}. Press its link button, then select Connect.`;
    } else {
      hueStatus.textContent = "No bridge found. Enter its IP address from the Hue app or your router.";
    }
  } catch (error) {
    hueStatus.textContent = hueErrorMessage(error);
  }
});

hueConnect.addEventListener("submit", async event => {
  event.preventDefault();
  try {
    await hueRequest("/hue/pair", "POST", {host: hueConnect.elements.host.value.trim()});
    await loadHue();
  } catch (error) {
    hueStatus.textContent = hueErrorMessage(error);
  }
});

document.querySelector("#hue-scenes").addEventListener("click", async event => {
  const button = event.target.closest("[data-hue-scene]");
  if (!button) return;
  try {
    await hueRequest(`/hue/scenes/${encodeURIComponent(button.dataset.hueScene)}/activate`, "POST");
    hueStatus.textContent = "Scene activated.";
  } catch (error) {
    hueStatus.textContent = `Could not activate scene: ${hueErrorMessage(error)}`;
  }
});

function onHueViewChanged() {
  window.clearInterval(hueRefreshTimer);
  hueRefreshTimer = null;
  if (document.body.dataset.view !== "lights") return;
  loadHue();
  hueRefreshTimer = window.setInterval(() => loadHue({full: false}), 5000);
}

window.addEventListener("view-changed", onHueViewChanged);
onHueViewChanged();
