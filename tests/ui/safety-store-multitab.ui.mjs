// P0.1c.2.2 – Lokaler Safety-Store in ECHTEN Chromium-Tabs (gleicher Browser-Kontext = gleicher localStorage, Web Locks).
// Isoliert: eine leere Seite derselben Herkunft lädt nur Bündel, Erfassung und Store per dynamischem Import; die App wird
// NICHT geladen und der Store ist NICHT eingebunden. Ohne Netz, ohne Supabase, ohne KI. Ausschließlich synthetische Daten.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('../../', import.meta.url));
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__blank') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><title>blank</title>'); }
  const file = normalize(join(root, url.pathname));
  if (!file.startsWith(root) || !/\/js\/[\w.-]+\.js$/.test(url.pathname)) { res.writeHead(404); return res.end(); }
  try { const body = await readFile(file); res.writeHead(200, { 'Content-Type': extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const results = [];
const KEY = 'azm.safety.v1.user:synthetic-tab';

/** Je Tab: Erfassung + Store (Web Locks) als window.__t bereitstellen. */
async function tab(ctx, name) {
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (r) => r.abort());
  await page.goto(`${base}/__blank`);
  await page.evaluate(async (nm) => {
    const core = await import('/js/azm-safety-core.browser.generated.js');
    const { createSafetyCapture } = await import('/js/safety-capture.js');
    const { createSafetyLocalStore, webLocksCoordinator } = await import('/js/safety-local-store.js');
    let n = 0; const T = Date.UTC(2026, 11, 12, 12);
    const cap = createSafetyCapture(core, { now: () => T, newId: () => `${nm}${++n}` });
    const open = (generation = 0) => createSafetyLocalStore(core, { storage: window.localStorage, now: () => T, contextKey: 'user:synthetic-tab', generation, coordinator: webLocksCoordinator(navigator.locks, { timeoutMs: 4000 }) });
    const ctxOf = (s) => ({ accountKey: s.contextKey, generation: s.generation });
    const ev = (s, f) => cap.answerCheckField(cap.createWarningDraft(ctxOf(s)).draft, f, 'yes', ctxOf(s)).warningEvent;
    const profile = (s) => { let d = cap.createProfileDraft(ctxOf(s)).draft; s.registerDraft(d); for (const k of cap.REQUIRED_PROFILE_KEYS) d = cap.selectProfileAnswer(d, k, k === 'ageBand' ? 'adult_18_64' : 'no').draft; return cap.confirmProfileDraft(d, ctxOf(s)); };
    const codes = (s) => core.retainedWarningCodes(s.warningContext().retainedWarnings);
    window.__t = { core, cap, open, ev, profile, codes, ctxOf, store: open() };
    window.__t.store.load();
  }, name);
  return { page, errors };
}
async function scenario(name, fn) {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  try { await fn(ctx); results.push(['ok', name]); } catch (e) { results.push(['FEHLER', name, e.message]); }
  await ctx.close();
}
const storedCodes = (page) => page.evaluate((k) => { const e = JSON.parse(localStorage.getItem(k)); return e ? window.__t.core.retainedWarningCodes(e.body.warnings) : null; }, KEY);
const storedEnv = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);

await scenario('Zwei Tabs, gleicher Ausgangsstand: Tab A Notfall, Tab B Profil → Warnung bleibt, B sieht sie danach', async (ctx) => {
  const A = await tab(ctx, 'a'); const B = await tab(ctx, 'b');
  assert.equal(await A.page.evaluate(() => typeof navigator.locks?.request), 'function', 'Web Locks verfügbar');
  await A.page.evaluate(async () => { const t = window.__t; t.store.retainEvent(t.ev(t.store, 'emergencySigns')); return t.store.flush(); });
  const r = await B.page.evaluate(async () => { const t = window.__t; const res = await t.store.commitProfile(t.profile(t.store)); return { adopted: res.adopted, codes: t.codes(t.store) }; });
  assert.equal(r.adopted, true); assert.deepEqual(r.codes, ['EMERGENCY_REPORTED']);
  assert.deepEqual(await storedCodes(A.page), ['EMERGENCY_REPORTED']);
  assert.ok((await storedEnv(A.page)).body.profile);
  assert.deepEqual([...A.errors, ...B.errors], []);
});

await scenario('Zwei Tabs speichern gleichzeitig je 15 verschiedene Warnungen: alle gespeichert, Revisionen fortlaufend, keine verloren', async (ctx) => {
  const A = await tab(ctx, 'a'); const B = await tab(ctx, 'b');
  const run = (p, field) => p.evaluate(async (f) => { const t = window.__t; const ids = []; const saves = [];
    for (let i = 0; i < 15; i++) { const e = t.ev(t.store, f); ids.push(e.checkId); t.store.retainEvent(e); saves.push(t.store.flush()); await new Promise((r) => setTimeout(r, Math.random() * 3)); }
    const res = await Promise.all(saves); return { ids, allSaved: res.every((x) => x.saved || x.nothingToDo) }; }, field);
  const [ra, rb] = await Promise.all([run(A.page, 'urgentSigns'), run(B.page, 'newPainOrAcuteIllness')]);
  assert.equal(ra.allSaved && rb.allSaved, true);
  const env = await storedEnv(A.page);
  const stored = new Set(env.body.warnings.map((x) => x.checkId));
  for (const id of [...ra.ids, ...rb.ids]) assert.ok(stored.has(id), `Warnung ${id} gespeichert`);
  assert.deepEqual(await storedCodes(A.page), ['URGENT_REPORTED', 'ACUTE_STOP']);
  assert.ok(env.localRevision >= 2 && env.localRevision <= 30, `Revision ${env.localRevision}`);
});

await scenario('Gleichzeitige Profilbestätigung in zwei Tabs: genau eine übernommen, die andere PROFILE_CONFLICT (kein Last-write-wins)', async (ctx) => {
  const A = await tab(ctx, 'a'); const B = await tab(ctx, 'b');
  const prep = (p) => p.evaluate(() => { const t = window.__t; window.__res = t.profile(t.store); });
  await prep(A.page); await prep(B.page);
  const go = (p) => p.evaluate(async () => { const r = await window.__t.store.commitProfile(window.__res); return { adopted: r.adopted, errors: r.errors }; });
  const [ra, rb] = await Promise.all([go(A.page), go(B.page)]);
  assert.deepEqual([ra.adopted, rb.adopted].sort(), [false, true]);
  assert.deepEqual((ra.adopted ? rb : ra).errors, ['PROFILE_CONFLICT']);
  assert.equal((await storedEnv(A.page)).localRevision, 1);
});

await scenario('Tab A hält die Sperre: Warnung in Tab B sofort sichtbar, Speichern wartet und gelingt nach Freigabe', async (ctx) => {
  const A = await tab(ctx, 'a'); const B = await tab(ctx, 'b');
  await A.page.evaluate(() => { window.__release = null; navigator.locks.request(window.__t.store.lockName, () => new Promise((r) => { window.__release = r; })); });
  await A.page.waitForFunction(() => typeof window.__release === 'function');
  const vis = await B.page.evaluate(() => { const t = window.__t; t.store.retainEvent(t.ev(t.store, 'emergencySigns')); window.__saving = t.store.flush(); const g = t.core.evaluateClientAction({ entryPoint: 'session.start', ...t.store.warningContext(), nowMs: Date.UTC(2026, 11, 12, 12) }); return { codes: t.codes(t.store), route: g.route, allowed: g.allowed, pending: t.store.status().persistPending }; });
  assert.deepEqual(vis.codes, ['EMERGENCY_REPORTED']); assert.equal(vis.route, 'EMERGENCY_NOW'); assert.equal(vis.allowed, false); assert.equal(vis.pending, true);
  assert.equal(await storedEnv(A.page), null, 'noch nicht gespeichert');
  await A.page.evaluate(() => window.__release());
  const f = await B.page.evaluate(async () => window.__saving);
  assert.equal(f.saved, true); assert.deepEqual(await storedCodes(B.page), ['EMERGENCY_REPORTED']);
});

await scenario('Geschlossene Instanz in Tab A, neue Instanz in Tab B speichert Profil; verspätetes Ereignis in A überschreibt nichts', async (ctx) => {
  const A = await tab(ctx, 'a'); const B = await tab(ctx, 'b');
  await A.page.evaluate(() => { const t = window.__t; window.__late = t.ev(t.store, 'newPainOrAcuteIllness'); t.store.close(); });
  await B.page.evaluate(async () => { const t = window.__t; const s = t.open(1); s.load(); window.__s1 = s; return s.commitProfile(t.profile(s)); });
  const prof = (await storedEnv(A.page)).body.profile;
  const f = await A.page.evaluate(async () => { const t = window.__t; t.store.retainEvent(window.__late); return t.store.flush(); });
  assert.equal(f.saved, true);
  const env = await storedEnv(A.page);
  assert.deepEqual(env.body.profile, prof); assert.deepEqual(await storedCodes(A.page), ['ACUTE_STOP']);
});

await scenario('Tab B lädt nach Speichern in Tab A erneut (storage-Ereignis): Vereinigung, bekannte ungespeicherte Warnung in B bleibt', async (ctx) => {
  const A = await tab(ctx, 'a'); const B = await tab(ctx, 'b');
  await B.page.evaluate(() => { window.__evts = 0; window.addEventListener('storage', (e) => { if (e.key === 'azm.safety.v1.user:synthetic-tab') { window.__evts++; window.__t.store.load(); } }); const t = window.__t; t.store.retainEvent(t.ev(t.store, 'urgentSigns')); });
  await A.page.evaluate(async () => { const t = window.__t; t.store.retainEvent(t.ev(t.store, 'emergencySigns')); return t.store.flush(); });
  await B.page.waitForFunction(() => window.__evts > 0);
  const st = await B.page.evaluate(() => ({ codes: window.__t.codes(window.__t.store), dirty: window.__t.store.status().dirty }));
  assert.deepEqual(st.codes, ['EMERGENCY_REPORTED', 'URGENT_REPORTED']); assert.equal(st.dirty, true);
  await B.page.evaluate(() => window.__t.store.flush());
  assert.deepEqual(await storedCodes(A.page), ['EMERGENCY_REPORTED', 'URGENT_REPORTED']);
});

await browser.close(); server.close();
for (const r of results) console.log(r.join(' – '));
const failed = results.filter((r) => r[0] !== 'ok').length;
console.log(`# UI-Szenarien: ${results.length - failed} ok, ${failed} fehlgeschlagen`);
process.exitCode = failed;
