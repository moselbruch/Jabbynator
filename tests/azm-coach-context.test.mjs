// AZM 2.0 Coach im Kontext: Stillstand, „Weniger Zeit heute“, verpasste Einheit, Wochenrückblick, der EINE Plan in week.js.
// Reine Logik (js/azm-coach/*), deterministisch, ohne DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as CO from '../js/azm-coach/index.js';

const sess = (w, r, rir = null, n = 3) => ({ sets: Array.from({ length: n }, () => ({ w, r, rir })) });

// ───────────── Stillstand ─────────────
test('CTX-STAG-01 gleiche Last und Wdh. in 3 Einheiten = Stillstand; Fortschritt oder zu wenig Verlauf = kein Stillstand', () => {
  assert.deepEqual({ ...CO.detectStagnation([sess(60, 8), sess(60, 8), sess(60, 8)]) }, { stagnant: true, reason: 'same_load_reps', sessions: 3, w: 60, r: 8 });
  assert.equal(CO.detectStagnation([sess(60, 8), sess(60, 8)]).stagnant, false, 'nur 2 Einheiten');
  assert.equal(CO.detectStagnation([sess(62.5, 8), sess(60, 8), sess(60, 8)]).stagnant, false, 'neueste Einheit schwerer');
  assert.equal(CO.detectStagnation([sess(60, 9), sess(60, 8), sess(60, 8)]).stagnant, false, 'mehr Wdh.');
  assert.equal(CO.detectStagnation([sess(60, 8), sess(60, 8), sess(60, 8), sess(60, 8), sess(57.5, 8)]).sessions, 4);
  assert.equal(CO.detectStagnation([]).stagnant, false);
  assert.equal(CO.detectStagnation([{ sets: [] }, { sets: [] }, { sets: [] }]).stagnant, false, 'ohne erledigte Sätze');
});

test('CTX-STAG-02 RIR durchgehend 0 = Stillstand (rir_zero), auch bei steigender Last; fehlende RIR zählt nicht', () => {
  const r = CO.detectStagnation([sess(65, 8, 0), sess(62.5, 8, 0), sess(60, 8, 0)]);
  assert.equal(r.stagnant, true); assert.equal(r.reason, 'rir_zero');
  assert.equal(CO.detectStagnation([sess(65, 8, 0), sess(62.5, 8, 1), sess(60, 8, 0)]).stagnant, false);
  assert.equal(CO.detectStagnation([sess(65, 8, null), sess(62.5, 8, null), sess(60, 8, null)]).stagnant, false);
});

test('CTX-STAG-03 genau EIN Vorschlag: Wdh.-Bereich wechseln, ab 5 Einheiten Variante, RIR 0 → weniger Sätze; nie mehr Last', () => {
  const st3 = CO.detectStagnation([sess(60, 10), sess(60, 10), sess(60, 10)]);
  const a = /** @type {any} */ (CO.stagnationSuggestion({ stagnation: st3, plannedReps: '8–12', plannedSets: 3 }));
  assert.equal(a.kind, 'reps'); assert.deepEqual(a.toReps, [6, 8]); assert.match(a.title, /6–8 Wiederholungen/);
  const low = /** @type {any} */ (CO.stagnationSuggestion({ stagnation: CO.detectStagnation([sess(80, 5), sess(80, 5), sess(80, 5)]), plannedReps: '5', plannedSets: 4 }));
  assert.deepEqual(low.toReps, [10, 12]);
  const variant = { name: 'Kurzhantel-Bankdrücken', exerciseId: 'bench_press_dumbbell' };
  assert.equal(/** @type {any} */ (CO.stagnationSuggestion({ stagnation: st3, plannedReps: '8–12', plannedSets: 3, variant })).kind, 'reps', 'erst Wdh. wechseln');
  const st5 = CO.detectStagnation([sess(60, 10), sess(60, 10), sess(60, 10), sess(60, 10), sess(60, 10)]);
  const sw = /** @type {any} */ (CO.stagnationSuggestion({ stagnation: st5, plannedReps: '8–12', plannedSets: 3, variant }));
  assert.equal(sw.kind, 'swap'); assert.equal(sw.variant.name, 'Kurzhantel-Bankdrücken');
  assert.equal(/** @type {any} */ (CO.stagnationSuggestion({ stagnation: st3, plannedReps: '8–12', plannedSets: 3, variant, lastChoice: { kind: 'reps', choice: 'accept' }, daysSinceChoice: 20 })).kind, 'swap', 'Wdh.-Wechsel schon probiert');
  const z = /** @type {any} */ (CO.stagnationSuggestion({ stagnation: CO.detectStagnation([sess(65, 8, 0), sess(62.5, 8, 0), sess(60, 8, 0)]), plannedReps: '8–12', plannedSets: 4, variant }));
  assert.equal(z.kind, 'reduce'); assert.equal(z.fromSets, 4); assert.equal(z.toSets, 3);
  for (const s of [a, low, sw, z]) assert.doesNotMatch(s.title + s.text, /\d+ kg (mehr|→)|steigern|erhöh/i, 'keine Laststeigerung');
});

