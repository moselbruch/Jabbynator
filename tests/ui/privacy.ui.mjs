// Datenschutz: Einwilligung für angemeldete Konten (Art. 9 DSGVO), Erklärung ohne Anmeldung erreichbar, Widerruf im Profil.
// Echte App (Chromium), synthetische Daten, kein Netz. Start: node tests/ui/privacy.ui.mjs
import assert from 'node:assert/strict';
import { appScenario, baseState, finish } from './app-harness.mjs';

const id = (n, t) => `[PRIV-UI-${String(n).padStart(2, '0')}] ${t}`;
const REAL = { realConsent: true };

await appScenario(id(1, 'Ohne Einwilligung: nur Einwilligungsseite; beide Haken Pflicht; danach App und Einwilligung gespeichert'), baseState(), '#/', async ({ page, view, stored }) => {
  await view.locator('[data-code="CONSENT_SCREEN"]').waitFor();
  assert.equal(await page.locator('.hero').count(), 0, 'App gesperrt');
  await page.click('[data-action="consent-accept"]');
  assert.match(await view.innerText(), /beide Haken/);
  await page.click('[data-consent="privacy"]');
  await page.click('[data-action="consent-accept"]');
  assert.equal(await view.locator('[data-code="CONSENT_SCREEN"]').count(), 1, 'ein Haken reicht nicht');
  await page.click('[data-consent="health"]');
  await page.click('[data-action="consent-accept"]');
  await page.waitForSelector('.hero');
  const c = (await stored()).settings.privacyConsent;
  assert.equal(c.health, true); assert.equal(typeof c.at, 'number');
}, REAL);

await appScenario(id(2, 'Ablehnen: Hinweis mit Weg zu Export/Konto löschen; Profil bleibt erreichbar'), baseState(), '#/', async ({ page, sheet, view }) => {
  await view.locator('[data-code="CONSENT_SCREEN"]').waitFor();
  await page.click('[data-action="consent-decline"]');
  await sheet.getByRole('button', { name: /Zum Profil/ }).click();
  await page.waitForSelector('[data-code="PRIVACY_CONSENT_CARD"]');
  assert.match(await view.locator('[data-code="PRIVACY_CONSENT_CARD"]').innerText(), /Keine gültige Einwilligung/);
}, REAL);

await appScenario(id(3, 'Erklärung als Seite: alle Abschnitte, Hinweis solange der Verantwortliche fehlt'), baseState(), '#/datenschutz', async ({ view }) => {
  await view.locator('[data-code="PRIVACY_TEXT"]').waitFor();
  const t = await view.innerText();
  for (const w of ['Wer ist verantwortlich', 'Gesundheitsdaten', 'Supabase', 'Anthropic', 'Deine Rechte', 'widerrufen']) assert.ok(t.includes(w), w);
}, REAL);

await appScenario(id(4, 'Mit Einwilligung: Profil zeigt Datum; Widerruf sperrt die App wieder'), baseState({ settings: { ...baseState().settings, privacyConsent: null } }), '#/', async ({ page, sheet, view, go, stored }) => {
  await view.locator('[data-code="CONSENT_SCREEN"]').waitFor();
  await page.click('[data-consent="privacy"]'); await page.click('[data-consent="health"]'); await page.click('[data-action="consent-accept"]');
  await page.waitForSelector('.hero');
  await go('#/settings');
  await page.waitForSelector('[data-code="PRIVACY_CONSENT_CARD"]');
  assert.match(await view.locator('[data-code="PRIVACY_CONSENT_CARD"]').innerText(), /Einwilligung erteilt am/);
  await page.click('[data-action="consent-withdraw"]');
  await sheet.getByRole('button', { name: 'Widerrufen' }).click();
  assert.equal((await stored()).settings.privacyConsent, null);
  await go('#/');
  await view.locator('[data-code="CONSENT_SCREEN"]').waitFor();
}, REAL);

await appScenario(id(5, 'Bestehende Szenarien: Harness gibt Einwilligung vor (keine Sperre)'), baseState(), '#/', async ({ page }) => {
  await page.waitForSelector('.hero');
});

process.exit(await finish() ? 1 : 0);
