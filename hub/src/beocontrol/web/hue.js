const hueStatus = document.querySelector("#hue-status");
const hueConnect = document.querySelector("#hue-connect");
const hueMain = document.querySelector("#hue-main");
const hueSync = document.querySelector("#hue-sync");
const hueTargets = document.querySelector("#hue-targets");
const huePalette = document.querySelector("#hue-palette");
const hueTrack = document.querySelector("#hue-track");
let hueRefreshTimer = null;
let hueFormDirty = false;
let hueTriggersDirty = false;
let hueSceneOptions = [];
const hueTriggers = document.querySelector("#hue-triggers");
const hueSchedule = document.querySelector("#hue-schedule");
const hueTriggerStatus = document.querySelector("#hue-trigger-status");
const HUE_DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

async function hueHeaders() {
  const token = await requestAccessCode();
  return token ? {"X-BEO-TOKEN": token, "Content-Type": "application/json"} : null;
}

async function hueRequest(path, method, body) {
  const headers = await hueHeaders();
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
    <label class="check-row hue-target">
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

function hueSceneSelectOptions(selectedId) {
  return hueSceneOptions.map(scene => `
    <option value="${escapeMarkup(scene.id)}" data-name="${escapeMarkup(scene.name)}"
      ${scene.id === selectedId ? "selected" : ""}>
      ${escapeMarkup(scene.group_name ? `${scene.name} (${scene.group_name})` : scene.name)}
    </option>`).join("");
}

function hueScheduleRow(entry) {
  const days = entry.days || [0, 1, 2, 3, 4, 5, 6];
  return `
    <div class="hue-schedule-row">
      <input type="time" value="${escapeMarkup(entry.time || "18:00")}" required aria-label="Time">
      <select aria-label="Scene">${hueSceneSelectOptions(entry.scene_id)}</select>
      <span class="hue-days">${HUE_DAY_LABELS.map((label, day) => `
        <label><input type="checkbox" value="${day}" ${days.includes(day) ? "checked" : ""}><span>${label}</span></label>`).join("")}
      </span>
      <button type="button" class="text-button is-danger" data-hue-schedule-remove>Remove</button>
    </div>`;
}

function renderHueTriggers(scenes, triggers) {
  hueSceneOptions = scenes;
  hueTriggers.elements.stop_scene.innerHTML =
    `<option value="">Do nothing</option>${hueSceneSelectOptions(triggers.stop_scene_id)}`;
  hueTriggers.elements.stop_delay.value = triggers.stop_delay_seconds;
  hueSchedule.innerHTML = `<legend>Daily schedule</legend>${triggers.schedule.map(hueScheduleRow).join("")}`;
  updateHueTriggerLabels();
  hueTriggerStatus.textContent = triggers.last_trigger ? "" : hueTriggerStatus.textContent;
}

function updateHueTriggerLabels() {
  const seconds = Number(hueTriggers.elements.stop_delay.value);
  document.querySelector("#hue-stop-delay-value").textContent =
    seconds >= 60 ? `${Math.round(seconds / 6) / 10} min` : `${seconds} s`;
}

function hueTriggersPayload() {
  const stop = hueTriggers.elements.stop_scene;
  return {
    stop_scene_id: stop.value || null,
    stop_scene_name: stop.selectedOptions[0]?.dataset.name || "",
    stop_delay_seconds: Number(hueTriggers.elements.stop_delay.value),
    schedule: [...hueSchedule.querySelectorAll(".hue-schedule-row")].map(row => {
      const select = row.querySelector("select");
      return {
        time: row.querySelector("input[type=time]").value,
        scene_id: select.value,
        scene_name: select.selectedOptions[0]?.dataset.name || "",
        days: [...row.querySelectorAll(".hue-days input:checked")].map(box => Number(box.value))
      };
    }).filter(entry => entry.scene_id)
  };
}

hueTriggers.addEventListener("input", () => {
  hueTriggersDirty = true;
  updateHueTriggerLabels();
});

document.querySelector("#hue-schedule-add").addEventListener("click", () => {
  if (!hueSceneOptions.length) {
    hueTriggerStatus.textContent = "No Hue scenes found. Create them in the Hue app.";
    return;
  }
  hueSchedule.insertAdjacentHTML("beforeend", hueScheduleRow({}));
  hueTriggersDirty = true;
});

hueSchedule.addEventListener("click", event => {
  const remove = event.target.closest("[data-hue-schedule-remove]");
  if (!remove) return;
  remove.closest(".hue-schedule-row").remove();
  hueTriggersDirty = true;
});

hueTriggers.addEventListener("submit", async event => {
  event.preventDefault();
  try {
    await hueRequest("/hue/triggers", "PUT", hueTriggersPayload());
    hueTriggersDirty = false;
    hueTriggerStatus.textContent = "Triggers saved.";
  } catch (error) {
    hueTriggerStatus.textContent = `Could not save triggers: ${hueErrorMessage(error)}`;
  }
});

function renderHueScenes(scenes) {
  document.querySelector("#hue-scenes").innerHTML = scenes.map(scene => `
    <article class="card list-row">
      <span class="row-text"><strong class="row-name">${escapeMarkup(scene.name)}</strong>
      <span class="row-sub">${escapeMarkup(scene.group_name)}</span></span>
      <div class="row-actions">
        <button type="button" class="outline-button" data-hue-scene="${escapeMarkup(scene.id)}">Activate</button>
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
    if (!hueTriggersDirty) renderHueTriggers(resources.scenes, status.triggers);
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

// Live beat sync: the browser listens through the microphone, detects bass hits,
// and asks the hub to flash the lights.
const hueBeatToggle = document.querySelector("#hue-beat-toggle");
const hueBeatStatus = document.querySelector("#hue-beat-status");
const hueBeatSensitivity = document.querySelector("#hue-beat-sensitivity");
const hueBeat = {stream: null, context: null, timer: null};

hueBeatSensitivity.addEventListener("input", () => {
  document.querySelector("#hue-beat-value").textContent = hueBeatSensitivity.value;
});

function stopHueBeat() {
  window.clearInterval(hueBeat.timer);
  hueBeat.stream?.getTracks().forEach(track => track.stop());
  hueBeat.context?.close();
  hueBeat.stream = hueBeat.context = hueBeat.timer = null;
  hueBeatToggle.textContent = "Start beat sync (microphone)";
  hueBeatStatus.textContent = "";
}

async function startHueBeat() {
  const headers = await hueHeaders();
  if (!headers) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    hueBeatStatus.textContent = "Microphone access needs this page to be opened at http://localhost:8000 or over HTTPS.";
    return;
  }
  try {
    hueBeat.stream = await navigator.mediaDevices.getUserMedia({
      audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false}
    });
  } catch (error) {
    hueBeatStatus.textContent = `Microphone unavailable: ${error.message}`;
    return;
  }
  hueBeat.context = new AudioContext();
  const analyser = hueBeat.context.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.2;
  hueBeat.context.createMediaStreamSource(hueBeat.stream).connect(analyser);
  const bins = new Uint8Array(analyser.frequencyBinCount);
  const binHz = hueBeat.context.sampleRate / analyser.fftSize;
  const lastBin = Math.max(2, Math.round(180 / binHz));
  const history = [];
  let lastBeatAt = 0;
  let sending = false;
  hueBeatToggle.textContent = "Stop beat sync";
  hueBeatStatus.textContent = "Listening… keep this tab open.";
  hueBeat.timer = window.setInterval(async () => {
    analyser.getByteFrequencyData(bins);
    let energy = 0;
    for (let index = 1; index <= lastBin; index += 1) energy += bins[index];
    energy /= lastBin;
    history.push(energy);
    if (history.length > 40) history.shift();
    const average = history.reduce((sum, value) => sum + value, 0) / history.length;
    const ratio = 1.9 - Number(hueBeatSensitivity.value) * 0.09;
    const now = performance.now();
    if (history.length < 10 || energy < 40 || energy < average * ratio || now - lastBeatAt < 300 || sending) return;
    lastBeatAt = now;
    sending = true;
    try {
      const result = await hueRequest("/hue/beat", "POST");
      hueBeatStatus.textContent = result?.flashed ? "Beat!" : "Listening… keep this tab open.";
    } catch (error) {
      stopHueBeat();
      hueBeatStatus.textContent = `Beat sync stopped: ${hueErrorMessage(error)}`;
    } finally {
      sending = false;
    }
  }, 25);
}

hueBeatToggle.addEventListener("click", () => {
  if (hueBeat.stream) stopHueBeat();
  else startHueBeat();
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
