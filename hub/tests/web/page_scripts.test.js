"use strict";
// Guardrails for splitting the page's scripts and stylesheet into modules. Run: node --test "hub/tests/web/*.test.js"
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const {WEB_DIR, scriptPaths, stylesheetPaths, runScripts} = require("./load_frontend.js");

const indexHtml = fs.readFileSync(path.join(WEB_DIR, "index.html"), "utf8");

function loadTidal({fetch = async () => ({ok: true, json: async () => ({})}), token = "token"} = {}) {
  const makeElement = () => {
    const el = {
      dataset: {}, style: {setProperty() {}, removeProperty() {}},
      classList: {add() {}, remove() {}, toggle() {}, contains: () => false},
      textContent: "", value: "", hidden: false, disabled: false,
      addEventListener() {}, setAttribute() {}, removeAttribute() {}, getAttribute: () => null,
      closest: () => null, querySelectorAll: () => [], focus() {}, showModal() { this.open = true; },
      getBoundingClientRect: () => ({top: 0, left: 0, width: 0, height: 0}),
    };
    el.querySelector = () => makeElement();
    return el;
  };
  const elements = new Map();
  const get = selector => {
    if (!elements.has(selector)) elements.set(selector, makeElement());
    return elements.get(selector);
  };
  const removed = [];
  const context = vm.createContext({
    document: {body: makeElement(), addEventListener() {}, querySelectorAll: () => [], querySelector: get},
    window: {addEventListener() {}, location: {hash: ""}, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {}},
    fetch, console,
    localStorage: {getItem: () => (removed.length ? null : token), removeItem: key => removed.push(key)},
  });
  runScripts(vm, context);
  return {run: code => vm.runInContext(code, context), get, removed};
}

const fetchOnce = async () => ({ok: true, status: 200, json: async () => ({configured: false})});

test("formatTime renders m:ss and h:mm:ss and clamps negatives to zero", () => {
  const page = loadTidal({fetch: fetchOnce});
  assert.equal(page.run("formatTime(0)"), "0:00");
  assert.equal(page.run("formatTime(65000)"), "1:05");
  assert.equal(page.run("formatTime(3725000)"), "1:02:05");
  assert.equal(page.run("formatTime(-500)"), "0:00");
});

test("escapeHtml escapes markup characters and tolerates null", () => {
  const page = loadTidal({fetch: fetchOnce});
  assert.equal(page.run(`escapeHtml(${JSON.stringify(`<a href="x">Tom & 'Jerry'</a>`)})`),
    "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;");
  assert.equal(page.run("escapeHtml(null)"), "");
});

test("tidalApi throws an error carrying the status and body of a failed response", async () => {
  const page = loadTidal({fetch: async url => url === "/boom"
    ? {ok: false, status: 502, text: async () => "bad gateway"} : fetchOnce()});
  const error = await page.run(`tidalApi("/boom").then(() => null, error => error)`);
  assert.equal(error.status, 502);
  assert.equal(error.message, "bad gateway");
});

test("a 401 forgets the saved access code and reopens the dialog with the rejection", () => {
  const page = loadTidal({fetch: fetchOnce});
  assert.equal(page.run("handleHubTokenError({status: 401})"), true);
  assert.deepEqual(page.removed, ["beocontrol-api-token"]);
  assert.equal(page.get("#access-code-dialog").open, true);
  assert.equal(page.run("handleHubTokenError({status: 500})"), false);
});

test("every script and stylesheet the page references exists", () => {
  assert.ok(scriptPaths().length >= 4);
  assert.ok(stylesheetPaths().length >= 1);
  for (const file of [...scriptPaths(), ...stylesheetPaths()]) {
    assert.ok(fs.existsSync(file), `${file} is referenced by index.html but missing`);
  }
});

// sw.js is registered by an inline script, not loaded by a script tag.
test("every web file is referenced by index.html", () => {
  const referenced = new Set([...scriptPaths(), ...stylesheetPaths()].map(file => path.basename(file)));
  const onDisk = fs.readdirSync(WEB_DIR).filter(name => /\.(js|css)$/.test(name) && name !== "sw.js");
  assert.deepEqual(onDisk.filter(name => !referenced.has(name)), []);
});

test("every element id the scripts query by id exists in index.html", () => {
  const ids = new Set([...indexHtml.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]));
  const missing = new Set();
  for (const file of scriptPaths()) {
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(/querySelector\(\s*"#([\w-]+)"\s*\)/g)) {
      if (!ids.has(match[1])) missing.add(`${path.basename(file)}: #${match[1]}`);
    }
  }
  assert.deepEqual([...missing], []);
});

test("stylesheet braces balance in every stylesheet file", () => {
  for (const file of stylesheetPaths()) {
    const css = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const opens = (css.match(/{/g) || []).length;
    const closes = (css.match(/}/g) || []).length;
    assert.equal(opens, closes, `${path.basename(file)} has unbalanced braces`);
  }
});
