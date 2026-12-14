// P6 – interne Vorschau #/azm-preview in der ECHTEN App (Chromium): nur mit Testschalter erreichbar, synthetische Daten,
// simulierter Katalog, simulierte KI (kein Netz). Jede Änderung nur über einen Bestätigungsdialog.
// Optional: P6_SHOTS=<Ordner> legt Bildschirmfotos (390×844, Faktor 2) ab.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { appScenario as runScenario, baseState, finish } from './app-harness.mjs';

const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const appScenario = (name, ...a) => (ONLY && !ONLY.test(name) ? Promise.resolve() : runScenario(name, ...a));
const id = (n, t) => `[P6-UI-${String(n).padStart(2, '0')}] ${t}`;
const ON = { p6: { P6_PREVIEW: true } };
const BANNER = 'Interne Vorschau · synthetische Daten · simulierter Katalog · keine Freigabe';
const TABS = ['plan', 'history', 'checkin', 'cardio', 'adapt', 'coach'];

/** Vorschau öffnen (Modul wird dynamisch geladen) und optional Tab wählen. */
async function open(page, tab) {
  await page.evaluate(() => { location.hash = '#/azm-preview'; });
  await page.waitForSelector('[data-code="P6_PREVIEW"] [data-p6-body]');
  if (tab) { await page.click(`[data-tab="${tab}"]`); await page.waitForSelector(`[data-tab-active="${tab}"]`); }
}
const text = (loc) => loc.innerText();

await appScenario(id(1, 'Schalter aus (Standard): Route nicht verfügbar, kein Menüeintrag, kein Vorschau-Modul geladen'), baseState(), '#/azm-preview', async ({ page, view, go }) => {
  assert.equal(await page.locator('[data-code="P6_PREVIEW"]').count(), 0);
  assert.ok(await page.locator('.home-head').count() > 0, 'Startseite statt Vorschau');
  await go('#/settings');
  assert.equal(await page.locator('[data-code="P6_NAV"]').count(), 0);
  assert.ok(!(await text(view)).includes('Interne Vorschau'));
  const loaded = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /p6-preview|training-engine/.test(n)));
  assert.deepEqual(loaded, [], 'kein Vorschau-/Engine-Modul angefordert');
});

await appScenario(id(2, 'Schalter an: Menüeintrag im Profil, Planner mit Banner, Wochenkarten, Last „kalibrieren“, nur sim.-IDs'), baseState(), '#/settings', async ({ page, view }) => {
  await page.click('[data-code="P6_NAV"]');
  await page.waitForSelector('[data-code="P6_PREVIEW"] [data-session]');
  const t = await text(view);
  assert.ok(t.includes(BANNER));
  assert.equal(await page.locator('[data-session]').count(), 3);
  assert.ok(/Montag · Ganzkörper A/.test(t)); assert.ok(t.includes('Last: kalibrieren')); assert.ok(/\d+ × 8–15 Wdh\. · RIR 2–3 · Pause \d+ s/.test(t));
  assert.ok(/ca\. \d+ Min · lang bis \d+ Min/.test(t));
  const ids = await page.locator('[data-session] [data-exercise-id]').evaluateAll((els) => els.map((e) => e.dataset.exerciseId));
  assert.ok(ids.length > 10 && ids.every((x) => x.startsWith('sim.')), 'nur simulierter Katalog');
  assert.equal(await page.locator('#tabs a.active').getAttribute('data-tab'), 'training');
}, ON);

await appScenario(id(3, 'Schalter an: jeder Tab rendert mit Banner'), baseState(), '#/', async ({ page }) => {
  await open(page);
  for (const tab of TABS) {
    await page.click(`[data-tab="${tab}"]`);
    await page.waitForSelector(`[data-tab-active="${tab}"]`);
    const body = page.locator('[data-p6-body]');
    assert.equal(await body.locator('[data-code="P6_BANNER"]').innerText(), BANNER, `Banner auf ${tab}`);
    assert.ok((await body.locator('.card').count()) > 0, `Inhalt auf ${tab}`);
  }
}, ON);

