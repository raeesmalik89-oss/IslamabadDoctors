// DocBook service worker — fast repeat visits and graceful offline mode.
//
// Caching rules (privacy first):
//   • App shell (HTML/CSS/JS): stale-while-revalidate.
//   • PUBLIC API data only (/v1/reference, /v1/doctors…): stale-while-revalidate,
//     so search works on a flaky connection and in lifts/basements.
//   • Anything personal or time-critical (/auth, /v1/appointments, slots,
//     availability) is NEVER cached — no patient data is written to disk.
const VERSION = 'docbook-v1';
const SHELL = `${VERSION}-shell`;
const PUBLIC_API = `${VERSION}-public-api`;
const SHELL_FILES = [
  './', 'index.html', 'doctors.html', 'appointments.html', 'style.css', 'css/app.css',
  'js/api.js', 'js/dom.js', 'js/phone.js', 'js/auth-ui.js', 'js/booking.js',
  'js/doctors-page.js', 'js/home.js', 'js/appointments-page.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (!key.startsWith(VERSION)) await caches.delete(key);
    await self.clients.claim();
  })());
});

const isPublicApi = (url) => /\/v1\/(reference|doctors)(\/|$|\?)/.test(url.pathname) && !url.pathname.includes('/appointments');

async function staleWhileRevalidate(cacheName, request, maxEntries) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const network = fetch(request).then(async (res) => {
    if (res.ok) {
      await cache.put(request, res.clone());
      if (maxEntries) {
        const keys = await cache.keys();
        for (const k of keys.slice(0, Math.max(0, keys.length - maxEntries))) await cache.delete(k);
      }
    }
    return res;
  }).catch(() => cached || Response.error());
  return cached || network;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;            // never touch bookings/logins
  const url = new URL(request.url);

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () =>
      (await caches.match(request, { ignoreSearch: true })) || caches.match('doctors.html')));
    return;
  }
  if (url.origin === self.location.origin) {
    event.respondWith(staleWhileRevalidate(SHELL, request));
    return;
  }
  if (isPublicApi(url) && request.headers.get('Authorization') === null) {
    event.respondWith(staleWhileRevalidate(PUBLIC_API, request, 60));
  }
  // Everything else: straight to the network, no caching.
});