test('CTX-STAG-04 kein Vorschlag bei Beschwerden, kurz nach einer Entscheidung oder ohne Stillstand; vorsichtige Tagesform nur „weniger“', () => {
  const st3 = CO.detectStagnation([sess(60, 10), sess(60, 10), sess(60, 10)]);
  assert.equal(CO.stagnationSuggestion({ stagnation: st3, plannedSets: 3, blocked: true }), null, 'Schmerz blockiert');
  assert.equal(CO.stagnationSuggestion({ stagnation: st3, plannedSets: 3, lastChoice: { kind: 'reps', choice: 'skip' }, daysSinceChoice: 3 }), null, 'gerade übersprungen');
  assert.ok(CO.stagnationSuggestion({ stagnation: st3, plannedSets: 3, lastChoice: { kind: 'reps', choice: 'skip' }, daysSinceChoice: 14 }));
  assert.equal(CO.stagnationSuggestion({ stagnation: CO.detectStagnation([sess(60, 10)]), plannedSets: 3 }), null);
  assert.equal(/** @type {any} */ (CO.stagnationSuggestion({ stagnation: st3, plannedReps: '8–12', plannedSets: 3, cautious: true })).kind, 'reduce');
  assert.equal(CO.stagnationSuggestion({ stagnation: CO.detectStagnation([sess(60, 8, 0, 2), sess(60, 8, 0, 2), sess(60, 8, 0, 2)]), plannedSets: 2 }), null, 'unter 2 Sätze nicht');
  assert.deepEqual(CO.parseReps('12/10/8'), [8, 12]); assert.equal(CO.parseReps(null), null);
});

// ───────────── Weniger Zeit heute ─────────────
const plan = [
  { key: 'a', name: 'Kniebeuge', role: 'main', sets: 4, restSec: 150 },
  { key: 'b', name: 'Bankdrücken', role: 'main', sets: 4, restSec: 150 },
  { key: 'c', name: 'Rudern', role: 'secondary', sets: 3, restSec: 120 },
  { key: 'd', name: 'Beinbeuger', role: 'secondary', sets: 3, restSec: 90 },
  { key: 'e', name: 'Bizepscurls', role: 'accessory', sets: 3, restSec: 60 },
  { key: 'f', name: 'Wadenheben', role: 'accessory', sets: 3, restSec: 60 },
];

