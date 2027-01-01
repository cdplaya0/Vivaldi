"use strict";
// Loads the page's classic scripts into one vm context in the order index.html lists them,
// so tests keep working when a script is split into several files.
const fs = require("node:fs");
const path = require("node:path");

const WEB_DIR = path.join(__dirname, "..", "..", "src", "beocontrol", "web");
const indexHtml = fs.readFileSync(path.join(WEB_DIR, "index.html"), "utf8");

const assetPaths = (pattern) =>
  [...indexHtml.matchAll(pattern)].map(match => path.join(WEB_DIR, match[1]));

const scriptPaths = () => assetPaths(/<script src="\/static\/([^"?]+)/g);
const stylesheetPaths = () => assetPaths(/<link rel="stylesheet" href="\/static\/([^"?]+)/g);

function runScripts(vm, context, only = file => path.basename(file).startsWith("tidal") || ["access-code.js", "speaker-pairs.js"].includes(path.basename(file))) {
  for (const file of scriptPaths().filter(only)) {
    vm.runInContext(fs.readFileSync(file, "utf8"), context, {filename: file});
  }
}

module.exports = {WEB_DIR, scriptPaths, stylesheetPaths, runScripts};
