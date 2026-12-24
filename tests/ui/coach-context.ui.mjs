// AZM 2.0 Coach im Kontext (Chromium, echte App): kein eigener Coach-Bereich – Vorschläge erscheinen an der Übung im Training
// und auf der Startseite und gelten erst nach Bestätigung. Feste Uhrzeit (fixedTime) für datumsabhängige Fälle.
// Fälle: verpasste Einheit nachholen (heute / nächster freier Tag / Nein danke), Wochenrückblick (einmal pro Woche, Mehr anzeigen,
// Ausblenden, ohne Gewicht), „Weniger Zeit heute“ (Kürzung + Rückgängig, Plan unverändert), Stillstand an der Übung
// (Wdh.-Bereich, Variante, weniger Sätze; Überspringen ändert nichts), Sicherheit (Meldung → nichts), Schalter aus → nichts.
// Ausschließlich synthetische Daten.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appScenario as runScenario, baseState, finish } from './app-harness.mjs';
import * as TE from '../../js/training-engine/index.js';
import { simulatedDb } from '../../js/p6-preview/sim-catalog.js';

const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const appScenario = (name, ...a) => (ONLY && !ONLY.test(name) ? Promise.resolve() : runScenario(name, ...a));
const id = (n, t) => `[COACH-CTX-${String(n).padStart(2, '0')}] ${t}`;
const ON = (extra = {}) => ({ integration: true, n2: { AZM_COACH_UI: true }, ...extra });

// Donnerstag, 24.12.2026, 10 Uhr (lokal). Woche: Mo 21.12. – So 27.12.
const at = (d, h = 10) => new Date(2026, 11, d, h, 0, 0).getTime();
const THU = at(24); const SUN = at(27); const MON = at(28);
const set = (w, r, rir) => ({ w, r, done: true, ...(rir === undefined ? {} : { rir }) });
const session = (sid, ts, entries, extra = {}) => ({ id: sid, start: ts, end: ts + 3600e3, dayId: 'd1', dayName: 'Brust', entries, ...extra });
const ent = (exId, sets) => ({ id: `${exId}-${Math.random().toString(36).slice(2, 8)}`, exId, targets: [], sets });
const EXS = {
  sq: { id: 'sq', name: 'Kniebeugen (Langhantel)', exerciseId: 'back_squat_barbell', type: 'weight', step: 2.5, rest: 150 },
  bp: { id: 'bp', name: 'Bankdrücken (Langhantel)', exerciseId: 'bench_press_barbell', type: 'weight', step: 2.5, rest: 150 },
  row: { id: 'row', name: 'Rudern am Gerät, breiter Griff', exerciseId: 'machine_row_wide_grip', type: 'weight', step: 2.5, rest: 120 },
  lc: { id: 'lc', name: 'Beinbeuger liegend', exerciseId: 'leg_curl_lying', type: 'weight', step: 2.5, rest: 90 },
  cu: { id: 'cu', name: 'Hammer Curls', exerciseId: 'hammer_curl_dumbbell', type: 'weight', step: 1, rest: 60 },
  ca: { id: 'ca', name: 'Wadenheben Maschine', exerciseId: 'calf_raise_machine', type: 'weight', step: 2.5, rest: 60 },
};
const item = (exId, n, reps = 10) => ({ exId, optional: false, targets: Array.from({ length: n }, () => reps) });

// ======================================================================= Verpasste Einheit ==========================
const missedState = (over = {}) => baseState({
  exercises: { ...EXS },
  days: [{ id: 'd1', name: 'Oberkörper', rest: false, items: [item('bp', 3)] }, { id: 'd2', name: 'Beine', rest: false, items: [item('sq', 3)] }],
  week: ['d1', 'd2', null, null, 'd1', null, null],
  sessions: [session('m1', at(21), [ent('bp', [set(60, 10), set(60, 10)])])], ...over });

