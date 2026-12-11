// Offline-Cache für die App-Dateien. Bei jeder Änderung VERSION erhöhen.
const VERSION = 'jabby-v72';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css', 'fonts/outfit.woff2',
  'js/app.js', 'js/store.js', 'js/template.js', 'js/ui.js', 'js/cloud.js', 'js/nutrition.js', 'js/nutrition-rules.js', 'js/health-consistency.js', 'js/training-validator.js', 'js/photos.js', 'js/demos.js', 'js/aiplan.js', 'js/buddy.js', 'js/mealplan.js', 'js/barcode.js', 'js/insights.js', 'js/coach.js', 'js/catalog.js', 'js/vendor/supabase.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/logo.png', 'icons/logo-light.png', 'icons/logo-stack.png', 'fonts/manrope.woff2', 'fonts/montserrat.woff2', 'icons/hero.jpg'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== DEMO_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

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
  // Sofort aus dem Cache antworten (schnell, auch ohne Empfang) und im Hintergrund auffrischen.
  // Neue Versionen kommen über einen neuen Service Worker (VERSION), der alle Dateien frisch lädt.
  e.respondWith(caches.open(VERSION).then(async (c) => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const network = fetch(e.request, { cache: 'no-cache' }).then((res) => {
      if (res.ok) c.put(e.request, res.clone());
      return res;
    });
    if (hit) { try { e.waitUntil(network.catch(() => {})); } catch (err) { network.catch(() => {}); } return hit; }
    return network.catch(async () => (await c.match('index.html')) || Response.error());
  }));
});
