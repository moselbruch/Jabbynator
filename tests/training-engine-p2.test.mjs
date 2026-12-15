// P2: deterministische Trainingsengine (interner Planer, Timeline, P3-Schnittstellen, C-121).
// Simulierter Katalog: tests/fixtures/training-engine/sim-db.mjs (ausdrücklich keine Fachprüfung).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as DB from '../js/exercise-db.js';
import * as TE from '../js/training-engine/index.js';
import * as TV from '../js/training-validator.js';
import * as CAT from '../js/catalog.js';
import { simulatedDb, sim } from './fixtures/training-engine/sim-db.mjs';
import { draftDb } from './fixtures/draft-db.mjs';

const SIM = simulatedDb();
const noEx = { exerciseIds: [], familyIds: [], unresolved: [] };
const req = (o = {}) => ({ accountRef: 'sim-acc', goal: 'hypertrophy', experience: 'intermediate', daysPerWeek: 3, sessionMinutes: 60,
  equipment: { location: 'gym', home: [] }, exclusions: noEx, safety: { decisionRef: 'sim-decision', released: true }, ...o });
const allEx = (p) => p.sessions.flatMap((s) => s.exercises);

test('P2-01 Policy: H-Tabelle wie Master §6, nie RIR 0, Ziel-RIR ganzzahlig 1–5', () => {
  assert.deepEqual(TE.PRESCRIPTION_ROWS.hyp_compound, { reps: [8, 15], rir: [2, 3], restSec: 150, ref: TE.PRESCRIPTION_ROWS.hyp_compound.ref });
  assert.equal(TE.PRESCRIPTION_ROWS.str_main.restSec, 240);
  assert.deepEqual(TE.PRESCRIPTION_ROWS.le_any.reps, [15, 25]);
  for (const row of Object.values(TE.PRESCRIPTION_ROWS)) assert.ok(row.rir[0] >= 1);
  for (const g of TE.GOALS_WITH_POLICY) for (const e of TE.EXPERIENCE) for (const c of [true, false]) for (const role of ['main', 'secondary', 'accessory']) {
    const r = TE.prescriptionRow(g, e, c, role); const t = TE.targetRir(r.rir, e, g);
    assert.ok(Number.isInteger(t) && t >= 1 && t <= 5 && t >= r.rir[0] && t <= r.rir[1], `${g}/${e}/${c}/${role}`);
  }
  assert.equal(TE.POLICY_STATUS, 'H_DEV_DEFAULT_NOT_RELEASED');
  assert.deepEqual(TE.GOALS, TE.GOAL_CATALOG);
});

test('P2-02 Timeline-Regression M04 §6.4: 2040/2520/3180 s; 45-min-Limit kein Pass; T21/T22', () => {
  const ev = [{ type: 'general_warmup', scenarioField: 'generalWarmupSec' }, { type: 'warmup_set', fixedSec: 240 }];
  for (let i = 0; i < 4; i++) ev.push({ type: 'setup', scenarioField: 'changeSec' });
  for (let i = 0; i < 12; i++) ev.push({ type: 'work_set', secByScenario: { short: 30, typical: 40, long: 50 } });
  ev.push({ type: 'rest', fixedSec: 1080 }, { type: 'buffer', scenarioField: 'bufferSec' });
  const tl = TE.computeTimeline(ev);
  assert.deepEqual(tl.totals, { short: 2040, typical: 2520, long: 3180 });
  assert.deepEqual([tl.totals.short, tl.totals.typical, tl.totals.long].map(TE.displayMinutes), [34, 42, 53]);
  assert.equal(TE.evaluateBudget(tl, 2700, 2700).autoFit, false); // hartes 45-min-Limit: kein Pass trotz typischer 42 min
  assert.equal(TE.evaluateBudget(tl, 2700).status, 'TIME_BUDGET_RISK'); // T22
  const withCardio = TE.computeTimeline([...ev, { type: 'warmup_set', fixedSec: 600 }, { type: 'setup', fixedSec: 60 }]);
  assert.equal(withCardio.totals.typical, 3180); // T21
  assert.equal(TE.evaluateBudget(withCardio, 2700).status, 'TIME_CONFLICT');
  // M11-Beispiel 2520+1560+60+120 = 4260 s > 60 min
  assert.equal(TE.evaluateBudget({ code: 'OK', totals: { short: 4260, typical: 4260, long: 4260 } }, 3600).status, 'TIME_CONFLICT');
});

