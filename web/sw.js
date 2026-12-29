/* global self, caches, fetch */
'use strict';

const CACHE_VERSION = 'red-panda-shell-v91';
const SHELL_TIMEOUT_MS = 4000;
const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './styles.css',
  './css/journey-memories.css',
  './css/settings-theme.css',
  './config.js',
  './connection.js',
  './js/i18n.js',
  './js/region.js',
  './js/countries.js',
  './js/storage.js',
  './js/media.js',
  './js/backup.js',
  './js/sw-register.js',
  './js/api.js',
  './js/maps.js',
  './js/router.js',
  './js/session.js',
  './js/documents.js',
  './js/journeys.js',
  './js/memories.js',
  './js/drafts.js',
  './js/planner.js',
  './js/database.js',
  './js/auth.js',
  './js/settings.js',
  './js/navigation.js',
  './app.js?v=91',
  './icon-192.png',
  './icon-512.png',
  './logo.png',
  './paintings/athens.jpg',
  './paintings/louvre.jpg',
  './paintings/neuschwanstein.jpg',
];
const SHELL_PATHS = new Set(PRECACHE_URLS.map((path) => new URL(path, self.registration.scope).pathname));
// Load HTML and its scripts from the same completed installation. A normal
// page visit must never overwrite half of the running shell during an update.
const BOOT_URLS = new Map(PRECACHE_URLS
  .filter(path => path === './' || /\.(?:html|js)(?:\?|$)/.test(path))
  .map(path => new URL(path, self.registration.scope))
  .map(url => [url.pathname, url.href]));

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('red-panda-shell-') && key !== CACHE_VERSION)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function fetchAsset(event, shell, wide) {
  const { request } = event;
  const controller = shell || wide ? new AbortController() : null;
  const timer = controller && setTimeout(() => controller.abort(), SHELL_TIMEOUT_MS);
  try {
    const response = await fetch(request, controller ? { signal: controller.signal } : undefined);
    if (!response.ok || response.type !== 'basic') return response;

    const copy = response.clone();
    const write = caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
    if (shell) {
      // Headers alone do not guarantee a usable script or stylesheet. The
      // cache write reads the entire body and only commits a complete copy.
      // Keep the original Response (including its URL and headers) for the page.
      try {
        await write;
      } catch {
        // A quota error may have interrupted the write, not the download.
        // Check the stream before deciding whether to use the cached fallback.
        await response.clone().blob();
      }
    } else {
      // Stream large, on-demand paintings while the cache fills in parallel.
      event.waitUntil(write.catch(() => {}));
    }
    return response;
  } finally {
    clearTimeout(timer);
  }
}

async function serveAsset(event, url) {
  const { request } = event;
  const boot = BOOT_URLS.get(url.pathname);
  if (boot) {
    try {
      const installed = await caches.open(CACHE_VERSION);
      const cached = await installed.match(boot);
      if (cached) return cached;
    } catch {
      // Cache storage can be unavailable even in an active worker.
    }
  }
  const navigate = request.mode === 'navigate' && url.href.startsWith(self.registration.scope);
  const jpg = url.pathname.replace(/-wide\.png$/, '.jpg');
  const wide = jpg !== url.pathname && SHELL_PATHS.has(jpg);
  const shell = SHELL_PATHS.has(url.pathname) || (navigate && !wide);
  const response = await fetchAsset(event, shell, wide).catch(() => null);
  if (response && (!(shell || wide) || response.status < 500)) return response;

  // A fallback is only a response to this request. Never store the small
  // painting under the wide PNG URL, so the next online request can upgrade.
  try {
    const cache = await caches.open(CACHE_VERSION);
    let cached = await cache.match(request);
    if (!cached && wide) cached = await cache.match(request, { ignoreSearch: true }) || await cache.match(jpg);
    if (!cached && shell && url.search) cached = await cache.match(url.pathname);
    if (!cached && navigate && !wide) cached = await cache.match('./index.html');
    if (cached) return cached;
  } catch {
    // If storage is unavailable, preserve any HTTP error from the server.
  }
  return response || Response.error();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (url.pathname === self.location.pathname) return;
  event.respondWith(serveAsset(event, url));
});
