import { readFileSync } from 'node:fs';
// Gemeinsamer Aufbau der Browser-Tests: kleiner Server für das Repo, Chromium, Supabase-Attrappe.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('../../', import.meta.url));
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' };
const PAGE = `<!doctype html><meta charset="utf-8"><div id="sheet" hidden></div><script type="module">
  const C = await import('/js/cloud.js'); await C.init();
  window.AI = await import('/js/aiplan.js'); window.S = await import('/js/store.js');
  window.F = await import('/js/nutrition.js'); window.M = await import('/js/mealplan.js'); window.NR = await import('/js/nutrition-rules.js');
  window.HC = await import('/js/health-consistency.js');
  // Leerer Ernährungszustand für Tests (st überschreibt einzelne Felder)
  window.fresh = (st) => {
    window.S.state.nutrition = { profile: null, targets: null, log: [], favorites: [] };
    window.S.state.bodyweight = []; window.S.state.aiPlanAnswers = null; window.S.state.mealPlanAnswers = null;
    window.S.state.mealPlan = null; delete window.S.state.healthHistory; // ab Phase 3.2
    Object.assign(window.S.state.nutrition, st || {});
  };
  window.ready = true;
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
  // Optional (ab Phase 4.1): window.__respond(name, body) liefert die Antwort der Edge Function.
  const q = { select() { return q; }, eq() { return q; }, maybeSingle: async () => ({ data: null }), upsert: async () => ({}), then: (r) => r({ data: null }) };
  window.supabase = { createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'ui-test-user' } } } }), onAuthStateChange() {} },
    from: () => q,
    functions: { invoke: async (name, { body }) => { window.__requests.push(body); if (window.__respond) return window.__respond(name, body); return { data: null, error: { context: { status: 422, json: async () => ({ error: 'Testende', code: 'TEST' }) } } }; } },
  }) };
};

export const browser = await chromium.launch();
export const results = [];
/** setup(page) läuft im Browser vor dem Test (z. B. Zustand setzen und Fragebogen öffnen). */
export async function scenario(name, setup, arg, fn) {
  const page = await browser.newPage();
  // Release 2.0: App-Dateien tragen das Produktivprofil; diese älteren Szenarien prüfen den Entwicklungsstand (alle Schalter aus).
  await page.route(/\/js\/([a-z0-9]+-dev-config|beta-config)\.js$/, (r) => {
    const f = new URL(r.request().url()).pathname.replace(/^\//, '');
    r.fulfill({ status: 200, contentType: 'text/javascript', body: readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/^(export const \w+ = )true;$/gm, '$1false;') });
  });
  // Datenschutz-Einwilligung (js/legal.js): ältere Szenarien laufen mit erteilter Einwilligung; realConsent prüft den echten Ablauf.
  await page.route('**/js/legal.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript',
    body: readFileSync(new URL('../../js/legal.js', import.meta.url), 'utf8').replace(/^export const needsConsent = .*$/m, 'export const needsConsent = () => false;') }));
  await page.addInitScript(FAKE);
  await page.goto(`${base}/test.html`);
  await page.waitForFunction(() => window.ready === true);
  await page.evaluate(setup, arg);
  const sheet = page.locator('#sheet');
  const tap = (text) => sheet.getByRole('button', { name: text, exact: true }).first().click();
  const tapStart = (text) => sheet.locator('button', { hasText: text }).first().click();
  const title = () => sheet.locator('h2').innerText();
  const selected = () => sheet.locator('button.sel').allInnerTexts();
  const requests = () => page.evaluate(() => window.__requests);
  const fill = async (value) => { await sheet.locator('input').first().fill(String(value)); await tap('Weiter'); };
  const toastText = () => page.locator('.toast').last().innerText();
  try { await fn({ page, sheet, tap, tapStart, title, selected, requests, fill, toastText }); results.push(['ok', name]); }
  catch (e) { results.push(['FEHLER', name, e.message]); }
  await page.close();
}

export async function finish() {
  await browser.close();
  server.close();
  for (const r of results) console.log(r.join(' – '));
  const failed = results.filter((r) => r[0] !== 'ok').length;
  console.log(`# UI-Szenarien: ${results.length - failed} ok, ${failed} fehlgeschlagen`);
  return failed;
}