test('P2-03 Timeline zählt jedes Ereignis einmal; n−1 Pausen; Seitenwechsel; fehlende Metadaten unbekannt', () => {
  const ev = TE.sessionEvents({ generalWarmup: false, exercises: [
    { exerciseId: 'a', sides: 1, repTimeSec: null, sets: 3, repsForTime: 10, restSec: 100, warmup: { sets: [], restsSec: [] } },
    { exerciseId: 'b', sides: 2, repTimeSec: null, sets: 2, repsForTime: 10, restSec: 60, warmup: { sets: [], restsSec: [] } }] });
  assert.equal(ev.filter((e) => e.type === 'rest').length, 3); // 2 + 1
  assert.equal(ev.filter((e) => e.type === 'recovery').length, 1); // nur zwischen Übungen, nicht am Ende
  const t = TE.computeTimeline(ev).totals.typical;
  // Setup 2×60 + a: 3×30 + 2×100 + Erholung 100 + b: 2×(10×3×2+10) + 60 + Puffer 180
  assert.equal(t, 120 + 90 + 200 + 100 + 140 + 60 + 180);
  const u = TE.computeTimeline([{ type: 'work_set', reps: 10, unknown: 'SIDE_MODE_UNKNOWN', exerciseId: 'x' }]);
  assert.equal(u.code, 'TIME_ESTIMATE_UNKNOWN'); assert.equal(u.totals.typical, null);
  assert.equal(TE.evaluateBudget(u, 3600).autoFit, false);
  assert.equal(TE.computeTimeline([{ type: 'rest' }]).code, 'TIME_ESTIMATE_UNKNOWN'); // keine Default-0
});

test('P2-04 Freigabesperren: echte DB ohne Prüfung → kein Plan; öffentliche Einstiege gesperrt; Safety/Ziel/7 Tage', () => {
  assert.equal(TE.ENGINE_RELEASED, false);
  assert.equal(TE.buildWeekPlan(req(), draftDb()).code, 'NO_VERIFIED_EXERCISES');
  assert.equal(TE.planWeek(req(), SIM).code, 'ENGINE_NOT_RELEASED');
  assert.equal(TE.planSession(req(), SIM).code, 'ENGINE_NOT_RELEASED');
  assert.equal(TE.buildWeekPlan(req({ safety: { decisionRef: null, released: false } }), SIM).code, 'SAFETY_NOT_RELEASED');
  assert.equal(TE.buildWeekPlan(req({ exclusions: { ...noEx, unresolved: ['Alt'] } }), SIM).code, 'EXCLUSIONS_UNRESOLVED');
  for (const g of ['fat_loss_support', 'healthy_aging', 'maintenance']) assert.equal(TE.buildWeekPlan(req({ goal: g }), SIM).code, 'GOAL_POLICY_MISSING');
  assert.equal(TE.buildWeekPlan(req({ daysPerWeek: 7 }), SIM).code, 'REVIEW_REQUIRED_7_DAYS');
  assert.equal(TE.buildWeekPlan(req({ goal: 'strength' }), SIM).code, 'INPUT_INVALID');
});

