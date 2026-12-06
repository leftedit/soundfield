// Offline cache: cache-first for the app shell, refreshed in the background.
const CACHE = 'soundfield-v0.1';
const FILES = [
  './', './index.html', './manifest.webmanifest', './icon.svg',
  './packages/core-audio/engine.js', './packages/core-audio/scales.js', './packages/gesture/gesture.js',
  './apps/drift/index.html', './apps/drift/drift.js', './apps/drift/drift.worklet.js',
  './apps/lab/index.html', './apps/lab/lab.js', './apps/lab/recorder.worklet.js',
];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request).then((hit) => {
    const net = fetch(e.request).then((res) => {
      if (res.ok && new URL(e.request.url).origin === location.origin) caches.open(CACHE).then((c) => c.put(e.request, res.clone()));
      return res;
    }).catch(() => hit);
    return hit || net;
  }));
});
