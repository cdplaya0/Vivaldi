"use strict";
// Drives an installed Chrome over the DevTools protocol with Node's own WebSocket, so the web
// tests need no browser package and no browser download.
const {spawn} = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const onPath = names => (process.env.PATH || "").split(path.delimiter).flatMap(dir =>
  names.map(name => path.join(dir, name)));

const CANDIDATES = {
  win32: ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"]
    .filter(root => process.env[root])
    .map(root => path.join(process.env[root], "Google", "Chrome", "Application", "chrome.exe")),
  darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
  linux: onPath(["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]),
};

// CHROME_PATH names a browser by hand; GitHub's Ubuntu runners set CHROME_BIN.
function findChrome() {
  return [process.env.CHROME_PATH, process.env.CHROME_BIN, ...(CANDIDATES[process.platform] || [])]
    .find(candidate => candidate && fs.existsSync(candidate)) || null;
}

class DevTools {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Set();
    socket.addEventListener("message", event => {
      const message = JSON.parse(event.data);
      const waiting = this.pending.get(message.id);
      if (waiting) {
        this.pending.delete(message.id);
        if (message.error) waiting.reject(new Error(`${waiting.method}: ${message.error.message}`));
        else waiting.resolve(message.result);
      } else if (message.method) {
        for (const listener of this.listeners) listener(message);
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {method, resolve, reject});
      this.socket.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
    });
  }

  once(method, sessionId) {
    return new Promise(resolve => {
      const listener = message => {
        if (message.method !== method || message.sessionId !== sessionId) return;
        this.listeners.delete(listener);
        resolve(message.params);
      };
      this.listeners.add(listener);
    });
  }
}

class Page {
  constructor(devtools, targetId, sessionId) {
    this.devtools = devtools;
    this.targetId = targetId;
    this.sessionId = sessionId;
  }

  send(method, params) {
    return this.devtools.send(method, params, this.sessionId);
  }

  // Loads url as a new document; a change of only the #fragment would fire no load event.
  async goto(url) {
    const loaded = this.devtools.once("Page.loadEventFired", this.sessionId);
    const {loaderId, errorText} = await this.send("Page.navigate", {url});
    if (errorText) throw new Error(`Could not open ${url}: ${errorText}`);
    if (!loaderId) throw new Error(`${url} changed only the fragment of the open document`);
    await loaded;
  }

  // Runs fn(...args) in the page and returns its JSON-safe result, awaiting a returned promise.
  async evaluate(fn, ...args) {
    const {result, exceptionDetails} = await this.send("Runtime.evaluate", {
      expression: `(${fn})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    }
    return result.value;
  }

  async screenshot(file) {
    const {data} = await this.send("Page.captureScreenshot", {format: "png"});
    fs.writeFileSync(file, Buffer.from(data, "base64"));
  }

  close() {
    return this.devtools.send("Target.closeTarget", {targetId: this.targetId});
  }
}

async function launchChrome(executable) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "vivaldi-chrome-"));
  const args = [
    "--headless",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--hide-scrollbars",
    "--mute-audio",
    // Ubuntu 24.04 and containers running as root can deny the user namespaces Chrome's sandbox
    // needs; this browser opens only the hub's own files served on this machine.
    ...(process.platform === "linux" ? ["--no-sandbox"] : []),
    "about:blank",
  ];
  const child = spawn(executable, args, {stdio: ["ignore", "ignore", "pipe"]});
  const exited = new Promise(resolve => child.once("exit", resolve));
  const endpoint = await new Promise((resolve, reject) => {
    let output = "";
    child.stderr.on("data", chunk => {
      output += chunk;
      const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) resolve(match[1]);
    });
    exited.then(code => reject(new Error(`Chrome exited (${code}) before DevTools opened:\n${output}`)));
  });
  const socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, {once: true});
    socket.addEventListener("error", reject, {once: true});
  });
  const devtools = new DevTools(socket);

  return {
    async newPage({width, height, mobile}) {
      const {targetId} = await devtools.send("Target.createTarget", {url: "about:blank"});
      const {sessionId} = await devtools.send("Target.attachToTarget", {targetId, flatten: true});
      const page = new Page(devtools, targetId, sessionId);
      await page.send("Page.enable");
      await page.send("Emulation.setDeviceMetricsOverride",
        {width, height, deviceScaleFactor: 1, mobile});
      return page;
    },
    async close() {
      await devtools.send("Browser.close").catch(() => child.kill());
      await exited;
      socket.close();
      fs.rmSync(profile, {recursive: true, force: true, maxRetries: 5});
    },
  };
}

module.exports = {findChrome, launchChrome};
