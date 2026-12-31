"use strict";
// The access code is the hub's control token. People see only "access code"; the header,
// the validate endpoint and the storage key below are the wire contract with the hub.
const ACCESS_CODE_KEY = "beocontrol-api-token";
const REJECTED_CODE_MESSAGE = "That code did not work";

const accessCodeDialog = document.querySelector("#access-code-dialog");
const accessCodeForm = document.querySelector("#access-code-form");
const accessCodeInput = document.querySelector("#access-code-input");
const accessCodeStatus = document.querySelector("#access-code-status");
const accessCodeSave = document.querySelector("#access-code-save");
const accessCodeCancel = document.querySelector("#access-code-cancel");
const accessCodeInfo = document.querySelector("#access-code-info");
const accessCodeHelp = document.querySelector("#access-code-help");
const accessCodeState = document.querySelector("#access-code-state");
const accessCodeOpen = document.querySelector("#access-code-open");
const accessCodeForget = document.querySelector("#access-code-forget");

// One dialog serves every caller: concurrent requests share the same pending promise.
let pendingAccessCode = null;

function getAccessCode() {
  return localStorage.getItem(ACCESS_CODE_KEY);
}

function renderAccessCodeRow() {
  const saved = Boolean(getAccessCode());
  accessCodeState.textContent = saved
    ? "This device can make changes."
    : "This device can only look. Enter the access code to make changes.";
  accessCodeOpen.textContent = saved ? "Change code" : "Enter access code";
  accessCodeForget.hidden = !saved;
}

function forgetAccessCode() {
  localStorage.removeItem(ACCESS_CODE_KEY);
  renderAccessCodeRow();
}

async function verifyAccessCode(code) {
  let response;
  try {
    response = await fetch("/control/validate-token", {headers: {"X-BEO-TOKEN": code}});
  } catch (error) {
    return {ok: false, message: "Could not reach the hub. Try again."};
  }
  if (response.ok) return {ok: true};
  if (response.status === 401) return {ok: false, message: REJECTED_CODE_MESSAGE};
  return {ok: false, message: "Could not check the code. Try again."};
}

function settleAccessCode(value) {
  if (!pendingAccessCode) return;
  const {resolve} = pendingAccessCode;
  pendingAccessCode = null;
  resolve(value);
}

// Resolves with a verified, saved code, or null when the person closes the dialog.
// Callers continue their action after the await, which is the retry.
function requestAccessCode(notice = "") {
  const saved = getAccessCode();
  if (saved && !notice) return Promise.resolve(saved);
  if (pendingAccessCode) return pendingAccessCode.promise;
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  pendingAccessCode = {promise, resolve};
  accessCodeInput.value = "";
  accessCodeStatus.textContent = notice;
  accessCodeSave.disabled = false;
  accessCodeHelp.hidden = true;
  accessCodeInfo.setAttribute("aria-expanded", "false");
  accessCodeDialog.showModal();
  accessCodeInput.focus();
  return promise;
}

accessCodeForm.addEventListener("submit", async event => {
  event.preventDefault();
  const code = accessCodeInput.value.trim();
  if (!code) {
    accessCodeStatus.textContent = "Enter the access code.";
    accessCodeInput.focus();
    return;
  }
  accessCodeSave.disabled = true;
  accessCodeStatus.textContent = "Checking...";
  const result = await verifyAccessCode(code);
  accessCodeSave.disabled = false;
  if (!result.ok) {
    accessCodeStatus.textContent = result.message;
    accessCodeInput.focus();
    return;
  }
  localStorage.setItem(ACCESS_CODE_KEY, code);
  renderAccessCodeRow();
  settleAccessCode(code);
  accessCodeDialog.close();
});

accessCodeDialog.addEventListener("close", () => settleAccessCode(null));
accessCodeCancel.addEventListener("click", () => accessCodeDialog.close());
accessCodeInfo.addEventListener("click", () => {
  accessCodeHelp.hidden = !accessCodeHelp.hidden;
  accessCodeInfo.setAttribute("aria-expanded", String(!accessCodeHelp.hidden));
});
accessCodeOpen.addEventListener("click", () => requestAccessCode(getAccessCode() ? "Enter a new code to replace the saved one." : ""));
accessCodeForget.addEventListener("click", forgetAccessCode);

renderAccessCodeRow();