await appScenario(id(4, 'Alternative: Dialog zeigt vorher/nachher; Ablehnen ändert nichts, Übernehmen tauscht die Übung'), baseState(), '#/', async ({ page, sheet }) => {
  await open(page, 'plan');
  const first = page.locator('[data-session="0"] [data-exercise-id]').nth(1);
  const before = await first.getAttribute('data-exercise-id');
  await first.locator('[data-action="suggest-alt"]').click();
  await page.waitForSelector('[data-dialog="swap"]');
  const d = await text(sheet);
  for (const k of ['Sätze', 'Aufwärmen', 'Minuten (typisch)', 'Tausch übernehmen']) assert.ok(d.includes(k), k);
  const to = await sheet.locator('[data-code="SWAP_TO"]').innerText();
  await sheet.locator('[data-action="swap-reject"]').click();
  assert.equal(await page.locator('[data-session="0"] [data-exercise-id]').nth(1).getAttribute('data-exercise-id'), before, 'Ablehnen: unverändert');
  await page.locator('[data-session="0"] [data-exercise-id]').nth(1).locator('[data-action="suggest-alt"]').click();
  await page.waitForSelector('[data-dialog="swap"]');
  await sheet.locator('[data-action="swap-accept"]').click();
  await page.waitForTimeout(100);
  const row = page.locator('[data-session="0"] [data-exercise-id]').nth(1);
  assert.notEqual(await row.getAttribute('data-exercise-id'), before);
  assert.ok((await row.innerText()).includes(to));
  assert.ok((await text(page.locator('[data-p6-body]'))).includes('Planstand 2'));
}, ON);

await appScenario(id(5, 'Historie: Vorschlag 60 → 62,5 kg nur nach Bestätigung; Schmerz → „Automatische Steigerung gesperrt“'), baseState(), '#/', async ({ page, sheet }) => {
  await open(page, 'history');
  const bench = page.locator('[data-history="bench"]');
  assert.ok((await bench.innerText()).includes('60 → 62,5 kg'));
  assert.equal(await bench.locator('[data-code="PROG_RESULT"]').count(), 0);
  const row = page.locator('[data-history="row"]');
  assert.ok((await row.locator('[data-code="PROG_BLOCKED"]').innerText()).includes('Automatische Steigerung gesperrt'));
  assert.ok((await row.innerText()).includes('Schmerz in den letzten 28 Tagen gemeldet'));
  assert.equal(await row.locator('[data-action="prog-open"]').count(), 0, 'gesperrt: kein Vorschlag');
  await bench.locator('[data-action="prog-open"]').click();
  await page.waitForSelector('[data-dialog="prog"]');
  await sheet.locator('[data-action="prog-accept"]').click();
  assert.ok((await bench.locator('[data-code="PROG_RESULT"]').innerText()).includes('62,5 kg'));
}, ON);

await appScenario(id(6, 'Check-in: leere Felder bleiben „unbekannt“; Kontext ändert nichts; offene Schmerzmeldung sperrt sichtbar'), baseState(), '#/', async ({ page }) => {
  await open(page, 'checkin');
  await page.click('[data-action="checkin-assess"]');
  const res = page.locator('[data-code="READINESS"]');
  assert.equal(await res.getAttribute('data-decision'), 'REGULAR');
  const sums = await page.locator('[data-summary]').evaluateAll((els) => els.map((e) => e.innerText));
  assert.equal(sums.length, 5); assert.ok(sums.every((s) => s.includes('unbekannt')), sums.join('|'));
  assert.ok(!/score|diagnose/i.test((await res.innerText()).replace('Kein Score, keine Diagnose', '')));
  await page.click('[data-field="sleepQuality"] [data-value="poor"]');
  await page.click('[data-action="checkin-assess"]');
  assert.equal(await res.getAttribute('data-decision'), 'CONTEXT_ONLY');
  assert.ok((await page.locator('[data-summary="sleepQuality"]').innerText()).includes('schlecht'));
  assert.ok((await page.locator('[data-summary="stress"]').innerText()).includes('unbekannt'));
  await page.click('[data-action="toggle-report"]');
  await page.click('[data-action="checkin-assess"]');
  assert.equal(await res.getAttribute('data-decision'), 'SAFETY_BLOCK');
  assert.ok((await res.locator('[data-code="READY_BLOCKED"]').innerText()).includes('Gesperrt'));
  assert.ok((await res.innerText()).includes('Steigerung heute: gesperrt'));
}, ON);

