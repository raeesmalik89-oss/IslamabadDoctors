// DocBook service worker — fast repeat visits and graceful offline mode.
//
// Caching rules (privacy first):
//   • App shell (HTML/CSS/JS): stale-while-revalidate.
//   • PUBLIC API data only (/v1/reference, /v1/doctors…): stale-while-revalidate,
//     so search works on a flaky connection and in lifts/basements.
//   • Anything personal or time-critical (/auth, /v1/appointments, slots,
//     availability) is NEVER cached — no patient data is written to disk.
const VERSION = 'docbook-v2';
const SHELL = `${VERSION}-shell`;
const PUBLIC_API = `${VERSION}-public-api`;
const SHELL_FILES = [
  './', 'index.html', 'doctors.html', 'appointments.html', 'style.css', 'css/app.css',
  'js/api.js', 'js/dom.js', 'js/phone.js', 'js/auth-ui.js', 'js/booking.js',
  'js/doctors-page.js', 'js/home.js', 'js/appointments-page.js',
];

// Cloudflare Pages answers /doctors.html with a redirect to /doctors. A cached response that
// followed a redirect is refused by browsers when used for a page load ("a redirected response
// was used for a request whose redirect mode is not 'follow'"), which would break offline mode.
// So redirected responses are copied into a plain response and stored under BOTH addresses.
async function plain(res) {
  if (!res.redirected) return res;
  return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers });
}

async function precache(cache, path) {
  const res = await fetch(path, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`precache ${path}: ${res.status}`);
  const finalUrl = res.url;
  const clean = await plain(res);
  await cache.put(new URL(path, self.location).href, clean.clone());
  if (finalUrl && finalUrl !== new URL(path, self.location).href) await cache.put(finalUrl, clean);
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL)
    .then((c) => Promise.all(SHELL_FILES.map((f) => precache(c, f))))
    .then(() => self.skipWaiting()));
});

/** Offline page: the same page in either address form, else the doctor search page. */
async function offlinePage(request) {
  const url = new URL(request.url);
  const alt = url.pathname.endsWith('.html') ? url.pathname.slice(0, -5)
    : url.pathname.endsWith('/') ? null : `${url.pathname}.html`;
  return (await caches.match(request, { ignoreSearch: true }))
    || (alt && await caches.match(new URL(alt, url).href, { ignoreSearch: true }))
    || (await caches.match(new URL('doctors.html', self.location).href))
    || Response.error();
}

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
    if (res.ok && !res.redirected) {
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
    event.respondWith(fetch(request).catch(() => offlinePage(request)));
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
