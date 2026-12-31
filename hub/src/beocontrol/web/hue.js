const hueStatus = document.querySelector("#hue-status");
const hueConnect = document.querySelector("#hue-connect");
const hueMain = document.querySelector("#hue-main");
const hueSync = document.querySelector("#hue-sync");
const hueTargets = document.querySelector("#hue-targets");
const huePalette = document.querySelector("#hue-palette");
const hueTrack = document.querySelector("#hue-track");
const hueSaved = document.querySelector("#hue-saved");
const hueTriggers = document.querySelector("#hue-triggers");
const hueTriggerStatus = document.querySelector("#hue-trigger-status");
const HUE_DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const HUE_SAVE_DELAY_MS = 700;
const HUE_SCENES_SHOWN = 3;
let hueRefreshTimer = null;
let hueSaveTimer = null;
let hueFormDirty = false;
let hueSceneOptions = [];
let hueScenes = [];
const hueExpandedGroups = new Set();
// Automations are edited here and sent whole to PUT /hue/triggers.
const hueRules = {stop: {scene_id: "", delay: 120}, schedule: []};
let hueOpenRule = null;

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

function formatHueSeconds(seconds) {
  return seconds >= 60 ? `${Math.round(seconds / 6) / 10} min` : `${seconds} s`;
}

function formatHueTime(time) {
  const [hours, minutes] = String(time || "18:00").split(":").map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
}

function describeHueDays(days) {
  const set = new Set(days);
  const has = list => list.length === set.size && list.every(day => set.has(day));
  if (has([0, 1, 2, 3, 4, 5, 6])) return "Every day";
  if (has([0, 1, 2, 3, 4])) return "Weekdays";
  if (has([5, 6])) return "Weekends";
  return [...set].sort().map(day => HUE_DAY_LABELS[day]).join(", ") || "Never";
}

function renderHuePalette(status) {
  const colors = status.last_palette || [];
  huePalette.innerHTML = Array.from({length: 5}, (_, index) => colors[index]
    ? `<span class="hue-swatch" style="background:${escapeMarkup(colors[index])}" title="${escapeMarkup(colors[index])}"></span>`
    : `<span class="hue-swatch is-empty"></span>`).join("");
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
  const groups = [...resources.rooms, ...resources.zones].map(group =>
    option("grouped_light", group.grouped_light_id, group.name));
  const lights = resources.lights.map(light =>
    option("light", light.id, light.supports_color ? light.name : `${light.name} (white only)`));
  const lightChosen = selected.some(target => target.type === "light");
  hueTargets.innerHTML = `<legend>Rooms and zones to sync</legend>${groups.join("")}` + (lights.length
    ? `<details class="hue-fold hue-single-lights" ${lightChosen ? "open" : ""}>
        <summary>Choose single lights</summary>${lights.join("")}</details>`
    : "");
}

function hueSelectedTargets() {
  return [...hueTargets.querySelectorAll("input:checked")].map(input => {
    const [type, ...rest] = input.value.split(":");
    return {type, id: rest.join(":"), name: input.dataset.name};
  });
}

function updateHueSummary() {
  const form = hueSync.elements;
  const speaker = form.speaker_id.selectedOptions[0]?.textContent.trim();
  const names = hueSelectedTargets().map(target => target.name);
  const lights = names.length > 2 ? `${names.slice(0, 2).join(", ")} + ${names.length - 2} more` : names.join(", ");
  document.querySelector("#hue-where-sub").textContent = speaker || lights
    ? [speaker, lights].filter(Boolean).join(" · ")
    : "Choose a speaker and lights to follow";
}

function updateHueLabels() {
  const form = hueSync.elements;
  document.querySelector("#hue-brightness-value").textContent = `${form.brightness.value}%`;
  document.querySelector("#hue-fade-value").textContent = `${form.fade.value} s`;
  document.querySelector("#hue-depth-value").textContent = `${form.pulse_depth.value}%`;
  document.querySelector("#hue-rotate-value").textContent = `${form.rotate_seconds.value} s`;
  document.querySelector("#hue-rotate-sub").textContent = form.rotate.checked
    ? `Every ${form.rotate_seconds.value} s` : "Fade colors from light to light";
  document.querySelector("#hue-rotate-slider").hidden = !form.rotate.checked;
  document.querySelector("#hue-depth-slider").hidden = !form.pulse.checked;
  document.querySelector("#hue-lead-sub").textContent = form.enabled.checked
    ? "The lights follow the album art" : "Match the lights to the album art";
  updateHueSummary();
}