await appScenario(id(7, 'Cardio: Tagesarten, Minuten vs. Budget, Sprechtest ohne Puls/Kalorien; 20 → 22 Min erst nach Bestätigung'), baseState(), '#/', async ({ page, sheet }) => {
  await open(page, 'cardio');
  const kinds = await page.locator('[data-day]').evaluateAll((els) => els.map((e) => e.dataset.kind));
  assert.deepEqual(kinds, ['combined', 'rest', 'strength_only', 'rest', 'strength_only', 'cardio_only', 'rest']);
  const t = await text(page.locator('[data-p6-body]'));
  assert.ok(/\d+ Min \(lang \d+\) von 90 Min flexibel/.test(t)); assert.ok(t.includes('von 45 Min fest'));
  assert.ok(t.includes('Sprechen möglich, Singen nicht')); assert.ok(t.includes('Keine Herzfrequenz-Vorgabe'));
  assert.ok(!/kcal|bpm|Puls \d/i.test(t));
  assert.ok(t.includes('Hauptteil 20 → 22 Min'));
  assert.ok((await page.locator('[data-code="CARDIO_HELD"]').innerText()).includes('Keine Steigerung'));
  await page.click('[data-action="cardio-open"]');
  await page.waitForSelector('[data-dialog="cardio"]');
  await sheet.locator('[data-action="cardio-accept"]').click();
  assert.ok((await page.locator('[data-code="CARDIO_RESULT"]').innerText()).includes('22 Min'));
}, ON);

await appScenario(id(8, 'Anpassungen: Entlastung/Wiedereinstieg nur per Dialog; offene Schmerzmeldung → sichtbare Sperre'), baseState(), '#/', async ({ page, sheet }) => {
  await open(page, 'adapt');
  assert.ok((await page.locator('[data-code="REENTRY_BLOCKED"]').innerText()).includes('bestätige zuerst'));
  await page.click('[data-action="deload-open"]');
  await page.waitForSelector('[data-dialog="deload"]');
  assert.ok((await text(sheet)).includes('Arbeitssätze pro Woche'));
  await sheet.locator('[data-action="deload-accept"]').click();
  assert.ok((await page.locator('[data-code="DELOAD_RESULT"]').innerText()).includes('Übernommen'));
  await page.click('[data-action="toggle-ready"]');
  await page.click('[data-action="reentry-open"]');
  await page.waitForSelector('[data-dialog="reentry"]');
  await sheet.locator('[data-action="reentry-reject"]').click();
  assert.ok((await page.locator('[data-code="REENTRY_RESULT"]').innerText()).includes('Abgelehnt'));
  await page.click('[data-action="toggle-adapt-report"]');
  assert.ok((await page.locator('[data-code="DELOAD_BLOCKED"]').innerText()).includes('Gesperrt'));
  assert.ok((await page.locator('[data-code="REENTRY_BLOCKED"]').innerText()).includes('Gesperrt'));
}, ON);

