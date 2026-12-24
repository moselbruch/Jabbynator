// P1 – Exercise Database 2.0 in der ECHTEN App (Chromium): Bildkorrektur, Muskelstatistik, Übungsauswahl mit neuen
// Entwürfen (nur mit Testschalter), Erhalt von Historie und Ausschlüssen. Synthetische Daten, kein Netz.
import assert from 'node:assert/strict';
import { appScenario as runScenario, baseState, finish } from './app-harness.mjs';

const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const appScenario = (name, ...a) => (ONLY && !ONLY.test(name) ? Promise.resolve() : runScenario(name, ...a));
const id = (n, t) => `[P1-UI-${String(n).padStart(2, '0')}] ${t}`;
const ON = { p1: { EXERCISE_DB_V2_PICKER: true } };
const openPicker = (page) => page.evaluate(async () => {
  const A = await import('/js/app.js');
  window.__picked = null;
  A._test.pickExercise((e) => { window.__picked = e.id; });
  await new Promise((r) => setTimeout(r, 150));
});
const st = (page) => page.evaluate(async () => JSON.parse(JSON.stringify((await import('/js/store.js')).state)));

await appScenario(id(1, 'Bildkorrektur: Katalognamen ohne gesetztes Bild zeigen das eigene Bild (87/89/91/94), eigene Übungen unverändert'), baseState(), '#/', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const D = await import('/js/demos.js');
    const n = ['Schrägbank-Fliegende', 'Klimmzüge Untergriff', 'Kurzhantelrudern beidarmig vorgebeugt', 'Reverse Fliegende Kurzhantel'].map((name) => D.demoId({ name }));
    return { n, own: D.demoId({ name: 'Bankdrücken' }), fixed: D.demoId({ name: 'Klimmzüge Untergriff', demo: 'azm:43' }), none: D.demoId({ name: 'Klimmzüge', demo: '' }) };
  });
  assert.deepEqual(r.n, ['azm:87', 'azm:89', 'azm:91', 'azm:94']);
  assert.equal(r.own, 'azm:30', 'Nicht-Katalogname: bisherige Regel bleibt');
  assert.equal(r.fixed, 'azm:43', 'bewusst gesetztes Bild bleibt');
  assert.equal(r.none, null, 'bewusst kein Bild bleibt');
});

await appScenario(id(2, 'Muskelstatistik: Bankdrücken-Varianten zählen als Brust, nicht als Rücken; Klimmzüge zugeordnet'), baseState({
  exercises: { a: { id: 'a', name: 'Bankdrücken (Langhantel)', type: 'weight', step: 2.5 }, b: { id: 'b', name: 'Klimmzüge', type: 'reps' }, c: { id: 'c', name: 'Adduktoren-Maschine', type: 'weight' }, d: { id: 'd', name: 'Rudern im Stehen', type: 'weight' } },
}), '#/', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const I = await import('/js/insights.js');
    const S = await import('/js/store.js');
    const m = (k) => I.musclesOf(S.state.exercises[k]);
    return { a: m('a'), b: m('b'), c: m('c'), d: m('d'), bank: I.musclesOf({ name: 'Bankdrücken eng', type: 'weight' }) };
  });
  assert.deepEqual(r.a, { main: ['chest'], side: ['shoulders', 'triceps'] });
  assert.deepEqual(r.b.main, ['back']);
  assert.deepEqual(r.c, { main: [], side: [] });
  assert.deepEqual(r.d.main, ['back'], 'Regel-Rückfall für eigene Übungen bleibt');
  assert.ok(!r.bank.main.includes('back'), 'Regel-Rückfall: „Bankdrücken“ nicht mehr Rücken');
});

await appScenario(id(3, 'Schalter aus (Standard): Übungsauswahl ohne neue Entwürfe'), baseState(), '#/', async ({ page, sheet }) => {
  await openPicker(page);
  assert.equal(await sheet.locator('[data-code="EXDB_GROUP"]').count(), 0);
  assert.ok(await sheet.locator('.pick-row').count() > 0);
});

await appScenario(id(4, 'Schalter an: neue Übungen als „Entwurf, fachlich ungeprüft“; Auswahl legt Übung mit ID an, Bild nur die passende Variante (kein Langhantel-Bild)'), baseState(), '#/', async ({ page, sheet, stored }) => {
  await openPicker(page);
  await sheet.locator('[data-code="EXDB_GROUP"]').click();
  assert.equal(await sheet.locator('[data-code="EXDB_UNREVIEWED"]').count(), 1);
  assert.ok((await sheet.locator('[data-exercise-id="squat_bodyweight"]').textContent()).includes('fachlich ungeprüft'));
  assert.equal(await sheet.locator('[data-exercise-id="bench_press_barbell"]').count(), 0, 'Alt-Einträge nicht doppelt');
  await sheet.locator('[data-exercise-id="squat_bodyweight"]').click();
  await page.waitForTimeout(150);
  const s = await stored();
  const e = Object.values(s.exercises).find((x) => x.exerciseId === 'squat_bodyweight');
  assert.ok(e); assert.equal(e.name, 'Kniebeugen Körpergewicht'); assert.equal(e.demo, ''); assert.equal(e.type, 'reps');
  assert.equal(await page.evaluate(() => window.__picked), e.id);
  const d = await page.evaluate(async (x) => (await import('/js/demos.js')).demoId(x), e);
  assert.equal(d, 'Bodyweight_Squat', 'Bild der Kniebeuge ohne Gewicht (exercise-media.js), nicht der Langhantel-Kniebeuge');
}, ON);

