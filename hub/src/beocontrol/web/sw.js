// Bump CACHE_VERSION whenever a shell file changes so installed apps drop the old copy.
const CACHE_VERSION = "shell-14";
const CACHE_NAME = `vivaldi-${CACHE_VERSION}`;
const SHELL = [
  "/",
  "/static/styles-base.css",
  "/static/styles-listen.css",
  "/static/styles-swipe.css",
  "/static/styles-pages.css",
  "/static/styles-focus.css",
  "/static/access-code.js",
  "/static/speaker-pairs.js",
  "/static/app.js",
  "/static/scenes.js",
  "/static/hue.js",
  "/static/tidal-core.js",
  "/static/tidal-playback.js",
  "/static/tidal-queue-edit.js",
  "/static/tidal-queue.js",
  "/static/tidal-album-view.js",
  "/static/tidal-now-playing.js",
  "/static/tidal-collections.js",
  "/static/tidal-actions.js",
  "/static/tidal-commands.js",
  "/static/dashboard.js",
  "/static/sleep.js",
  "/static/fullscreen.js",
  "/static/manifest.webmanifest",
  "/static/icons/icon-192.png",
  "/static/icons/icon-512.png",
];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

const OFFLINE_PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Vivaldi</title><body style="font-family:sans-serif;padding:2rem"><h1>Hub unreachable</h1><p>Check that the hub is running and that this phone can reach it, then reload.</p></body>`;

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  // The hub's data routes (/speakers, /scenes, /hue, Tidal) sit at the root, not under /api,
  // so only "/" and /static/ are cached; everything else must stay live.
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(() =>
        caches.match("/").then(cached => cached || new Response(OFFLINE_PAGE, {status: 503, headers: {"Content-Type": "text/html; charset=utf-8"}}))
      )
    );
    return;
  }

  if (url.pathname.startsWith("/static/")) {
    // Network first so a hub update shows at once; the cache only covers an unreachable hub.
    event.respondWith(
      fetch(request).catch(() => caches.match(request, {ignoreSearch: true}).then(cached => cached || Response.error()))
    );
  }
});