function hueSceneSelectOptions(selectedId) {
  return hueSceneOptions.map(scene => `
    <option value="${escapeMarkup(scene.id)}" ${scene.id === selectedId ? "selected" : ""}>
      ${escapeMarkup(scene.group_name ? `${scene.name} (${scene.group_name})` : scene.name)}
    </option>`).join("");
}

function hueScene(id) {
  return hueSceneOptions.find(scene => scene.id === id);
}

function hueSceneLine(id) {
  const scene = hueScene(id);
  if (!scene) return "No scene chosen";
  return scene.group_name ? `${scene.name} · ${scene.group_name}` : scene.name;
}

function hueRuleSentence(key) {
  if (key === "stop") return `When music stops for ${formatHueSeconds(hueRules.stop.delay)}`;
  const entry = hueRules.schedule[key];
  return `${describeHueDays(entry.days)} at ${formatHueTime(entry.time)}`;
}

function hueRuleEditor(key) {
  if (key === "stop") {
    return `
      <label>Activate
        <select data-rule-field="scene"><option value="">Do nothing</option>${hueSceneSelectOptions(hueRules.stop.scene_id)}</select></label>
      <label class="slider-row">After <output data-rule-output>${formatHueSeconds(hueRules.stop.delay)}</output>
        <input data-rule-field="delay" type="range" min="10" max="1800" step="10" value="${hueRules.stop.delay}"></label>`;
  }
  const entry = hueRules.schedule[key];
  return `
    <label>Time <input data-rule-field="time" type="time" value="${escapeMarkup(entry.time)}" required></label>
    <label>Activate <select data-rule-field="scene">${hueSceneSelectOptions(entry.scene_id)}</select></label>
    <span class="hue-days">${HUE_DAY_LABELS.map((label, day) => `
      <label><input type="checkbox" data-rule-day="${day}" ${entry.days.includes(day) ? "checked" : ""}><span>${label}</span></label>`).join("")}
    </span>
    <button type="button" class="text-button is-danger" data-hue-rule-remove>Remove</button>`;
}

function renderHueRules() {
  const keys = ["stop", ...hueRules.schedule.keys()];
  hueTriggers.innerHTML = keys.map(key => {
    const sceneId = key === "stop" ? hueRules.stop.scene_id : hueRules.schedule[key].scene_id;
    const isOpen = hueOpenRule === key;
    const sub = key === "stop" && !sceneId ? "Not set" : hueSceneLine(sceneId);
    return `
      <div class="hue-rule" data-rule="${key}">
        <button type="button" class="hue-row hue-rule-row" data-hue-rule-toggle aria-expanded="${isOpen}">
          <span class="row-text"><span class="row-name" data-rule-sentence>${escapeMarkup(hueRuleSentence(key))}</span>
            <span class="row-sub" data-rule-sub>${escapeMarkup(sub)}</span></span>
          <span class="hue-chevron" aria-hidden="true"></span>
        </button>
        <div class="hue-rule-editor" ${isOpen ? "" : "hidden"}>${isOpen ? hueRuleEditor(key) : ""}</div>
      </div>`;
  }).join("");
}

function loadHueRules(scenes, triggers) {
  hueSceneOptions = scenes;
  hueRules.stop = {scene_id: triggers.stop_scene_id || "", delay: triggers.stop_delay_seconds};
  hueRules.schedule = triggers.schedule.map(entry => ({
    time: entry.time || "18:00",
    scene_id: entry.scene_id,
    days: entry.days || [0, 1, 2, 3, 4, 5, 6]
  }));
  hueOpenRule = null;
  renderHueRules();
}

function hueTriggersPayload() {
  return {
    stop_scene_id: hueRules.stop.scene_id || null,
    stop_scene_name: hueScene(hueRules.stop.scene_id)?.name || "",
    stop_delay_seconds: hueRules.stop.delay,
    schedule: hueRules.schedule.filter(entry => entry.scene_id).map(entry => ({
      time: entry.time,
      scene_id: entry.scene_id,
      scene_name: hueScene(entry.scene_id)?.name || "",
      days: entry.days
    }))
  };
}

let hueTriggersTimer = null;

async function saveHueTriggers() {
  window.clearTimeout(hueTriggersTimer);
  hueTriggersTimer = null;
  try {
    await hueRequest("/hue/triggers", "PUT", hueTriggersPayload());
    hueTriggerStatus.textContent = "Saved";
  } catch (error) {
    hueTriggerStatus.textContent = `Could not save: ${hueErrorMessage(error)}`;
  }
}