await appScenario(id(1, 'Verpasste Einheit (Di) → Startkarte; „Heute nachholen“ verschiebt nur diesen Termin, Plan bleibt; Karte verschwindet'),
  missedState(), '', async ({ page, view, stored, reload }) => {
    await page.waitForSelector('[data-code="COACH_MISSED"]');
    const card = view.locator('[data-code="COACH_MISSED"]');
    assert.equal(await card.getAttribute('data-missed'), '2026-12-22');
    assert.match(await card.innerText(), /Dienstag verpasst/);
    assert.match(await card.innerText(), /Beine/);
    assert.equal(await card.locator('[data-action="missed-today"]').count(), 1);
    assert.match(await card.locator('[data-action="missed-next"]').innerText(), /Samstag/);
    const before = await stored();
    assert.equal(before.overrides, undefined, 'ohne Tippen nichts geändert');
    await card.locator('[data-action="missed-today"]').click(); await page.waitForTimeout(250);
    const after = await stored();
    assert.equal(after.overrides['2026-12-24'], 'd2'); assert.equal(after.overrides['2026-12-22'], null);
    assert.deepEqual(after.week, before.week, 'Wochenplan unverändert');
    assert.equal(await view.locator('[data-code="COACH_MISSED"]').count(), 0);
    assert.match(await view.locator('.hero').first().innerText(), /verschoben[\s\S]*Beine/);
    await reload(); await page.waitForTimeout(300);
    assert.equal(await view.locator('[data-code="COACH_MISSED"]').count(), 0, 'nach Neuladen weg');
  }, ON({ fixedTime: THU }));

await appScenario(id(2, 'Verpasste Einheit: „Auf Samstag legen“ und „Nein, danke“ (ändert nichts, bleibt weg); ohne Training in den letzten 14 Tagen keine Karte'),
  missedState(), '', async ({ page, view, stored, reload }) => {
    await page.waitForSelector('[data-code="COACH_MISSED"]');
    await view.locator('[data-action="missed-next"]').click(); await page.waitForTimeout(250);
    let st = await stored();
    assert.equal(st.overrides['2026-12-26'], 'd2'); assert.equal(st.coachCards.missed['2026-12-22'], 'moved');
    // Gleiche Woche, neuer Fall: Freitag (d1) verpasst → am Samstag „Nein, danke“.
    await page.clock.setFixedTime(new Date(at(26))); await reload(); await page.waitForTimeout(300);
    assert.equal(await view.locator('[data-code="COACH_MISSED"]').getAttribute('data-missed'), '2026-12-25');
    const ov = JSON.stringify((await stored()).overrides);
    await view.locator('[data-action="missed-skip"]').click(); await page.waitForTimeout(250);
    st = await stored();
    assert.equal(JSON.stringify(st.overrides), ov, 'Nein, danke ändert keinen Termin');
    assert.equal(st.coachCards.missed['2026-12-25'], 'skipped');
    await reload(); await page.waitForTimeout(300);
    assert.equal(await view.locator('[data-code="COACH_MISSED"]').count(), 0);
  }, ON({ fixedTime: THU }));

await appScenario(id(3, 'Keine Karte, wenn lange nicht trainiert'),
  missedState({ sessions: [session('old', at(1), [ent('bp', [set(60, 10)])])] }), '', async ({ page, view }) => {
    await page.waitForTimeout(500);
    assert.equal(await view.locator('[data-code="COACH_MISSED"]').count(), 0);
  }, ON({ fixedTime: THU }));
await appScenario(id(4, 'Schalter aus: weder Karte noch Coach-Modul geladen'),
  missedState(), '', async ({ page, view }) => {
    await page.waitForTimeout(500);
    assert.equal(await view.locator('[data-code="COACH_MISSED"], [data-code="COACH_WEEK_REVIEW"]').count(), 0);
    const res = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name));
    assert.equal(res.some((u) => /azm-coach/.test(u)), false);
  }, { integration: true, fixedTime: THU });

// Engine-Plan (Mo/Mi/Fr): nach „Heute nachholen“ bietet die Startseite den Start der verschobenen Einheit an.
const REQ = { accountRef: 'sim', goal: 'general_fitness', experience: 'intermediate', daysPerWeek: 3, sessionMinutes: 60, trainingDays: [0, 2, 4],
  equipment: { location: 'gym', home: [] }, exclusions: { exerciseIds: [], familyIds: [], unresolved: [] }, safety: { decisionRef: 'sim', released: true } };