test('P2-05 Vollständige Pläne für 2–6 Tage; jede Ausgabe intern, simuliert, nicht freigebbar', () => {
  for (const d of [2, 3, 4, 5, 6]) {
    const p = TE.buildWeekPlan(req({ daysPerWeek: d, sessionMinutes: 75, trainingDays: [0, 1, 2, 3, 4, 5].slice(0, d) }), SIM);
    assert.equal(p.ok, true, `${d} Tage: ${p.code}`);
    assert.equal(p.code, 'OK_SIMULATED_CATALOG'); assert.equal(p.simulated, true); assert.equal(p.releasable, false);
    assert.equal(p.sessions.length, d);
    assert.deepEqual(p.sessions.map((s) => s.weekday), [0, 1, 2, 3, 4, 5].slice(0, d));
    for (const s of p.sessions) {
      assert.ok(s.exercises.length >= 2);
      assert.ok(s.exercises.some((e) => e.role === 'main'));
      assert.equal(new Set(s.exercises.map((e) => e.familyId)).size, s.exercises.length, 'keine Familie doppelt je Einheit');
      for (const e of s.exercises) assert.ok(e.exerciseId.startsWith('sim.') && e.simulated);
    }
  }
});

test('P2-06 Splits sind Kandidaten: Tage, Zeit und Schwerpunkte ändern die Wahl', () => {
  const pick = (o) => TE.buildWeekPlan(req(o), SIM).split.id;
  assert.equal(pick({ daysPerWeek: 2, sessionMinutes: 75 }), 'full_body');
  assert.equal(pick({ daysPerWeek: 2, sessionMinutes: 45 }), 'upper_lower');
  assert.equal(pick({ daysPerWeek: 3, sessionMinutes: 60 }), 'full_body');
  assert.equal(pick({ daysPerWeek: 3, sessionMinutes: 40 }), 'push_pull_legs');
  assert.notEqual(pick({ daysPerWeek: 3, sessionMinutes: 60, preferences: { priorityGroups: ['biceps', 'triceps'] } }), 'full_body');
  assert.equal(pick({ daysPerWeek: 4, sessionMinutes: 60 }), 'upper_lower');
  const p = TE.buildWeekPlan(req(), SIM);
  assert.ok(p.splitRanking.length <= TE.SEARCH.maxCandidates);
  assert.ok(p.reasons.some((r) => r.code === 'SPLIT_SELECTED' && r.ruleRefs.includes('SPLIT-02')));
});

test('P2-07 Ausstattung: Heim nur passende Übungen; nur Körpergewicht ohne Zug → kein Teilplan', () => {
  const have = ['db', 'bench', 'band'];
  const p = TE.buildWeekPlan(req({ daysPerWeek: 4, equipment: { location: 'home', home: have } }), SIM);
  assert.equal(p.ok, true);
  for (const e of allEx(p)) assert.ok(SIM.fitsEquipment(SIM.byId(e.exerciseId), have), e.exerciseId);
  const bw = TE.buildWeekPlan(req({ equipment: { location: 'bodyweight', home: [] } }), SIM);
  assert.equal(bw.ok, false); assert.equal(bw.code, 'EQUIPMENT_INSUFFICIENT');
  assert.ok(bw.missingMainPatterns.includes('horizontal_pull'));
  assert.equal(bw.sessions, undefined);
});

test('P2-08 Ausschlüsse per ID und Familie greifen hart; Abneigung ebenfalls', () => {
  const base = allEx(TE.buildWeekPlan(req(), SIM));
  const id = base[0].exerciseId; const fam = base[1].familyId;
  const p = TE.buildWeekPlan(req({ exclusions: { exerciseIds: [id], familyIds: [fam], unresolved: [] }, preferences: { disliked: [base[2].exerciseId] } }), SIM);
  assert.equal(p.ok, true);
  for (const e of allEx(p)) { assert.notEqual(e.exerciseId, id); assert.notEqual(e.familyId, fam); assert.notEqual(e.exerciseId, base[2].exerciseId); }
  assert.ok(p.reasons.find((r) => r.code === 'EXERCISE_FILTERS').dropped.EXCLUDED_EXERCISE_ID >= 1);
});