await appScenario(id(9, 'KI-Coach: KI-Formulierung mit Kennzeichnung; Zeitüberschreitung/ungültig/Kontingent → Engine-Text mit Grund'), baseState(), '#/', async ({ page }) => {
  await open(page, 'coach');
  const ask = async () => { await page.click('[data-action="coach-explain"]'); await page.waitForSelector('[data-code="COACH_RESULT"]'); return page.locator('[data-code="COACH_RESULT"]'); };
  let r = await ask();
  assert.equal(await r.getAttribute('data-source'), 'ai_phrased');
  assert.equal(await r.locator('[data-code="AI_LABEL"]').innerText(), 'Von der KI formuliert – Entscheidung und Zahlen aus der Engine');
  assert.ok((await page.locator('[data-code="QUOTA"]').innerText()).includes('1 von 5'));
  const engine = 'Vorschlag: nächste verfügbare Gewichtsstufe.';
  for (const [mode, note] of [['timeout', 'Zeitüberschreitung – Engine-Text'], ['invalid', 'Antwort ungültig – Engine-Text'], ['quota', 'Kontingent erschöpft – Engine-Text']]) {
    await page.click(`[data-ai-mode="${mode}"]`);
    r = await ask();
    assert.equal(await r.getAttribute('data-source'), 'engine', mode);
    assert.equal(await r.locator('[data-code="AI_FALLBACK"]').innerText(), note);
    assert.ok((await r.innerText()).includes(engine), `${mode}: Engine-Text`);
  }
  assert.ok((await page.locator('[data-code="QUOTA"]').innerText()).includes('5 von 5'));
  // Kontingent erschöpft gilt auch für die Übungsalternative: Engine-Auswahl mit Grund.
  await page.click('[data-tab="plan"]');
  await page.locator('[data-session="0"] [data-action="suggest-alt"]').first().click();
  await page.waitForSelector('[data-dialog="swap"]');
  assert.equal(await page.locator('#sheet [data-code="AI_FALLBACK"]').innerText(), 'Kontingent erschöpft – Engine-Text');
}, ON);

await appScenario(id(10, 'Keine Konsolenfehler und keine Netzanfragen nach außen beim Durchklicken aller Tabs'), baseState(), '#/', async ({ page, reload }) => {
  const errs = []; const external = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('request', (r) => { if (!r.url().startsWith('http://127.0.0.1')) external.push(r.url()); });
  await reload();
  await open(page);
  for (const tab of TABS) { await page.click(`[data-tab="${tab}"]`); await page.waitForSelector(`[data-tab-active="${tab}"]`); }
  await page.click('[data-action="coach-explain"]'); await page.waitForSelector('[data-code="COACH_RESULT"]');
  assert.deepEqual(errs, []); assert.deepEqual(external, []);
}, ON);

if (process.env.P6_SHOTS) {
  const dir = process.env.P6_SHOTS.replace(/\/?$/, '/');
  mkdirSync(dir, { recursive: true });
  await appScenario(id(11, 'Bildschirmfotos (390×844)'), baseState(), '#/', async ({ page }) => {
    const shot = async (n, sel) => {
      await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
      if (sel) await page.evaluate((x) => { const el = document.querySelector(x); const sc = document.getElementById('scroller'); sc.scrollTop += el.getBoundingClientRect().top - 70; }, sel);
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${dir}${n}.png` });
    };
    await open(page, 'plan'); await shot('01_planner', '[data-code="P6_BANNER"]');
    await page.locator('[data-session="0"] [data-action="suggest-alt"]').nth(1).click(); await page.waitForSelector('[data-dialog="swap"]'); await page.waitForTimeout(300); await shot('02_swap_dialog');
    await page.locator('#sheet [data-action="swap-reject"]').click();
    await page.click('[data-tab="checkin"]'); await page.click('[data-field="sleepQuality"] [data-value="poor"]'); await page.click('[data-action="checkin-assess"]');
    await shot('03_checkin', '[data-field="fatigue"]');
    await page.click('[data-tab="cardio"]'); await shot('04_cardio', '[data-day="0"]');
    await page.click('[data-tab="coach"]'); await page.click('[data-action="coach-explain"]'); await page.waitForSelector('[data-code="COACH_RESULT"]');
    await shot('05_coach', '[data-p6-body] .card:nth-child(2)');
  }, { ...ON, ctxOptions: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 } });
}

const failed = await finish();
process.exit(failed ? 1 : 0);