const WEEK_PLAN = JSON.parse(JSON.stringify(TE.buildWeekPlan(REQ, simulatedDb())));
const engine = { v: 1, planVersion: 1, plan: WEEK_PLAN, safetyRevision: null, appliedDecisionIds: [], exposures: [], checkins: [], cardioLogs: [], history: [], request: { days: [0, 2, 4], minutes: 60, location: 'gym', home: [], goal: 'general_fitness', experience: 'intermediate' } };
await appScenario(id(18, 'Engine-Plan: Mittwoch verpasst → „Heute nachholen“ → Startkarte „Heute nachgeholt“ mit Start (der Plan bleibt)'),
  missedState({ azmEngine: engine }), '', async ({ page, view, stored }) => {
    await page.waitForSelector('[data-code="COACH_MISSED"]');
    assert.equal(await view.locator('[data-code="COACH_MISSED"]').getAttribute('data-missed'), '2026-12-23');
    await view.locator('[data-action="missed-today"]').click(); await page.waitForTimeout(300);
    const st = await stored();
    assert.equal(st.overrides['2026-12-24'], 'eng:2');
    assert.deepEqual(st.azmEngine.plan.sessions.map((x) => x.weekday), WEEK_PLAN.sessions.map((x) => x.weekday), 'Engine-Plan unverändert');
    const card = view.locator('[data-code="COACH_MOVED_TODAY"]');
    assert.match(await card.innerText(), /Heute nachgeholt \(von Mittwoch\)/);
    assert.equal(await card.locator('[data-action="moved-start"]').count(), 1);
  }, ON({ fixedTime: THU, p7: { AZM_ENGINE_UI: true, AZM_TEST_CATALOG: true } }));

// ======================================================================= Wochenrückblick ============================
const reviewState = () => baseState({
  exercises: { ...EXS },
  days: [{ id: 'd1', name: 'Oberkörper', rest: false, items: [item('bp', 3)] }, { id: 'd2', name: 'Beine', rest: false, items: [item('sq', 3)] }],
  week: ['d1', null, 'd2', null, 'd1', null, null],
  bodyweight: [{ date: '2026-12-21', kg: 90 }, { date: '2026-12-26', kg: 89 }],
  sessions: [
    session('p1', at(14), [ent('bp', [set(60, 10), set(60, 10)])]),
    session('r1', at(21), [ent('bp', [set(62.5, 8), set(60, 10)])]),
    session('r2', at(23), [ent('sq', [set(80, 6), set(80, 6)])]),
    session('r3', at(26), [{ id: 'bx', exId: 'box', targets: [], sets: [], cardio: { min: 20, done: true } }], { box: { plan: {} }, dayName: 'Boxtraining' }),
  ],
});
await appScenario(id(5, 'Wochenrückblick am Sonntag: erledigt/geplant, Boxen, Bestwert, nächste Woche; kein Gewicht; „Mehr anzeigen“; einmal pro Woche; „Ausblenden“'),
  (() => { const s = reviewState(); s.exercises.box = { id: 'box', name: 'Boxen', type: 'cardio', box: true }; return s; })(), '', async ({ page, view, stored, reload }) => {
    await page.waitForSelector('[data-code="COACH_WEEK_REVIEW"]');
    const card = view.locator('[data-code="COACH_WEEK_REVIEW"]');
    assert.equal(await card.getAttribute('data-week'), '2026-12-21');
    const t = await card.innerText();
    assert.match(t, /Training: 2 von 3 geplanten Einheiten · 1 extra/);
    assert.match(t, /Boxen: 1×/);
    assert.match(t, /Neuer Bestwert: Bankdrücken \(Langhantel\) 62,5 kg \(vorher 60 kg\)/);
    assert.match(t, /Nächste Woche: 3 Einheiten \(Mo, Mi, Fr\)/);
    assert.doesNotMatch(t, /Gewicht:|⚖️|89|90 kg/, 'kein Körpergewicht auf der Startseite');
    assert.equal(await card.locator('[data-review-more]').isHidden(), true, 'Details eingeklappt');
    await card.locator('[data-action="review-more"]').click();
    assert.equal(await card.locator('[data-review-more]').isVisible(), true);
    assert.equal(await card.locator('[data-action="review-more"]').innerText(), 'Weniger anzeigen');
    assert.match(await card.locator('[data-review-more]').innerText(), /Ausgelassen: Freitag/);
    assert.equal((await stored()).coachCards.review['2026-12-21'].shownOn, '2026-12-27');
    // Am Montag (erster Besuch danach) nicht noch einmal – einmal pro Woche.
    await page.clock.setFixedTime(new Date(MON)); await reload(); await page.waitForTimeout(300);
    assert.equal(await view.locator('[data-code="COACH_WEEK_REVIEW"]').count(), 0);
    // Ausblenden: neuer Sonntag-Zustand, sofort weg und bleibt weg.
    await page.clock.setFixedTime(new Date(SUN)); await reload(); await page.waitForSelector('[data-code="COACH_WEEK_REVIEW"]');
    await view.locator('[data-action="review-dismiss"]').click(); await page.waitForTimeout(250);
    assert.equal(await view.locator('[data-code="COACH_WEEK_REVIEW"]').count(), 0);
    assert.equal((await stored()).coachCards.review['2026-12-21'].dismissed, true);
    await reload(); await page.waitForTimeout(300);
    assert.equal(await view.locator('[data-code="COACH_WEEK_REVIEW"]').count(), 0);
  }, ON({ fixedTime: SUN }));