test('P2-09 Zeitbudget: typisch ≤ Budget, hartes Limit: lang ≤ Limit; Reparatur kürzt nie Pausen/Warm-up/Hauptübungen', () => {
  for (const [m, hard] of [[45, null], [60, null], [60, 60], [75, null]]) {
    const o = hard ? { sessionMinutes: m, hardLimitMinutes: hard } : { sessionMinutes: m };
    const p = TE.buildWeekPlan(req(o), SIM);
    assert.equal(p.ok, true, JSON.stringify(o));
    for (const s of p.sessions) {
      assert.ok(s.timeline.seconds.typical <= m * 60);
      if (hard) assert.ok(s.timeline.seconds.long <= hard * 60);
      assert.ok(s.timeline.seconds.short <= s.timeline.seconds.typical && s.timeline.seconds.typical <= s.timeline.seconds.long);
      for (const e of s.exercises) {
        const row = TE.prescriptionRow('hypertrophy', 'intermediate', e.compound, e.role);
        assert.equal(e.restSec, row.restSec, 'Pause unverändert');
      }
      assert.ok(s.repairs.every((r) => ['REDUCE_SETS', 'DROP_NON_PRIORITY_EXERCISE', 'PREFER_BILATERAL_VARIANT'].includes(r.action)));
      assert.ok(s.timeline.byType.general_warmup > 0);
    }
  }
  const c = TE.buildWeekPlan(req({ sessionMinutes: 30 }), SIM);
  assert.equal(c.code, 'TIME_CONFLICT'); assert.equal(c.ok, false);
  assert.deepEqual(c.options.map((o) => o.option), ['INCREASE_TIME_BUDGET', 'MORE_TRAINING_DAYS', 'ASK_USER']);
  assert.ok(c.options[0].minutesNeededTypical > 30);
});

test('P2-10 Anfänger: kein hoher Technikanspruch, RIR 3–4; Kraft erfahren: 3–6 Wdh., 240 s nur Hauptübung', () => {
  const b = TE.buildWeekPlan(req({ experience: 'beginner', daysPerWeek: 2, sessionMinutes: 60 }), SIM);
  for (const e of allEx(b)) { assert.notEqual(SIM.byId(e.exerciseId).difficulty.skillDemand, 'high'); assert.ok(e.targetRir >= 3); assert.deepEqual(e.repRange, [8, 12]); }
  const s = TE.buildWeekPlan(req({ goal: 'max_strength', experience: 'experienced', daysPerWeek: 4, sessionMinutes: 90 }), SIM);
  for (const e of allEx(s)) {
    if (e.role === 'main') { assert.deepEqual(e.repRange, [3, 6]); assert.equal(e.restSec, 240); assert.equal(e.warmup.class, 'calibration'); }
    else assert.deepEqual(e.repRange, [8, 15]);
    assert.ok(e.targetRir >= 2);
  }
  // Ohne Angabe: Erfahrung konservativ als Anfänger und sichtbar begründet.
  const { experience, ...noExp } = req();
  assert.equal(TE.buildWeekPlan(noExp, SIM).reasons.find((r) => r.code === 'EXPERIENCE_ASSUMED').applied, true);
});

