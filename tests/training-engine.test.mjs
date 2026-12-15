// P1: Trainingsengine-Schnittstellen (vorbereitet, nicht freigegeben).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as DB from '../js/exercise-db.js';
import * as TE from '../js/training-engine/index.js';
import { draftDb } from './fixtures/draft-db.mjs';
const DRAFT = draftDb();

const req = (o = {}) => ({ accountRef: 'acc-1', goal: 'hypertrophy', daysPerWeek: 3, sessionMinutes: 60,
  equipment: { location: 'gym', home: [] }, exclusions: { exerciseIds: [], familyIds: [], unresolved: [] }, safety: { decisionRef: 'd1', released: true }, ...o });
const noEx = { exerciseIds: [], familyIds: [], unresolved: [] };
// Test-DB mit genau einer „verifizierten“ Übung (nur über recommendable gesteuert; echte Daten bleiben unverändert).
const fakeDb = (verified) => ({ ...DB, recommendable: (ex) => verified.includes(ex.exerciseId) });

test('TE-01 Engine nicht freigegeben, Version gesetzt', () => {
  assert.equal(TE.ENGINE_RELEASED, false);
  assert.match(TE.ENGINE_VERSION, /^engine-/);
});
test('TE-02 gültige Anfrage wird akzeptiert', () => assert.deepEqual(TE.validateEngineRequest(req()), { ok: true, issues: [] }));
test('TE-03 ungültige Felder werden einzeln gemeldet', () => {
  const v = TE.validateEngineRequest(req({ goal: 'x', daysPerWeek: 8, sessionMinutes: 5, accountRef: '' }));
  assert.equal(v.ok, false);
  assert.deepEqual(v.issues, ['accountRef', 'goal', 'daysPerWeek', 'sessionMinutes']);
  assert.deepEqual(TE.validateEngineRequest(null).issues, ['REQUEST_NOT_OBJECT']);
});
test('TE-04 Ausstattung: unbekannter Schlüssel, Körpergewicht mit Geräten, fehlende safety', () => {
  assert.ok(TE.validateEngineRequest(req({ equipment: { location: 'home', home: ['laser'] } })).issues.includes('equipment'));
  assert.ok(TE.validateEngineRequest(req({ equipment: { location: 'bodyweight', home: ['db'] } })).issues.includes('equipment.home'));
  assert.ok(TE.validateEngineRequest(req({ safety: { decisionRef: null, released: 'yes' } })).issues.includes('safety'));
});
test('TE-05 planSession/planWeek: ungültige Eingabe → INPUT_INVALID', () => {
  assert.equal(TE.planSession({}).code, 'INPUT_INVALID');
  assert.equal(TE.planWeek(req({ daysPerWeek: 0 })).code, 'INPUT_INVALID');
});
test('TE-06 Safety nicht freigegeben hat Vorrang vor Engine-Sperre', () => {
  assert.equal(TE.planSession(req({ safety: { decisionRef: null, released: false } })).code, 'SAFETY_NOT_RELEASED');
});
test('TE-07 ungeklärte Ausschlüsse sperren den Planer', () => {
  assert.equal(TE.planWeek(req({ exclusions: { exerciseIds: [], familyIds: [], unresolved: ['Alte Übung'] } })).code, 'EXCLUSIONS_UNRESOLVED');
});
test('TE-08 alles gültig → trotzdem ENGINE_NOT_RELEASED, kein Plan', () => {
  for (const f of [TE.planSession, TE.planWeek]) { const r = f(req()); assert.equal(r.ok, false); assert.equal(r.code, 'ENGINE_NOT_RELEASED'); assert.equal(r.plan, undefined); }
});
test('TE-09 automatisch: Katalog im Entwurf → NO_VERIFIED_EXERCISES; freigegeben → Kandidaten', () => {
  assert.equal(TE.selectCandidates(DB, { pattern: 'horizontal_push', exclusions: noEx, mode: 'automatic' }).ok, true);
  const r = TE.selectCandidates(DRAFT, { pattern: 'horizontal_push', exclusions: noEx, mode: 'automatic' });
  assert.deepEqual(r, { ok: false, code: 'NO_VERIFIED_EXERCISES', candidates: [] });
});
test('TE-10 automatisch: ungeklärte oder fehlende Ausschlüsse → EXCLUSIONS_UNRESOLVED', () => {
  assert.equal(TE.selectCandidates(DB, { mode: 'automatic', exclusions: { exerciseIds: [], familyIds: [], unresolved: ['x'] } }).code, 'EXCLUSIONS_UNRESOLVED');
  assert.equal(TE.selectCandidates(DB, { mode: 'automatic' }).code, 'EXCLUSIONS_UNRESOLVED');
});
test('TE-11 automatisch liefert nur recommendable (Test-DB)', () => {
  const r = TE.selectCandidates(fakeDb(['bench_press_barbell']), { pattern: 'horizontal_push', exclusions: noEx, mode: 'automatic' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.candidates.map((c) => c.exerciseId), ['bench_press_barbell']);
  assert.equal(r.candidates[0].unreviewed, false);
});
test('TE-12 manual_browse zeigt Entwürfe, gekennzeichnet', () => {
  const r = TE.selectCandidates(DRAFT, { pattern: 'horizontal_push', exclusions: noEx, mode: 'manual_browse' });
  assert.equal(r.code, 'OK_DRAFT_ONLY');
  assert.equal(TE.selectCandidates(DB, { pattern: 'horizontal_push', exclusions: noEx, mode: 'manual_browse' }).code, 'OK');
  assert.ok(r.candidates.length > 5);
  assert.ok(r.candidates.every((c) => c.unreviewed === true && c.reviewStatus === 'draft'));
});
test('TE-13 Ausschluss per exerciseId und per familyId', () => {
  const ids = (x) => TE.selectCandidates(DB, { pattern: 'horizontal_push', exclusions: x, mode: 'manual_browse' }).candidates.map((c) => c.exerciseId);
  assert.ok(!ids({ ...noEx, exerciseIds: ['pushup'] }).includes('pushup'));
  assert.ok(ids({ ...noEx, exerciseIds: ['pushup'] }).includes('pushup_knee'));
  const fam = ids({ ...noEx, familyIds: ['pushup'] });
  assert.ok(!fam.some((id) => DB.byId(id).familyId === 'pushup'));
  assert.ok(fam.includes('bench_press_barbell'));
});
test('TE-14 Ausstattung: Körpergewicht nur ohne Geräte, Heim nur mit vorhandenen', () => {
  const bw = TE.selectCandidates(DB, { category: 'resistance', have: [], exclusions: noEx, mode: 'manual_browse' }).candidates;
  assert.ok(bw.length > 0);
  assert.ok(bw.every((c) => DB.fitsEquipment(DB.byId(c.exerciseId), [])));
  assert.ok(bw.some((c) => c.exerciseId === 'squat_bodyweight'));
  assert.ok(!bw.some((c) => c.exerciseId === 'bench_press_barbell'));
});
test('TE-15 sortiert stabil nach exerciseId und deterministisch', () => {
  const q = { category: 'resistance', have: ['db', 'bench'], exclusions: noEx, mode: 'manual_browse' };
  const a = TE.selectCandidates(DB, q), b = TE.selectCandidates(DB, q);
  assert.deepEqual(a, b);
  const ids = a.candidates.map((c) => c.exerciseId);
  assert.deepEqual(ids, ids.slice().sort());
});
test('TE-16 Ersatz: medizinische Gründe nie', () => {
  for (const r of ['medical', 'pain', 'injury', 'contraindication']) assert.deepEqual(TE.substitutionOptions(DB, 'bench_press_barbell', r), { ok: false, code: 'MEDICAL_REASON_NEVER_AUTO', options: [] });
});
test('TE-17 Ersatz: direkte Kanten, nicht transitiv, Entwurf gekennzeichnet', () => {
  const r = TE.substitutionOptions(DRAFT, 'bench_press_barbell', 'equipment_unavailable');
  assert.equal(r.code, 'OK_DRAFT_ONLY');
  assert.equal(TE.substitutionOptions(DB, 'bench_press_barbell', 'equipment_unavailable').code, 'OK');
  const ids = r.options.map((o) => o.exerciseId);
  const direct = DB.edgesFrom('bench_press_barbell', 'substitution').map((e) => e.to).sort();
  assert.deepEqual(ids, direct);
  assert.ok(r.options.every((o) => o.loadTransfer === false && o.unreviewed));
});
test('TE-18 Ersatz respektiert Ausstattung und Ausschlüsse; unbekannte Übung/Grund', () => {
  const r = TE.substitutionOptions(DB, 'bench_press_barbell', 'equipment_unavailable', { have: ['db', 'bench'], exclusions: { ...noEx, familyIds: ['chest_press'] } });
  assert.deepEqual(r.options.map((o) => o.exerciseId), ['bench_press_dumbbell']);
  assert.equal(TE.substitutionOptions(DB, 'gibt_es_nicht', 'preference').code, 'EXERCISE_UNKNOWN');
  assert.equal(TE.substitutionOptions(DB, 'bench_press_barbell', 'langeweile').code, 'INPUT_INVALID');
});
// GEÄNDERT in P2: Zeitmodell existiert jetzt (Timeline); fehlende Satzangaben bleiben unbekannt statt geschätzt.
test('TE-19 Dauer wird nicht erfunden', () => {
  assert.equal(TE.estimateSessionMinutes([{ exerciseId: 'bench_press_barbell' }]).code, 'TIME_ESTIMATE_UNKNOWN');
  assert.equal(TE.estimateSessionMinutes([{ exerciseId: 'bench_press_barbell', sets: 3, reps: 10, restSec: 120 }]).code, 'OK');
  assert.equal(TE.estimateSessionMinutes([{ exerciseId: 'bench_press_barbell' }, { exerciseId: 'lunge_dumbbell' }]).code, 'SIDE_MODE_UNKNOWN');
  assert.equal(TE.estimateSessionMinutes([{ exerciseId: 'nope' }]).code, 'EXERCISE_UNKNOWN');
});
test('TE-20 DB bleibt unverändert (eingefroren), ungültiger Modus', () => {
  const before = JSON.stringify(DB.exercises());
  TE.selectCandidates(DB, { category: 'resistance', exclusions: noEx, mode: 'manual_browse' });
  TE.substitutionOptions(DB, 'pullup', 'preference');
  assert.equal(JSON.stringify(DB.exercises()), before);
  assert.ok(Object.isFrozen(DB.exercises()[0]) && Object.isFrozen(DB.exercises()[0].muscleMap.roles));
  assert.equal(TE.selectCandidates(DB, { mode: 'x' }).code, 'INPUT_INVALID');
});
