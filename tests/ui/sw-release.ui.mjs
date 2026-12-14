// AZM N2 – Release-Kandidat Service Worker in Chromium: Installation, Offline-Start, Update, Rollback, In-App-Update.
// Läuft gegen eine TEMPORÄRE Kopie der App (sw.js dort = Kandidat), ohne Netz; das Repo-sw.js bleibt unverändert.
// Supabase ist in der Kopie durch eine Attrappe ersetzt (angemeldetes Testkonto), Startzustand synthetisch.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp, cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { buildProposal } from '../../scripts/sw-manifest.mjs';
import { renderCandidate } from '../../scripts/build-sw-release.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const repo = fileURLToPath(new URL('../../', import.meta.url));
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const USER = 'ui-sw-user';
const KEY = `jabbynator.v1.${USER}`;

const fakeSupabase = `(() => {
  const q = { select() { return q; }, eq() { return q; }, order() { return q; }, limit() { return q; }, in() { return q; }, gte() { return q; }, lte() { return q; },
    update() { return q; }, delete() { return q; }, insert: async () => ({ data: null, error: null }), upsert: async () => ({ data: null, error: null }),
    maybeSingle: async () => ({ data: null, error: null }), single: async () => ({ data: null, error: null }), then: (r) => r({ data: [], error: null }) };
  window.supabase = { createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: '${USER}' } } } }), onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; }, signOut: async () => ({}) },
    from: () => q, rpc: async () => ({ data: null, error: null }),
    functions: { invoke: async () => ({ data: null, error: { message: 'offline' } }) },
    storage: { from: () => ({ list: async () => ({ data: [] }), createSignedUrl: async () => ({ data: null }), createSignedUrls: async () => ({ data: [] }), upload: async () => ({}), remove: async () => ({}) }) },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }), removeChannel() {},
  }) };
})();\n`;

function baseState() {
  const DAY = Date.UTC(2026, 10, 2, 8);
  return {
    version: 1, setupDone: true, onboardingHidden: true, profile: { name: 'Test', gender: 'male' },
    exercises: { bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90 } },
    days: [{ id: 'd1', name: 'Brust', rest: false, items: [{ exId: 'bp', optional: false, targets: [10, 10] }] }],
    week: ['d1', 'd1', 'd1', 'd1', 'd1', 'd1', 'd1'],
    sessions: [{ id: 's0', start: DAY, end: DAY + 3600e3, dayId: 'd1', entries: [{ id: 'e0', exId: 'bp', targets: [10, 10], sets: [{ w: 60, r: 10, done: true }] }] }],
    active: null, bodyweight: [], measures: [], supps: [], suppLog: {},
    settings: { defaultRest: 90, remindMorning: '08:00', remindEvening: '21:00', formCheck: true }, updatedAt: 1,
  };
}

// ---------- temporäre App-Kopie ----------
const dir = await mkdtemp(join(tmpdir(), 'azm-sw-'));
for (const d of ['index.html', 'manifest.webmanifest', 'css', 'fonts', 'icons', 'js', 'bg']) await cp(join(repo, d), join(dir, d), { recursive: true });
await writeFile(join(dir, 'js/vendor/supabase.js'), fakeSupabase);
const files = buildProposal().files;
const writeSw = (version) => writeFile(join(dir, 'sw.js'), renderCandidate({ version, files }));
const uiOriginal = await readFile(join(dir, 'js/ui.js'), 'utf8');