test('P2-11 Last (GEÄNDERT in P3: strikte Historie mit exposureId/kind/status/RIR-Sicherheit): ohne Historie calibrate ohne kg; mit Historie ≤28 Tage absolut + Rampe < Arbeitslast; älter → calibrate', () => {
  const p = TE.buildWeekPlan(req(), SIM);
  for (const e of allEx(p)) {
    assert.ok(['calibrate', 'bodyweight', 'band', 'assisted'].includes(e.load.mode));
    assert.equal(e.load.value, null);
    for (const w of e.warmup.sets) assert.ok(!w.loadRange);
    assert.equal(e.warmup.countsAsVolume, false);
  }
  const target = allEx(p).find((e) => e.role === 'main' && e.load.mode === 'calibrate' && e.compound);
  const ex = SIM.byId(target.exerciseId);
  const proto = (sets) => ({ exerciseId: ex.exerciseId, variantVersion: 1, equipmentInstance: 'default', loadSemantics: ex.load.semantics, unit: ex.load.unit,
    sideContext: ex.movement.sideMode, protocolVersion: TE.POLICY_VERSION, sets, targetKind: 'reps', repMin: target.repRange[0], repMax: target.repRange[1], targetRir: target.targetRir, restSec: target.restSec, orderSlot: target.slotId });
  const set = (i) => ({ kind: 'work', reps: target.repRange[1], load: 60, rir: target.targetRir, rirConfidence: 'medium', technique: 'confirmed', pain: 'none_confirmed', restSec: i === 0 ? null : target.restSec, failure: false });
  const hist = (date) => ({ asOf: '2026-12-13', exposures: [{ exposureId: 'h-' + date, performedOn: date, kind: 'regular', status: 'completed', protocol: proto(target.sets), sets: Array.from({ length: target.sets }, (_, i) => set(i)) }] });
  const h = TE.buildWeekPlan(req({ history: hist('2026-12-01') }), SIM);
  const e = allEx(h).find((x) => x.exerciseId === target.exerciseId);
  assert.equal(e.load.mode, 'absolute'); assert.equal(e.load.value, 60); assert.equal(e.load.source, 'confirmed_history');
  assert.equal(e.warmup.class, 'ramp_standard');
  const step = ex.load.legacyUiStep;
  for (const w of e.warmup.sets) for (const l of w.loadRange) { assert.ok(l > 0 && l < 60); assert.equal(Math.round(l / step * 1000) % 1000, 0); }
  const old = TE.buildWeekPlan(req({ history: hist('2026-11-01') }), SIM);
  const e2 = allEx(old).find((x) => x.exerciseId === target.exerciseId);
  if (e2) assert.equal(e2.load.mode, 'calibrate');
});

test('P2-12 Volumen: direkt/indirekt getrennt, Warm-up nicht gezählt, Status simuliert bzw. ungeprüft (DATA-01)', () => {
  const p = TE.buildWeekPlan(req(), SIM);
  assert.equal(p.volume.status, 'SIMULATED_VERIFIED_TEST_ONLY');
  assert.equal(p.volume.warmupsCounted, false);
  const direct = Object.values(p.volume.byMuscle).reduce((n, v) => n + v.direct, 0);
  const expected = p.sessions.flatMap((s) => s.exercises).reduce((n, e) => n + e.sets * SIM.byId(e.exerciseId).muscleMap.roles.filter((r) => r.role === 'primary').length, 0);
  assert.equal(direct, expected);
  for (const [k, v] of Object.entries(p.volume.weightedModel.byGroup)) assert.equal(v, p.volume.byGroup[k].direct + 0.5 * p.volume.byGroup[k].indirect);
  const draftLike = { ...SIM, byId: (id) => { const x = SIM.byId(id); return { ...x, muscleMap: { ...x.muscleMap, status: 'draft' } }; } };
  assert.equal(TE.weeklyVolume(draftLike, [{ items: [{ exerciseId: allEx(p)[0].exerciseId, sets: 3 }] }]).status, 'UNVERIFIED_NO_EVALUATION');
});

