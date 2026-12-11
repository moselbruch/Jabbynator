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

const FAKE_SUPABASE = `(() => {
  const q = { select() { return q; }, eq() { return q; }, order() { return q; }, limit() { return q; }, in() { return q; }, gte() { return q; }, lte() { return q; },
    update() { return q; }, delete() { return q; }, insert: async () => ({ data: null, error: null }), upsert: async () => ({ data: null, error: null }),
    maybeSingle: async () => ({ data: null, error: null }), single: async () => ({ data: null, error: null }), then: (r) => r({ data: [], error: null }) };
  window.__fnCalls = [];
  window.supabase = { createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: '${USER}' } } } }), onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
      signOut: async () => ({}) },
    from: () => q, rpc: async () => ({ data: null, error: null }),
    functions: { invoke: async (name, o) => { window.__fnCalls.push(name); return { data: null, error: { message: 'offline' } }; } },
    storage: { from: () => ({ list: async () => ({ data: [] }), createSignedUrl: async () => ({ data: null }), createSignedUrls: async () => ({ data: [] }), upload: async () => ({}), remove: async () => ({}) }) },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }), removeChannel() {},
  }) };
})();`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/js/vendor/supabase.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(FAKE_SUPABASE); }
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
export async function appScenario(name, state, hash, fn) {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (r) => r.abort());
  await page.addInitScript(([key, json]) => {
    if (!sessionStorage.getItem('__seeded')) { localStorage.clear(); localStorage.setItem(key, json); sessionStorage.setItem('__seeded', '1'); }
  }, [KEY, JSON.stringify(state)]);
  const go = async (h) => { await page.evaluate((x) => { location.hash = x; }, h); await page.waitForTimeout(150); };
  await page.goto(`${base}/index.html${hash || ''}`);
  await page.waitForFunction(() => document.querySelector('#view') && document.querySelector('#view').children.length > 0);
  await page.waitForTimeout(250);
  const view = page.locator('#view');
  const sheet = page.locator('#sheet');
  const stored = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  const reload = async () => { await page.reload(); await page.waitForFunction(() => document.querySelector('#view') && document.querySelector('#view').children.length > 0); await page.waitForTimeout(250); };
  const app = () => page.evaluate(async () => { const S = await import('/js/store.js'); return JSON.parse(JSON.stringify(S.state)); });
  try {
    await fn({ page, view, sheet, stored, reload, go, app });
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
