// Service worker : l'application fonctionne hors ligne (les saisies sont gardées dans IndexedDB par l'app).
const VERSION = '__VERSION__';
const CACHE = `maintenance-${VERSION}`;
const ASSETS = ['/', '/index.html', '/css/app.css', '/js/app.js', '/js/core.js', '/js/store.js', '/js/period.js', '/js/views-terrain.js', '/js/views-pilotage.js', '/js/views-semainier.js', '/js/expansive.js', '/js/views-ot.js', '/js/views-notes.js', '/js/views-fuites.js', '/js/views-v2.js',
  '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('maintenance-') && k !== CACHE && k !== 'maintenance-photos').map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/photos/')) {
    e.respondWith(caches.open('maintenance-photos').then(async (c) => {
      const hit = await c.match(req); if (hit) return hit;
      const res = await fetch(req); if (res.ok) c.put(req, res.clone()); return res;
    }));
    return;
  }
  if (url.pathname.startsWith('/api/plans/')) {
    // plans : affichés tout de suite depuis le cache (hors ligne), puis rafraîchis en arrière-plan
    e.respondWith(caches.open('maintenance-photos').then(async (c) => {
      const hit = await c.match(req);
      const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    }));
    return;
  }
  if (url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/index.html')));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req)));
});
