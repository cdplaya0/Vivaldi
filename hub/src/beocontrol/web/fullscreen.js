"use strict";

(() => {
  const button = document.querySelector("#fullscreen-toggle");
  const status = document.querySelector("#fullscreen-status");
  const supported = document.fullscreenEnabled &&
    typeof document.documentElement.requestFullscreen === "function" &&
    typeof document.exitFullscreen === "function";

  function updateButton() {
    button.textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
  }

  if (!supported) {
    // A note here would cover the phone nav; a button that cannot work is hidden instead.
    button.hidden = true;
    return;
  }

  document.addEventListener("fullscreenchange", updateButton);
  button.addEventListener("click", async () => {
    button.disabled = true;
    status.textContent = "";
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch (error) {
      status.textContent = `Could not change full screen: ${error.message}`;
    } finally {
      button.disabled = false;
      updateButton();
    }
  });
  updateButton();
})();
