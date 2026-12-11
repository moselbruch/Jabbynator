// Phase 4.1: KI-Trainingsplan im Browser – Vorschau, Ablehnung, alter Plan bleibt, kein Speichern ungültiger Pläne.
// Chromium, ohne Netz und ohne KI: window.__respond liefert die (synthetische) Antwort der Edge Function. Start: npm run test:ui
import assert from 'node:assert/strict';
import { scenario, finish } from './harness.mjs';

const WEEK = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const ex = (name, over = {}) => ({ name, type: 'weight', targets: ['12', '10', '8'], rest_seconds: 90, note: '', ...over });
const plan = (byDay) => ({ name: 'Synthetischer Plan', summary: 'Test', tips: '', days: WEEK.map((weekday) => (byDay[weekday]
  ? { weekday, rest: false, name: 'Training', exercises: byDay[weekday] } : { weekday, rest: true, name: 'Ruhetag', exercises: [] })) });
const VALID_GYM = plan({ Montag: [ex('Bankdrücken (Langhantel)'), ex('Latzug, breiter Griff')], Mittwoch: [ex('Beinpresse'), ex('Crunches', { type: 'reps', targets: ['15-20', '15-20'] })], Freitag: [ex('Schulterpresse')] });
const OLD_PLAN = { days: [{ id: 'old1', name: 'Alter Plan', rest: false, items: [{ exId: 'oldEx', optional: false, targets: [10, 10] }] }], week: ['old1', null, null, null, null, null, null] };

// Zustand mit bestehendem Plan, dann Fragebogen öffnen. arg.respond: Antwort der Edge Function.
const setup = (arg) => {
  window.S.state.exercises = { oldEx: { id: 'oldEx', name: 'Alte Übung', type: 'weight' } };
  window.S.state.days = JSON.parse(JSON.stringify(arg.old.days)); window.S.state.week = arg.old.week.slice(); window.S.state.setupDone = true;
  delete window.S.state.planMeta; delete window.S.state.planBackup;
  window.S.state.aiPlanAnswers = null;
  window.__saved = 0; const orig = window.localStorage.setItem.bind(window.localStorage);
  window.localStorage.setItem = (k, v) => { if (/plan|jabby|azm/i.test(k)) window.__saved++; return orig(k, v); };
  window.__respond = arg.respond.kind === 'data' ? async () => ({ data: arg.respond.data, error: null })
    : async () => ({ data: null, error: { context: { status: arg.respond.status, json: async () => arg.respond.json } } });
  if (arg.preview) { window.AI.previewFromData(arg.preview.data, arg.preview.a, arg.preview.have); return; }
  window.AI.runPlanWizard();
};
async function wizardGym({ tap, tapStart }, { age = '30 bis 44' } = {}) {
  await tapStart('Mann'); await tapStart(age);
  await tapStart('Muskelaufbau'); await tapStart('Ausgewogen'); await tapStart('Anfänger');
  await tap('Weiter'); // Mo/Mi/Fr
  await tapStart('45 Minuten'); await tapStart('Fitnessstudio'); await tapStart('Kein Cardio');
  await tap('Keine Beschwerden'); await tap('Weiter');
  await tapStart('Plan erstellen');
}
const planState = (page) => page.evaluate(() => ({ days: window.S.state.days, week: window.S.state.week, meta: window.S.state.planMeta || null, backup: !!window.S.state.planBackup }));