test('CTX-TIME-01 Schätzung und deterministische Kürzung: Hauptübungen bleiben, Zusatzübungen zuerst', () => {
  const est = CO.estimateMinutes(plan);
  assert.equal(est, 45, `Schätzung ${est}`);
  for (const b of CO.TIME_OPTIONS) {
    const r = /** @type {any} */ (CO.shortenForTime(plan, b));
    assert.equal(r.ok, true);
    assert.ok(r.keep.some((k) => k.key === 'a') && r.keep.some((k) => k.key === 'b'), `${b}: Hauptübungen bleiben`);
    assert.ok(r.minutesAfter <= r.minutesBefore);
    assert.deepEqual(CO.shortenForTime(plan, b), r, 'deterministisch');
    if (r.fits) assert.ok(r.keep.reduce((a, k) => a + CO.itemSeconds({ ...plan.find((p) => p.key === k.key), sets: k.sets }), 0) <= b * 60);
    // Reihenfolge: eine Nebenübung fällt nie weg, solange eine Zusatzübung bleibt.
    const dropped = r.changes.filter((c) => c.kind === 'drop').map((c) => c.key);
    if (dropped.some((k) => ['c', 'd'].includes(k))) assert.ok(dropped.includes('e') && dropped.includes('f'), `${b}: Zusatz vor Neben`);
  }
  const r20 = /** @type {any} */ (CO.shortenForTime(plan, 20));
  assert.ok(r20.changes.some((c) => c.kind === 'drop' && c.key === 'f'));
  assert.ok(r20.changes.every((c) => c.kind !== 'drop' || !['a', 'b'].includes(c.key)));
  assert.ok(r20.keep.every((k) => k.sets >= 2), 'nie unter 2 Sätze');
  const r30 = /** @type {any} */ (CO.shortenForTime(plan, 30));
  assert.ok(r30.keep.length > r20.keep.length, 'mehr Zeit = mehr bleibt');
  assert.equal(/** @type {any} */ (CO.shortenForTime(plan, 45)).fits, true);
  assert.equal(/** @type {any} */ (CO.shortenForTime(plan, 120)).code, 'FITS_ALREADY');
});

test('CTX-TIME-02 Rollen aus dem Bewegungsmuster; ohne Hauptübung bleibt die erste; ungültige Eingaben', () => {
  assert.equal(CO.roleOfPattern('knee_dominant'), 'main');
  assert.equal(CO.roleOfPattern('elbow_flexion'), 'accessory');
  assert.equal(CO.roleOfPattern('knee_flexion'), 'secondary');
  assert.equal(CO.roleOfPattern(null), null);
  const r = /** @type {any} */ (CO.shortenForTime([{ key: 'x', name: 'X', role: 'accessory', sets: 5, restSec: 120 }, { key: 'y', name: 'Y', role: 'accessory', sets: 5, restSec: 120 }], 10));
  assert.ok(r.keep.some((k) => k.key === 'x'), 'erste Übung bleibt');
  assert.equal(CO.shortenForTime([], 20).ok, false);
  assert.equal(CO.shortenForTime(plan, 0).ok, false);
  const c = /** @type {any} */ (CO.shortenForTime([{ key: 'm', name: 'M', role: 'main', sets: 3 }, { key: 'z', name: 'Cardio', role: 'accessory', sets: 1, cardioMin: 25 }], 20));
  assert.ok(c.changes.some((x) => x.key === 'z' && x.kind === 'drop'), 'Cardio als Zusatz weg');
});

// ───────────── Verpasste Einheit ─────────────
// 2026-12-21 = Montag
const wk = (planned, done = [], extra = 7) => Array.from({ length: 7 + extra }, (_, k) => {
  const d = CO.addDays('2026-12-21', k);
  return { date: d, planned: planned[k] ? { id: planned[k], name: `Einheit ${planned[k]}` } : null, done: done.includes(d) };
});

