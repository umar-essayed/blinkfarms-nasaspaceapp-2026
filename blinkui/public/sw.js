// BlinkFarms service worker.
// Precaches only assets that exist in /public. API and data responses are
// never cached: stale field numbers presented as current are worse than
// an honest offline error.
const CACHE_NAME = 'blinkfarms-pwa-v4';
const ASSETS_TO_CACHE = [
  '/offline',
  '/manifest.json',
  '/logo.svg',
  '/logo.png',
  '/blink-ai-logo.png',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS_TO_CACHE))
      .catch((err) => {
        console.warn('PWA precache failed:', err);
      })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  // Never intercept API/data traffic.
  if (url.pathname.startsWith('/api/')) return;
  // Static brand assets: cache-first. Everything else: network-only so
  // pages and data are never silently served stale.
  if (ASSETS_TO_CACHE.includes(url.pathname)) {
    event.respondWith(
      caches.match(event.request).then((hit) => hit || fetch(event.request))
    );
    return;
  }
  // Navigations: network first; when the network is gone, serve the
  // precached /offline page instead of the browser's raw error page.
  // The offline page shows no field data — nothing stale is presented
  // as current.
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(() =>
        caches.match('/offline').then(
          (hit) =>
            hit ||
            new Response('Offline / مفيش نت', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            })
        )
      )
    );
  }
});