await appScenario(id(6, 'Wochenrückblick beim ersten Öffnen nach Sonntag (Donnerstag → Vorwoche); Essen im Ziel, wenn erfasst'),
  baseState({ exercises: { ...EXS }, week: ['d1', null, null, null, null, null, null], days: [{ id: 'd1', name: 'Oberkörper', rest: false, items: [item('bp', 3)] }],
    sessions: [session('a', at(14), [ent('bp', [set(60, 10)])])],
    nutrition: { targets: { kcal: 2000, protein: 150, carbs: 200, fat: 70 }, log: [
      { id: 'n1', date: '2026-12-15', meal: 'lunch', items: [{ name: 'x', kcal: 2000, protein: 150, carbs: 200, fat: 70 }], factor: 1 },
      { id: 'n2', date: '2026-12-16', meal: 'lunch', items: [{ name: 'x', kcal: 1200, protein: 60, carbs: 100, fat: 40 }], factor: 1 }], favorites: [] } }), '', async ({ page, view }) => {
    await page.waitForSelector('[data-code="COACH_WEEK_REVIEW"]');
    const card = view.locator('[data-code="COACH_WEEK_REVIEW"]');
    assert.equal(await card.getAttribute('data-week'), '2026-12-14');
    const t = await card.innerText();
    assert.match(t, /Training: 1 von 1 geplanten Einheiten/);
    assert.match(t, /Essen: 1 von 2 erfassten Tagen im Kalorienziel/);
    assert.match(t, /Diese Woche: 1 Einheit \(Mo\)/);
  }, ON({ fixedTime: THU }));

// ======================================================================= Weniger Zeit heute =========================
const longDay = { id: 'd1', name: 'Ganzkörper', rest: false, items: [item('sq', 4), item('bp', 4), item('row', 3), item('lc', 3), item('cu', 3), item('ca', 3)] };
const startTraining = async (page, view) => {
  await page.evaluate(() => { location.hash = '#/training'; }); await page.waitForTimeout(300);
  await view.getByRole('button', { name: 'Training starten' }).first().click(); await page.waitForTimeout(400);
};
await appScenario(id(7, '„Weniger Zeit heute“: 20 Min → Hauptübungen bleiben, Zusatzübungen weg, angezeigt was gekürzt wird; Plan unverändert; Rückgängig'),
  baseState({ exercises: { ...EXS }, days: [longDay], week: ['d1', 'd1', 'd1', 'd1', 'd1', 'd1', 'd1'], sessions: [] }), '', async ({ page, view, sheet, stored }) => {
    await startTraining(page, view);
    await page.waitForSelector('[data-code="COACH_TIME"]');
    const est = Number(await view.locator('[data-code="COACH_TIME"]').getAttribute('data-estimate'));
    assert.ok(est >= 45, `Schätzung ${est}`);
    assert.equal(await view.locator('[data-code="COACH_TIME"] [data-time]').count(), [20, 30, 45].filter((b) => b + 5 <= est).length);
    await view.locator('[data-code="COACH_TIME"] [data-time="20"]').click();
    await sheet.locator('[data-dialog="coach-time"]').waitFor();
    const txt = await sheet.innerText();
    assert.match(txt, /Weglassen: .*Wadenheben Maschine/);
    assert.match(txt, /Dein Plan bleibt unverändert/);
    assert.equal((await stored()).active.entries.length, 6, 'vor Übernehmen nichts geändert');
    await sheet.locator('[data-action="time-apply"]').click(); await page.waitForTimeout(300);
    const st = await stored();
    const ids = st.active.entries.map((e) => e.exId);
    assert.ok(ids.includes('sq') && ids.includes('bp'), 'Hauptübungen bleiben');
    assert.ok(!ids.includes('ca') && !ids.includes('cu'), 'Zusatzübungen weg');
    assert.ok(st.active.entries.every((e) => e.sets.length >= 2));
    assert.deepEqual(st.days, [longDay], 'gespeicherter Plan unverändert');
    assert.match(await view.locator('[data-code="COACH_TIME_APPLIED"]').innerText(), /gekürzt auf ca\. 20 Min[\s\S]*Weggelassen:/);
    await view.locator('[data-action="time-undo"]').click(); await page.waitForTimeout(300);
    const back = await stored();
    assert.deepEqual(back.active.entries.map((e) => e.exId), ['sq', 'bp', 'row', 'lc', 'cu', 'ca']);
    assert.deepEqual(back.active.entries.map((e) => e.sets.length), [4, 4, 3, 3, 3, 3]);
    assert.equal(await view.locator('[data-code="COACH_TIME"]').count(), 1, 'wieder wählbar');
  }, ON());

