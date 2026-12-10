// Browser-Test des KI-Plan-Fragebogens (js/aiplan.js runPlanWizard) in Chromium, ohne Netz und ohne KI:
// Supabase ist eine Attrappe, functions.invoke speichert nur die Anfrage. Start: npm run test:ui
// Braucht Playwright + Chromium (nicht Teil von npm test).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('../../', import.meta.url));
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' };
const PAGE = `<!doctype html><meta charset="utf-8"><div id="sheet" hidden></div><script type="module">
  const C = await import('/js/cloud.js'); await C.init();
  window.AI = await import('/js/aiplan.js'); window.S = await import('/js/store.js'); window.ready = true;
</script>`;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/test.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(PAGE); }
  const file = normalize(join(root, url.pathname));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  try { const body = await readFile(file); res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const FAKE = () => {
  window.__requests = [];
  const q = { select() { return q; }, eq() { return q; }, maybeSingle: async () => ({ data: null }), upsert: async () => ({}), then: (r) => r({ data: null }) };
  window.supabase = { createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'ui-test-user' } } } }), onAuthStateChange() {} },
    from: () => q,
    functions: { invoke: async (name, { body }) => { window.__requests.push(body); return { data: null, error: { context: { status: 422, json: async () => ({ error: 'Testende', code: 'TEST' }) } } }; } },
  }) };
};

const browser = await chromium.launch();
const results = [];
async function scenario(name, stored, fn) {
  const page = await browser.newPage();
  await page.addInitScript(FAKE);
  await page.goto(`${base}/test.html`);
  await page.waitForFunction(() => window.ready === true);
  await page.evaluate((st) => { window.S.state.aiPlanAnswers = st; window.S.state.exercises = {}; window.AI.runPlanWizard(); }, stored);
  const sheet = page.locator('#sheet');
  const tap = (text) => sheet.getByRole('button', { name: text, exact: true }).first().click();
  const tapStart = (text) => sheet.locator('button', { hasText: text }).first().click();
  const title = () => sheet.locator('h2').innerText();
  const selected = () => sheet.locator('button.sel').allInnerTexts();
  const requests = () => page.evaluate(() => window.__requests);
  try { await fn({ page, tap, tapStart, title, selected, requests }); results.push(['ok', name]); }
  catch (e) { results.push(['FEHLER', name, e.message]); }
  await page.close();
}

// 1) Neuer Nutzer: keine Vorauswahl bei Alter, Schwangerschaft, Beschwerden, Heim-Ausstattung
await scenario('neuer Nutzer: keine Vorauswahl, Weiter erst nach Antippen, Bestätigungen gesendet', null, async ({ tap, tapStart, title, selected, requests }) => {
  assert.match(await title(), /Mann oder eine Frau/); assert.deepEqual(await selected(), []);
  await tapStart('Frau');
  assert.match(await title(), /Wie alt/); assert.deepEqual(await selected(), [], 'Alter nicht vorausgewählt');
  await tapStart('30 bis 44');
  assert.match(await title(), /schwanger/); assert.deepEqual(await selected(), [], 'Schwangerschaft nicht vorausgewählt');
  await tapStart('Nein');
  await tapStart('Straffen'); await tapStart('Ausgewogen'); await tapStart('Anfänger');
  await tap('Weiter'); // Wochentage (Vorgabe Mo/Mi/Fr, nicht sicherheitsrelevant)
  await tapStart('45 Minuten');
  await tapStart('Zuhause');
  assert.match(await title(), /zuhause/); assert.deepEqual(await selected(), [], 'keine erfundene Ausstattung');
  await tap('Weiter');
  assert.match(await title(), /zuhause/, 'ohne Auswahl kein Weiter');
  await tapStart('Kurzhanteln'); await tap('Weiter');
  await tapStart('Kein Cardio');
  assert.match(await title(), /Beschwerden/); assert.deepEqual(await selected(), [], '„Keine Beschwerden“ nicht vorausgewählt');
  await tap('Weiter');
  assert.match(await title(), /Beschwerden/, 'ohne Antippen kein Weiter');
  await tap('Keine Beschwerden'); await tap('Weiter');
  await tapStart('Plan erstellen');
  await new Promise((r) => setTimeout(r, 300));
  const [b] = await requests();
  assert.deepEqual(b.confirmed, { sex: true, ageGroup: true, pregnancy: true, pains: true, equipment: true });
  assert.deepEqual(b.profile, { sex: 'f', ageGroup: '30', pregnancy: 'none', pains: [] });
  assert.deepEqual(b.equipment, { location: 'home', home: ['db'] });
});

// 2) Gespeicherte Antworten (alt, mit Mann + Schwangerschaft) → Rückfrage statt stillem Überschreiben
await scenario('Mann + gespeicherte Schwangerschaft: Rückfrage, dann „nicht zutreffend“', { sex: 'm', age: '30', phase: 'pregnant', goal: 'muscle', focus: 'balanced', level: 'beginner', days: ['Montag'], minutes: 45, equipment: 'gym', cardio: 'none', pains: ['knee'], extra: '' }, async ({ tap, tapStart, title, selected, requests }) => {
  await tapStart('Mann');
  assert.deepEqual(await selected(), ['30 bis 44'], 'eigene gespeicherte Antwort wird nur angezeigt');
  await tapStart('30 bis 44');
  assert.match(await title(), /bestätigen/, 'Widerspruch wird nachgefragt');
  await tapStart('Ich bin ein Mann');
  await tapStart('Muskelaufbau'); await tapStart('Ausgewogen'); await tapStart('Anfänger'); await tap('Weiter'); await tapStart('45 Minuten');
  await tapStart('Fitnessstudio'); await tapStart('Kein Cardio');
  assert.deepEqual(await selected(), ['Knie✓'], 'gespeicherte Beschwerde angezeigt');
  await tap('Weiter'); // angezeigte Beschwerde mit Weiter bestätigt
  await tapStart('Plan erstellen');
  await new Promise((r) => setTimeout(r, 300));
  const [b] = await requests();
  assert.equal(b.profile.pregnancy, 'not_applicable');
  assert.deepEqual(b.profile.pains, ['knee']);
  assert.equal(b.confirmed.pains, true);
});

// 3) „Angaben korrigieren“ beim Widerspruch führt zur ersten Frage zurück
await scenario('Widerspruch: „Angaben korrigieren“ startet von vorn', { sex: 'm', age: '30', phase: 'postpartum' }, async ({ tapStart, title }) => {
  await tapStart('Mann'); await tapStart('30 bis 44');
  await tapStart('Angaben korrigieren');
  assert.match(await title(), /Mann oder eine Frau/);
});

await browser.close();
server.close();
for (const r of results) console.log(r.join(' – '));
const failed = results.filter((r) => r[0] !== 'ok').length;
console.log(`# UI-Szenarien: ${results.length - failed} ok, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);
