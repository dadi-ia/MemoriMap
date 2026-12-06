/* MemoriMap service worker
   - Pre-caches the "app shell" so the app opens offline.
   - Caches the Leaflet map library after its first use.
   - Never caches map tiles or any other cross-origin data.
   Bump CACHE_VERSION whenever you change any app file. */
const CACHE_VERSION = 'v1';
const SHELL_CACHE = `memorimap-shell-${CACHE_VERSION}`;
const LIB_CACHE = `memorimap-lib-${CACHE_VERSION}`;

const SHELL = [
  './',
  'index.html',
  'styles.css',
  'app.js',
  'manifest.webmanifest',
  'offline.html',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => ![SHELL_CACHE, LIB_CACHE].includes(k)).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Leaflet from unpkg: serve from cache, refresh in the background.
  if (url.hostname === 'unpkg.com' && url.pathname.includes('/leaflet@')) {
    event.respondWith(
      caches.open(LIB_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const network = fetch(req).then((res) => {
          if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
          return res;
        }).catch(() => cached);
        return cached || network;
      })
    );
    return;
  }

  // Anything else on another origin (map tiles, geocoding...) goes straight to the network.
  if (url.origin !== self.location.origin) return;

  // Page navigations: network first, then cached app, then the offline page.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put('index.html', copy));
          return res;
        })
        .catch(async () => (await caches.match('index.html')) || (await caches.match('offline.html')))
    );
    return;
  }

  // Static files: cache first, fall back to the network.
  event.respondWith(
    caches.match(req).then((cached) => cached || fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
      }
      return res;
    }))
  );
});