await appScenario(id(8, '„Weniger Zeit“ nur vor dem ersten Satz; nicht bei kurzer Einheit'),
  baseState({ exercises: { ...EXS }, days: [{ id: 'd1', name: 'Kurz', rest: false, items: [item('bp', 2)] }], week: ['d1', 'd1', 'd1', 'd1', 'd1', 'd1', 'd1'], sessions: [] }), '', async ({ page, view }) => {
    await startTraining(page, view);
    await page.waitForSelector('[data-code="GUIDED"]');
    assert.equal(await view.locator('[data-code="COACH_TIME"]').count(), 0, 'passt in 20 Min');
  }, ON());

// ======================================================================= Stillstand an der Übung ===================
const stagState = (hist, dayItems = [item('bp', 3, 8)], extra = {}) => baseState({ exercises: { ...EXS, ...(extra.exercises || {}) }, days: [{ id: 'd1', name: 'Brust', rest: false, items: dayItems }],
  week: ['d1', 'd1', 'd1', 'd1', 'd1', 'd1', 'd1'], sessions: hist.map((sets, k) => session(`h${k}`, at(1 + k * 3), [ent('bp', sets)])), ...extra.over });
const same3 = [0, 1, 2].map(() => [set(60, 8), set(60, 8), set(60, 8)]);
await appScenario(id(9, 'Stillstand (3× 60 kg × 8) → an der Übung „Heute 10–12 Wiederholungen“; Übernehmen ändert nur die heutige Einheit'),
  stagState(same3), '', async ({ page, view, stored }) => {
    await startTraining(page, view);
    await page.waitForSelector('[data-code="COACH_STAGNATION"]');
    const hint = view.locator('[data-code="COACH_STAGNATION"]');
    assert.equal(await hint.getAttribute('data-kind'), 'reps');
    assert.match(await hint.innerText(), /Heute 10–12 Wiederholungen[\s\S]*Seit 3 Einheiten gleich \(60 kg × 8 Wdh\.\)/);
    assert.equal(await view.locator('[data-code="COACH_STAGNATION"]').count(), 1, 'genau ein Vorschlag');
    await hint.locator('[data-action="stag-accept"]').click(); await page.waitForTimeout(300);
    const st = await stored();
    assert.equal(st.active.entries[0].plan.reps, '10–12');
    assert.deepEqual(st.days[0].items[0].targets, [8, 8, 8], 'Plan unverändert');
    assert.equal(st.coachCards.stag.bp.choice, 'accept');
    assert.match(await view.locator('[data-code="PLAN_LINE"]').innerText(), /10–12 Wdh\./);
    assert.equal(await view.locator('[data-code="COACH_STAGNATION"]').count(), 0);
    assert.match(await view.locator('[data-code="COACH_STAG_APPLIED"]').innerText(), /nur heute/);
  }, ON());

