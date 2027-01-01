"use strict";
// Intent: every picker and text field on every page stays readable on phones and desktops. The
// Listen page's Play on picker once shipped white text on a near-white field because a light-page
// rule reached it, and the same rule shrank the Find music field; only a browser reading the
// computed colors and sizes sees either.
const {test, before, after} = require("node:test");
const assert = require("node:assert/strict");
const {findChrome, launchChrome} = require("./headless_chrome");
const {startStandInHub} = require("./stand_in_hub");

// WCAG 2 level AA for body text.
const READABLE = 4.5;

const WIDTHS = [
  {name: "phone", width: 390, height: 844, mobile: true},
  {name: "desktop", width: 1440, height: 900, mobile: false},
];

// Each page as it loads, then each surface a person opens on it: `open` clicks in order, `shows`
// is what must appear before the fields are read, and `close` shuts the dialogs it opened.
const VIEWS = [
  {page: "listen", ready: "#tidal-speaker option", steps: [
    {open: ["#tidal-search > summary"], shows: "#tidal-query"},
    {open: ["#current-track-playlist"], shows: "#playlist-select option", close: ["#playlist-dialog"]},
    {open: ["#open-queue", "#queue-save-playlist"], shows: "#queue-save-name",
      close: ["#queue-save-dialog", "#queue-dialog"]},
    {open: ["#open-sleep"], shows: "#music-sleep-speaker option", close: ["#sleep-dialog"]},
  ]},
  {page: "swipe-mode", ready: "#swipe-mode-page"},
  {page: "favorites", ready: "[data-favorite-scene-apply]"},
  {page: "system", ready: "[data-speaker-open]", steps: [
    {open: ['[data-speaker-open="speaker-1"]'], shows: "#speaker-pair-select option", close: ["#speaker-sheet"]},
    {open: ["#new-group-open"], shows: "#group-name-input", close: ["#group-sheet"]},
    {open: ["#access-code-open"], shows: "#access-code-input", close: ["#access-code-dialog"]},
  ]},
  {page: "scenes", ready: '[data-scene-menu="evening"]', steps: [
    {open: ["#scene-new"], shows: "#scene-capture-speaker option", close: ["#scene-sheet"]},
    {open: ['[data-scene-menu="evening"]', '[data-scene-edit="evening"]'], shows: "[data-schedule-time]"},
    {open: ["[data-music-open]"], shows: "#scene-music-query", close: ["#scene-sheet"]},
  ]},
  {page: "lights", ready: "#hue-main", steps: [
    {open: ["#hue-change"], shows: 'select[name="speaker_id"] option'},
    {open: ['[data-rule="stop"] [data-hue-rule-toggle]'], shows: '[data-rule="stop"] select'},
    {open: ['[data-rule="0"] [data-hue-rule-toggle]'], shows: '[data-rule="0"] input[type="time"]'},
  ]},
  {page: "lights", hub: "noBridge", ready: '#hue-connect input[name="host"]'},
];

// Runs in the page. Resolves once selector matches a shown, enabled element (an option counts when
// its select is shown), clicking it first when asked, so each step waits for the data or dialog
// it needs instead of a fixed time.
function waitUntilShown(selector, click) {
  const shown = () => {
    const element = document.querySelector(selector);
    return element && (element.closest("select") || element).getClientRects().length > 0
      && !element.matches(":disabled") ? element : null;
  };
  return new Promise((resolve, reject) => {
    const done = () => {
      if (click) shown().click();
      resolve();
    };
    if (shown()) return done();
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error(`${selector} did not appear on #${document.body.dataset.view}`));
    }, 10000);
    const observer = new MutationObserver(() => {
      if (!shown()) return;
      observer.disconnect();
      clearTimeout(timer);
      done();
    });
    observer.observe(document, {subtree: true, childList: true, attributes: true});
  });
}

