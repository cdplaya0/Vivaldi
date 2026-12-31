"use strict";

(() => {
  const idleMs = 5 * 60 * 1000;
  const storageKey = "vivaldi-display-sleep";
  const enabledInput = document.querySelector("#display-sleep-enabled");
  const status = document.querySelector("#display-sleep-status");
  const screen = document.querySelector("#display-sleep-screen");
  const wakeButton = document.querySelector("#display-sleep-wake");
  const title = document.querySelector("#tidal-title");
  const artist = document.querySelector("#tidal-artist");
  const artwork = document.querySelector("#tidal-artwork");
  const sleepTitle = document.querySelector("#display-sleep-title-text");
  const sleepArtist = document.querySelector("#display-sleep-artist");
  const sleepArtwork = document.querySelector("#display-sleep-artwork");
  let enabled = false;
  let lastActivity = Date.now();
  let timer = null;

  function updateNowPlaying() {
    sleepTitle.textContent = title.textContent;
    sleepArtist.textContent = artist.textContent;
    const url = artwork.hidden ? null : artwork.getAttribute("src");
    if (url) {
      if (sleepArtwork.getAttribute("src") !== url) sleepArtwork.setAttribute("src", url);
      sleepArtwork.hidden = false;
    } else {
      sleepArtwork.removeAttribute("src");
      sleepArtwork.hidden = true;
    }
  }

  function scheduleSleep() {
    window.clearTimeout(timer);
    if (!enabled || screen.open) return;
    const remaining = idleMs - (Date.now() - lastActivity);
    if (remaining <= 0) {
      updateNowPlaying();
      screen.showModal();
      return;
    }
    timer = window.setTimeout(scheduleSleep, remaining);
  }

  function activity() {
    if (screen.open) return;
    lastActivity = Date.now();
    scheduleSleep();
  }

  function wake() {
    if (screen.open) screen.close();
    activity();
  }

  try {
    enabled = localStorage.getItem(storageKey) === "true";
    enabledInput.checked = enabled;
  } catch (error) {
    status.textContent = "Display sleep settings are unavailable in this browser.";
    enabledInput.disabled = true;
  }

  enabledInput.addEventListener("change", () => {
    try {
      localStorage.setItem(storageKey, String(enabledInput.checked));
    } catch (error) {
      enabledInput.checked = enabled;
      status.textContent = "Could not save display sleep settings in this browser.";
      return;
    }
    enabled = enabledInput.checked;
    status.textContent = enabled ? "Display sleep is enabled on this browser." : "Display sleep is off.";
    activity();
  });

  wakeButton.addEventListener("click", wake);
  screen.addEventListener("cancel", event => {
    event.preventDefault();
    wake();
  });
  document.addEventListener("pointerdown", activity, true);
  document.addEventListener("pointermove", event => {
    if (event.pointerType === "mouse") activity();
  }, true);
  document.addEventListener("keydown", activity, true);
  document.addEventListener("wheel", activity, {capture: true, passive: true});
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) scheduleSleep();
  });

  const observer = new MutationObserver(updateNowPlaying);
  observer.observe(title, {childList: true, characterData: true, subtree: true});
  observer.observe(artist, {childList: true, characterData: true, subtree: true});
  observer.observe(artwork, {attributes: true, attributeFilter: ["src", "hidden"]});
  scheduleSleep();
})();