await appScenario(id(10, 'Stillstand seit 5 Einheiten → Variante aus dem Katalog (nur heute); Überspringen ändert nichts und fragt 14 Tage nicht erneut'),
  stagState([0, 1, 2, 3, 4].map(() => [set(60, 8), set(60, 8), set(60, 8)])), '', async ({ page, view, stored, reload }) => {
    await startTraining(page, view);
    await page.waitForSelector('[data-code="COACH_STAGNATION"]');
    assert.equal(await view.locator('[data-code="COACH_STAGNATION"]').getAttribute('data-kind'), 'swap');
    assert.match(await view.locator('[data-code="COACH_STAGNATION"]').innerText(), /statt dieser Übung/);
    const before = JSON.stringify((await stored()).active.entries);
    await view.locator('[data-action="stag-skip"]').click(); await page.waitForTimeout(300);
    const st = await stored();
    assert.equal(JSON.stringify(st.active.entries), before, 'Überspringen ändert die Einheit nicht');
    assert.equal(st.coachCards.stag.bp.choice, 'skip');
    assert.equal(await view.locator('[data-code="COACH_STAGNATION"]').count(), 0);
    await reload(); await page.waitForTimeout(300);
    assert.equal(await view.locator('[data-code="COACH_STAGNATION"]').count(), 0, 'nach Neuladen nicht erneut');
  }, ON());

await appScenario(id(11, 'Variante übernehmen: Übung heute getauscht (gleiche Satzzahl), Plan bleibt'),
  stagState([0, 1, 2, 3, 4].map(() => [set(60, 8), set(60, 8), set(60, 8)])), '', async ({ page, view, stored }) => {
    await startTraining(page, view);
    await page.waitForSelector('[data-code="COACH_STAGNATION"]');
    await view.locator('[data-action="stag-accept"]').click(); await page.waitForTimeout(300);
    const st = await stored();
    const e = st.active.entries[0];
    assert.notEqual(e.exId, 'bp');
    assert.ok(['bench_press_dumbbell', 'chest_press_machine_flat'].includes(st.exercises[e.exId].exerciseId));
    assert.equal(e.sets.length, 3);
    assert.equal(st.days[0].items[0].exId, 'bp', 'Plan unverändert');
  }, ON());

await appScenario(id(12, 'RIR immer 0 → „Heute 2 statt 3 Sätze“; Übernehmen entfernt einen offenen Satz'),
  stagState([[set(65, 8, 0), set(65, 7, 0), set(65, 6, 0)], [set(62.5, 8, 0), set(62.5, 8, 0), set(62.5, 7, 0)], [set(60, 8, 0), set(60, 8, 0), set(60, 8, 0)]]), '', async ({ page, view, stored }) => {
    await startTraining(page, view);
    await page.waitForSelector('[data-code="COACH_STAGNATION"]');
    assert.equal(await view.locator('[data-code="COACH_STAGNATION"]').getAttribute('data-kind'), 'reduce');
    assert.match(await view.locator('[data-code="COACH_STAGNATION"]').innerText(), /Heute 2 statt 3 Sätze/);
    await view.locator('[data-action="stag-accept"]').click(); await page.waitForTimeout(300);
    const e = (await stored()).active.entries[0];
    assert.equal(e.sets.length, 2); assert.equal(e.plan.sets, 2); assert.equal(e.plan.rir, '1–2');
  }, ON());

await appScenario(id(13, 'Kein Stillstand-Vorschlag bei Fortschritt'),
  stagState([[set(62.5, 8)], [set(60, 8)], [set(60, 8)]]), '', async ({ page, view }) => {
    await startTraining(page, view);
    await page.waitForSelector('[data-code="GUIDED"]');
    assert.equal(await view.locator('[data-code="COACH_STAGNATION"]').count(), 0, 'Fortschritt');
  }, ON());
await appScenario(id(14, 'Kein Stillstand-Vorschlag bei Schmerz-Rückmeldung zur Übung'),
  stagState(same3, undefined, { exercises: { bp: { ...EXS.bp, feedback: { v: 'down', reason: 'pain' } } } }), '', async ({ page, view }) => {
    await startTraining(page, view);
    await page.waitForTimeout(500);
    assert.equal(await view.locator('[data-code="COACH_STAGNATION"]').count(), 0);
  }, ON());
await appScenario(id(15, 'Schalter aus: kein Stillstand-Vorschlag, keine Zeitauswahl'),
  stagState(same3, [item('sq', 4), item('bp', 4), item('row', 3), item('lc', 3), item('cu', 3), item('ca', 3)]), '', async ({ page, view }) => {
    await startTraining(page, view);
    await page.waitForSelector('[data-code="GUIDED"]');
    assert.equal(await view.locator('[data-code="COACH_STAGNATION"], [data-code="COACH_TIME"]').count(), 0);
  }, { integration: true });

