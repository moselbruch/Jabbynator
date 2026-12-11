// Phase 4.1: AZM-Trainingsvalidator (js/training-validator.js + Kopie in der Edge Function), Nachbearbeitung der App
// (normalize/fitPlan/processPlan) und der Korrekturversuch des Servers. Nur synthetische Pläne, keine echten KI-Aufrufe.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import './setup/dom.mjs';
import { mod, call, reset, anthropic, supa } from './setup/edge.mjs';
import { adult } from './fixtures.mjs';
import { planFor } from './setup/fakes/anthropic.mjs';

const TV = await import('../js/training-validator.js');
const CAT = await import('../js/catalog.js');
const AI = await import('../js/aiplan.js');
const S = await import('../js/store.js');

const WEEK = TV.PLAN_WEEKDAYS;
const ex = (name, over = {}) => ({ name, type: 'weight', targets: ['12', '10', '8'], rest_seconds: 90, note: '', ...over });
const plan = (byDay) => ({ name: 'Synthetisch', summary: '', tips: '', days: WEEK.map((weekday) => (byDay[weekday]
  ? { weekday, rest: false, name: 'Training', exercises: byDay[weekday] } : { weekday, rest: true, name: 'Ruhetag', exercises: [] })) });
const ctx = (over = {}) => ({ days: ['Montag', 'Mittwoch', 'Freitag'], cardio: 'none', have: null, exclusions: [], disliked: [], catalog: CAT.VALIDATOR_CATALOG, ...over });
const codes = (r) => r.errors.map((e) => e.code);
const wcodes = (r) => r.warnings.map((e) => e.code);
const clone = (x) => JSON.parse(JSON.stringify(x));

// Synthetische Beispielpläne (auch im Bericht verwendet)
export const FULLBODY = plan({
  Montag: [ex('Kniebeugen (Langhantel)'), ex('Bankdrücken (Langhantel)'), ex('Latzug, breiter Griff'), ex('Plank', { type: 'reps', targets: ['30 Sek', '30 Sek'] })],
  Mittwoch: [ex('Beinpresse'), ex('Schulterpresse'), ex('Kabelrudern sitzend'), ex('Crunches', { type: 'reps', targets: ['15-20', '15-20', '15-20'] })],
  Freitag: [ex('Rumänisches Kreuzheben'), ex('Kurzhantel-Bankdrücken'), ex('Klimmzüge', { type: 'reps', targets: ['8', '8', '6'] }), ex('Laufband', { type: 'cardio', targets: ['20-30 Min'] })],
});
export const SPLIT = plan({
  Montag: [ex('Bankdrücken (Langhantel)'), ex('Schrägbankdrücken (Kurzhanteln)'), ex('Kurzhantel-Curls')],
  Dienstag: [ex('Latzug, breiter Griff'), ex('Kabelrudern sitzend'), ex('Trizepsdrücken am Kabel')],
  Mittwoch: [ex('Kniebeugen (Langhantel)'), ex('Beinbeuger liegend'), ex('Wadenheben Maschine'), ex('Beinheben', { type: 'reps', targets: ['15-20', '15-20'] })],
  Freitag: [ex('Schulterpresse'), ex('Seitheben an der Maschine'), ex('Face Pulls')],
  Samstag: [ex('Hammer Curls'), ex('French Press'), ex('Fahrrad-Ergometer', { type: 'cardio', targets: ['20-30 Min'], rest_seconds: 0 })],
});
const SPLIT_DAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Freitag', 'Samstag'];