// ---------- Server mit "Netz aus"-Schalter (Verbindung wird hart getrennt) ----------
let down = false;
const sockets = new Set();
const requests = [];
const server = createServer(async (req, res) => {
  if (down) { req.socket.destroy(); return; }
  const url = new URL(req.url, 'http://x');
  requests.push(url.pathname);
  const file = normalize(join(dir, url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
  if (!file.startsWith(dir)) { res.writeHead(403); return res.end(); }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const setDown = (v) => { down = v; if (v) for (const s of sockets) s.destroy(); };

// Vollständiges Chromium (neuer Headless-Modus): nur dort sind Benachrichtigungen (B9) prüfbar; Rückfall Headless-Shell.
const browser = await chromium.launch({ channel: 'chromium' }).catch(() => chromium.launch());
const results = [];
const errors = [];
const ctx = await browser.newContext({ permissions: ['notifications'] });
await ctx.route(/^(?!http:\/\/127\.0\.0\.1)/, (r) => r.abort());
await ctx.addInitScript(([key, json]) => {
  if (!localStorage.getItem('__seeded')) { localStorage.clear(); localStorage.setItem(key, json); localStorage.setItem('__seeded', '1'); }
  sessionStorage.setItem('__loads', String(Number(sessionStorage.getItem('__loads') || 0) + 1));
}, [KEY, JSON.stringify(baseState())]);
const page = await ctx.newPage();
// Bekannter Befund (dokumentiert, App unverändert): js/app.js ruft reg.update() ohne .catch() auf → offline eine
// unbehandelte Ablehnung "Failed to update a ServiceWorker". Diese eine Meldung wird gezählt, aber nicht als Fehler gewertet.
let swUpdateRejections = 0;
page.on('pageerror', (e) => { if (/Failed to update a ServiceWorker/.test(e.message)) swUpdateRejections++; else errors.push(e.message); });

const booted = () => page.waitForFunction(() => document.querySelector('#view') && document.querySelector('#view').children.length > 0, null, { timeout: 15000 });
const loads = () => page.evaluate(() => Number(sessionStorage.getItem('__loads')));
const swVersion = () => page.evaluate(() => new Promise((res) => {
  const c = navigator.serviceWorker.controller; if (!c) return res(null);
  const ch = new MessageChannel(); ch.port1.onmessage = (e) => res(e.data.version); c.postMessage({ type: 'GET_VERSION' }, [ch.port2]);
  setTimeout(() => res(null), 2000);
}));
const cacheKeys = () => page.evaluate(() => caches.keys());
const waitVersion = async (v, ms = 20000) => {
  const t0 = Date.now();
  let nudged = Date.now();
  while (Date.now() - t0 < ms) {
    try { if ((await swVersion()) === v) return; } catch { /* Seite lädt gerade neu */ }
    // Wie die periodische Update-Prüfung des Browsers: falls die Prüfung beim Start (reg.update() der App) mit einem
    // gerade laufenden Update-Job zusammenfiel, nach 3 s erneut anstoßen. Das automatische Neuladen bleibt Sache der App.
    if (Date.now() - nudged > 3000) { nudged = Date.now(); await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r && r.update())).catch(() => {}); }
    await page.waitForTimeout(150);
  }
  throw new Error(`Service Worker ${v} nicht aktiv (aktuell ${await swVersion().catch(() => '?')})`);
};

async function scenario(name, fn) {
  const before = errors.length;
  try {
    await fn();
    const errs = errors.slice(before);
    if (errs.length) throw new Error(`Seitenfehler: ${errs.join(' | ')}`);
    results.push(['ok', name]);
  } catch (e) { results.push(['FEHLER', name, e.message]); }
}
const assert = (c, m) => { if (!c) throw new Error(m); };

// Dynamisch geladene (geschaltete) Module: werden ohne Schalter erst bei Bedarf per import() geholt.
const FLAGGED = ['js/azm-engine-ui.js', 'js/nutrition-engine-ui.js', 'js/p6-preview.js', 'js/safety-local-store.js', 'js/safety-capture.js', 'js/safety-profile-ui.js']
  .filter((f) => files.includes(f));

await scenario('N2-SWR-UI-01 Installation: alle Dateien der Liste im Cache jabby-v73, keine fremden Herkünfte', async () => {
  await writeSw('jabby-v73');
  await page.goto(`${base}/index.html`);
  await booted();
  await waitVersion('jabby-v73');
  const info = await page.evaluate(async () => {
    const c = await caches.open('jabby-v73');
    const keys = (await c.keys()).map((r) => r.url);
    return { keys, origin: location.origin };
  });
  for (const f of files) {
    const u = new URL(f, base + '/').href;
    assert(info.keys.includes(u), `nicht im Cache: ${f}`);
  }
  assert(info.keys.every((u) => u.startsWith(info.origin)), 'fremde Herkunft im Cache');
  assert(!info.keys.some((u) => /supabase\.co|openfoodfacts|anthropic/.test(u)), 'API im Cache');
  // Medien (bg/) online einmal laden → versionsübergreifender Medien-Cache
  await page.evaluate(() => fetch('bg/male/01_home_male.jpg').then((r) => r.blob()));
  await page.evaluate(async () => { const c = await caches.open('jabby-demos'); await c.put('https://raw.githubusercontent.com/x/y.jpg', new Response('demo')); });
  const keys = await cacheKeys();
  assert(keys.includes('jabby-media'), 'jabby-media fehlt');
});

await scenario('N2-SWR-UI-02 Offline: App startet vollständig, Tabs, alle Module aus dem Cache, geschaltete Module per import()', async () => {
  setDown(true);
  await page.context().setOffline(true);
  await page.reload();
  await booted();
  for (const h of ['#/training', '#/food', '#/progress', '#/settings', '#/']) {
    await page.evaluate((x) => { location.hash = x; }, h);
    await page.waitForTimeout(150);
    assert(await page.evaluate(() => document.querySelector('#view').children.length > 0), `Ansicht leer: ${h}`);
  }
  const bad = await page.evaluate(async (fs) => {
    const out = [];
    for (const f of fs) {
      try {
        const r = await fetch(f);
        if (!r.ok) out.push(`${f}: ${r.status}`);
        else if (f.endsWith('.js') && !/javascript/.test(r.headers.get('content-type') || '')) out.push(`${f}: ${r.headers.get('content-type')}`);
      } catch (e) { out.push(`${f}: ${e.message}`); }
    }
    return out;
  }, files);
  assert(!bad.length, `offline nicht ladbar: ${bad.join(', ')}`);
  const imp = await page.evaluate(async (fs) => {
    const out = [];
    for (const f of fs) { try { await import('/' + f); } catch (e) { out.push(`${f}: ${e.message}`); } }
    return out;
  }, FLAGGED);
  assert(!imp.length, `import() offline fehlgeschlagen: ${imp.join(', ')}`);
  // B4: unbekanntes Modul offline → Netzfehler (kein index.html als JavaScript)
  const missing = await page.evaluate(() => fetch('js/gibt-es-nicht.js').then((r) => `status ${r.status}`, () => 'netzfehler'));
  assert(missing === 'netzfehler', `fehlendes Modul: ${missing}`);
  // B5: Medien offline aus dem Medien-Cache
  assert(await page.evaluate(() => fetch('bg/male/01_home_male.jpg').then((r) => r.ok, () => false)), 'Medien offline nicht verfügbar');
  // B4: Navigation mit Query-Parametern offline → index.html
  await page.goto(`${base}/index.html?utm=1#/training`);
  await booted();
  await page.goto(`${base}/`);
  await booted();
  await page.context().setOffline(false);
  setDown(false);
});

await scenario('N2-SWR-UI-03 Update jabby-v74: neuer SW aktiv, alter Cache gelöscht, Demo-/Medien-Cache bleiben, App lädt automatisch neu', async () => {
  await writeFile(join(dir, 'js/ui.js'), uiOriginal + '\nexport const __N2_RELEASE_MARK = "v74";\n');
  await writeSw('jabby-v74');
  const l0 = await loads();
  await page.reload(); // App ruft reg.update() → neuer SW installiert, skipWaiting, claim → controllerchange → automatisches Neuladen
  await waitVersion('jabby-v74');
  const t0 = Date.now();
  while ((await loads().catch(() => 0)) < l0 + 2 && Date.now() - t0 < 10000) await page.waitForTimeout(150);
  assert((await loads()) >= l0 + 2, 'kein automatisches Neuladen nach controllerchange');
  await booted();
  const keys = await cacheKeys();
  assert(keys.includes('jabby-v74') && !keys.includes('jabby-v73'), `Caches: ${keys.join(',')}`);
  assert(keys.includes('jabby-demos') && keys.includes('jabby-media'), `Demo-/Medien-Cache gelöscht: ${keys.join(',')}`);
  setDown(true);
  const mark = await page.evaluate(() => import('/js/ui.js').then((m) => m.__N2_RELEASE_MARK || null));
  assert(mark === 'v74', `neue Datei nicht ausgeliefert: ${mark}`);
  await page.reload(); await booted();
  setDown(false);
});

await scenario('N2-SWR-UI-04 Rollback = neue Version jabby-v75 mit alten Dateien: aktiv, offline lauffähig, Altstand ausgeliefert', async () => {
  await writeFile(join(dir, 'js/ui.js'), uiOriginal);
  await writeSw('jabby-v75');
  await page.reload();
  await waitVersion('jabby-v75');
  await page.waitForTimeout(500);
  await booted();
  const keys = await cacheKeys();
  assert(keys.includes('jabby-v75') && !keys.includes('jabby-v74'), `Caches: ${keys.join(',')}`);
  setDown(true);
  await page.reload(); await booted();
  const mark = await page.evaluate(() => import('/js/ui.js').then((m) => m.__N2_RELEASE_MARK || null));
  assert(mark === null, 'Rollback liefert noch die neue Datei');
  setDown(false);
});

await scenario('N2-SWR-UI-05 In-App-Update bei offenem Dialog: kein Neuladen (Eingabe bleibt), neuer SW übernimmt trotzdem', async () => {
  await page.reload(); await booted();
  await page.evaluate(() => { document.getElementById('sheet').hidden = false; window.__keep = 'eingabe'; });
  await writeSw('jabby-v76');
  const l0 = await loads();
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r && r.update()));
  await waitVersion('jabby-v76');
  await page.waitForTimeout(800);
  assert((await loads()) === l0, 'Seite trotz offenem Dialog neu geladen');
  assert((await page.evaluate(() => window.__keep)) === 'eingabe', 'Zustand verloren');
  // Befund (dokumentiert): nach Schließen des Dialogs erfolgt KEIN Neuladen; die laufende Seite bleibt bis zum nächsten Start alt.
  await page.evaluate(() => { document.getElementById('sheet').hidden = true; });
  await page.waitForTimeout(500);
  assert((await loads()) === l0, 'unerwartetes Neuladen nach Schließen');
  await page.reload(); await booted();
});

