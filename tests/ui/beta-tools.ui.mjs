// Beta – Profil-Karte „Testversion“ (BETA_TOOLS, js/beta-config.js) in der echten App (Chromium). Schalter nur über die
// Testfassung der Konfigurationsdatei (App-Datei bleibt false). Ausschließlich synthetische Daten, kein Netz, keine KI.
import assert from 'node:assert/strict';
import { appScenario, baseState, finish } from './app-harness.mjs';

const id = (n, t) => `[BETA-UI-${String(n).padStart(2, '0')}] ${t}`;
const ON = { beta: { BETA_TOOLS: true } };
const resources = (page) => page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name));
const SAFETY_SEED = { 'azm.safety.beta-probe': 'unverändert' };
const HH = [{ topic: 'pain', source: 'check', at: 1 }];

await appScenario(id(1, 'Schalter aus: keine Karte „Testversion“, js/beta-seed.js wird nie geladen'), baseState(), '#/settings', async ({ page }) => {
  assert.equal(await page.locator('[data-code="BETA_TOOLS"]').count(), 0);
  const res = await resources(page);
  assert.equal(res.some((u) => u.endsWith('/js/beta-seed.js')), false);
  assert.ok(res.some((u) => u.endsWith('/js/beta-config.js')), 'nur die Schalterdatei wird gelesen');
});

await appScenario(id(2, 'Schalter an: Karte mit Hinweis; „Testdaten laden“ erst nach Bestätigung, ersetzt den Stand, Sicherheitsangaben unverändert; „Testdaten entfernen“'),
  baseState({ healthHistory: HH }), '#/settings', async ({ page, sheet, stored }) => {
    const card = page.locator('[data-code="BETA_TOOLS"]');
    await card.waitFor();
    const txt = await card.innerText();
    assert.match(txt, /Testversion/); assert.match(txt, /Synthetische Testdaten, keine echten Empfehlungen/);
    assert.equal((await resources(page)).some((u) => u.endsWith('/js/beta-seed.js')), false, 'Modul erst beim Antippen');
    // Ohne Bestätigung im Dialog ändert sich nichts
    await card.locator('[data-action="beta-seed-load"]').click();
    await sheet.getByRole('button', { name: 'Testdaten laden' }).waitFor();
    assert.equal((await stored()).sessions.length, 4);
    await Promise.all([page.waitForEvent('load'), sheet.getByRole('button', { name: 'Testdaten laden' }).click()]);
    await page.waitForFunction(() => document.querySelector('#view') && document.querySelector('#view').children.length > 0);
    const s = await stored();
    assert.equal(s.betaSeed.synthetic, true);
    assert.ok(s.sessions.length >= 35, `Sessions ${s.sessions.length}`);
    assert.ok(s.bodyweight.length >= 15 && s.nutrition.log.length === 42 && s.supps.length > 0 && Object.keys(s.suppLog).length === 14);
    assert.ok(s.azmEngine.plan.ok && s.azmEngine.exposures.length > 50);
    assert.equal(s.nutrition.engineSettings.mode, 'PAL_INCLUDES_TRAINING');
    assert.equal(s.nutrition.profile.safety, undefined, 'keine Sicherheitsangaben vorausgefüllt');
    assert.deepEqual(s.healthHistory, HH, 'Gesundheitsverlauf unverändert');
    assert.equal(await page.evaluate(() => localStorage.getItem('azm.safety.beta-probe')), 'unverändert');
    assert.ok((await resources(page)).every((u) => u.startsWith('http://127.0.0.1')));
    // Entfernen
    await page.evaluate(() => { location.hash = '#/settings'; });
    await page.locator('[data-action="beta-seed-clear"]').click();
    await Promise.all([page.waitForEvent('load'), sheet.getByRole('button', { name: 'Testdaten entfernen' }).click()]);
    await page.waitForFunction(() => document.querySelector('#view') && document.querySelector('#view').children.length > 0);
    const c = await stored();
    assert.equal(c.betaSeed, undefined); assert.equal(c.sessions.length, 0); assert.equal(c.nutrition.log.length, 0);
    assert.equal(c.setupDone, true); assert.ok(c.days.length >= 5, 'Standardplan bleibt');
    assert.deepEqual(c.healthHistory, HH);
  }, { ...ON, seed: SAFETY_SEED });

process.exit(await finish() ? 1 : 0);