test('P2-13 deterministisch; Datenbank unverändert; unbekannter Seitenmodus/Last nie automatisch', () => {
  const a = JSON.stringify(TE.buildWeekPlan(req({ daysPerWeek: 5, sessionMinutes: 60 }), SIM));
  const before = JSON.stringify(DB.exercises());
  const b = JSON.stringify(TE.buildWeekPlan(req({ daysPerWeek: 5, sessionMinutes: 60 }), SIM));
  assert.equal(a, b);
  assert.equal(JSON.stringify(DB.exercises()), before);
  const { pool, dropped } = TE.exercisePool(SIM, { ...req(), experience: 'intermediate' });
  assert.ok(pool.every((x) => x.movement.sideMode !== 'unknown' && x.load.semantics !== 'unknown' && x.targetKinds.includes('reps')));
  assert.ok(dropped.SIDE_MODE_UNKNOWN > 0 && dropped.LOAD_SEMANTICS_UNKNOWN > 0);
  assert.equal(TE.estimateSessionMinutes([{ exerciseId: 'lunge_dumbbell', sets: 3, reps: 10, restSec: 90 }]).code, 'SIDE_MODE_UNKNOWN');
});

test('P2-14 P3-Schnittstellen (GEÄNDERT in P3: Double Progression jetzt recommendProgression, e1RM in performance.js)', () => {
  const proto = { exerciseId: 'x', variantVersion: 1, equipmentInstance: 'default', loadSemantics: 'total_external', unit: 'kg', sideContext: 'bilateral', protocolVersion: 'p', sets: 2, targetKind: 'reps', repMin: 8, repMax: 12, targetRir: 2, restSec: 120, orderSlot: 'hpush', rirMin: 2 };
  assert.ok(TE.comparisonKey(proto)); assert.equal(TE.comparisonKey({ ...proto, restSec: undefined }), null);
  const ok = { kind: 'work', reps: 12, load: 100, rir: 2, rirConfidence: 'medium', technique: 'confirmed', pain: 'none_confirmed', restSec: 120, failure: false };
  assert.deepEqual(TE.validateSetLog(ok), []);
  assert.ok(TE.validateSetLog({ ...ok, rir: 2.5 }).includes('rir'));
  const exp = (d, s = ok) => ({ exposureId: 'e-' + d, performedOn: d, kind: 'regular', status: 'completed', protocol: proto, sets: [{ ...s, restSec: null }, s] });
  assert.equal(TE.findReference([exp('2026-11-20')], proto, '2026-12-13').reference.load, 100);
  assert.equal(TE.findReference([exp('2026-11-10')], proto, '2026-12-13').reference, null);
  assert.equal(TE.doubleProgressionCheck, undefined);
  assert.deepEqual(TE.estimateE1rm(), { enabled: false, value: null, code: 'E1RM_DISABLED' });
});

