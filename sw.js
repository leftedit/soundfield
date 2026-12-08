// Offline support: pre-caches the app shell; serves network-first so updates show immediately.
const CACHE = 'soundfield-v0.50';
const FILES = [
  './', './index.html', './manifest.webmanifest', './icon.svg',
  './packages/core-audio/engine.js', './packages/core-audio/scales.js', './packages/gesture/gesture.js',
  './apps/drift/index.html', './apps/drift/drift.js', './apps/drift/drift.worklet.js', './apps/drift/sounds.js', './packages/core-audio/limiter.worklet.js', './packages/core-audio/fxpad.worklet.js', './packages/core-audio/fxpad.js', './packages/core-audio/icons.js',
  './apps/pulse/index.html', './apps/pulse/pulse.js', './apps/pulse/pulse.worklet.js',
  './packages/ui/shell.css', './packages/ui/kit.js',
  './apps/coral/index.html', './apps/coral/coral.js', './apps/coral/coral.worklet.js', './apps/coral/rd.js',
  './apps/choir/index.html', './apps/choir/choir.js', './apps/choir/choir.worklet.js',
  './apps/tines/index.html', './apps/tines/tines.js', './apps/tines/tines.worklet.js',
  './apps/world/index.html', './apps/world/world.js', './apps/world/world.worklet.js',
  './apps/session/index.html', './apps/session/icon.svg', './apps/session/session.js', './packages/core-audio/session.js', './packages/core-audio/session-close.worklet.js',
  './apps/undertow/index.html', './apps/undertow/undertow.js', './apps/undertow/undertow.worklet.js', './apps/undertow/sounds.js',
  './apps/reels/index.html', './apps/reels/reels.js', './apps/reels/reels.worklet.js',
  './apps/lab/index.html', './apps/lab/lab.js', './apps/lab/recorder.worklet.js',
];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Network first (always the latest version when online), cache as the offline fallback.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  // Always revalidate with the server (GitHub Pages lets browsers reuse files for 10 minutes,
  // which could mix a new page with an old script). Unchanged files cost only a 304.
  // (A page is fetched by its address, so it can be revalidated too: a navigation request can't be copied.)
  const req = e.request.mode === 'navigate' ? fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }) : fetch(new Request(e.request, { cache: 'no-cache' }));
  e.respondWith(req.then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request)));
});