// ======================================================================= Sicherheit ================================
const EMERGENCY = { schemaVersion: 3, checkId: 'fx-emergency', emergencySigns: 'yes', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' };
await appScenario(id(16, 'Sicherheitsmeldung: keine Startkarten; im laufenden Training verschwinden Zeitauswahl und Stillstand-Vorschlag'),
  stagState(same3, [item('bp', 4, 8), item('sq', 4), item('row', 3), item('lc', 3), item('cu', 3), item('ca', 3)]), '', async ({ page, view }) => {
    await startTraining(page, view);
    await page.waitForSelector('[data-code="COACH_STAGNATION"]');
    assert.equal(await view.locator('[data-code="COACH_TIME"]').count(), 1);
    await page.evaluate(async (c) => { const S = await import('/js/store.js'); S.state.safetyCheck = c; S.save(); }, EMERGENCY);
    await page.evaluate(() => { location.hash = '#/'; }); await page.waitForTimeout(200);
    await page.evaluate(() => { location.hash = '#/training'; }); await page.waitForTimeout(400);
    assert.equal(await view.locator('[data-code="COACH_STAGNATION"], [data-code="COACH_TIME"]').count(), 0);
  }, ON());
await appScenario(id(17, 'Sicherheitsmeldung: keine Karte „verpasst“ auf der Startseite'),
  missedState({ safetyCheck: EMERGENCY }), '', async ({ page, view }) => {
    await page.waitForTimeout(600);
    assert.equal(await view.locator('[data-code="COACH_MISSED"], [data-code="COACH_WEEK_REVIEW"]').count(), 0);
  }, ON({ fixedTime: THU }));

// ======================================================================= Produktivprofil ===========================
// Alle Werte aus release/prod-flags.json (wie tests/ui/prod-smoke.ui.mjs): Coach im Kontext ist dort aktiv.
const PROFILE = JSON.parse(readFileSync(new URL('../../release/prod-flags.json', import.meta.url), 'utf8'));
const OPT = { 'js/p02-dev-config.js': 'p02', 'js/p7-dev-config.js': 'p7', 'js/n1-dev-config.js': 'n1', 'js/n2-dev-config.js': 'n2', 'js/p1-dev-config.js': 'p1', 'js/p6-dev-config.js': 'p6', 'js/beta-config.js': 'beta' };
const PROD = {};
for (const [file, vals] of Object.entries(PROFILE)) {
  if (file.startsWith('_')) continue;
  const v = Object.fromEntries(Object.entries(vals).filter(([k]) => !k.startsWith('_')));
  if (file === 'js/safety-dev-config.js') PROD.integration = v.SAFETY_STORE_INTEGRATION === true; else PROD[OPT[file]] = v;
}
assert.equal(PROD.n2.AZM_COACH_UI, true);
await appScenario(id(19, 'Produktivprofil: Zeitauswahl und Stillstand-Vorschlag im geführten Training, Wochenrückblick/verpasst auf Start; keine Seitenfehler'),
  { ...missedState(), days: [{ id: 'd1', name: 'Oberkörper', rest: false, items: [item('bp', 4, 8), item('sq', 4), item('row', 3), item('lc', 3), item('cu', 3), item('ca', 3)] }, { id: 'd2', name: 'Beine', rest: false, items: [item('sq', 3)] }],
    sessions: [...same3.map((sets, k) => session(`h${k}`, at(8 + k * 4), [ent('bp', sets)]))] }, '', async ({ page, view, consoleErrors }) => {
    await page.waitForSelector('[data-code="COACH_WEEK_REVIEW"]');
    assert.match(await view.locator('[data-code="COACH_MISSED"]').innerText(), /Dienstag verpasst/);
    await page.evaluate(() => { location.hash = '#/training'; }); await page.waitForTimeout(300);
    await view.getByRole('button', { name: /Oberkörper\s*6 Übungen/ }).click(); await page.waitForTimeout(500);
    // Produktiv: erst „Wie fühlst du dich heute?“ (Trainingsengine) – überspringen.
    const skip = page.locator('#sheet [data-action="azm-pre-steps-skip"]');
    if (await skip.count()) { await skip.click(); await page.waitForTimeout(500); }
    await page.waitForSelector('[data-code="COACH_STAGNATION"]');
    assert.equal(await view.locator('[data-code="COACH_TIME"]').count(), 1);
    assert.deepEqual(consoleErrors.filter((x) => !/favicon|Failed to load resource/.test(x)), []);
  }, { ...PROD, fixedTime: THU });

process.exit(await finish() ? 1 : 0);
