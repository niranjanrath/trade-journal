const CACHE = 'trade-journal-v4';
const ASSETS = ['./', 'index.html', 'style.css', 'pnl.js', 'app.js', 'database-sync.js', 'app-config.js', 'trade-store.js', 'vendor/pouchdb.min.js', 'manifest.json', 'icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== self.location.origin) return; // never touch CouchDB traffic
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
