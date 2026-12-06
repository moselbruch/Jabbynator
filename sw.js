// Offline-Cache für die App-Dateien. Bei jeder Änderung VERSION erhöhen.
const VERSION = 'jabby-v40';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/store.js', 'js/template.js', 'js/ui.js', 'js/cloud.js', 'js/nutrition.js', 'js/photos.js', 'js/demos.js', 'js/aiplan.js', 'js/buddy.js', 'js/mealplan.js', 'js/barcode.js', 'js/insights.js', 'js/vendor/supabase.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/logo.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== DEMO_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Netz zuerst (damit Updates ankommen), bei fehlendem Empfang aus dem Cache.
const DEMO_CACHE = 'jabby-demos';
const DEMO_HOST = 'raw.githubusercontent.com';

self.addEventListener('fetch', (e) => {
  // Übungsbilder: einmal laden, dann aus dem Cache (auch offline im Studio).
  if (e.request.method === 'GET' && new URL(e.request.url).host === DEMO_HOST && /\.jpg$/.test(e.request.url)) {
    e.respondWith(caches.open(DEMO_CACHE).then((c) => c.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok) c.put(e.request, res.clone());
      return res;
    }))));
    return;
  }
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

// Push-Benachrichtigungen (Buddy-Motivation)
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Jabbynator', {
    body: d.body || '', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { url: d.url || './' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) { if ('focus' in c) return c.focus(); }
    return self.clients.openWindow(e.notification.data && e.notification.data.url || './');
  }));
});
