import { readFileSync } from 'node:fs';
// P0.1b.3 – lokaler App-Harness: lädt die ECHTE App (index.html → js/app.js) in Chromium, ohne Netz, ohne Supabase,
// ohne KI und ohne Service Worker. Keine neue Produktfunktion: js/vendor/supabase.js wird nur im Test durch eine
// Attrappe mit angemeldetem Testkonto ersetzt; der Startzustand liegt synthetisch in localStorage.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('../../', import.meta.url));
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
export const USER = 'ui-app-user';
export const KEY = `jabbynator.v1.${USER}`;

const fakeSupabase = (uid) => `(() => {
  const q = { select() { return q; }, eq() { return q; }, order() { return q; }, limit() { return q; }, in() { return q; }, gte() { return q; }, lte() { return q; },
    update() { return q; }, delete() { return q; }, insert: async () => ({ data: null, error: null }),
    // P0.1c.2.1: gesendete Cloud-Zeilen nur zur Prüfung mitschreiben (keine Verhaltensänderung).
    upsert: async (row) => { try { (window.__upserts = window.__upserts || []).push(JSON.stringify(row)); } catch {} return { data: null, error: null }; },
    maybeSingle: async () => ({ data: null, error: null }), single: async () => ({ data: null, error: null }), then: (r) => r({ data: [], error: null }) };
  window.__fnCalls = [];
  window.supabase = { createClient: () => ({
    auth: { getSession: async () => ({ data: { session: ${uid === null ? 'null' : `{ user: { id: '${uid}' } }`} } }), onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
      // P0.1c.3a.1: optionaler Testhaken während des asynchronen Abmeldens (Kontextwechsel währenddessen nachstellen).
      signOut: async () => { if (typeof window.__duringSignOut === 'function') await window.__duringSignOut(); return {}; } },
    // P7: optionale RPC-Attrappe je Name (window.__rpcMock[name] = Antwort oder Funktion(args) → Antwort); ohne Eintrag wie bisher.
    from: () => q, rpc: async (n, a) => { (window.__rpcCalls = window.__rpcCalls || []).push(n); const m = window.__rpcMock; if (m && Object.prototype.hasOwnProperty.call(m, n)) { const v = m[n]; return typeof v === 'function' ? v(a) : JSON.parse(JSON.stringify(v)); } return { data: null, error: null }; },
    functions: { invoke: async (name, o) => { window.__fnCalls.push(name); try { (window.__fnBodies = window.__fnBodies || []).push(JSON.stringify(o && o.body)); } catch {} return { data: null, error: { message: 'offline' } }; } },
    storage: { from: () => ({ list: async () => ({ data: [] }), createSignedUrl: async () => ({ data: null }), createSignedUrls: async () => ({ data: [] }), upload: async () => ({}), remove: async () => ({}) }) },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }), removeChannel() {},
  }) };
})();`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/js/vendor/supabase.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(fakeSupabase(USER)); }
  const file = normalize(join(root, url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  try { const body = await readFile(file); res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
export const browser = await chromium.launch();
export const results = [];

/** Synthetischer Grundzustand (keine realen Daten). */
export function baseState(over = {}) {
  const DAY = Date.UTC(2026, 10, 2, 8);
  const sess = (k, w = 60) => ({ id: `s${k}`, start: DAY + k * 7 * 864e5, end: DAY + k * 7 * 864e5 + 3600e3, dayId: 'd1',
    entries: [{ id: `e${k}`, exId: 'bp', targets: [10, 10], sets: [{ w, r: 10, done: true }, { w, r: 10, done: true }] }] });
  return {
    version: 1, setupDone: true, onboardingHidden: true, profile: { name: 'Test', gender: 'male' },
    exercises: { bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90 }, cx: { id: 'cx', name: 'Crosstrainer', type: 'cardio' } },
    days: [{ id: 'd1', name: 'Brust', rest: false, items: [{ exId: 'bp', optional: false, targets: [10, 10] }] }],
    week: ['d1', 'd1', 'd1', 'd1', 'd1', 'd1', 'd1'],
    sessions: [sess(0), sess(1), sess(2), sess(3)], active: null, bodyweight: [], measures: [], supps: [], suppLog: {},
    settings: { defaultRest: 90, remindMorning: '08:00', remindEvening: '21:00', formCheck: true }, updatedAt: 1, ...over,
  };
}

/**
 * Szenario mit echter App. state = Startzustand (einmal je Seite gesetzt; Neuladen behält gespeicherte Änderungen).
 * fn erhält { page, view, sheet, stored(), reload(), go(hash), app() }.
 */
export async function appScenario(name, state, hash, fn, opts = {}) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', ...(opts.ctxOptions || {}) }); // ctxOptions nur für Screenshots (Viewport, Skalierung)
  const errors = [];
  const consoleLines = [];
  const consoleErrors = []; // Beta-Smoke: nur Meldungen vom Typ error
  // P0.1c.3a: optionale, klar getrennte Testkonfiguration (Standard wie bisher: Integration aus, angemeldetes Testkonto).
  //  integration: true → Testseite erhält eine eigene safety-dev-config.js mit true (die App-Datei bleibt false)
  //  user: Konto-ID der Supabase-Attrappe (null = Gast, ohne Sitzung); noLocks: navigator.locks entfernen;
  //  seed: zusätzliche localStorage-Einträge beim ersten Laden; key: Schlüssel des Startzustands
  const preparePage = async (page, o, seedNow) => {
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { consoleLines.push(m.text()); if (m.type() === 'error') consoleErrors.push(m.text()); });
    await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (r) => r.abort());
    // Release 2.0: Die App-Dateien tragen jetzt das Produktivprofil. Jede Testseite bekommt deshalb IMMER eine Testfassung
    // aller Entwicklungsschalter: Standard = Entwicklungsstand (alles aus), Option setzt einzelne Werte (wie bisher).
    // Datenschutz-Einwilligung (js/legal.js): ältere Szenarien laufen mit erteilter Einwilligung; realConsent prüft den echten Ablauf.
    if (!o.realConsent) await page.route('**/js/legal.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript',
      body: readFileSync(new URL('../../js/legal.js', import.meta.url), 'utf8').replace(/^export const needsConsent = .*$/m, 'export const needsConsent = () => false;') }));
    await page.route('**/js/safety-dev-config.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: `export const SAFETY_STORE_INTEGRATION = ${o.integration === true};\n` }));
    // P0.2: p02 → Testfassung von js/p02-dev-config.js (App-Datei bleibt bei allen Schaltern false).
    // P1: p1 → Testfassung von js/p1-dev-config.js.
    await page.route('**/js/p1-dev-config.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript',
      body: ['EXERCISE_DB_V2_PICKER'].map((k) => `export const ${k} = ${(o.p1 || {})[k] === true};`).join('\n') }));
    // P6: p6 → Testfassung von js/p6-dev-config.js (interne Vorschau #/azm-preview; App-Datei bleibt false).
    await page.route('**/js/p6-dev-config.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript',
      body: ['P6_PREVIEW'].map((k) => `export const ${k} = ${(o.p6 || {})[k] === true};`).join('\n') }));
    // P7: p7 → Testfassung von js/p7-dev-config.js (Engine in den Tabs; App-Datei bleibt bei allen Schaltern false).
    //  rpcMock: Funktion für addInitScript, die window.__rpcMock setzt (Server-RPCs plan_get/plan_commit/safety_my_state).
    await page.route('**/js/p7-dev-config.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript',
      body: ['AZM_ENGINE_UI', 'AZM_TEST_CATALOG', 'PLAN_SERVER_V1', 'AI_COACH_CLIENT'].map((k) => `export const ${k} = ${(o.p7 || {})[k] === true};`).join('\n') }));
    // N1: n1 → Testfassung von js/n1-dev-config.js (Ernährungsengine im Essen-Tab; App-Datei bleibt bei allen Schaltern false).
    await page.route('**/js/n1-dev-config.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript',
      body: ['NUTRITION_ENGINE_UI', 'NUTRITION_TEST_FOODS', 'NUTRITION_AI_CLIENT'].map((k) => `export const ${k} = ${(o.n1 || {})[k] === true};`).join('\n') }));
    // N2: n2 → Testfassung von js/n2-dev-config.js (gemeinsamer Coach; App-Datei bleibt false). Kombinierbar mit p7/n1.
    await page.route('**/js/n2-dev-config.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript',
      body: ['AZM_COACH_UI'].map((k) => `export const ${k} = ${(o.n2 || {})[k] === true};`).join('\n') }));
    // Beta: beta → Testfassung von js/beta-config.js (Karte „Testversion“; App-Datei bleibt false).
    await page.route('**/js/beta-config.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript',
      body: ['BETA_TOOLS'].map((k) => `export const ${k} = ${(o.beta || {})[k] === true};`).join('\n') }));
    if (o.rpcMock) await page.addInitScript(o.rpcMock);
    // Coach-Kontext: fixedTime → feste Uhrzeit (Date/Date.now), Timer laufen weiter (nur für datumsabhängige Szenarien).
    if (o.fixedTime) await page.clock.setFixedTime(new Date(o.fixedTime));
    await page.route('**/js/p02-dev-config.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript',
      body: ['SERVER_SYNC_V2', 'SAFETY_SERVER_SYNC', 'NUTRITION_CHECK_TRANSMIT', 'PROFILE_DIGEST_TRANSMIT'].map((k) => `export const ${k} = ${(o.p02 || {})[k] === true};`).join('\n') }));
    if (o.user !== undefined) await page.route('**/js/vendor/supabase.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: fakeSupabase(o.user) }));
    // P0.1c.3b.1: blockModules → Store-/Erfassungsmodule nicht ladbar (Ladefehler); blockStorage → localStorage-Zugriffe der
    // Safety-Schlüssel werfen (lesen und schreiben); slowModules → Laden der Module verzögert (ms).
    if (o.blockModules) await page.route(/\/js\/safety-(local-store|capture)\.js/, (r) => r.fulfill({ status: 500, body: 'x' }));
    if (o.slowModules) await page.route(/\/js\/safety-(local-store|capture)\.js/, async (r) => { await new Promise((x) => setTimeout(x, o.slowModules)); r.continue(); });
    if (o.blockStorage) await page.addInitScript(() => { const g = Storage.prototype.getItem; const s = Storage.prototype.setItem; Storage.prototype.getItem = function (k) { if (window.__blockSafety !== false && String(k).startsWith('azm.safety.')) throw new Error('gesperrt'); return g.call(this, k); }; Storage.prototype.setItem = function (k, v) { if (window.__blockSafety !== false && String(k).startsWith('azm.safety.')) throw new Error('gesperrt'); return s.call(this, k, v); }; });
    // P0.1c.3b.1: spyStores → reine Testinstrumentierung: jede vom Gate erzeugte Store-Instanz wird in window.__stores
    // mitgeschrieben (Datei wird beim Ausliefern umbenannt und umhüllt; die App-Datei bleibt unverändert).
    if (o.spyStores) await page.route(/\/js\/safety-local-store\.js/, async (r) => {
      const res = await r.fetch(); const src = await res.text();
      const body = src.replace('export function createSafetyLocalStore(', 'function __origCreateSafetyLocalStore(')
        + '\nexport function createSafetyLocalStore(c, d) { const s = __origCreateSafetyLocalStore(c, d); (window.__stores = window.__stores || []).push(s); return s; }\n';
      if (body === src) throw new Error('spyStores: Exportname nicht gefunden');
      r.fulfill({ status: 200, contentType: 'text/javascript', body });
    });
    // P0.1c.3b.2: wrapStores → reine Testinstrumentierung (Fehlerinjektion): jede Store-Instanz wird umhüllt; über
    // window.__retainFault (Fehlercode oder 'THROW') liefert retainEvent eine Ablehnung, über window.__flushPlan (Liste je
    // Aufruf: {delay?, fail?, after?} – after: Ergebnis erst nach echtem Speichern verspätet melden) wird flush verzögert bzw. als fehlgeschlagen gemeldet. Ohne Einstellungen unverändert.
    if (o.wrapStores) await page.route(/\/js\/safety-local-store\.js/, async (r) => {
      const res = await r.fetch(); const src = await res.text();
      const body = src.replace('export function createSafetyLocalStore(', 'function __origCreateSafetyLocalStore(')
        + `
export function createSafetyLocalStore(c, d) {
  const s = __origCreateSafetyLocalStore(c, d);
  const w = { ...s };
  w.retainEvent = (ev) => { const f = window.__retainFault; if (f === 'THROW') throw new Error('fault'); if (f) return Object.freeze({ ok: false, errors: [f], retained: false, persistPending: false }); return s.retainEvent(ev); };
  w.flush = async () => { const plan = window.__flushPlan; const p = Array.isArray(plan) && plan.length ? plan.shift() : null; (window.__flushCalls = window.__flushCalls || []).push(Date.now()); if (p && p.delay) await new Promise((x) => setTimeout(x, p.delay)); if (p && p.fail) return Object.freeze({ saved: false, error: p.fail }); if (p && p.fakeSaved) return Object.freeze({ saved: true, error: null }); const res = await s.flush(); if (p && p.after) await new Promise((x) => setTimeout(x, p.after)); return res; };
  // P0.1c.3b.3: window.__commitCheckPlan / __commitProfilePlan (je Aufruf {fakeAdopted?, delay?}) – vorgetäuschte Übernahme
  // ohne Schreiben bzw. verspätetes Ergebnis (nur Testinstrumentierung, B41).
  const planned = (name, real) => async (r) => { const plan = window[name]; const p = Array.isArray(plan) && plan.length ? plan.shift() : null; if (p && p.delay) await new Promise((x) => setTimeout(x, p.delay)); if (p && p.fakeAdopted) return Object.freeze({ ok: true, errors: [], adopted: true, authoritative: false, saved: true }); const res = await real(r); if (p && p.after) await new Promise((x) => setTimeout(x, p.after)); return res; };
  w.commitCheck = planned('__commitCheckPlan', s.commitCheck);
  w.commitProfile = planned('__commitProfilePlan', s.commitProfile);
  const out = Object.freeze(w); (window.__stores = window.__stores || []).push(out); return out;
}
`;
      if (body === src) throw new Error('wrapStores: Exportname nicht gefunden');
      r.fulfill({ status: 200, contentType: 'text/javascript', body });
    });
    if (o.noLocks) await page.addInitScript(() => { try { Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined, configurable: true }); } catch {} });
    if (o.failSafetyWrites) await page.addInitScript(() => { const orig = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (window.__failSafety !== false && String(k).startsWith('azm.safety.')) { const e = new Error('voll'); e.name = 'QuotaExceededError'; throw e; } return orig.call(this, k, v); }; });
    if (seedNow) await page.addInitScript(([key, json, seed]) => {
      if (!sessionStorage.getItem('__seeded')) { localStorage.clear(); if (json !== null) localStorage.setItem(key, json); for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v); sessionStorage.setItem('__seeded', '1'); }
    }, [o.key || KEY, state === null ? null : JSON.stringify(state), o.seed || {}]);
  };
  const page = await ctx.newPage();
  await preparePage(page, opts, true);
  const go = async (h) => { await page.evaluate((x) => { location.hash = x; }, h); await page.waitForTimeout(150); };
  await page.goto(`${base}/index.html${hash || ''}`);
  await page.waitForFunction(() => document.querySelector('#view') && document.querySelector('#view').children.length > 0);
  await page.waitForTimeout(250);
  const view = page.locator('#view');
  const sheet = page.locator('#sheet');
  const stored = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  const reload = async () => { await page.reload(); await page.waitForFunction(() => document.querySelector('#view') && document.querySelector('#view').children.length > 0); await page.waitForTimeout(250); };
  const app = () => page.evaluate(async () => { const S = await import('/js/store.js'); return JSON.parse(JSON.stringify(S.state)); });
  /** Weiterer Tab im selben Browserkontext (gleicher localStorage), ohne erneutes Befüllen. @param {object} o @param {string} h */
  const newTab = async (o = {}, h = '') => {
    const p2 = await ctx.newPage(); await preparePage(p2, { ...opts, ...o }, false);
    await p2.goto(`${base}/index.html${h}`);
    await p2.waitForFunction(() => document.querySelector('#view') && document.querySelector('#view').children.length > 0);
    await p2.waitForTimeout(250);
    return p2;
  };
  try {
    await fn({ page, view, sheet, stored, reload, go, app, newTab, consoleLines, consoleErrors, ctx });
    if (errors.length) throw new Error(`Seitenfehler: ${errors.join(' | ')}`);
    results.push(['ok', name]);
  } catch (e) { results.push(['FEHLER', name, e.message]); }
  await ctx.close();
}

export async function finish() {
  await browser.close();
  server.close();
  for (const r of results) console.log(r.join(' – '));
  const failed = results.filter((r) => r[0] !== 'ok').length;
  console.log(`# UI-Szenarien: ${results.length - failed} ok, ${failed} fehlgeschlagen`);
  return failed;
}