// ---------- Gleichheit App/Server ----------
test('Validator: App- und Server-Fassung sind nach Entfernen der Typen gleich', () => {
  const B = '// ==== AZM-Trainingsvalidator – BEGIN ====', E = '// ==== AZM-Trainingsvalidator – END ====';
  const cut = (s) => s.slice(s.indexOf(B), s.indexOf(E) + E.length);
  const js = cut(readFileSync(new URL('../js/training-validator.js', import.meta.url), 'utf8'));
  const ts = cut(readFileSync(new URL('../supabase/functions/generate-plan/index.ts', import.meta.url), 'utf8'));
  assert.ok(js.length > 8000);
  const norm = (s) => s.replace(/\s+/g, '');
  assert.equal(norm(stripTypeScriptTypes(ts)), norm(js));
});
test('Katalog: Server-Kopie entspricht dem App-Katalog (Name, Art, Gruppe, Bereich, Ausstattung)', () => {
  assert.deepEqual(mod.AZM_CATALOG, CAT.VALIDATOR_CATALOG);
  assert.equal(CAT.VALIDATOR_CATALOG.length, 95);
});
test('App und Server liefern für dieselben Pläne dieselben Ergebnisse', () => {
  for (const [p, c] of [[FULLBODY, ctx({ cardio: 'after' })], [SPLIT, ctx({ days: SPLIT_DAYS, cardio: 'days' })], [plan({ Montag: [] }), ctx()], [{ days: 'x' }, ctx()]]) {
    assert.deepEqual(mod.validateTrainingPlan(clone(p), c), TV.validateTrainingPlan(clone(p), c));
  }
});

// ---------- gültige Pläne ----------
test('gültiger Ganzkörperplan (3 Tage, Studio) wird angenommen, Metriken ohne Bewertung', () => {
  const r = TV.validateTrainingPlan(FULLBODY, ctx({ cardio: 'after' }));
  assert.deepEqual(codes(r), []);
  assert.equal(r.ok, true);
  assert.equal(r.validatorVersion, 1);
  const m = r.metrics;
  assert.equal(m.trainingDays, 3); assert.equal(m.restDays, 4);
  assert.deepEqual(m.exercisesPerDay, { Montag: 4, Mittwoch: 4, Freitag: 4 });
  assert.deepEqual(m.workSetsPerDay, { Montag: 11, Mittwoch: 12, Freitag: 9 });
  assert.equal(m.workSetsPerWeek, 32);
  assert.deepEqual(m.repRange, { min: 6, max: 20 });
  assert.deepEqual(m.secondsRange, { min: 30, max: 30 });
  assert.deepEqual(m.cardioMinutesPerWeek, { min: 20, max: 30 });
  assert.deepEqual(m.restSeconds, { min: 90, max: 90 });
  assert.deepEqual(m.muscleGroups.beine, { days: ['Montag', 'Mittwoch', 'Freitag'], workSets: 9 });
  assert.equal(m.identifiedExercises, 12); assert.equal(m.unidentifiedExercises, 0);
  assert.equal(m.estimatedMinutesPerDay.Freitag, 45, '9 Sätze × 2,5 + 20 Min Cardio, auf 5 gerundet');
  assert.ok(m.uncertain.muscleGroups && m.uncertain.duration, 'unsichere Teile gekennzeichnet');
  assert.deepEqual(wcodes(r), ['TIME_TARGET_AS_REPS', 'TIME_TARGET_AS_REPS']);
});
test('gültiger 5er-Split wird angenommen', () => {
  const r = TV.validateTrainingPlan(SPLIT, ctx({ days: SPLIT_DAYS, cardio: 'days' }));
  assert.deepEqual(codes(r), []);
  assert.equal(r.metrics.trainingDays, 5);
  assert.equal(r.metrics.muscleGroups.arme.days.length, 3);
});