function queueHueTriggersSave() {
  hueTriggerStatus.textContent = "";
  window.clearTimeout(hueTriggersTimer);
  hueTriggersTimer = window.setTimeout(saveHueTriggers, HUE_SAVE_DELAY_MS);
}

function hueRuleKey(element) {
  const key = element.closest("[data-rule]").dataset.rule;
  return key === "stop" ? key : Number(key);
}

function updateHueRuleRow(element) {
  const key = hueRuleKey(element);
  const row = element.closest("[data-rule]");
  const sceneId = key === "stop" ? hueRules.stop.scene_id : hueRules.schedule[key].scene_id;
  row.querySelector("[data-rule-sentence]").textContent = hueRuleSentence(key);
  row.querySelector("[data-rule-sub]").textContent = key === "stop" && !sceneId ? "Not set" : hueSceneLine(sceneId);
  const output = row.querySelector("[data-rule-output]");
  if (output) output.textContent = formatHueSeconds(hueRules.stop.delay);
}

hueTriggers.addEventListener("click", event => {
  const remove = event.target.closest("[data-hue-rule-remove]");
  if (remove) {
    hueRules.schedule.splice(hueRuleKey(remove), 1);
    hueOpenRule = null;
    renderHueRules();
    queueHueTriggersSave();
    return;
  }
  const toggle = event.target.closest("[data-hue-rule-toggle]");
  if (!toggle) return;
  const key = hueRuleKey(toggle);
  hueOpenRule = hueOpenRule === key ? null : key;
  renderHueRules();
});

hueTriggers.addEventListener("input", event => {
  const control = event.target;
  const key = hueRuleKey(control);
  if (control.dataset.ruleDay !== undefined) {
    const entry = hueRules.schedule[key];
    const day = Number(control.dataset.ruleDay);
    entry.days = control.checked ? [...new Set([...entry.days, day])] : entry.days.filter(value => value !== day);
  } else if (control.dataset.ruleField === "scene") {
    (key === "stop" ? hueRules.stop : hueRules.schedule[key]).scene_id = control.value;
  } else if (control.dataset.ruleField === "delay") {
    hueRules.stop.delay = Number(control.value);
  } else if (control.dataset.ruleField === "time") {
    if (!control.value) return;
    hueRules.schedule[key].time = control.value;
  }
  updateHueRuleRow(control);
  queueHueTriggersSave();
});

document.querySelector("#hue-schedule-add").addEventListener("click", () => {
  if (!hueSceneOptions.length) {
    hueTriggerStatus.textContent = "No Hue scenes found. Create them in the Hue app.";
    return;
  }
  hueRules.schedule.push({time: "18:00", scene_id: hueSceneOptions[0].id, days: [0, 1, 2, 3, 4, 5, 6]});
  hueOpenRule = hueRules.schedule.length - 1;
  renderHueRules();
  queueHueTriggersSave();
});

function renderHueScenes(scenes) {
  hueScenes = scenes;
  const groups = new Map();
  for (const scene of scenes) {
    const name = scene.group_name || "Other";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(scene);
  }
  const chip = scene => `
    <button type="button" class="hue-chip" data-hue-scene="${escapeMarkup(scene.id)}">${escapeMarkup(scene.name)}</button>`;
  document.querySelector("#hue-scenes").innerHTML = [...groups].map(([name, items]) => {
    const expanded = hueExpandedGroups.has(name);
    // A single leftover scene is shown rather than hidden behind "1 more".
    const shown = expanded || items.length <= HUE_SCENES_SHOWN + 1 ? items : items.slice(0, HUE_SCENES_SHOWN);
    const hidden = items.length - shown.length;
    return `
      <div class="hue-scene-group">
        <p class="hue-group">${escapeMarkup(name)}</p>
        <div class="hue-chips">${shown.map(chip).join("")}${hidden > 0
          ? `<button type="button" class="hue-chip is-more" data-hue-more="${escapeMarkup(name)}">${hidden} more</button>` : ""}</div>
      </div>`;
  }).join("") || `<p class="hue-note">No Hue scenes found. Create them in the Hue app.</p>`;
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
    const form = hueSync.elements;
    form.enabled.checked = status.sync.enabled;
    form.speaker_id.innerHTML = speakers.map(speaker => `
      <option value="${escapeMarkup(speaker.speaker_id)}"
        ${speaker.speaker_id === status.sync.speaker_id ? "selected" : ""}>
        ${escapeMarkup(speaker.name || speaker.speaker_id)}
      </option>`).join("");
    form.brightness.value = status.sync.brightness;
    form.fade.value = status.sync.transition_ms / 1000;
    form.pulse.checked = status.sync.pulse;
    form.pulse_depth.value = status.sync.pulse_depth;
    form.rotate.checked = status.sync.rotate;
    form.rotate_seconds.value = status.sync.rotate_seconds;
    renderHueTargets(resources, status.sync.targets);
    updateHueLabels();
    renderHueScenes(resources.scenes);
    if (!hueTriggersTimer) loadHueRules(resources.scenes, status.triggers);
    document.querySelector("#hue-bridge-host").textContent = status.bridge_host;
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
    targets: hueSelectedTargets()
  };
}