await appScenario(id(13, 'Bilder für neue Datenbank-Übungen: über ID und exakten Namen, roh (keine Alt-Nummer), abschaltbar; ohne Zuordnung kein Bild'), baseState(), '#/', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const D = await import('/js/demos.js');
    return {
      byId: D.demoId({ name: 'Mein Rudern', exerciseId: 'warmup_rower_light', demo: '' }),
      byName: D.demoId({ name: 'Glute Bridge' }),
      off: D.demoId({ name: 'Dead Bug', exerciseId: 'dead_bug', demo: '', demoOff: true }),
      unmapped: D.demoId({ name: 'Bird Dog', exerciseId: 'bird_dog', demo: '' }),
      chosen: D.demoId({ name: 'Dead Bug', exerciseId: 'dead_bug', demo: 'Plank' }),
      legacy: D.demoId({ name: 'Glute Bridge', demo: 'azm:40' }),
      src: D.demoSrc('Dead_Bug', 1),
    };
  });
  assert.equal(r.byId, 'Rowing_Stationary', 'nicht azm:70 – sonst gilt die Übung in der Auswahl als Alt-Übung 70');
  assert.equal(r.byName, 'Butt_Lift_Bridge');
  assert.equal(r.off, null, 'ausdrücklich abgeschaltet');
  assert.equal(r.unmapped, null);
  assert.equal(r.chosen, 'azm:65', 'selbst gewähltes Bild bleibt');
  assert.equal(r.legacy, 'azm:40', 'gesetztes Bild bleibt');
  assert.match(r.src, /free-exercise-db\/main\/exercises\/Dead_Bug\/1\.jpg$/);
});

await appScenario(id(14, 'Übungsauswahl: neue Übung mit zugeordnetem Bild zeigt Vorschaubild, ohne Zuordnung Platzhalter'), baseState(), '#/', async ({ page, sheet }) => {
  await openPicker(page);
  await sheet.locator('[data-code="EXDB_GROUP"]').click();
  assert.equal(await sheet.locator('[data-exercise-id="dead_bug"] img.pick-thumb').count(), 1);
  assert.match(await sheet.locator('[data-exercise-id="dead_bug"] img.pick-thumb').getAttribute('src'), /Dead_Bug\/0\.jpg$/);
  assert.equal(await sheet.locator('[data-exercise-id="bird_dog"] .pick-thumb.none').count(), 1);
}, ON);

await appScenario(id(5, 'Schalter an: Variante mit passendem Bild (Seitheben Kurzhanteln → azm:22); zweite Auswahl nutzt dieselbe Übung'), baseState(), '#/', async ({ page, sheet }) => {
  for (let i = 0; i < 2; i++) {
    await openPicker(page);
    await sheet.locator('[data-code="EXDB_GROUP"]').click();
    await sheet.locator('[data-exercise-id="lateral_raise_dumbbell"]').click();
    await page.waitForTimeout(150);
  }
  const s = await st(page);
  const list = Object.values(s.exercises).filter((x) => x.exerciseId === 'lateral_raise_dumbbell');
  assert.equal(list.length, 1); assert.equal(list[0].demo, 'azm:22'); assert.equal(list[0].type, 'weight'); assert.equal(list[0].step, 1);
}, ON);

await appScenario(id(6, 'Erhalt: Historie, Ausschluss und gesetztes Bild einer vorhandenen gleichnamigen Übung bleiben bei Auswahl aus der Datenbank'), baseState({
  exercises: { bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90 }, gb: { id: 'gb', name: 'Glute Bridge', type: 'reps', demo: 'azm:40', feedback: { v: 'down', reason: 'Mag ich nicht' } } },
}), '#/', async ({ page, sheet, stored }) => {
  const before = await stored();
  await openPicker(page);
  await sheet.locator('[data-code="EXDB_GROUP"]').click();
  await sheet.locator('[data-exercise-id="glute_bridge_bodyweight"]').click();
  await page.waitForTimeout(150);
  const s = await stored();
  assert.deepEqual(s.sessions, before.sessions);
  assert.equal(s.exercises.gb.exerciseId, 'glute_bridge_bodyweight');
  assert.equal(s.exercises.gb.demo, 'azm:40');
  assert.deepEqual(s.exercises.gb.feedback, before.exercises.gb.feedback);
  assert.equal(Object.keys(s.exercises).length, 2);
}, ON);

const failed = await finish();
process.exit(failed ? 1 : 0);