test('CTX-MISS-01 verpasste Einheit dieser Woche: heute frei → heute; sonst nächster freier Tag', () => {
  // Mo, Di, Fr geplant; Mo erledigt; heute Do (frei)
  const days = wk({ 0: 'A', 1: 'B', 4: 'C' }, ['2026-12-21']);
  const r = /** @type {any} */ (CO.missedSession({ asOf: '2026-12-24', days, lastSessionDate: '2026-12-21' }));
  assert.equal(r.date, '2026-12-22'); assert.equal(r.planned.id, 'B'); assert.equal(r.today, true); assert.equal(r.nextFree, '2026-12-26');
  // Heute (Fr) ist selbst geplant → nur ein freier Tag danach
  const r2 = /** @type {any} */ (CO.missedSession({ asOf: '2026-12-25', days, lastSessionDate: '2026-12-21' }));
  assert.equal(r2.today, false); assert.equal(r2.nextFree, '2026-12-26');
});

test('CTX-MISS-02 nichts anbieten: ausgeblendet, erledigt, letzte Woche, lange nicht trainiert, kein freier Tag', () => {
  const days = wk({ 0: 'A', 1: 'B' }, ['2026-12-21']);
  assert.equal(CO.missedSession({ asOf: '2026-12-24', days, lastSessionDate: '2026-12-21', dismissed: ['2026-12-22'] }), null);
  assert.equal(CO.missedSession({ asOf: '2026-12-24', days: wk({ 0: 'A', 1: 'B' }, ['2026-12-21', '2026-12-22']), lastSessionDate: '2026-12-22' }), null);
  assert.equal(CO.missedSession({ asOf: '2026-12-21', days, lastSessionDate: '2026-12-20' }), null, 'Montag: nichts aus der Vorwoche');
  assert.equal(CO.missedSession({ asOf: '2026-12-24', days, lastSessionDate: '2026-11-30' }), null, 'nicht mehr aktiv');
  assert.equal(CO.missedSession({ asOf: '2026-12-24', days, lastSessionDate: null }), null);
  const full = wk({ 0: 'A', 1: 'A', 2: 'A', 3: 'A', 4: 'A', 5: 'A', 6: 'A', 7: 'A', 8: 'A', 9: 'A', 10: 'A', 11: 'A', 12: 'A', 13: 'A' }, ['2026-12-21']);
  assert.equal(CO.missedSession({ asOf: '2026-12-24', days: full, lastSessionDate: '2026-12-21' }), null, 'kein freier Tag');
});

// ───────────── Wochenrückblick ─────────────
test('CTX-REV-01 fällige Woche: Sonntag = laufende Woche, sonst die davor; einmal pro Woche, ausblendbar', () => {
  assert.deepEqual(CO.reviewWeek('2026-12-27'), { weekStart: '2026-12-21', weekEnd: '2026-12-27', current: true });
  assert.deepEqual(CO.reviewWeek('2026-12-28'), { weekStart: '2026-12-21', weekEnd: '2026-12-27', current: false });
  assert.deepEqual(CO.reviewWeek('2026-12-24'), { weekStart: '2026-12-14', weekEnd: '2026-12-20', current: false });
  assert.deepEqual(CO.reviewDue('2026-12-27', null), { show: true, firstShow: true });
  assert.deepEqual(CO.reviewDue('2026-12-27', { shownOn: '2026-12-27' }), { show: true, firstShow: false });
  assert.deepEqual(CO.reviewDue('2026-12-28', { shownOn: '2026-12-27' }), { show: false, firstShow: false });
  assert.deepEqual(CO.reviewDue('2026-12-27', { shownOn: '2026-12-27', dismissed: true }), { show: false, firstShow: false });
});

