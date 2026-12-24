// Start „Heute“, Trainingsabschluss und Apple-Health-Import (Kurzbefehl) in der ECHTEN App (Chromium), synthetische Daten,
// kein Netz, keine KI. Start: node tests/ui/home-health.ui.mjs
import assert from 'node:assert/strict';
import { appScenario, baseState, finish } from './app-harness.mjs';

const phone = { ctxOptions: { viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true } };
const id = (n, t) => `[HOME-UI-${String(n).padStart(2, '0')}] ${t}`;
const d0 = new Date();
const TODAY = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`;
const nutrition = { targets: { kcal: 2400, protein: 160, carbs: 250, fat: 70, source: 'manual', at: 1 },
  log: [{ id: 'l1', date: TODAY, ts: Date.now(), items: [{ name: 'Brot', grams: 100, kcal: 250, protein: 9, carbs: 45, fat: 3 }], factor: 1 }], favorites: [] };

await appScenario(id(1, 'Start: Heute-Karte mit übrigen Kalorien, Eiweiß und einem Tipp mit Grund; keine Gewichtsanzeige, keine doppelten Kalorien-Kacheln'),
  baseState({ nutrition, bodyweight: [{ date: TODAY, kg: 81.2 }] }), '#/', async ({ page, view }) => {
    const card = view.locator('[data-code="HOME_TODAY"]');
    await card.waitFor();
    const t = await card.innerText();
    assert.match(t, /Noch 2\.150 kcal/); assert.match(t, /250 von 2\.400 kcal/); assert.match(t, /9 \/ 160 g/);
    assert.equal(await card.locator('.coach-line').count(), 1, 'genau ein Tipp');
    assert.match(await card.locator('.coach-line').innerText(), /Warum\?/);
    assert.equal(await view.locator('.tile').count(), 3, 'Woche, Serie, Wasser');
    const all = await view.innerText();
    assert.doesNotMatch(all, /81,2|Körpergewicht/, 'keine Gewichtsanzeige auf der Startseite');
    assert.doesNotMatch(all, /Engine|Serverautorität|H_DEV|OK_INTERNAL/);
    assert.match(all, /1 Übung · ca\./, 'Einzahl bei einer Übung');
  }, phone);

await appScenario(id(2, 'Start ohne Tagesziel: Hinweis auf den Bedarfsrechner statt Zahl „übrig“; weitere Karten eingeklappt'), baseState(), '#/', async ({ page, view }) => {
  const t = await view.locator('[data-code="HOME_TODAY"]').innerText();
  assert.match(t, /Noch kein Tagesziel/);
  const more = view.locator('[data-action="home-more"]');
  if (await more.count()) {
    const before = await view.locator('.card').count();
    await more.click(); await page.waitForTimeout(150);
    assert.ok(await view.locator('.card').count() > before, 'Mehr anzeigen klappt Karten auf');
  }
}, phone);

await appScenario(id(3, 'Ruhetag mit eingeplantem Boxen: oben steht das Boxtraining, nicht „Ruhetag“'),
  baseState({ week: [null, null, null, null, null, null, null], extras: { [TODAY]: [{ id: 'x1', t: 'box' }] } }), '#/', async ({ view }) => {
    const hero = await view.locator('.hero').first().innerText();
    assert.match(hero, /Boxtraining/); assert.doesNotMatch(hero, /Ruhetag 😴/);
    assert.equal(await view.getByText('Heute extra eingeplant').count(), 0, 'nicht doppelt');
  }, phone);

await appScenario(id(4, 'Apple Health: Import-Adresse → Bestätigung, vorher nichts gespeichert; Speichern übernimmt Gewicht + Schritte, Fortschritt zeigt Schritte'),
  baseState({ bodyweight: [{ date: TODAY, kg: 83 }] }), `#/import?weight=82,4&steps=8.000&date=${TODAY}`, async ({ page, sheet, stored, go }) => {
    await page.waitForSelector('#sheet [data-code="HEALTH_IMPORT"][data-ok="1"]');
    assert.equal(await page.evaluate(() => location.hash), '#/', 'Adresse sofort entfernt');
    const t = await sheet.innerText();
    assert.match(t, /82,4 kg/); assert.match(t, /ersetzt 83 kg/); assert.match(t, /8\.000/);
    let st = await stored();
    assert.deepEqual(st.bodyweight, [{ date: TODAY, kg: 83 }], 'ohne Bestätigung nichts gespeichert'); assert.equal(st.steps, undefined);
    await sheet.locator('[data-action="health-import-save"]').click(); await page.waitForTimeout(200);
    st = await stored();
    assert.deepEqual(st.bodyweight, [{ date: TODAY, kg: 82.4 }]); assert.deepEqual(st.steps, [{ date: TODAY, n: 8000 }]);
    await go('#/progress'); await page.waitForSelector('[data-code="STEPS_CARD"]');
    assert.match(await page.locator('[data-code="STEPS_CARD"]').innerText(), /8\.000 Schritte/);
  }, phone);