await scenario('N2-SWR-UI-06 Fehlende optionale Datei bricht Installation nicht ab; fehlende Pflichtdatei hält alte Version aktiv', async () => {
  await rm(join(dir, 'icons/hero.jpg'));
  await writeSw('jabby-v77');
  await page.reload();
  await waitVersion('jabby-v77');
  await page.waitForTimeout(500);
  await booted();
  await rm(join(dir, 'js/insights.js'));
  await writeSw('jabby-v78');
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => {}));
  await page.waitForTimeout(2500);
  assert((await swVersion()) === 'jabby-v77', 'Version gewechselt trotz fehlender Pflichtdatei');
  const keys = await cacheKeys();
  assert(keys.includes('jabby-v77'), `aktiver Cache fehlt: ${keys.join(',')}`);
  setDown(true);
  await page.reload(); await booted();
  setDown(false);
});

await scenario('N2-SWR-UI-07 Push (B9): Nachricht {title, body, url} wird als Benachrichtigung angezeigt', async () => {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('ServiceWorker.enable');
  const regId = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('keine SW-Registrierung über CDP')), 5000);
    cdp.on('ServiceWorker.workerRegistrationUpdated', (ev) => { const r = ev.registrations.find((x) => x.scopeURL.startsWith(base) && !x.isDeleted); if (r) { clearTimeout(t); res(r.registrationId); } });
  });
  await cdp.send('ServiceWorker.deliverPushMessage', { origin: base, registrationId: regId, data: JSON.stringify({ title: 'Test-Titel', body: 'Test-Text', url: base + '/' }) });
  let notes = [];
  for (let i = 0; i < 30 && !notes.length; i++) {
    await page.waitForTimeout(150);
    notes = await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.getNotifications()).then((l) => l.map((n) => ({ title: n.title, body: n.body, url: n.data && n.data.url }))));
  }
  assert(notes.length === 1 && notes[0].title === 'Test-Titel' && notes[0].body === 'Test-Text' && notes[0].url === base + '/', `Benachrichtigungen: ${JSON.stringify(notes)}`);
  await cdp.detach();
});

await ctx.close();
await browser.close();
server.close();
await rm(dir, { recursive: true, force: true });
for (const r of results) console.log(r.join(' – '));
const failed = results.filter((r) => r[0] !== 'ok').length;
console.log(`# bekannte unbehandelte reg.update()-Ablehnungen offline: ${swUpdateRejections}`);
console.log(`# UI-Szenarien: ${results.length - failed} ok, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);