test('CTX-REV-02 Inhalt: erledigt/geplant, Boxen, Volumen-Trend, bester Satz, Bestwert, Essen im Ziel, nächste Woche', () => {
  const S = (date, sets, box = false) => ({ date, box, sets });
  const r = /** @type {any} */ (CO.weeklyReview({
    weekStart: '2026-12-14', asOf: '2026-12-21',
    planned: [{ date: '2026-12-14', name: 'A' }, { date: '2026-12-16', name: 'B' }, { date: '2026-12-18', name: 'C' }],
    sessions: [
      S('2026-12-07', [{ exId: 'bp', name: 'Bankdrücken', w: 60, r: 10 }, { exId: 'bp', name: 'Bankdrücken', w: 60, r: 10 }]),
      S('2026-12-14', [{ exId: 'bp', name: 'Bankdrücken', w: 65, r: 8 }, { exId: 'bp', name: 'Bankdrücken', w: 60, r: 10 }]),
      S('2026-12-16', [{ exId: 'sq', name: 'Kniebeuge', w: 80, r: 5 }]),
      S('2026-12-19', [], true),
    ],
    nutrition: { days: [{ date: '2026-12-14', kcal: 2500 }, { date: '2026-12-15', kcal: 2000 }, { date: '2026-12-16', kcal: 2650 }, { date: '2026-12-22', kcal: 2500 }], targetKcal: 2500 },
    nextWeek: [{ date: '2026-12-21', name: 'A' }, { date: '2026-12-23', name: 'B' }, { date: '2026-12-30', name: 'X' }],
  }));
  assert.equal(r.ok, true);
  assert.equal(r.sessions.done, 3); assert.equal(r.sessions.planned, 3); assert.equal(r.sessions.plannedDone, 2); assert.equal(r.sessions.boxing, 1);
  assert.deepEqual([...r.sessions.missed], ['2026-12-18']);
  assert.equal(r.volume.kg, 65 * 8 + 600 + 400); assert.equal(r.volume.prevKg, 1200); assert.equal(r.volume.trend, 'up');
  assert.equal(r.best.name, 'Kniebeuge');
  assert.deepEqual(r.prs.map((p) => [p.name, p.w, p.prev]), [['Bankdrücken', 65, 60]]);
  assert.deepEqual({ ...r.nutrition }, { loggedDays: 3, inTarget: 2, targetKcal: 2500 });
  assert.deepEqual(r.next.map((x) => x.date), ['2026-12-21', '2026-12-23']);
  assert.equal(r.hasData, true);
  const empty = /** @type {any} */ (CO.weeklyReview({ weekStart: '2026-12-14', sessions: [], planned: [] }));
  assert.equal(empty.hasData, false); assert.equal(empty.volume.trend, 'unknown'); assert.equal(empty.nutrition, null);
  assert.equal(CO.weeklyReview({ weekStart: 'x' }).ok, false);
});

// ───────────── Der EINE Plan in week.js ─────────────
const NUT = { profile: { sex: 'male', age: 30, height: 180, weight: 80 }, safety: { flags: {}, access: { integration: true, notice: null, tech: null, profile: { state: 'none' } } } };
test('CTX-WEEK-01 ohne Engine-Plan zählt der eigene Plan (Trainingstage wie im Essen-Tab); Engine-Plan hat Vorrang', () => {
  const w = /** @type {any} */ (CO.buildJointWeek({ coachGoal: 'general_fitness', energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.6 }, nutrition: NUT,
    training: { customDays: [{ weekday: 0, name: 'Brust' }, { weekday: 3, name: 'Beine' }] } }));
  assert.equal(w.ok, true); assert.equal(w.training.source, 'custom_plan'); assert.equal(w.training.engine, false); assert.equal(w.training.ok, true);
  assert.deepEqual(w.days.map((d) => d.training.kind), ['strength_only', 'rest', 'rest', 'strength_only', 'rest', 'rest', 'rest']);
  assert.equal(w.days[3].training.sessions[0].name, 'Beine');
  assert.equal(w.summary.source, 'app_plan');
  const none = /** @type {any} */ (CO.buildJointWeek({ coachGoal: 'general_fitness', energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.6 }, nutrition: NUT, training: {} }));
  assert.equal(none.training.source, 'none'); assert.equal(none.days[0].training.kind, 'none');
  assert.equal(CO.customPlanSource([]), null);
});
