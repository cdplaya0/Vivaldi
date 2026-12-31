const sceneEditor = document.querySelector("#scene-editor");
const sceneCapture = document.querySelector("#scene-capture");
const sceneActions = document.querySelector("#scene-actions");
let savedScenes = [];
let sceneSpeakers = [];
let editingScene = null;
let sceneHueGeneration = 0;
let sceneMusicGeneration = 0;
let sceneMusicItems = [];
let sceneMusicCursor = null;

async function loadScenes() {
  try {
    savedScenes = await api("/scenes");
    document.querySelector("#scenes").innerHTML = savedScenes.map(scene => `
      <article class="card list-row">
        <strong class="row-name">${escapeMarkup(scene.name)}</strong>
        <div class="row-actions">
          <button type="button" class="outline-button" data-apply="${escapeMarkup(scene.id)}">Apply</button>
          <button type="button" class="text-button" data-scene-favorite="${escapeMarkup(scene.id)}" aria-pressed="${scene.favorite ? "true" : "false"}">${scene.favorite ? "Remove favorite" : "Favorite"}</button>
          <button type="button" class="text-button" data-scene-edit="${escapeMarkup(scene.id)}">Edit</button>
          <button type="button" class="text-button is-danger" data-scene-delete="${escapeMarkup(scene.id)}">Delete</button>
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
    <button type="button" class="text-button is-danger" data-scene-remove-action>Remove speaker</button>`;
  sceneActions.append(row);
}

async function loadSceneHueOptions(selectedId) {
  const generation = ++sceneHueGeneration;
  const select = sceneEditor.elements.hue_scene_id;
  const status = document.querySelector("#scene-hue-status");
  const render = scenes => {
    const missing = selectedId && !scenes.some(scene => scene.id === selectedId);
    select.innerHTML = `<option value="">Leave lights unchanged</option>` +
      (missing ? `<option value="${escapeMarkup(selectedId)}">Saved Hue scene unavailable (${escapeMarkup(selectedId)})</option>` : "") +
      scenes.map(scene => `<option value="${escapeMarkup(scene.id)}">${escapeMarkup(scene.group_name ? `${scene.name} (${scene.group_name})` : scene.name)}</option>`).join("");
    select.value = selectedId || "";
    return missing;
  };
  render([]);
  select.disabled = true;
  status.textContent = "Loading Hue scenes...";
  try {
    const hue = await api("/hue/status");
    const scenes = hue.paired ? (await api("/hue/resources")).scenes : [];
    if (generation !== sceneHueGeneration) return;
    const missing = render(scenes);
    status.textContent = !hue.paired
      ? "Connect a Hue bridge on the Lights page to choose a scene."
      : missing ? "The saved Hue scene was not found; it will be preserved unless you change it."
      : scenes.length ? "" : "No Hue scenes found. Create one in the Hue app.";
  } catch (error) {
    if (generation !== sceneHueGeneration) return;
    status.textContent = `Could not load Hue scenes: ${error.message}. Any saved selection is preserved.`;
  } finally {
    if (generation === sceneHueGeneration) select.disabled = false;
  }
}

function selectedSceneMusic() {
  const select = sceneEditor.elements.music_collection_id;
  const option = select.selectedOptions[0];
  return select.value ? {id: select.value, title: option.dataset.title} : null;
}

function renderSceneMusicOptions(selected) {
  const select = sceneEditor.elements.music_collection_id;
  const missing = selected && !sceneMusicItems.some(item => item.id === selected.id);
  select.innerHTML = `<option value="">Choose music</option>` +
    (missing ? `<option value="${escapeMarkup(selected.id)}" data-title="${escapeMarkup(selected.title)}">${escapeMarkup(selected.title)} (saved selection)</option>` : "") +
    sceneMusicItems.map(item => `<option value="${escapeMarkup(item.id)}" data-title="${escapeMarkup(item.title)}">${escapeMarkup(item.title)}${item.artist ? ` — ${escapeMarkup(item.artist)}` : ""}</option>`).join("");
  select.value = selected?.id || "";
}

async function loadSceneMusic({search = false, more = false, selected = selectedSceneMusic()} = {}) {
  const kind = sceneEditor.elements.music_kind.value;
  if (!kind) return;
  const query = sceneEditor.elements.music_query.value.trim();
  const status = document.querySelector("#scene-music-status");
  if (search && !query) {
    status.textContent = "Enter an album or playlist name to search.";
    return;
  }
  const generation = ++sceneMusicGeneration;
  const select = sceneEditor.elements.music_collection_id;
  const moreButton = document.querySelector("#scene-music-more");
  if (!more) {
    sceneMusicItems = [];
    sceneMusicCursor = null;
    renderSceneMusicOptions(selected);
  }
  select.disabled = true;
  moreButton.hidden = true;
  status.textContent = search ? "Searching Tidal..." : "Loading saved music...";
  try {
    const path = search
      ? `/tidal/search?${new URLSearchParams({q: query, kind})}`
      : `/tidal/library/${encodeURIComponent(kind)}${more ? `?cursor=${encodeURIComponent(sceneMusicCursor)}` : ""}`;
    const result = await api(path);
    if (generation !== sceneMusicGeneration) return;
    const items = search ? result[kind] : result.items;
    sceneMusicItems = more ? [...sceneMusicItems, ...items] : items;
    sceneMusicCursor = search ? null : result.next_cursor;
    renderSceneMusicOptions(selected);
    moreButton.hidden = !sceneMusicCursor;
    status.textContent = sceneMusicItems.length ? "" : "No matching music found.";
  } catch (error) {
    if (generation !== sceneMusicGeneration) return;
    moreButton.hidden = !sceneMusicCursor;
    status.textContent = `Could not load music: ${error.message}. Any saved selection is preserved.`;
  } finally {
    if (generation === sceneMusicGeneration) select.disabled = false;
  }
}

function setSceneMusicKind(music = null, speakerId = music?.speaker_id || "") {
  const kind = sceneEditor.elements.music_kind.value;
  document.querySelector("#scene-music-options").hidden = !kind;
  sceneMusicGeneration += 1;
  sceneMusicItems = [];
  sceneMusicCursor = null;
  sceneEditor.elements.music_speaker_id.innerHTML = speakerOptions(speakerId);
  sceneEditor.elements.music_query.value = "";
  const selected = music ? {id: music.collection_id, title: music.title} : null;
  renderSceneMusicOptions(selected);
  if (kind) loadSceneMusic({selected});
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
    if (scene) scene.actions.forEach(addSceneAction);
    else if (sceneSpeakers.length) addSceneAction();
    loadSceneHueOptions(scene?.hue_scene_id || "");
    sceneEditor.elements.music_kind.value = scene?.music?.kind || "";
    setSceneMusicKind(scene?.music || null);
    sceneEditor.elements.name.focus();
  } catch (error) {
    scenesStatus.textContent = `Could not load speakers: ${error.message}`;
  }
}

document.querySelector("#scene-new").addEventListener("click", () => openSceneEditor());
document.querySelector("#scene-editor-cancel").addEventListener("click", () => {
  sceneHueGeneration += 1;
  sceneMusicGeneration += 1;
  sceneEditor.hidden = true;
});
document.querySelector("#scene-add-action").addEventListener("click", () => addSceneAction());
sceneEditor.elements.music_kind.addEventListener("change", () => {
  setSceneMusicKind(null, sceneEditor.elements.music_speaker_id.value);
});
document.querySelector("#scene-music-search").addEventListener("click", () => loadSceneMusic({search: true}));
document.querySelector("#scene-music-library").addEventListener("click", () => loadSceneMusic());
document.querySelector("#scene-music-more").addEventListener("click", () => loadSceneMusic({more: true}));
sceneEditor.elements.music_query.addEventListener("keydown", event => {
  if (event.key === "Enter") {
    event.preventDefault();
    loadSceneMusic({search: true});
  }
});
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
  const hueSceneId = sceneEditor.elements.hue_scene_id.value || null;
  const musicKind = sceneEditor.elements.music_kind.value;
  const musicSelection = selectedSceneMusic();
  const musicSpeaker = sceneEditor.elements.music_speaker_id.value;
  if (musicKind && (!musicSelection || !musicSpeaker)) {
    scenesStatus.textContent = "Choose a speaker and an album or playlist for the music action.";
    return;
  }
  if (!rows.length && !hueSceneId && !musicKind) {
    scenesStatus.textContent = "Add a speaker action, choose a Hue scene, or choose music.";
    return;
  }
  const music = musicKind ? {
    kind: musicKind, speaker_id: musicSpeaker,
    collection_id: musicSelection.id, title: musicSelection.title
  } : null;
  const actions = rows.map(row => ({
    ...row.originalAction,
    speaker_id: row.querySelector('[name="speaker_id"]').value,
    volume: row.querySelector('[name="volume"]').value === "" ? null : Number(row.querySelector('[name="volume"]').value),
    source: row.querySelector('[name="source"]').value.trim() || null
  }));
  const now = new Date().toISOString();
  const scene = {...editingScene, id, name, created_at: editingScene?.created_at || now, updated_at: now, actions, hue_scene_id: hueSceneId, music};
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
  const favorite = event.target.closest("[data-scene-favorite]");
  if (favorite) {
    const token = requireHubToken(scenesStatus);
    if (!token) return;
    favorite.disabled = true;
    try {
      await api(`/scenes/${encodeURIComponent(favorite.dataset.sceneFavorite)}/favorite`, {
        method: "PUT",
        headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
        body: JSON.stringify({favorite: favorite.getAttribute("aria-pressed") !== "true"})
      });
      if (await loadScenes()) scenesStatus.textContent = "Scene favorites updated.";
    } catch (error) {
      scenesStatus.textContent = `Could not update favorite: ${error.message}`;
      favorite.disabled = false;
    }
    return;
  }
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
