// The offline worker, for every app (1 Jan 2027; each app had its own copy
// before). Opt-in only, by the "Work offline" setting: the app registers it
// (syncServiceWorkerRegistration() in core/core.js).
//
// publish.sh makes each app's sw.js from this (write_worker), filling in:
//   __CACHE__   the app's cache name, e.g. jpl4-v - each app has its own, as
//               they share one web address and so one store of caches. On a
//               new version an app clears only the caches that start with
//               its own name, never another app's. A test build has a
//               different name (jpl4-core-v), for the same reason.
//   the version, so a release replaces the last one's files
//   the list of files: everything the built page loads, plus the app's other
//               pages, icons, fonts, word sheets and pictures
//
// Strategy: network-first, cache-fallback, for every GET request. Online
// users always get the freshest version; the cache is only used when the
// network request actually fails, i.e. genuinely offline.
const CACHE_NAME = 'bg-core-v';
const CACHE_VERSION = CACHE_NAME + '270101-009';

const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.json',
  './bg/app.js',
  './bg/starter.js',
  './bg/text-en.js',
  './bg/vocab.js',
  './core/core.css',
  './core/core.js',
  './core/picker.js',
  './core/questions.js',
  './core/script.js',
  './core/start.js',
  './core/starter.js',
  './core/text.js',
  './core/voices.js',
  './lang/bg.js',
  './ui/en.js',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512-maskable.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) =>
      // Cache each URL independently rather than cache.addAll(), which is
      // all-or-nothing - if even one asset fails (a 404, not deployed yet,
      // momentarily flaky signal), addAll rejects and NOTHING gets cached,
      // not even index.html. That silently defeats the entire feature.
      // Caching one at a time means a single bad asset can't take index.html
      // down with it.
      Promise.all(
        // { cache: 'reload' } (2026-10-24, from the Portuguese app): GitHub
        // Pages lets browsers reuse a file for 10 minutes, so a plain add()
        // straight after a release could fill the NEW cache with OLD files.
        PRECACHE_URLS.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => {
          // This one asset didn't cache - the fetch handler below still
          // opportunistically caches things as they're actually used, so
          // partial coverage is better than none.
        }))
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names
          .filter((name) => name.startsWith(CACHE_NAME) && name !== CACHE_VERSION)
          .map((name) => caches.delete(name))
      ))
      .then(() => self.clients.claim())
  );
});

// Network-first still means "wait for the network" by default, and a
// connection that's merely slow/lossy (weak signal on a train, one bar in a
// station) rather than cleanly offline can leave a plain fetch() hanging for
// a long time before the browser's own timeout gives up and lets the catch()
// below run. Racing every fetch against a short timeout means a bad-but-not-
// dead connection still falls back to the cached version quickly, instead of
// the app just sitting there loading.
const NETWORK_TIMEOUT_MS = 3000;

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  // Always check with the server (2026-10-11). A plain fetch could be
  // answered from the browser's own HTTP cache (GitHub Pages lets it keep a
  // file ~10 minutes), so a phone could get a new index.html with the old
  // vocab.js. 'no-cache' revalidates every file - usually a tiny "not
  // modified" reply - so the files always match. Navigations can't be
  // re-made with options, so those are fetched by URL.
  const sameOrigin = new URL(event.request.url).origin === self.location.origin;
  const fresh = !sameOrigin ? event.request
    : event.request.mode === 'navigate' ? new Request(event.request.url, { cache: 'no-cache', credentials: 'same-origin' })
    : new Request(event.request, { cache: 'no-cache' });
  const networkFetch = fetch(fresh).then((response) => {
    // Only cache genuinely successful responses. Opaque cross-origin
    // responses (status 0) are also cached best-effort - the Google
    // Font request falls in this category on some browsers - since a
    // stale font is a much smaller problem than a missing one offline.
    if (response && (response.ok || response.type === 'opaque')) {
      const copy = response.clone();
      caches.open(CACHE_VERSION).then((cache) => cache.put(event.request, copy)).catch(() => {});
    }
    return response;
  });
  // If the timeout below wins the race, this fetch is still left running in
  // the background (not cancelled) so a slow-but-eventually-successful
  // response still updates the cache for next time. That means it can go on
  // to reject on its own after the race is already settled - swallow that
  // here so it doesn't show up as an unhandled rejection; the user's already
  // been served from cache by then.
  networkFetch.catch(() => {});

  const timeout = new Promise((_, reject) => {
    setTimeout(() => reject(new Error('network-timeout')), NETWORK_TIMEOUT_MS);
  });

  event.respondWith(
    // ignoreSearch: the page asks for its scripts with ?v=<version> (publish.sh,
    // 10 Nov 2026), the offline copies are kept without it.
    Promise.race([networkFetch, timeout]).catch(() => caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      // No exact match cached - if this was a page navigation (not an
      // image/font/etc.), fall back to the cached app shell rather than
      // showing the browser's own offline error page.
      // Nothing cached: keep waiting for the network rather than failing
      // straight away (2026-10-25, from the Portuguese app - a slow but
      // working connection mid-update showed "vocab.js didn't load").
      if (event.request.mode === 'navigate') return caches.match('./index.html').then((shell) => shell || networkFetch);
      return networkFetch;
    }))
  );
});
