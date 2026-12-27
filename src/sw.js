/* Stage Notes service worker.
 * 1. App files: network first (so updates arrive), falling back to the stored copy with no signal.
 * 2. Map tiles and map fonts: stored copy first, then network; viewed tiles are kept for later.
 * 3. On request from the app, stores the tiles along a saved route so its map works without a signal.
 * Routing, search and weather requests are never stored.
 */
const SHELL = 'sn-shell-v1';
const TILES = 'sn-tiles-v1';
const MAX_TILES = 2600;
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/debug.js', 'js/vocab.js', 'js/engine.js', 'js/mapstyle.js', 'js/api.js', 'js/voice.js', 'js/roam.js', 'js/profile.js', 'js/area.js', 'js/lookout.js', 'js/app.js', 'js/lookoutui.js', 'js/music.js', 'lookout/', 'data/le-aircraft.tsv',
  'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css',
  'fonts/overpass-latin-wght-normal.woff2', 'fonts/overpass-latin-ext-wght-normal.woff2',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-32.png',
  'voice/voice-a.json', 'voice/voice-a.mp3', 'voice/voice-b.json', 'voice/voice-b.mp3'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await Promise.all(FILES.map((f) => cache.add(new Request(f, { cache: 'reload' })).catch(() => {})));
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== SHELL && key !== TILES) await caches.delete(key);
    await self.clients.claim();
  })());
});

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

async function appFile(request) {
  const cache = await caches.open(SHELL);
  try {
    const res = await withTimeout(fetch(request), 4000);
    // stored under the plain path: the page asks for "app.js?v=123", and one copy per file is enough
    if (res && res.ok) { const u = new URL(request.url); cache.put(u.origin + u.pathname, res.clone()).catch(() => {}); }
    return res;
  } catch (err) {
    const hit = (await cache.match(request, { ignoreSearch: true })) || (request.mode === 'navigate' ? await cache.match('index.html') : null);
    if (hit) return hit;
    throw err;
  }
}

let puts = 0;
async function trimTiles(cache) {
  if (++puts % 60) return;
  const keys = await cache.keys();
  if (keys.length > MAX_TILES) for (const k of keys.slice(0, keys.length - MAX_TILES + 300)) await cache.delete(k);
}

async function mapFile(request, networkFirst) {
  const cache = await caches.open(TILES);
  if (!networkFirst) {
    const hit = await cache.match(request);
    if (hit) return hit;
  }
  try {
    const res = await fetch(request);
    if (res && res.status === 200) cache.put(request, res.clone()).then(() => trimTiles(cache)).catch(() => {});
    return res;
  } catch (err) {
    const hit = await cache.match(request);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) { event.respondWith(appFile(request)); return; }
  if (url.hostname === 'tiles.openfreemap.org') {
    // the tile index changes when the map data is updated; tiles and fonts under a given address never change
    const isIndex = !/\.(pbf|png|jpg|webp)$/.test(url.pathname);
    event.respondWith(mapFile(request, isIndex));
  }
});

async function prefetch(urls) {
  const cache = await caches.open(TILES);
  let next = 0, stored = 0;
  const worker = async () => {
    while (next < urls.length) {
      const u = urls[next++];
      try {
        if (await cache.match(u)) continue;
        const res = await fetch(u, { mode: 'cors' });
        if (res.status === 200) { await cache.put(u, res); stored++; }
      } catch (e) { /* no signal: skip */ }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return stored;
}

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'prefetch' && Array.isArray(data.urls)) {
    event.waitUntil(prefetch(data.urls.slice(0, 1500)).then((stored) => {
      if (event.source) event.source.postMessage({ type: 'prefetched', stored, asked: data.urls.length });
    }));
  }
});