// Runs in the page. Waits for transitions and other finite animations to end, then reads every
// shown text field and select: its text over the background beneath it, and for a select each
// option as the open list paints it. A background is the field's own color laid over its
// ancestors' until one is opaque; gradients, images and opacity are not read.
async function readFields() {
  await Promise.all(document.getAnimations()
    .filter(animation => animation.effect?.getComputedTiming().endTime !== Infinity)
    .map(animation => animation.finished.catch(() => {})));
  const WHITE = {r: 255, g: 255, b: 255, a: 1};
  const parse = value => {
    const match = value.match(/^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/);
    if (!match) throw new Error(`Cannot read the color ${value}`);
    return {r: +match[1], g: +match[2], b: +match[3], a: match[4] === undefined ? 1 : +match[4]};
  };
  const over = (top, under) => ({
    r: top.r * top.a + under.r * (1 - top.a),
    g: top.g * top.a + under.g * (1 - top.a),
    b: top.b * top.a + under.b * (1 - top.a),
    a: 1,
  });
  // A modal dialog sits in the top layer over its ::backdrop, not over its DOM ancestors.
  const backgroundOf = element => {
    const layers = [];
    for (let node = element; node; node = node.parentElement) {
      const color = parse(getComputedStyle(node).backgroundColor);
      if (color.a > 0) layers.push(color);
      if (color.a >= 1) break;
      if (node.matches(":modal")) {
        const shade = parse(getComputedStyle(node, "::backdrop").backgroundColor);
        if (shade.a > 0) layers.push(shade);
        break;
      }
    }
    return layers.reduceRight((under, layer) => over(layer, under), WHITE);
  };
  const luminance = color => {
    const channel = value => {
      const share = value / 255;
      return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
  };
  const css = color => `rgb(${[color.r, color.g, color.b].map(Math.round).join(", ")})`;
  const reading = (field, kind, text, background) => {
    const shown = over(text, background);
    const [light, dark] = [luminance(shown), luminance(background)].sort((a, b) => b - a);
    return {...field, kind, ratio: (light + 0.05) / (dark + 0.05), text: css(shown), background: css(background)};
  };
  const labelOf = element => {
    const label = element.labels?.[0];
    const words = label ? [...label.childNodes].filter(node => node.nodeType === Node.TEXT_NODE)
      .map(node => node.textContent).join(" ").trim() : "";
    return words || element.getAttribute("aria-label") || element.placeholder || "";
  };
  const keyOf = element => {
    if (element.id) return `#${element.id}`;
    const scope = element.parentElement.closest("[id]");
    const own = element.name ? `[name="${element.name}"]` : [...element.attributes]
      .filter(attribute => attribute.name.startsWith("data-")).map(attribute => `[${attribute.name}]`).join("");
    return `${scope ? `#${scope.id} ` : ""}${element.tagName.toLowerCase()}${own}`;
  };

  const FIELDS = "select, textarea, input:not([type=checkbox], [type=radio], [type=range], [type=color], " +
    "[type=file], [type=hidden], [type=button], [type=submit], [type=reset], [type=image])";
  const all = [...document.querySelectorAll(FIELDS)];
  const readings = [];
  for (const element of all.filter(field => field.getClientRects().length > 0)) {
    const field = {key: keyOf(element), label: labelOf(element), page: document.body.dataset.view};
    const style = getComputedStyle(element);
    const background = backgroundOf(element);
    readings.push(reading(field, "text", parse(style.color), background));
    if (element.tagName === "SELECT") {
      // The open list is drawn in its own window: an option's own background, else the field's,
      // over white.
      const list = over(parse(style.backgroundColor), WHITE);
      for (const option of element.options) {
        const optionStyle = getComputedStyle(option);
        const behind = over(parse(optionStyle.backgroundColor), list);
        readings.push(reading(field, "open list", parse(optionStyle.color), behind));
      }
    }
  }
  return {readings, present: all.map(keyOf)};
}

function closeDialogs(selectors) {
  for (const selector of selectors) document.querySelector(selector).close();
}

function readFindMusicBar() {
  const box = selector => {
    const element = document.querySelector(selector);
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {top: rect.top, height: rect.height, radius: style.borderRadius, right: style.borderRightWidth};
  };
  return {field: box("#tidal-query"), button: box("#tidal-search-form .search-button")};
}

const chromePath = findChrome();
// CI always runs these; elsewhere a machine without Chrome skips them.
const skip = !chromePath && !process.env.CI && "Chrome not found: install it or set CHROME_PATH";
// A page that never loads would otherwise hold the run until CI gives up on it.
const timeout = 120000;
let chrome;
let hubs;

before(async () => {
  if (skip) return;
  assert.ok(chromePath, "Chrome not found: install it or set CHROME_PATH");
  hubs = {household: await startStandInHub(), noBridge: await startStandInHub({huePaired: false})};
  chrome = await launchChrome(chromePath);
});

after(async () => {
  await chrome?.close();
  for (const hub of Object.values(hubs || {})) await hub.close();
});

async function readView(screen, view) {
  const page = await chrome.newPage(screen);
  try {
    await page.goto(`${hubs[view.hub || "household"].url}/#${view.page}`);
    await page.evaluate(waitUntilShown, view.ready, false);
    const results = [await page.evaluate(readFields)];
    for (const step of view.steps || []) {
      for (const selector of step.open) await page.evaluate(waitUntilShown, selector, true);
      await page.evaluate(waitUntilShown, step.shows, false);
      results.push(await page.evaluate(readFields));
      if (step.close) await page.evaluate(closeDialogs, step.close);
    }
    return results;
  } finally {
    await page.close();
  }
}

for (const screen of WIDTHS) {
  test(`every picker and text field is readable at ${screen.name} width`, {skip, timeout}, async () => {
    const readings = [];
    const present = new Set();
    for (const view of VIEWS) {
      for (const result of await readView(screen, view)) {
        readings.push(...result.readings);
        result.present.forEach(key => present.add(key));
      }
    }

    const read = new Set(readings.map(reading => reading.key));
    assert.deepEqual([...present].filter(key => !read.has(key)), [],
      "fields no view opened; add the surface that shows them to VIEWS");
    const unreadable = readings.filter(reading => reading.ratio < READABLE).map(reading =>
      `${reading.page}: ${reading.key}${reading.label ? ` "${reading.label}"` : ""} ${reading.kind} ` +
      `${reading.ratio.toFixed(2)}:1, ${reading.text} on ${reading.background}`);
    assert.deepEqual([...new Set(unreadable)], [], `text below ${READABLE}:1`);
  });

  test(`the Find music field is one 56 px bar with its Search button at ${screen.name} width`, {skip, timeout}, async () => {
    const page = await chrome.newPage(screen);
    try {
      await page.goto(`${hubs.household.url}/#listen`);
      await page.evaluate(waitUntilShown, "#tidal-search > summary", true);
      await page.evaluate(waitUntilShown, "#tidal-query", false);
      const {field, button} = await page.evaluate(readFindMusicBar);

      assert.equal(field.height, 56);
      assert.equal(button.height, field.height);
      assert.equal(button.top, field.top);
      assert.equal(field.radius, "0px");
      assert.equal(field.right, "0px");
    } finally {
      await page.close();
    }
  });
}
