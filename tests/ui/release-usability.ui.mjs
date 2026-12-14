// Release 2.0 – Bedienbarkeit der Bestandsoberflächen auf dem iPhone (375×812 und 320×640, Touch), Namensnennung der
// Datenquellen (C-185) und Schutz vor doppelten Eingaben. ECHTE App (Chromium), synthetische Daten, kein Netz, keine KI.
// Start: node tests/ui/release-usability.ui.mjs
import assert from 'node:assert/strict';
import { appScenario, baseState, finish } from './app-harness.mjs';

const phone = (width, height) => ({ ctxOptions: { viewport: { width, height }, deviceScaleFactor: 1, isMobile: true, hasTouch: true } });
const id = (n, t) => `[REL-UI-${String(n).padStart(2, '0')}] ${t}`;
/** Breite des Inhalts im Scrollbereich größer als sichtbar? */
const sideScroll = (page) => page.evaluate(() => { const s = document.getElementById('scroller'); return s.scrollWidth - s.clientWidth; });
const startWithExercise = async (page) => {
  await page.getByText('Training starten').click(); await page.waitForTimeout(300);
  await page.getByText('+ Übung hinzufügen').click(); await page.waitForTimeout(300);
  await page.locator('#sheet .pick-row').first().click(); await page.waitForTimeout(300);
};

await appScenario(id(1, 'Profil: Datenquellen mit Lizenz (BLS CC BY 4.0, USDA CC0, Open Food Facts, Free Exercise DB), keine Technikzeile'), baseState(), '#/settings', async ({ page, view }) => {
  const card = view.locator('[data-code="ABOUT_SOURCES"]');
  assert.equal(await card.count(), 1);
  const text = await card.innerText();
  assert.match(text, /Über AZM \/ Datenquellen/);
  assert.match(text, /Bundeslebensmittelschlüssel \(BLS\) 4\.0, Max Rubner-Institut, Lizenz CC BY 4\.0/);
  assert.match(text, /Werte ausgewählt, umgerechnet und gerundet/);
  assert.match(text, /USDA[\s\S]*SR Legacy[\s\S]*CC0/);
  assert.match(text, /Open Food Facts[\s\S]*ODbL/);
  assert.match(text, /free-exercise-db[\s\S]*Unlicense/);
  assert.equal(await card.locator('[data-source="bls"] a').getAttribute('href'), 'https://creativecommons.org/licenses/by/4.0/deed.de');
  assert.equal(await card.locator('[data-source="bls"] a').getAttribute('rel'), 'noopener noreferrer');
  assert.doesNotMatch(await view.innerText(), /Anzeige: \d/, 'keine technische Viewport-Zeile mehr');
}, phone(375, 812));

await appScenario(id(2, 'Übungsauswahl zeigt keinen Text „null“ (Schalter aus)'), baseState(), '#/plan/d1', async ({ page, sheet }) => {
  await page.getByText('+ Übung hinzufügen').click(); await page.waitForTimeout(300);
  assert.doesNotMatch(await sheet.innerText(), /\bnull\b/);
  assert.equal(await sheet.getByRole('dialog').count(), 1, 'Sheet ist als Dialog ausgezeichnet');
}, phone(375, 812));

