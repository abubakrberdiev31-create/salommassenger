// Сохраняет само приложение на телефоне, чтобы оно открывалось без интернета.
const CACHE = 'salom-v1';
const FILES = ['/', '/app.js', '/style.css', '/manifest.json', '/icon-192.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !FILES.includes(url.pathname)) return;
  // сначала сеть (чтобы приходили обновления), если её нет или она медленная — копия
  e.respondWith((async () => {
    const cache = await caches.open(CACHE), saved = await cache.match(url.pathname);
    const fresh = fetch(e.request).then(async r => {
      if (!r.ok) throw new Error('server');
      await cache.put(url.pathname, r.clone());
      return r;
    });
    if (!saved) return fresh;
    e.waitUntil(fresh.catch(() => {}));
    return Promise.race([fresh, new Promise((_, no) => setTimeout(no, 4000))]).catch(() => saved);
  })());
});