await scenario('gültiger Plan: Vorschau mit „technisch geprüft“, nicht „sicher“; Übernehmen ersetzt Plan, Metriken gespeichert', setup,
  { old: OLD_PLAN, respond: { kind: 'data', data: VALID_GYM } },
  async (t) => {
    await wizardGym(t);
    const { page, sheet } = t;
    await sheet.locator('[data-code="VALIDATION_STATUS"]').waitFor();
    const txt = await sheet.innerText();
    assert.match(txt, /Technisch geprüft/);
    assert.match(txt, /Nicht geprüft: ob der Plan fachlich oder medizinisch/);
    assert.doesNotMatch(txt, /ist sicher|medizinisch geprüft ✓/i);
    assert.equal(await sheet.locator('[data-code="RISK_NOTE"]').count(), 0);
    // GEÄNDERT in P0.1b.2: Planübernahme braucht die Safety-Freigabe (apply/auto_training_plan). Alt: „Ersetzen“
    // übernahm den Plan (3 Tage, Backup, planMeta). Neu: gesperrt, Safety-Anzeige, alter Plan, kein Backup, nichts gespeichert.
    const before = await page.evaluate(() => window.__saved);
    await t.tapStart('Plan übernehmen');
    if (await sheet.getByRole('button', { name: 'Ersetzen', exact: true }).count()) await t.tap('Ersetzen');
    await sheet.locator('[data-code="SAFETY_BLOCKED"]').waitFor();
    assert.match(await sheet.innerText(), /Plan nicht übernommen/);
    assert.match(await sheet.innerText(), /keine medizinische Bewertung/);
    const s = await planState(page);
    assert.deepEqual(s.days, OLD_PLAN.days); assert.deepEqual(s.week, OLD_PLAN.week);
    assert.equal(s.backup, false, 'kein Backup überschrieben'); assert.equal(s.meta, null);
    assert.equal(await page.evaluate(() => window.__saved), before, 'nichts gespeichert');
  });

await scenario('Server meldet PLAN_INVALID: Ablehnung mit Fehlern, alter Plan bleibt, nichts gespeichert', setup,
  { old: OLD_PLAN, respond: { kind: 'error', status: 422, json: { error: 'Die KI hat keinen gültigen Trainingsplan geliefert. Dein bisheriger Plan bleibt unverändert. Bitte versuche es später noch einmal.', code: 'PLAN_INVALID', details: [{ code: 'WEEKDAY_MISSING', day: 'Sonntag', exercise: null, severity: 'error', message: 'Sonntag fehlt.' }], repairAttempted: true } } },
  async (t) => {
    await wizardGym(t);
    const { page, sheet } = t;
    await sheet.locator('[data-code="PLAN_REJECTED"]').waitFor();
    assert.match(await sheet.innerText(), /bisheriger Plan bleibt unverändert/);
    assert.match(await sheet.innerText(), /Sonntag fehlt/);
    const before = await page.evaluate(() => window.__saved);
    await t.tap('Schließen');
    const s = await planState(page);
    assert.deepEqual(s.days, OLD_PLAN.days); assert.deepEqual(s.week, OLD_PLAN.week);
    assert.equal(s.meta, null); assert.equal(s.backup, false);
    assert.equal(await page.evaluate(() => window.__saved), before, 'nach der Ablehnung nichts gespeichert');
  });

const BAD = [
  ['fehlender Wochentag', (p) => { p.days = p.days.filter((d) => d.weekday !== 'Sonntag'); }, 'WEEKDAY_MISSING'],
  ['doppelter Wochentag', (p) => { p.days[6] = { ...p.days[0] }; }, 'WEEKDAY_DUPLICATE'],
  ['leerer Trainingstag', (p) => { p.days[0].exercises = []; }, 'TRAINING_DAY_EMPTY'],
  ['0 Wiederholungen', (p) => { p.days[0].exercises[0].targets = ['0', '10']; }, 'TARGET_NOT_POSITIVE'],
  ['Pause fehlt', (p) => { delete p.days[0].exercises[0].rest_seconds; }, 'REST_INVALID'],
];
for (const [name, mut, code] of BAD) {
  const data = JSON.parse(JSON.stringify(VALID_GYM)); mut(data);
  await scenario(`App-Prüfung lehnt ab (${name}): keine Vorschau, alter Plan bleibt`, setup, { old: OLD_PLAN, respond: { kind: 'data', data } },
    async (t) => {
      await wizardGym(t);
      const { page, sheet } = t;
      await sheet.locator('[data-code="PLAN_REJECTED"]').waitFor();
      assert.ok(await sheet.locator(`.plan-error[data-code="${code}"]`).count() >= 1, code);
      assert.equal(await sheet.locator('button', { hasText: 'Plan übernehmen' }).count(), 0);
      const s = await planState(page);
      assert.deepEqual(s.days, OLD_PLAN.days); assert.equal(s.meta, null);
    });
}

