const sceneEditor = document.querySelector("#scene-editor");
const sceneCapture = document.querySelector("#scene-capture");
const sceneActions = document.querySelector("#scene-actions");
let savedScenes = [];
let sceneSpeakers = [];
let editingScene = null;

async function loadScenes() {
  try {
    savedScenes = await api("/scenes");
    document.querySelector("#scenes").innerHTML = savedScenes.map(scene => `
      <article class="card">
        <strong>${escapeMarkup(scene.name)}</strong>
        <div class="scene-toolbar">
          <button type="button" data-apply="${escapeMarkup(scene.id)}">Apply</button>
          <button type="button" data-scene-edit="${escapeMarkup(scene.id)}">Edit</button>
          <button type="button" data-scene-delete="${escapeMarkup(scene.id)}">Delete</button>
        </div>
      </article>`).join("") || "<p>No scenes configured yet.</p>";
    return true;
  } catch (error) {
    scenesStatus.textContent = `Could not load scenes: ${error.message}`;
    return false;
  }
}

async function refreshSceneSpeakers() {
  sceneSpeakers = await api("/speakers");
}

function speakerOptions(selected = "") {
  const speakers = [...sceneSpeakers];
  if (selected && !speakers.some(speaker => speaker.speaker_id === selected)) {
    speakers.push({speaker_id: selected, name: `${selected} (not configured)`});
  }
  return `<option value="">Select a speaker</option>` + speakers.map(speaker => `
    <option value="${escapeMarkup(speaker.speaker_id)}" ${speaker.speaker_id === selected ? "selected" : ""}>
      ${escapeMarkup(speaker.name || speaker.speaker_id)}${speaker.online === false ? " (offline)" : ""}
    </option>`).join("");
}

function addSceneAction(action = {}) {
  const row = document.createElement("fieldset");
  row.className = "scene-action";
  row.originalAction = action;
  row.innerHTML = `
    <legend>Speaker action</legend>
    <label>Speaker <select name="speaker_id" required>${speakerOptions(action.speaker_id)}</select></label>
    <label>Volume (0–100) <input name="volume" type="number" min="0" max="100" step="1" value="${escapeMarkup(action.volume ?? "")}"></label>
    <label>Source ID <input name="source" value="${escapeMarkup(action.source ?? "")}" placeholder="Leave unchanged"></label>
    ${action.sound || action.grouping || action.fade_seconds ? "<p>Other existing settings are preserved when saving.</p>" : ""}
    <button type="button" class="outline-button" data-scene-remove-action>Remove speaker</button>`;
  sceneActions.append(row);
}

async function openSceneEditor(scene = null) {
  try {
    await refreshSceneSpeakers();
    editingScene = scene;
    sceneCapture.hidden = true;
    sceneEditor.hidden = false;
    sceneEditor.elements.name.value = scene?.name || "";
    document.querySelector("#scene-editor-title").textContent = scene ? "Edit scene" : "New scene";
    sceneActions.replaceChildren();
    if (scene?.actions.length) scene.actions.forEach(addSceneAction);
    else addSceneAction();
    sceneEditor.elements.name.focus();
  } catch (error) {
    scenesStatus.textContent = `Could not load speakers: ${error.message}`;
  }
}

document.querySelector("#scene-new").addEventListener("click", () => openSceneEditor());
document.querySelector("#scene-editor-cancel").addEventListener("click", () => {
  sceneEditor.hidden = true;
});
document.querySelector("#scene-add-action").addEventListener("click", () => addSceneAction());
sceneActions.addEventListener("click", event => {
  const button = event.target.closest("[data-scene-remove-action]");
  if (button) button.closest("fieldset").remove();
});

document.querySelector("#scene-capture-toggle").addEventListener("click", async () => {
  try {
    await refreshSceneSpeakers();
    sceneEditor.hidden = true;
    sceneCapture.hidden = false;
    sceneCapture.reset();
    sceneCapture.elements.speaker_id.innerHTML = speakerOptions();
    sceneCapture.elements.name.focus();
  } catch (error) {
    scenesStatus.textContent = `Could not load speakers: ${error.message}`;
  }
});
document.querySelector("#scene-capture-cancel").addEventListener("click", () => {
  sceneCapture.hidden = true;
});

sceneCapture.addEventListener("submit", async event => {
  event.preventDefault();
  const token = requireHubToken(scenesStatus);
  if (!token) return;
  const name = sceneCapture.elements.name.value.trim();
  if (!name) {
    scenesStatus.textContent = "Enter a scene name.";
    return;
  }
  const button = sceneCapture.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    const params = new URLSearchParams({name, speaker_id: sceneCapture.elements.speaker_id.value});
    await api(`/scenes/capture?${params}`, {method: "POST", headers: {"X-BEO-TOKEN": token}});
    sceneCapture.hidden = true;
    if (await loadScenes()) scenesStatus.textContent = "Speaker settings captured.";
  } catch (error) {
    scenesStatus.textContent = `Could not capture scene: ${error.message}`;
  } finally {
    button.disabled = false;
  }
});

sceneEditor.addEventListener("submit", async event => {
  event.preventDefault();
  const token = requireHubToken(scenesStatus);
  if (!token) return;
  const name = sceneEditor.elements.name.value.trim();
  const id = editingScene?.id || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!name || !id) {
    scenesStatus.textContent = "Enter a scene name containing a letter or number.";
    return;
  }
  const rows = [...sceneActions.querySelectorAll("fieldset")];
  if (!rows.length) {
    scenesStatus.textContent = "Add at least one speaker action.";
    return;
  }
  const actions = rows.map(row => ({
    ...row.originalAction,
    speaker_id: row.querySelector('[name="speaker_id"]').value,
    volume: row.querySelector('[name="volume"]').value === "" ? null : Number(row.querySelector('[name="volume"]').value),
    source: row.querySelector('[name="source"]').value.trim() || null
  }));
  const now = new Date().toISOString();
  const scene = {...editingScene, id, name, created_at: editingScene?.created_at || now, updated_at: now, actions};
  const button = sceneEditor.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    await api(editingScene ? `/scenes/${encodeURIComponent(id)}` : "/scenes", {
      method: editingScene ? "PUT" : "POST",
      headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
      body: JSON.stringify(scene)
    });
    sceneEditor.hidden = true;
    if (await loadScenes()) scenesStatus.textContent = "Scene saved.";
  } catch (error) {
    scenesStatus.textContent = `Could not save scene: ${error.message}`;
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#scenes").addEventListener("click", async event => {
  const edit = event.target.closest("[data-scene-edit]");
  if (edit) {
    const scene = savedScenes.find(item => item.id === edit.dataset.sceneEdit);
    if (scene) await openSceneEditor(scene);
    return;
  }
  const remove = event.target.closest("[data-scene-delete]");
  if (!remove) return;
  const token = requireHubToken(scenesStatus);
  if (!token) return;
  const scene = savedScenes.find(item => item.id === remove.dataset.sceneDelete);
  if (!scene || !window.confirm(`Delete "${scene.name}"?`)) return;
  remove.disabled = true;
  try {
    await api(`/scenes/${encodeURIComponent(scene.id)}`, {method: "DELETE", headers: {"X-BEO-TOKEN": token}});
    if (editingScene?.id === scene.id) sceneEditor.hidden = true;
    if (await loadScenes()) scenesStatus.textContent = "Scene deleted.";
  } catch (error) {
    scenesStatus.textContent = `Could not delete scene: ${error.message}`;
  } finally {
    remove.disabled = false;
  }
});

loadScenes();