test('P2-15 C-121: Validator gleicht Ausschlüsse über exerciseId/familyId ab (Client und Server identisch)', () => {
  const bench = CAT.VALIDATOR_CATALOG.find((c) => c.exerciseId === 'bench_press_barbell');
  assert.equal(bench.familyId, 'bench_press');
  const ctx = { days: ['Montag'], cardio: 'none', have: null, exclusions: [], disliked: [], catalog: CAT.VALIDATOR_CATALOG };
  const plan = (exs) => ({ name: 'x', summary: '', tips: [], days: [{ weekday: 'Montag', rest: false, name: 'A', exercises: exs }] });
  const ex = (name, extra = {}) => ({ name, type: 'weight', targets: ['10', '10'], rest_seconds: 90, note: '', ...extra });
  const codes = (p, c) => TV.validateTrainingPlan(p, c).errors.map((e) => e.code).filter((c) => c.startsWith('EXCLUDED'));
  assert.deepEqual(codes(plan([ex(bench.name)]), { ...ctx, exclusionRefs: { exerciseIds: ['bench_press_barbell'], familyIds: [] } }), ['EXCLUDED_EXERCISE']);
  const dbBench = CAT.VALIDATOR_CATALOG.find((c) => c.familyId === 'bench_press' && c.exerciseId !== 'bench_press_barbell');
  if (dbBench) assert.deepEqual(codes(plan([ex(dbBench.name)]), { ...ctx, exclusionRefs: { exerciseIds: [], familyIds: ['bench_press'] } }), ['EXCLUDED_POSSIBLE_MATCH']);
  assert.deepEqual(codes(plan([ex('Freitext Drücken', { exercise_id: 'bench_press_barbell' })]), { ...ctx, exclusionRefs: { exerciseIds: ['bench_press_barbell'], familyIds: [] } }), ['EXCLUDED_EXERCISE']);
  assert.ok(TV.validateTrainingPlan(plan([ex('X', { exercise_id: 'gibt_es_nicht' })]), ctx).warnings.some((w) => w.code === 'EXERCISE_ID_UNKNOWN'));
  assert.deepEqual(codes(plan([ex(bench.name)]), ctx), []);
  const ts = readFileSync(new URL('../supabase/functions/generate-plan/index.ts', import.meta.url), 'utf8');
  assert.match(ts, /exclusionRefs: \(\(\{ exerciseIds, familyIds \}\) => \(\{ exerciseIds, familyIds \}\)\)\(EXDB\.resolveExclusions\(input\.exclusions\.map/);
  const ai = readFileSync(new URL('../js/aiplan.js', import.meta.url), 'utf8');
  assert.match(ai, /exclusionRefs: \(\(\{ exerciseIds, familyIds \}\) => \(\{ exerciseIds, familyIds \}\)\)\(EXDB\.resolveExclusions\(excludedList\(\)/);
});

test('P2-16 KI-Kandidatenraum nur typisierte IDs; Auswahl außerhalb wird abgelehnt', () => {
  const sp = TE.aiCandidateSpace(req(), SIM);
  assert.equal(sp.ok, true); assert.equal(sp.outputContract, 'typed_ids_and_rationale_only');
  assert.ok(sp.allowedExerciseIds.every((id) => typeof id === 'string' && SIM.byId(id)));
  assert.deepEqual(TE.validateCandidateSelection(sp, [sp.allowedExerciseIds[0]]), { ok: true, code: 'OK' });
  assert.equal(TE.validateCandidateSelection(sp, ['bench_press_barbell']).code, 'ID_OUTSIDE_CANDIDATE_SPACE');
  assert.equal(TE.aiCandidateSpace(req(), draftDb()).code, 'NO_VERIFIED_EXERCISES'); // Katalog im Entwurf: nichts geprüft
  assert.equal(TE.aiCandidateSpace(req()).ok, true); // freigegebener Katalog (Prüfliste B1)
});

test('P2-17 Exercise-DB: simulierte IDs abgewiesen, Quellen nur M05-§4.3-Varianten, Ebenen nur ableitbar, Freigabe mit Prüfer', () => {
  assert.deepEqual(DB.validateDb(), []);
  assert.ok(DB.exercises().every((x) => x.provenance.status === 'verified' && x.provenance.reviewerRole && !x.provenance.simulated && !x.exerciseId.startsWith('sim.')));
  assert.equal(DB.SOURCE_REF_IDS.length, 36);
  for (const x of DB.exercises()) {
    if (DB.SOURCE_REF_IDS.includes(x.exerciseId)) assert.ok(x.provenance.sourceIds[0] === 'M05§4.3' && x.provenance.sourceIds.includes('A01'));
    else assert.deepEqual(x.provenance.sourceIds, []);
    assert.ok(['derived_from_primary_pattern', 'variant_dependent', 'not_applicable'].includes(x.movement.planeBasis));
    if (x.movement.planeBasis !== 'derived_from_primary_pattern') assert.equal(x.movement.planes, null);
  }
  assert.deepEqual(DB.byId('lateral_raise_dumbbell').movement.planes, ['frontal']);
  assert.equal(DB.byId('bench_press_barbell').movement.planes, null);
  assert.ok(SIM.exercises().every((x) => x.provenance.simulated === true && x.exerciseId.startsWith('sim.')));
  assert.equal(sim('pushup'), 'sim.pushup');
});