await scenario('Zuhause: Übung außerhalb des Katalogs → markiert, Übernehmen erst nach Bestätigung', setup,
  { old: OLD_PLAN, respond: { kind: 'data', data: null }, preview: { a: { days: ['Montag'], cardio: 'none' }, have: ['db'],
    data: plan({ Montag: [ex('Kurzhantel-Seitheben'), ex('Arnold Press')] }) } },
  async ({ page, sheet, tapStart, tap, toastText }) => {
    assert.equal(await sheet.locator('[data-code="UNVERIFIED_EQUIPMENT"]').count(), 1, 'nur die unbekannte Übung markiert');
    assert.match(await sheet.innerText(), /Kurzhantel-Seitheben/, 'nicht gegen Arnold Press getauscht');
    await tapStart('Plan übernehmen');
    assert.match(await toastText(), /bestätige zuerst/);
    assert.deepEqual((await planState(page)).days, OLD_PLAN.days);
    await sheet.locator('[data-code="ACK_UNVERIFIED"] input').check();
    await tapStart('Plan übernehmen');
    if (await sheet.getByRole('button', { name: 'Ersetzen', exact: true }).count()) await tap('Ersetzen');
    // GEÄNDERT in P0.1b.2: auch nach Bestätigung keine Übernahme ohne Safety-Freigabe (alt: übernommen, ackUnverified).
    await sheet.locator('[data-code="SAFETY_BLOCKED"]').waitFor();
    const s = await planState(page);
    assert.deepEqual(s.days, OLD_PLAN.days); assert.equal(s.meta, null);
  });

await scenario('Risikogruppe (unter 18): Hinweis „nicht als geprüft oder sicher“', setup,
  { old: OLD_PLAN, respond: { kind: 'data', data: VALID_GYM } },
  async (t) => {
    await wizardGym(t, { age: 'Unter 18' });
    await t.sheet.locator('[data-code="RISK_NOTE"]').waitFor();
    assert.match(await t.sheet.locator('[data-code="RISK_NOTE"]').innerText(), /unter 18.*nicht als geprüft oder sicher/);
  });

// GEÄNDERT in P0.1b.2: Alt wurde „Latzug, breiter Griff“ (Ausschluss: Schmerzen) automatisch gegen „Klimmzüge“ getauscht.
// Neu: Schmerzbezogene Ausschlüsse lösen nie automatisch einen Ersatz aus; der Plan wird nachvollziehbar abgelehnt.
await scenario('Ausschluss (Schmerzen) im Studio: kein automatischer Ersatz, Plan wird abgelehnt, nichts übernommen', async (arg) => {
  window.S.state.exercises = { l: { id: 'l', name: 'Latzug, breiter Griff', type: 'weight', feedback: { v: 'down', reason: 'pain', at: 1 } } };
  window.S.state.days = []; window.S.state.week = [null, null, null, null, null, null, null]; window.S.state.setupDone = false;
  window.__r = window.AI.previewFromData(arg.data, { days: ['Montag'], cardio: 'none' }, null);
}, { data: plan({ Montag: [ex('Latzug, breiter Griff'), ex('Bankdrücken (Langhantel)')] }) },
async ({ page, sheet }) => {
  await sheet.locator('[data-code="PLAN_REJECTED"]').waitFor();
  assert.equal(await sheet.locator('[data-code="PLAN_CHANGES"]').count(), 0);
  const r = await page.evaluate(() => ({ changes: window.__r.changes, unresolved: window.__r.unresolved, days: window.S.state.days }));
  assert.deepEqual(r.changes, []);
  assert.equal(r.unresolved[0].exercise, 'Latzug, breiter Griff');
  assert.deepEqual(r.days, []);
});

await scenario('apply() mit ungültigem Plan: verweigert, nichts geändert oder gespeichert', setup,
  { old: OLD_PLAN, respond: { kind: 'data', data: null }, preview: { a: { days: ['Montag'] }, have: null, data: plan({ Montag: [ex('Beinpresse')] }) } },
  async ({ page }) => {
    const r = await page.evaluate(() => {
      const before = window.__saved;
      const bad = { name: 'x', summary: '', tips: '', days: [{ weekday: 'Montag', rest: false, name: 'T', exercises: [{ name: 'Beinpresse', type: 'weight', targets: [-5], rest_seconds: 90, note: '' }] }] };
      const ok = window.AI._apply(bad, { days: ['Montag'], cardio: null, have: null, exclusions: [], disliked: [], catalog: [] });
      return { ok, saved: window.__saved - before };
    });
    assert.equal(r.ok, false); assert.equal(r.saved, 0);
    assert.deepEqual((await planState(page)).days, OLD_PLAN.days);
  });

const failed = await finish();
process.exit(failed ? 1 : 0);
