// Offline-Cache für die App-Dateien. Bei jeder Änderung VERSION erhöhen.
const VERSION = 'jabby-v8';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/store.js', 'js/template.js', 'js/ui.js', 'js/cloud.js', 'js/nutrition.js', 'js/photos.js', 'js/vendor/supabase.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Netz zuerst (damit Updates ankommen), bei fehlendem Empfang aus dem Cache.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  // Bei schlechtem Empfang nach 2,5 s auf den Cache ausweichen.
  const fromCache = () => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'));
  const network = fetch(e.request, { cache: 'no-cache' }).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(e.request, copy));
    }
    return res;
  });
  const timeout = new Promise((resolve) => setTimeout(resolve, 2500)).then(fromCache);
  e.respondWith(
    Promise.race([network, timeout])
      .then((r) => r || network)
      .catch(fromCache)
  );
});
