"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "beocontrol", "web", "fullscreen.js"), "utf8"
);

function createHarness({supported = true, reject = false} = {}) {
  const button = {
    disabled: false,
    textContent: "",
    addEventListener(name, callback) { this[name] = callback; },
  };
  const status = {textContent: ""};
  const document = {
    fullscreenEnabled: supported,
    fullscreenElement: null,
    querySelector(selector) { return selector === "#fullscreen-toggle" ? button : status; },
    addEventListener(name, callback) { this[name] = callback; },
    documentElement: {
      async requestFullscreen() {
        if (reject) throw new Error("Permission denied");
        document.fullscreenElement = this;
        document.fullscreenchange();
      },
    },
    async exitFullscreen() {
      document.fullscreenElement = null;
      document.fullscreenchange();
    },
  };
  vm.runInNewContext(source, {document});
  return {button, status, document};
}

test("toggles fullscreen and tracks exits initiated outside the button", async () => {
  const {button, document} = createHarness();
  await button.click();
  assert.equal(document.fullscreenElement, document.documentElement);
  assert.equal(button.textContent, "Exit fullscreen");
  await button.click();
  assert.equal(document.fullscreenElement, null);
  assert.equal(button.textContent, "Fullscreen");
  await button.click();
  document.fullscreenElement = null;
  document.fullscreenchange();
  assert.equal(button.textContent, "Fullscreen");
});

test("reports unsupported or rejected fullscreen requests", async () => {
  const unsupported = createHarness({supported: false});
  assert.equal(unsupported.button.disabled, true);
  assert.match(unsupported.status.textContent, /not available/);

  const rejected = createHarness({reject: true});
  await rejected.button.click();
  assert.match(rejected.status.textContent, /Permission denied/);
  assert.equal(rejected.button.disabled, false);
  assert.equal(rejected.button.textContent, "Fullscreen");
});