// ---------- Wochenstruktur ----------
const one = (mut, c = ctx()) => { const p = clone(FULLBODY); mut(p); return TV.validateTrainingPlan(p, c); };
test('fehlender Wochentag', () => { const r = one((p) => { p.days.splice(6, 1); }); assert.deepEqual(codes(r), ['DAYS_COUNT', 'WEEKDAY_MISSING']); assert.equal(r.errors[1].day, 'Sonntag'); });
test('doppelter Wochentag: beide Fassungen werden nicht still überschrieben', () => {
  const r = one((p) => { p.days[6] = { ...clone(p.days[0]), exercises: [ex('Beinpresse')] }; });
  assert.ok(codes(r).includes('WEEKDAY_DUPLICATE') && codes(r).includes('WEEKDAY_MISSING'));
  const n = AI._normalize((() => { const p = clone(FULLBODY); p.days[6] = { ...clone(p.days[0]) }; return p; })());
  assert.equal(n.days.filter((d) => d.weekday === 'Montag').length, 2, 'normalize behält beide Montage');
});
test('unbekannter Wochentag und kaputte Typen', () => {
  assert.ok(codes(one((p) => { p.days[0].weekday = 'Moontag'; })).includes('WEEKDAY_INVALID'));
  assert.deepEqual(codes(TV.validateTrainingPlan(null, ctx())), ['PLAN_INVALID_TYPE']);
  assert.deepEqual(codes(TV.validateTrainingPlan({ days: {} }, ctx())), ['DAYS_INVALID_TYPE']);
  assert.ok(codes(one((p) => { p.days[1] = 'Dienstag'; })).includes('DAY_INVALID_TYPE'));
  assert.ok(codes(one((p) => { p.days[0].rest = 'nein'; })).includes('REST_FLAG_INVALID'));
  assert.ok(codes(one((p) => { p.days[0].exercises = 'Bankdrücken'; })).includes('EXERCISES_INVALID_TYPE'));
});
test('falsche Trainingstage: nicht gewählter Tag trainiert, gewählter Tag fehlt', () => {
  const r = one((p) => { p.days[1] = { weekday: 'Dienstag', rest: false, name: 'X', exercises: [ex('Beinpresse')] }; p.days[4] = { weekday: 'Freitag', rest: true, name: 'Ruhetag', exercises: [] }; });
  assert.deepEqual(codes(r).sort(), ['TRAINING_DAY_MISSING', 'TRAINING_DAY_NOT_SELECTED']);
});
test('leerer Trainingstag ist ein Fehler (wird nicht mehr still zum Ruhetag)', () => {
  assert.deepEqual(codes(one((p) => { p.days[0].exercises = []; })), ['TRAINING_DAY_EMPTY']);
  const n = AI._normalize((() => { const p = clone(FULLBODY); p.days[0].exercises = []; return p; })());
  assert.equal(n.days[0].rest, false);
});
test('Übungen an einem Ruhetag', () => { assert.deepEqual(codes(one((p) => { p.days[1].exercises = [ex('Beinpresse')]; })), ['REST_DAY_HAS_EXERCISES']); });
test('Cardio-Option „Eigene Cardio-Einheiten“ erfindet keine Tage: Cardio-Tag außerhalb der Auswahl ist ein Fehler', () => {
  const r = one((p) => { p.days[6] = { weekday: 'Sonntag', rest: false, name: 'Cardio', exercises: [ex('Laufband', { type: 'cardio', targets: ['30 Min'] })] }; }, ctx({ cardio: 'days' }));
  assert.deepEqual(codes(r), ['TRAINING_DAY_NOT_SELECTED']);
  assert.match(readFileSync(new URL('../supabase/functions/generate-plan/index.ts', import.meta.url), 'utf8'), /days: "eigene Cardio-Einheiten einplanen, aber nur an den genannten Trainingstagen/);
});
test('Cardio-Wunsch: fehlt oder ungewollt → nur Hinweis', () => {
  assert.ok(wcodes(TV.validateTrainingPlan(SPLIT, ctx({ days: SPLIT_DAYS, cardio: 'none' }))).includes('CARDIO_NOT_REQUESTED'));
  assert.ok(wcodes(TV.validateTrainingPlan(plan({ Montag: [ex('Beinpresse')] }), ctx({ days: ['Montag'], cardio: 'after' }))).includes('CARDIO_WISH_MISSING'));
});

// ---------- Parameter ----------
test('Ziel-Formate: Zahl, Text, Bereich, Sekunden, Minuten', () => {
  assert.deepEqual(TV.parseTarget(12), { kind: 'reps', min: 12, max: 12 });
  assert.deepEqual(TV.parseTarget(' 12 '), { kind: 'reps', min: 12, max: 12 });
  assert.deepEqual(TV.parseTarget('15–20'), { kind: 'range', min: 15, max: 20 });
  assert.deepEqual(TV.parseTarget('30 Sek'), { kind: 'seconds', min: 30, max: 30 });
  assert.deepEqual(TV.parseTarget('20-30 Min'), { kind: 'minutes', min: 20, max: 30 });
});
const tgt = (targets, over = {}) => codes(one((p) => { p.days[0].exercises[1] = ex('Bankdrücken (Langhantel)', { targets, ...over }); }));
test('fehlende Wiederholungen', () => { assert.deepEqual(tgt([]), ['TARGETS_MISSING']); assert.deepEqual(tgt(undefined), ['TARGETS_MISSING']); });
test('0 oder negative Wiederholungen', () => { assert.deepEqual(tgt(['0']), ['TARGET_NOT_POSITIVE']); assert.deepEqual(tgt([-5]), ['TARGET_NOT_POSITIVE']); assert.deepEqual(tgt(['-8']), ['TARGET_NOT_POSITIVE']); });
test('ungültige Bereiche und nicht interpretierbare Werte', () => {
  assert.deepEqual(tgt(['20-15']), ['TARGET_RANGE_INVALID']);
  assert.deepEqual(tgt(['0-10']), ['TARGET_NOT_POSITIVE']);
  assert.deepEqual(tgt(['viele']), ['TARGET_INVALID']);
  assert.deepEqual(tgt(['AMRAP']), ['TARGET_INVALID']);
  assert.deepEqual(tgt([12.5]), ['TARGET_INVALID']);
  assert.deepEqual(tgt([NaN]), ['TARGET_NOT_FINITE']);
  assert.deepEqual(tgt([Infinity]), ['TARGET_NOT_FINITE']);
  assert.deepEqual(tgt([null]), ['TARGET_INVALID_TYPE']);
  assert.deepEqual(tgt(['500']), ['TARGET_OUT_OF_RANGE']);
  assert.deepEqual(tgt(['20 Min']), ['TARGET_INVALID'], 'Minuten nur bei Cardio');
});
test('ungültige Satzpause', () => {
  assert.deepEqual(tgt(['12'], { rest_seconds: undefined }), ['REST_INVALID']);
  assert.deepEqual(tgt(['12'], { rest_seconds: '90' }), ['REST_INVALID']);
  assert.deepEqual(tgt(['12'], { rest_seconds: NaN }), ['REST_INVALID']);
  assert.deepEqual(tgt(['12'], { rest_seconds: 10 }), ['REST_OUT_OF_RANGE']);
  assert.deepEqual(tgt(['12'], { rest_seconds: 900 }), ['REST_OUT_OF_RANGE']);
});
test('ungültiges Cardio', () => {
  const c = (targets) => codes(one((p) => { p.days[4].exercises[3] = ex('Laufband', { type: 'cardio', targets }); }));
  assert.deepEqual(c(['12']), ['CARDIO_TARGET_INVALID']);
  assert.deepEqual(c(['0 Min']), ['TARGET_NOT_POSITIVE']);
  assert.deepEqual(c(['400 Min']), ['TARGET_OUT_OF_RANGE']);
  assert.deepEqual(c([]), ['TARGETS_MISSING']);
});
test('falsche Typen, fehlende Namen, zu lange Listen und Namen', () => {
  assert.deepEqual(tgt(['12'], { type: 'kraft' }), ['EXERCISE_TYPE_INVALID']);
  assert.deepEqual(codes(one((p) => { p.days[0].exercises[0].name = '  '; })), ['EXERCISE_NAME_MISSING']);
  assert.deepEqual(codes(one((p) => { p.days[0].exercises[0] = 'Bankdrücken'; })), ['EXERCISE_INVALID_TYPE']);
  assert.ok(codes(one((p) => { p.days[0].exercises[0].name = 'x'.repeat(81); })).includes('EXERCISE_NAME_TOO_LONG'));
  assert.deepEqual(tgt(Array(9).fill('10')), ['TOO_MANY_SETS']);
  assert.ok(codes(one((p) => { p.days[0].exercises = Array.from({ length: 15 }, (_, i) => ex(`Übung ${i}`)); })).includes('TOO_MANY_EXERCISES'));
});
test('normalize() erfindet keine Werte mehr (keine Standard-Ziele, -Pausen, -Art, kein Kürzen)', () => {
  const p = clone(FULLBODY);
  delete p.days[0].exercises[0].targets; p.days[0].exercises[1].rest_seconds = 5; p.days[0].exercises[2].type = 'xx';
  p.days[2].exercises = Array.from({ length: 16 }, (_, i) => ex(`Übung ${i}`));
  const n = AI._normalize(p);
  assert.equal(n.days[0].exercises[0].targets, undefined);
  assert.equal(n.days[0].exercises[1].rest_seconds, 5);
  assert.equal(n.days[0].exercises[2].type, 'xx');
  assert.equal(n.days[2].exercises.length, 16);
  assert.deepEqual(codes(TV.validateTrainingPlan(n, ctx())).sort(), ['EXERCISE_TYPE_INVALID', 'REST_OUT_OF_RANGE', 'TARGETS_MISSING', 'TOO_MANY_EXERCISES']);
});

// ---------- Duplikate, Ausschlüsse, Namen ----------
test('doppelte Übung in einer Einheit (auch mit anderer Schreibweise)', () => {
  const r = one((p) => { p.days[0].exercises.push(ex(' bankdrücken  (langhantel) ')); });
  assert.deepEqual(codes(r), ['DUPLICATE_EXERCISE']);
});
test('verbindliche Ausschlüsse: exakt = Fehler, enthalten = möglicher Treffer (auch Fehler)', () => {
  assert.deepEqual(codes(TV.validateTrainingPlan(FULLBODY, ctx({ exclusions: ['Beinpresse'] }))), ['EXCLUDED_EXERCISE']);
  assert.deepEqual(codes(TV.validateTrainingPlan(FULLBODY, ctx({ exclusions: ['Klimmzüge Untergriff'] }))), ['EXCLUDED_POSSIBLE_MATCH']);
  assert.deepEqual(codes(TV.validateTrainingPlan(FULLBODY, ctx({ exclusions: ['Dips'] }))), [], 'kein Treffer');
});
test('👎 (gewöhnlich) ist nur ein Hinweis', () => {
  assert.deepEqual(wcodes(TV.validateTrainingPlan(SPLIT, ctx({ days: SPLIT_DAYS, cardio: 'days', disliked: ['Face Pulls'] }))), ['DISLIKED_EXERCISE']);
});
test('unbekannte Namen: nicht als sicher dargestellt – im Studio Sammelhinweis, zuhause je Übung', () => {
  const p = plan({ Montag: [ex('Bulgarian Split Squats'), ex('Liegestütze', { type: 'reps' })] });
  const gym = TV.validateTrainingPlan(p, ctx({ days: ['Montag'] }));
  assert.equal(gym.ok, true); assert.deepEqual(wcodes(gym), ['UNIDENTIFIED_EXERCISES']);
  assert.equal(gym.metrics.unidentifiedExercises, 1);
  assert.ok(!JSON.stringify(gym.metrics.muscleGroups).includes('Bulgarian'));
  const home = TV.validateTrainingPlan(p, ctx({ days: ['Montag'], have: ['db'] }));
  assert.equal(home.ok, true); assert.deepEqual(wcodes(home), ['UNVERIFIED_EQUIPMENT']);
});
test('Ausstattung: exakt erkannte Katalogübung ohne passende Geräte ist ein Fehler', () => {
  const r = TV.validateTrainingPlan(plan({ Montag: [ex('Latzug, breiter Griff'), ex('Arnold Press')] }), ctx({ days: ['Montag'], have: ['db'] }));
  assert.deepEqual(codes(r), ['EQUIPMENT_MISMATCH']);
});

// ---------- fitPlan (Nachbearbeitung der App) ----------
const fit = (p, c) => AI.processPlan(p, c);
test('Audit-Regression: KH-Seitheben wird NICHT mehr gegen Arnold Press getauscht', () => {
  const r = fit(plan({ Montag: [ex('KH-Seitheben'), ex('Arnold Press')] }), ctx({ days: ['Montag'], have: ['db'] }));
  assert.deepEqual(r.plan.days[0].exercises.map((x) => x.name), ['KH-Seitheben', 'Arnold Press']);
  assert.deepEqual(r.changes, []);
  assert.equal(r.check.ok, true);
  assert.deepEqual(wcodes(r.check), ['UNVERIFIED_EQUIPMENT'], 'als nicht geprüft markiert');
});
test('Audit-Regression: KH-Wadenheben wird NICHT mehr gegen Goblet Squats getauscht', () => {
  const r = fit(plan({ Montag: [ex('KH-Wadenheben'), ex('Ausfallschritte mit Kurzhanteln')] }), ctx({ days: ['Montag'], have: ['db'] }));
  assert.deepEqual(r.plan.days[0].exercises.map((x) => x.name), ['KH-Wadenheben', 'Ausfallschritte mit Kurzhanteln']);
  assert.deepEqual(r.changes, []);
});
test('Audit-Regression: Beinübungen mit Körpergewicht werden nicht mehr gestrichen', () => {
  const legs = [ex('Kniebeugen ohne Gewicht', { type: 'reps' }), ex('Ausfallschritte', { type: 'reps' }), ex('Wadenheben', { type: 'reps' }), ex('Glute Bridge', { type: 'reps' })];
  const r = fit(plan({ Montag: legs }), ctx({ days: ['Montag'], have: [] }));
  assert.equal(r.plan.days[0].exercises.length, 4);
  assert.deepEqual(r.unresolved, [], 'keine geratene Zuordnung');
  assert.equal(r.check.ok, true);
});
test('keine unscharfe Zuordnung: ähnlicher Name wird nicht getauscht, sondern als möglicher Ausschluss abgelehnt', () => {
  const r = fit(plan({ Montag: [ex('Beinpresse einbeinig')] }), ctx({ days: ['Montag'], exclusions: ['Beinpresse'] }));
  assert.deepEqual(r.changes, []); assert.deepEqual(r.unresolved, []);
  assert.equal(r.plan.days[0].exercises[0].name, 'Beinpresse einbeinig');
  assert.deepEqual(codes(r.check), ['EXCLUDED_POSSIBLE_MATCH']);
});
// GEÄNDERT in P0.1b.2: Automatischer Übungstausch ist Default-off (auto_substitution nicht freigegeben). Alt: Ausschluss
// „Latzug, breiter Griff“ wurde automatisch gegen „Klimmzüge“ getauscht (gleicher Bereich) und der Plan war gültig.
// Neu: kein Tausch; die Übung bleibt, wird als nicht aufgelöst gemeldet, und der Validator lehnt den Plan ab.
// Schmerz-/medizinische Ausschlüsse würden auch mit Freigabe nie automatisch ersetzt.
test('fitPlan tauscht ohne Freigabe nichts: ausgeschlossene Übung bleibt, Plan wird abgelehnt (P0.1b.2)', () => {
  const r = fit(plan({ Montag: [ex('Latzug, breiter Griff'), ex('Bankdrücken (Langhantel)')] }), ctx({ days: ['Montag'], exclusions: ['Latzug, breiter Griff'] }));
  assert.deepEqual(r.changes, []);
  assert.deepEqual(r.unresolved, [{ day: 'Montag', exercise: 'Latzug, breiter Griff', reason: 'excluded', blocked: 'SUBSTITUTION_NOT_RELEASED' }]);
  assert.equal(r.plan.days[0].exercises[0].name, 'Latzug, breiter Griff');
  assert.equal(r.check.ok, false);
  assert.equal(r.safety.allowed, false); assert.ok(r.safety.reasonCodes.includes('FEATURE_NOT_RELEASED'));
});
test('falsche Ersetzung gilt nicht als Erfolg: ohne sicheren Ersatz bleibt die Übung, der Plan wird abgelehnt', () => {
  const r = fit(plan({ Montag: [ex('Seitheben an der Maschine')] }), ctx({ days: ['Montag'], have: ['db'] }));
  assert.deepEqual(r.changes, []);
  // GEÄNDERT in P0.1b.2: zusätzliches Feld blocked (Grund, warum nicht getauscht wurde).
  assert.deepEqual(r.unresolved, [{ day: 'Montag', exercise: 'Seitheben an der Maschine', reason: 'equipment', blocked: 'SUBSTITUTION_NOT_RELEASED' }]);
  assert.equal(r.check.ok, false); assert.deepEqual(codes(r.check), ['EQUIPMENT_MISMATCH']);
  assert.equal(r.plan.days[0].exercises.length, 1, 'nichts stillschweigend gelöscht');
});
test('fitPlan tauscht nie in eine Übung, die schon in der Einheit ist (keine neuen Duplikate)', () => {
  const r = fit(plan({ Montag: [ex('Seitheben an der Maschine'), ex('Aufrechtes Rudern')] }), ctx({ days: ['Montag'], have: ['db', 'bb'] }));
  assert.deepEqual(r.changes, []); assert.equal(r.check.ok, false);
});
test('fehlerhafte Nachbearbeitung eines gültigen Plans wird erkannt (POSTPROCESS_INVALIDATED)', () => {
  const broken = (p) => { p.days[0].exercises.pop(); p.days[0].exercises = []; return { plan: p, changes: [], unresolved: [] }; };
  const r = AI.processPlan(FULLBODY, ctx({ cardio: 'after' }), broken);
  assert.equal(r.raw.ok, true);
  assert.equal(r.check.ok, false);
  assert.ok(codes(r.check).includes('POSTPROCESS_INVALIDATED'));
  const dup = (p) => { p.days[0].exercises.push(clone(p.days[0].exercises[0])); return { plan: p, changes: [], unresolved: [] }; };
  assert.ok(codes(AI.processPlan(FULLBODY, ctx({ cardio: 'after' }), dup).check).includes('POSTPROCESS_INVALIDATED'));
});
test('App-Kontext: Ausschlüsse aus 👎 (Schmerzen/Darf nicht) und gewöhnliche 👎 getrennt, Katalog wie Server', () => {
  S.state.exercises = {};
  const a = S.addExercise('Beinpresse', 'weight'); a.feedback = { v: 'down', reason: 'pain', at: 1 };
  const b = S.addExercise('Face Pulls', 'weight'); b.feedback = { v: 'down', reason: 'dislike', at: 1 };
  const c = AI.planContext({ days: ['Montag'], cardio: 'none' }, ['db']);
  assert.deepEqual(c.exclusions, ['Beinpresse']); assert.deepEqual(c.disliked, ['Face Pulls']);
  assert.deepEqual(c.have, ['db']); assert.equal(c.catalog, CAT.VALIDATOR_CATALOG);
  S.state.exercises = {};
});
test('Risikogruppen werden erkannt (für den Hinweis „nicht geprüft/sicher“)', () => {
  assert.deepEqual(AI.riskReasons({ age: 'u18', phase: 'pregnant', pains: ['knee'] }), ['unter 18', 'Schwangerschaft', 'Beschwerden']);
  assert.deepEqual(AI.riskReasons({ age: '30', phase: 'none', pains: [] }), []);
});

// ---------- Server: Validator nach der KI-Antwort und Korrekturversuch ----------
const reply = (p) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(p) }] });
const DAYS3 = ['Montag', 'Mittwoch', 'Freitag'];
const bad = () => { const p = planFor(DAYS3); p.days.pop(); return p; }; // Sonntag fehlt
describe_server();
function describe_server() {
  beforeEach(reset);
  // GEÄNDERT in P0.1b.1 (Safety-Gate, Default-off): Über den echten Handler erreicht keine Trainingsanfrage mehr die KI.
  //   Alt: gültige v2-Anfrage → 200, 1 KI-Aufruf, Nutzung 1.  Neu: 409 LEGACY_REVIEW_REQUIRED, 0 KI-Aufrufe, Nutzung 0.
  //   Grund: v2 ist kein vollständiges v3-Profil, Serverautorität/Policy/Feature fehlen (Auftrag P0.1b.1 „Default-off“).
  // Die Validator-/Korrekturlogik selbst bleibt unverändert und wird jetzt direkt über runTrainingRepairStep geprüft
  // (gleiche Funktion, die der Handler nach einem – derzeit unerreichbaren – freigegebenen Gate aufruft).
  test('Server: gültige v2-Anfrage wird vor der KI gesperrt (P0.1b.1) – kein Aufruf, nichts gezählt', async () => {
    const r = await call(adult());
    assert.equal(r.status, 409); assert.equal(r.json.code, 'LEGACY_REVIEW_REQUIRED');
    assert.equal(anthropic.calls.length, 0); assert.equal(supa.usage, 0);
  });
  /** Korrekturschritt mit Attrappen-KI. first = erste KI-Antwort; queue = Antworten für den Korrekturaufruf. */
  async function step({ body = adult(), first, queue = [], used = 0, isAdmin = false, started = Date.now(), gate = () => true } = {}) {
    const input = mod.validateTrainingRequest(body).input; const prompt = mod.buildTrainingPrompt(input, mod.assessSafety(input));
    const calls = [];
    const ask = async (content) => {
      calls.push(content); const r = queue.shift();
      if (r === 'kaputt') return { ok: false, res: new Response('{}', { status: 502 }) };
      return { ok: true, result: r ?? planFor(DAYS3) };
    };
    const out = await mod.runTrainingRepairStep({ ask, prompt, result: first, input, isAdmin, used, started, repairGate: gate });
    return { out, calls, prompt };
  }
  test('Server-Korrekturschritt: gültiger Plan → keine Korrektur, Prüfergebnis vorhanden', async () => {
    const { out, calls } = await step({ first: planFor(DAYS3) });
    assert.equal(out.check.ok, true); assert.equal(out.check.validatorVersion, 1); assert.equal(out.repaired, false);
    assert.equal(out.check.metrics.trainingDays, 3); assert.equal(calls.length, 0); assert.equal(out.extraCalls, 0);
    assert.equal(out.repairGateConsulted, false);
  });
  test('Server-Korrekturschritt: erfolgreicher Korrekturversuch → ein Zusatzaufruf, Fehler und Sicherheitsprofil im Korrekturauftrag', async () => {
    const b = adult(); b.profile.pains = ['knee']; b.exclusions = [{ name: 'Beinpresse', category: 'pain' }];
    const { out, calls, prompt } = await step({ body: b, first: bad(), queue: [planFor(DAYS3)] });
    assert.equal(out.check.ok, true); assert.equal(out.repaired, true); assert.equal(out.extraCalls, 1);
    const second = calls[0];
    assert.ok(second.startsWith(prompt), 'ursprünglicher Prompt unverändert enthalten');
    assert.match(second, /<sicherheitsprofil/); assert.match(second, /Beinpresse/); assert.match(second, /Knie/);
    assert.match(second, /WEEKDAY_MISSING \(Sonntag\)/);
    assert.match(second, /<zu_korrigierender_plan/);
  });
  test('Server-Korrekturschritt: fehlgeschlagene Korrektur → ungültig, höchstens EIN Korrekturversuch', async () => {
    const { out, calls } = await step({ first: bad(), queue: [bad(), planFor(DAYS3), planFor(DAYS3)] });
    assert.equal(out.check.ok, false); assert.equal(calls.length, 1); assert.equal(out.extraCalls, 1);
    assert.ok(out.check.errors.some((d) => d.code === 'WEEKDAY_MISSING'));
  });
  test('Server-Korrekturschritt: Korrektur liefert kein JSON → ungültig, keine weitere Runde', async () => {
    const { out, calls } = await step({ first: bad(), queue: ['kaputt'] });
    assert.equal(out.check.ok, false); assert.equal(calls.length, 1); assert.equal(out.repaired, false);
  });
  test('Server-Korrekturschritt: keine Korrektur, wenn das Tageslimit dafür nicht reicht (Admin ausgenommen)', async () => {
    let r = await step({ first: bad(), used: 29 });
    assert.equal(r.out.extraCalls, 0); assert.equal(r.calls.length, 0);
    r = await step({ first: bad(), used: 29, isAdmin: true });
    assert.equal(r.out.extraCalls, 1); assert.equal(r.out.check.ok, true);
  });
  test('Server-Korrekturschritt: keine Korrektur nach Ablauf des Zeitbudgets', async () => {
    const { out, calls } = await step({ first: bad(), started: Date.now() - mod.REPAIR_TIME_BUDGET_MS - 1000 });
    assert.equal(out.extraCalls, 0); assert.equal(calls.length, 0);
  });
  // NEU in P0.1b.1: Korrektur hat eine eigene Bindung und wird vor dem Aufruf erneut geprüft.
  test('Server-Korrekturschritt: Gate „repair“ lehnt ab oder wirft → kein Korrekturaufruf (keine Wiederverwendung der generate-Zustimmung)', async () => {
    for (const gate of [() => false, () => { throw new Error('x'); }, () => 'true', () => 1]) {
      const { out, calls } = await step({ first: bad(), queue: [planFor(DAYS3)], gate });
      assert.equal(calls.length, 0); assert.equal(out.extraCalls, 0); assert.equal(out.check.ok, false); assert.equal(out.repairGateConsulted, true);
    }
  });
  test('Server: Ernährungsplan und Rezept bleiben ohne Trainingsvalidator', async () => {
    assert.equal(typeof mod.trainingContext, 'function');
    const c = mod.trainingContext(mod.validateTrainingRequest({ ...adult(), equipment: { location: 'home', home: ['db'] } }).input);
    assert.deepEqual(c.have, ['db']); assert.deepEqual(c.days, DAYS3);
  });
}