async function saveHueSync() {
  window.clearTimeout(hueSaveTimer);
  hueSaveTimer = null;
  try {
    await hueRequest("/hue/sync", "PUT", hueSyncPayload());
    hueFormDirty = false;
    hueSaved.textContent = "Saved";
  } catch (error) {
    hueSaved.textContent = `Could not save: ${hueErrorMessage(error)}`;
    throw error;
  }
}

function queueHueSyncSave() {
  hueFormDirty = true;
  hueSaved.textContent = "";
  window.clearTimeout(hueSaveTimer);
  hueSaveTimer = window.setTimeout(() => saveHueSync().catch(() => {}), HUE_SAVE_DELAY_MS);
}

// Settings that live only in this browser (the microphone) are not part of the saved sync.
hueSync.addEventListener("input", event => {
  if (event.target.dataset.local !== undefined) return;
  updateHueLabels();
  queueHueSyncSave();
});

document.querySelector("#hue-change").addEventListener("click", event => {
  const panel = document.querySelector("#hue-change-panel");
  panel.hidden = !panel.hidden;
  event.currentTarget.setAttribute("aria-expanded", String(!panel.hidden));
  event.currentTarget.textContent = panel.hidden ? "Change" : "Done";
});

document.querySelector("#hue-sync-now").addEventListener("click", async () => {
  try {
    await saveHueSync();
    await hueRequest("/hue/sync/apply", "POST");
    hueSaved.textContent = "Lights updated";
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
  const more = event.target.closest("[data-hue-more]");
  if (more) {
    hueExpandedGroups.add(more.dataset.hueMore);
    renderHueScenes(hueScenes);
    return;
  }
  const button = event.target.closest("[data-hue-scene]");
  if (!button) return;
  const name = button.textContent;
  try {
    await hueRequest(`/hue/scenes/${encodeURIComponent(button.dataset.hueScene)}/activate`, "POST");
    hueStatus.textContent = `Activated ${name}.`;
    button.classList.add("is-done");
    button.textContent = `${name} ✓`;
    window.setTimeout(() => {
      button.classList.remove("is-done");
      button.textContent = name;
    }, 1800);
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

function showHueBeatNote(text) {
  hueBeatStatus.textContent = text;
  hueBeatStatus.hidden = !text;
}

// getUserMedia only exists on localhost or over HTTPS; explain that only when it matters.
if (!navigator.mediaDevices?.getUserMedia) {
  hueBeatToggle.disabled = true;
  showHueBeatNote("The microphone needs this page opened over HTTPS or at http://localhost:8000.");
}

hueBeatSensitivity.addEventListener("input", () => {
  document.querySelector("#hue-beat-value").textContent = hueBeatSensitivity.value;
});

function stopHueBeat() {
  window.clearInterval(hueBeat.timer);
  hueBeat.stream?.getTracks().forEach(track => track.stop());
  hueBeat.context?.close();
  hueBeat.stream = hueBeat.context = hueBeat.timer = null;
  hueBeatToggle.checked = false;
  document.querySelector("#hue-beat-slider").hidden = true;
  showHueBeatNote("");
}

async function startHueBeat() {
  const headers = await hueHeaders();
  if (!headers) {
    hueBeatToggle.checked = false;
    return;
  }
  try {
    hueBeat.stream = await navigator.mediaDevices.getUserMedia({
      audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false}
    });
  } catch (error) {
    hueBeatToggle.checked = false;
    showHueBeatNote(`Microphone unavailable: ${error.message}`);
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
  document.querySelector("#hue-beat-slider").hidden = false;
  showHueBeatNote("Listening… keep this page open.");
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
      showHueBeatNote(result?.flashed ? "Beat!" : "Listening… keep this page open.");
    } catch (error) {
      stopHueBeat();
      showHueBeatNote(`Listening stopped: ${hueErrorMessage(error)}`);
    } finally {
      sending = false;
    }
  }, 25);
}

hueBeatToggle.addEventListener("change", () => {
  if (!hueBeatToggle.checked) stopHueBeat();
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
