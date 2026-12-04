/* 时序 Dayflow · offline shell */
importScripts('./assets/js/version.js');

const CACHE_PREFIX = 'dayflow-shell-';
const CACHE_NAME = CACHE_PREFIX + self.Dayflow.version;
const INDEX = './index.html';
const SHELL = [
  './', INDEX, './manifest.webmanifest',
  './assets/app.css', './assets/lunar.js',
  './assets/js/version.js', './assets/js/config.js', './assets/js/date.js',
  './assets/js/anniversary.js', './assets/js/store.js', './assets/js/dom.js',
  './assets/js/render.js', './assets/js/drag.js', './assets/js/editor.js',
  './assets/js/pip.js', './assets/js/ics.js', './assets/js/backup.js',
  './assets/js/sync.js', './assets/js/main.js',
  './assets/icon.svg', './assets/icon-192.png', './assets/icon-512.png',
  './assets/icon-maskable-512.png', './assets/apple-touch-icon.png'
];
const SHELL_URLS = new Set(SHELL.map((entry) => new URL(entry, self.registration.scope).href));

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys
      .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
      .map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  const navigate = request.mode === 'navigate';
  url.search = '';
  url.hash = '';
  if (!SHELL_URLS.has(url.href)) return;

  const key = navigate ? INDEX : url.href;
  let storing = Promise.resolve();
  const network = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const response = await fetch(request, { signal: controller.signal });
      if (response && response.ok && response.status === 200 && !response.redirected) {
        // Buffer only shell resources, so the timeout also covers slow bodies.
        const body = await response.arrayBuffer();
        const headers = new Headers(response.headers);
        headers.delete('Content-Encoding');
        headers.delete('Content-Length');
        const output = new Response(body, { status: 200, statusText: response.statusText, headers });
        const copy = output.clone();
        storing = caches.open(CACHE_NAME).then((cache) => cache.put(key, copy)).catch(() => {});
        return output;
      }
      const cache = await caches.open(CACHE_NAME);
      return (navigate ? await cache.match(key) : null) || response || Response.error();
    } catch (_) {
      try {
        const cache = await caches.open(CACHE_NAME);
        return await cache.match(key) || Response.error();
      } catch (_) { return Response.error(); }
    } finally {
      clearTimeout(timer);
    }
  })();
  event.respondWith(network);
  event.waitUntil(network.then(() => storing).catch(() => {}));
});