await appScenario(id(5, 'Apple Health: ungültige Werte → klarer Grund, kein Speichern-Knopf; Verwerfen speichert nichts'),
  baseState(), '#/import?weight=999&steps=-5&date=2099-01-01', async ({ page, sheet, stored, reload }) => {
    await page.waitForSelector('#sheet [data-code="HEALTH_IMPORT_INVALID"]');
    const t = await sheet.innerText();
    assert.match(t, /Gewicht/); assert.match(t, /Schritte/); assert.match(t, /Datum/); assert.match(t, /nichts gespeichert/);
    assert.equal(await sheet.locator('[data-action="health-import-save"]').count(), 0);
    await sheet.locator('[data-action="health-import-cancel"]').click();
    await reload(); await page.waitForTimeout(300);
    assert.equal(await page.locator('#sheet [data-code="HEALTH_IMPORT"]').count(), 0, 'nach Neuladen nicht erneut');
    const st = await stored(); assert.deepEqual(st.bodyweight, []); assert.equal(st.steps, undefined);
  }, phone);

await appScenario(id(6, 'Profil: „Apple Health verbinden“ mit Schritt-für-Schritt-Anleitung und kopierbarer Adresse'), baseState(), '#/settings', async ({ page, view, sheet }) => {
  const card = view.locator('[data-code="HEALTH_CARD"]');
  assert.match(await card.innerText(), /Apple Health verbinden/);
  await card.locator('[data-action="health-guide"]').click();
  await page.waitForSelector('#sheet [data-code="HEALTH_GUIDE"]');
  assert.ok(await sheet.locator('ol li').count() >= 6, 'Schritte');
  assert.equal(await sheet.locator('[data-code="HEALTH_URL"]').inputValue(), 'https://moselbruch.github.io/Jabbynator/#/import?weight=[Gewicht]&steps=[Schritte]&date=[Datum]');
  assert.equal(await sheet.locator('[data-action="health-copy"]').count(), 1);
}, phone);

/** Laufendes Training: 7 Übungen, nur die erste erledigt. @param {number} w Gewicht der früheren Einheiten */
const running = (w) => {
  const s = baseState();
  const exercises = { ...s.exercises };
  const entries = [];
  for (let i = 0; i < 7; i++) {
    const exId = i === 0 ? 'bp' : `x${i}`;
    if (i) exercises[exId] = { id: exId, name: `Übung ${i}`, type: 'weight', step: 2.5, rest: 90 };
    entries.push({ id: `a${i}`, exId, targets: [10, 10], sets: i === 0 ? [{ w: 60, r: 10, rir: 2, done: true, ts: Date.now() }, { w: 60, r: 10, rir: 2, done: true, ts: Date.now() }] : [{ w: null, r: null, done: false }] });
  }
  const DAY = Date.UTC(2026, 10, 2, 8);
  const sessions = [0, 1, 2, 3].map((k) => ({ id: `s${k}`, start: DAY + k * 7 * 864e5, end: DAY + k * 7 * 864e5 + 3600e3, dayId: 'd1',
    entries: [{ id: `e${k}`, exId: 'bp', targets: [10, 10], sets: [{ w, r: 10, done: true }, { w, r: 10, done: true }] }] }));
  return baseState({ exercises, sessions, badges: [], bodyweight: Array.from({ length: 10 }, (_, k) => ({ date: `2026-11-${String(k + 10).padStart(2, '0')}`, kg: 80 })),
    active: { id: 'run1', dayId: 'd1', dayName: 'Brust', start: Date.now() - 1800e3, entries, supps: {} } });
};

await appScenario(id(7, 'Training beenden: „1 von 7 Übungen erledigt“ statt „Alle erledigt“; ein Abzeichen + „+N weitere“; keine extremen Prozente bei kleiner Basis'),
  running(1), '#/training', async ({ page, sheet }) => {
    await page.getByRole('button', { name: 'Beenden' }).click();
    await page.waitForSelector('#sheet [data-code="FINISH_OPEN"]');
    assert.match(await sheet.innerText(), /1 von 7 Übungen erledigt/);
    assert.equal(await sheet.locator('[data-code="FINISH_ALL"]').count(), 0);
    await sheet.getByText('Speichern und beenden').click();
    await page.waitForSelector('#sheet [data-code="NEW_BADGES"]');
    const t = await sheet.innerText();
    assert.equal(await sheet.locator('[data-code="NEW_BADGES"] > .row').count(), 1, 'ein hervorgehobenes Abzeichen');
    assert.match(await sheet.locator('[data-code="MORE_BADGES"] summary').innerText(), /^\+\d+ weitere$/);
    assert.doesNotMatch(t, /%/, 'kein Prozentvergleich bei 20 kg Basis');
  }, phone);

await appScenario(id(8, 'Training beenden: Volumenvergleich bleibt bei sinnvoller Basis (gleiches Volumen → +0 %)'),
  running(60), '#/training', async ({ page, sheet }) => {
    await page.getByRole('button', { name: 'Beenden' }).click();
    await sheet.getByText('Speichern und beenden').click();
    await page.waitForSelector('#sheet .stats');
    assert.match(await sheet.innerText(), /[+−-]?\d+ % Volumen/);
  }, phone);

await finish();