for (const [w, hgt] of [[375, 812], [320, 640]]) {
  await appScenario(id(w === 375 ? 3 : 4, `${w} px: kein seitliches Scrollen (Start, Essen, Fortschritt, Profil), Satzwert antippbar`), baseState(), '#/', async ({ page, go }) => {
    for (const r of ['#/', '#/food', '#/progress', '#/settings']) {
      await go(r); await page.waitForTimeout(200);
      assert.ok(await sideScroll(page) <= 1, `${r}: seitliches Scrollen um ${await sideScroll(page)} px`);
    }
    await go('#/training'); await startWithExercise(page);
    assert.ok(await sideScroll(page) <= 1, 'laufende Einheit ohne seitliches Scrollen');
    const sizes = await page.$$eval('.set .sval, .set .sbtn, .set .check', (els) => els.map((e) => [e.className, Math.round(e.getBoundingClientRect().width), Math.round(e.getBoundingClientRect().height)]));
    const sval = sizes.filter(([c]) => c === 'sval');
    assert.ok(sval.length >= 2 && sval.every(([, wd]) => wd >= 44), `Wertfeld zu schmal: ${JSON.stringify(sval)}`);
    assert.ok(sizes.every(([, , ht]) => ht >= 44), 'Knöpfe der Satzzeile mindestens 44 px hoch');
    await page.locator('.set .sval').first().click(); await page.waitForTimeout(200);
    const input = page.locator('#sheet .big-input');
    assert.equal(await input.getAttribute('inputmode'), 'decimal');
    assert.ok(parseFloat(await input.evaluate((e) => getComputedStyle(e).fontSize)) >= 16, 'keine Zoom-Schrift');
    await input.fill('62,5'); await input.press('Enter'); await page.waitForTimeout(200);
    assert.equal(await page.locator('#sheet').isHidden(), true, 'Enter übernimmt und schließt');
    assert.equal(await page.locator('.set .sval span').first().innerText(), '62,5');
  }, phone(w, hgt));
}

await appScenario(id(5, 'Supplement: Etikett-Kamera abgebrochen, dann Speichern → nur ein Eintrag; Löschen fragt nach'), baseState(), '#/supps', async ({ page, sheet, app }) => {
  page.on('filechooser', () => {}); // Kamera/Dateiauswahl wird nicht bedient (= abgebrochen)
  await page.getByText('+ Supplement', { exact: true }).click(); await page.waitForTimeout(200);
  await sheet.locator('input.text-input').first().fill('Omega-3');
  await sheet.getByText('📷 Etikett fotografieren').click(); await page.waitForTimeout(200);
  await sheet.getByText('Speichern', { exact: true }).click(); await page.waitForTimeout(200);
  assert.deepEqual((await app()).supps.map((x) => x.name), ['Omega-3'], 'kein doppelter Eintrag');
  await page.locator('#view .list-row').first().click(); await page.waitForTimeout(200);
  await sheet.getByText('Löschen', { exact: true }).click(); await page.waitForTimeout(200);
  assert.match(await sheet.innerText(), /Supplement löschen\?/);
  assert.equal((await app()).supps.length, 1, 'erst nach Bestätigung entfernt');
  await sheet.locator('.btn.danger').click(); await page.waitForTimeout(200);
  assert.equal((await app()).supps.length, 0);
}, phone(375, 812));

await appScenario(id(6, 'guarded(): Doppeltipp während laufender Aktion löst sie nur einmal aus, Knopf danach wieder frei'), baseState(), '#/', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { guarded, h } = await import('/js/ui.js');
    let calls = 0; let release;
    const b = h('button', { onclick: guarded(() => { calls++; return new Promise((ok) => { release = ok; }); }) }, 'Senden');
    document.body.append(b);
    b.click(); const during = b.disabled; b.click(); b.click();
    release(); await new Promise((x) => setTimeout(x, 0));
    const after = b.disabled; b.click(); release(); b.remove();
    return { calls, during, after };
  });
  assert.deepEqual(r, { calls: 2, during: true, after: false });
}, phone(375, 812));

await appScenario(id(7, 'Profil: „Meine Daten auf dem Server“ – Export ruft export_my_data, Löschen ohne Revisionssync nur als Hinweis'), baseState(), '#/settings', async ({ page, view }) => {
  const card = view.locator('[data-code="PRIVACY_CARD"]');
  assert.equal(await card.count(), 1);
  assert.equal(await card.locator('[data-code="ACCOUNT_DELETE"]').count(), 0, 'ohne SERVER_SYNC_V2 kein Löschknopf');
  assert.equal(await card.locator('[data-code="ACCOUNT_DELETE_PENDING"]').count(), 1);
  await card.locator('[data-code="SERVER_EXPORT"]').click(); await page.waitForTimeout(300);
  assert.ok((await page.evaluate(() => window.__rpcCalls || [])).includes('export_my_data'));
}, { ...phone(375, 812), rpcMock: () => { window.__rpcMock = { export_my_data: { data: { format: 'azm-export-2' }, error: null } }; } });

process.exitCode = await finish();
