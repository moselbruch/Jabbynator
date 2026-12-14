// P3: Trainingshistorie, Progression, Leistungsauswertung, P4-Schnittstellen. Fälle nach M07 §11 (T01–T58).
// Alle Daten synthetisch; simulierter Katalog (keine Fachprüfung).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as TE from '../js/training-engine/index.js';
import { simulatedDb } from './fixtures/training-engine/sim-db.mjs';

const SIM = simulatedDb();
const ASOF = '2026-12-13';
const P = Object.freeze({ exerciseId: 'sim.bench_press_barbell', variantVersion: 1, equipmentInstance: 'gym-a-bar-1', loadSemantics: 'total_external', unit: 'kg', sideContext: 'bilateral',
  protocolVersion: 'proto-1', sets: 3, targetKind: 'reps', repMin: 8, repMax: 12, targetRir: 2, rirMin: 2, restSec: 120, orderSlot: 'hpush' });
const LOADS = { unit: 'kg', values: [55, 57.5, 60, 62.5, 65], confirmed: true };
const SAFE = { released: true, profileConfirmed: true, painOrWarning: false, excluded: false };
const set = (reps, o = {}) => ({ kind: 'work', reps, load: 60, rir: 2, rirConfidence: 'medium', technique: 'confirmed', pain: 'none_confirmed', restSec: 120, failure: false, ...o });
let n = 0;
const ex = (date, reps = [12, 12, 12], o = {}, so = {}) => ({ exposureId: 'x' + (++n) + '-' + date, performedOn: date, kind: 'regular', status: 'completed', revision: 1, protocol: { ...P, ...(o.protocol || {}) },
  sets: reps.map((r, i) => set(r, { ...(i === 0 ? { restSec: null } : {}), ...(typeof so === 'function' ? so(i) : so) })), ...o, ...(o.protocol ? { protocol: { ...P, ...o.protocol } } : {}) });
const rec = (exposures, o = {}) => TE.recommendProgression({ safety: SAFE, protocol: P, exposures, availableLoads: LOADS, asOf: ASOF, programPhase: 'regular', planVersion: 'plan-1', ...o }, SIM);
const two = (b = {}, so = {}) => [ex('2026-12-08', [12, 12, 12], {}, so), ex('2026-12-11', [12, 12, 12], b, so)];

test('P3-01 Double Progression Grundfälle T01–T05, T09, T10', () => {
  assert.equal(rec([ex('2026-12-11', [10, 9, 8])]).decision, 'HOLD'); // T01
  assert.equal(rec([ex('2026-12-11')]).decision, 'HOLD'); // T02
  const t3 = rec(two()); // T03
  assert.equal(t3.decision, 'PROPOSE_LOAD_INCREASE'); assert.equal(t3.proposal.nextLoad, 62.5); assert.equal(t3.requiresUserConfirmation, true);
  assert.equal(rec([ex('2026-12-08'), ex('2026-12-11', [12, 12, 11])]).decision, 'HOLD'); // T04
  assert.equal(rec([ex('2026-12-08'), ex('2026-12-11', [12, 12, 12], {}, (i) => (i === 2 ? { rir: 1 } : {}))]).decision, 'REVIEW_LOAD'); // T05
  const t9 = rec([ex('2026-12-11', [12, 12, 12], {}, { rir: 0 })]); assert.equal(t9.decision, 'REVIEW_LOAD'); // T09
  const t10 = rec([ex('2026-12-11', [7, 7, 6])]); // T10
  assert.equal(t10.decision, 'REVIEW_LOAD'); assert.equal(t10.lowerLoadOption.load, 57.5); assert.equal(t10.lowerLoadOption.requiresUserConfirmation, true);
  const h = rec([ex('2026-12-11', [11, 10, 9], {}, { rir: 3 })]);
  assert.deepEqual(h.repOption.sets.map((s) => s.targetReps), [12, 11, 10]); assert.equal(h.repOption.forced, false);
  assert.deepEqual(rec([ex('2026-12-11', [11, 10, 9])]).repOption.sets.map((s) => s.targetReps), [11, 10, 9]); // Reserve = Untergrenze → keine Mehrwiederholung
});

test('P3-02 RIR: fehlend, 5+, unsicher, widersprüchlich, fehlende Zielreserve (T06–T08)', () => {
  assert.equal(rec([ex('2026-12-08'), ex('2026-12-11', [12, 12, 12], {}, (i) => (i === 1 ? { rir: null } : {}))]).decision, 'REVIEW_DATA'); // T06
  assert.equal(rec(two({}, { rir: 5, rirAtLeast: true })).decision, 'PROPOSE_LOAD_INCREASE'); // T07
  assert.equal(rec(two({}, { rirConfidence: 'low' })).decision, 'REVIEW_DATA'); // T08
  assert.equal(rec(two({}, { rirConfidence: undefined })).decision, 'REVIEW_DATA');
  const c = rec(two({}, { rir: 3, rirAtLeast: true })); assert.equal(c.decision, 'REVIEW_DATA'); assert.ok(c.codes.includes('RIR_CONTRADICTORY'));
  const f = rec([ex('2026-12-11', [12, 12, 12], {}, { failure: true, rir: 2 })]); assert.ok(f.codes.includes('RIR_CONTRADICTORY') && f.codes.includes('FAILURE_REPORTED'));
  const { rirMin, ...noMin } = P;
  assert.deepEqual(TE.recommendProgression({ safety: SAFE, protocol: noMin, exposures: two(), availableLoads: LOADS, asOf: ASOF, programPhase: 'regular' }, SIM).codes, ['TARGET_RESERVE_MISSING']);
});

test('P3-03 Sicherheit: Schmerz, Verbot, unbekannter Schmerz, ungeklärte Sicherheitslage, nichts verdeckt (T11–T14)', () => {
  const t11 = rec([ex('2026-12-08'), ex('2026-12-11', [12, 12, 12], {}, (i) => (i === 2 ? { pain: 'present' } : {}))]);
  assert.equal(t11.decision, 'BLOCK_AUTOMATIC_PROGRESSION'); // T11
  assert.equal(rec(two(), { safety: { ...SAFE, excluded: true } }).decision, 'BLOCK_AUTOMATIC_PROGRESSION'); // T12
  const t13 = rec([ex('2026-12-08'), ex('2026-12-11', [12, 12, 12], {}, (i) => (i === 0 ? { pain: 'unknown' } : {}))]);
  assert.equal(t13.decision, 'REVIEW_DATA'); assert.ok(t13.codes.includes('PAIN_STATUS_UNKNOWN')); // T13
  assert.equal(rec(two(), { safety: { ...SAFE, profileConfirmed: false } }).decision, 'BLOCK_AUTOMATIC_PROGRESSION'); // T14
  for (const k of ['released', 'painOrWarning', 'excluded']) { const s = { ...SAFE }; delete s[k]; assert.equal(rec(two(), { safety: s }).decision, 'BLOCK_AUTOMATIC_PROGRESSION', k); }
  // Mehrere Befunde zugleich: Schmerz unbekannt + Technik + Versagen + unvollständig → alle sichtbar, Schmerz zuerst.
  const m = rec([ex('2026-12-11', [12, 12], {}, { pain: 'unknown', technique: 'not_ok', failure: true, rir: 0 })]);
  assert.equal(m.decision, 'REVIEW_DATA');
  for (const c of ['PAIN_STATUS_UNKNOWN', 'TECHNIQUE_NOT_OK', 'FAILURE_REPORTED', 'SETS_INCOMPLETE']) assert.ok(m.codes.includes(c), c);
  assert.ok(m.codes.indexOf('PAIN_STATUS_UNKNOWN') < m.codes.indexOf('SETS_INCOMPLETE'));
  const t = rec([ex('2026-12-11', [12, 12, 12], {}, { technique: 'not_ok' })]); assert.equal(t.decision, 'REVIEW_LOAD');
  // Schmerz in älterer Exposition im Fenster sperrt weiter (kein Ablauf durch neuere gute Einheiten).
  assert.equal(rec([ex('2026-12-01', [12, 12, 12], {}, { pain: 'present' }), ...two()]).decision, 'BLOCK_AUTOMATIC_PROGRESSION');
});

test('P3-04 Referenz/Kalibrierung: keine Referenz, 28/29 Tage, andere Variante/Semantik (T15–T19), Unterbrechung', () => {
  const t15 = rec([]); assert.equal(t15.decision, 'CALIBRATE'); assert.equal(t15.load, null); assert.equal(t15.calibration.startLoad, null); // T15
  assert.equal(rec([ex('2026-11-12'), ex('2026-11-15')]).decision, 'PROPOSE_LOAD_INCREASE'); // T16: 28 Tage
  const t17 = rec([ex('2026-11-10'), ex('2026-11-14')]); assert.equal(t17.decision, 'CALIBRATE'); assert.ok(t17.codes.includes('INTERRUPTION_DETECTED')); assert.ok(t17.reentry); // T17
  assert.equal(rec([ex('2026-12-08', [12, 12, 12], { protocol: { equipmentInstance: 'other-machine' } }), ex('2026-12-11', [12, 12, 12], { protocol: { equipmentInstance: 'other-machine' } })]).decision, 'CALIBRATE'); // T18
  assert.equal(rec([ex('2026-12-08', [12, 12, 12], { protocol: { loadSemantics: 'per_hand' } })]).decision, 'CALIBRATE'); // T19
  const changed = rec([ex('2026-12-08'), ex('2026-12-11', [12, 12, 12], { protocol: { restSec: 150 } })]);
  assert.equal(changed.decision, 'CALIBRATE'); assert.ok(changed.codes.includes('PROTOCOL_CHANGED'));
});

test('P3-05 Serie: Abbruch, Deload, Aufwärmen, Pausenabweichung, gleicher Tag, jüngere ungültige Einheit nie übersprungen (T20–T22, T57)', () => {
  const t20 = rec([ex('2026-12-05'), ex('2026-12-08', [12, 12, 12], { status: 'aborted' }), ex('2026-12-11')]);
  assert.equal(t20.decision, 'HOLD'); assert.ok(t20.codes.some((c) => c.startsWith('PREVIOUS_'))); // T20
  assert.equal(rec([ex('2026-12-08'), ex('2026-12-11', [12, 12, 12], { kind: 'deload' })]).decision, 'RECOVERY_REVIEW'); // T21
  const warm = ex('2026-12-11'); warm.sets.push({ ...set(12), kind: 'warmup', load: 40 });
  const t22 = rec([ex('2026-12-08', [12, 12, 11]), warm]); assert.equal(t22.decision, 'HOLD'); // T22 Aufwärmen zählt nicht
  assert.equal(rec(two({}, (i) => (i ? { restSec: 140 } : {}))).decision, 'REVIEW_DATA'); // T57 (>15 %)
  assert.equal(rec(two({}, (i) => (i ? { restSec: 138 } : {}))).decision, 'PROPOSE_LOAD_INCREASE'); // 15 % genau
  assert.equal(rec([ex('2026-12-11'), ex('2026-12-11')]).decision, 'HOLD');
  // Jüngere ungültige Einheit (unvollständig) → keine Steigerung aus den älteren zwei.
  const r = rec([ex('2026-12-05'), ex('2026-12-08'), ex('2026-12-11', [12, 12])]);
  assert.equal(r.decision, 'REVIEW_DATA'); assert.deepEqual(r.exposureIds.length, 1);
  assert.equal(rec([ex('2026-12-05'), ex('2026-12-08'), ex('2026-12-11', [12, 12, 12], { kind: 'adjusted' })]).decision, 'HOLD');
});

test('P3-06 Laststufen: 5 %-Grenze, zu groß, Limit, ungeordnet, ungültig, Einheit (T23–T29), lb', () => {
  const ph = (load, values) => TE.recommendProgression({ safety: SAFE, protocol: { ...P, exerciseId: 'sim.bench_press_dumbbell', loadSemantics: 'per_hand' },
    exposures: [ex('2026-12-08', [12, 12, 12], { protocol: { exerciseId: 'sim.bench_press_dumbbell', loadSemantics: 'per_hand' } }, { load }), ex('2026-12-11', [12, 12, 12], { protocol: { exerciseId: 'sim.bench_press_dumbbell', loadSemantics: 'per_hand' } }, { load })],
    availableLoads: { unit: 'kg', values, confirmed: true }, asOf: ASOF, programPhase: 'regular' }, SIM);
  assert.equal(ph(10, [8, 10, 12]).decision, 'STEP_TOO_LARGE'); // T23
  assert.equal(ph(50, [50, 52.5]).proposal.nextLoad, 52.5); // T24 genau 5 %
  assert.equal(rec(two(), { availableLoads: { ...LOADS, values: [55, 60, 65] } }).decision, 'STEP_TOO_LARGE'); // T25
  assert.equal(rec(two(), { availableLoads: { ...LOADS, values: [55, 60] } }).decision, 'EQUIPMENT_LIMIT'); // T26
  assert.equal(rec(two(), { availableLoads: { ...LOADS, values: [65, 62.5, 60, 62.5, 55] } }).proposal.nextLoad, 62.5); // T27
  assert.equal(rec(two(), { availableLoads: { ...LOADS, values: [60, NaN] } }).decision, 'REVIEW_DATA'); // T28
  assert.equal(rec(two(), { availableLoads: { ...LOADS, values: [60, -2.5] } }).decision, 'REVIEW_DATA');
  assert.equal(rec(two(), { availableLoads: { ...LOADS, unit: 'stone' } }).decision, 'REVIEW_DATA'); // T29
  assert.equal(rec(two(), { availableLoads: { ...LOADS, confirmed: false } }).decision, 'REVIEW_DATA');
  assert.equal(TE.nextLoadStep(60, [60000, 63000], 5).code, 'OK'); // exakt 5 %
  assert.equal(TE.nextLoadStep(60, [60000, 63001], 5).code, 'STEP_TOO_LARGE');
  assert.ok(Math.abs(TE.lbToKg(45) - 20.41165665) < 1e-6);
});

test('P3-07 Nicht-externe Lasttypen: Körpergewicht, Assistenz, Band nie kg-Prozent (T30–T32)', () => {
  const bw = { ...P, exerciseId: 'sim.pushup', loadSemantics: 'bodyweight', unit: 'none' };
  const r = TE.recommendProgression({ safety: SAFE, protocol: bw, exposures: [ex('2026-12-08', [12, 12, 12], { protocol: bw }, { load: 0 }), ex('2026-12-11', [12, 12, 12], { protocol: bw }, { load: 0 })], availableLoads: LOADS, asOf: ASOF, programPhase: 'regular' }, SIM);
  assert.equal(r.decision, 'REVIEW_VARIANT'); assert.equal(r.proposal, undefined); // T30
  const as = { ...P, exerciseId: 'sim.pullup_assisted_machine', loadSemantics: 'assistance', unit: 'kg' };
  const a = TE.recommendProgression({ safety: SAFE, protocol: as, exposures: [ex('2026-12-11', [10, 9, 9], { protocol: as }, { load: 30 })], availableLoads: LOADS, asOf: ASOF, programPhase: 'regular' }, SIM);
  assert.equal(a.decision, 'HOLD'); assert.equal(a.proposal, undefined); // T31
  assert.deepEqual(TE.validateProtocol({ ...P, unit: 'band_level' }), ['unit']); // T32: externe Last nie in Bandstufen
});

test('P3-08 Daten: Sync-Duplikat, Konflikt, Revision, Zukunft, ungültiges Kalenderdatum, Altlogs (T50, T51, T56)', () => {
  const a = ex('2026-12-08'); const b = ex('2026-12-11');
  assert.equal(rec([a, b, structuredClone(b)]).decision, 'PROPOSE_LOAD_INCREASE'); // T50
  const conflict = { ...structuredClone(b), sets: b.sets.map((s) => ({ ...s, reps: 10 })) };
  assert.equal(rec([a, b, conflict]).decision, 'REVIEW_DATA'); // T51
  assert.equal(rec([a, b, { ...conflict, revision: 2 }]).decision, 'HOLD'); // höhere Revision gewinnt
  assert.equal(rec([a, { ...b, performedOn: '2026-12-20' }]).decision, 'REVIEW_DATA');
  assert.equal(TE.isCalendarDate('2026-02-30'), false); assert.equal(TE.isCalendarDate('2026-12-13'), true); assert.equal(TE.isCalendarDate('13.12.2026'), false);
  assert.equal(rec([a, { ...b, performedOn: '2026-02-30' }]).decision, 'REVIEW_DATA');
  const legacy = { name: 'Bankdrücken', weight: 60, reps: 12 }; // T56
  assert.equal(rec([a, legacy]).decision, 'HOLD');
  assert.equal(TE.comparisonKey({ ...P, sets: 3.5 }), null); assert.equal(TE.comparisonKey({ ...P, repMin: 13 }), null); assert.ok(TE.comparisonKey(P));
  const frozen = JSON.stringify([a, b]); rec([a, b]); assert.equal(JSON.stringify([a, b]), frozen);
});

test('P3-09 Vorschlag: Bestätigung, Ablehnung, Idempotenz, veraltete Vorschläge (T52–T55)', () => {
  const hist = two();
  const ctx = { safety: SAFE, protocol: P, exposures: hist, availableLoads: LOADS, asOf: ASOF, programPhase: 'regular', planVersion: 'plan-1' };
  const p1 = TE.recommendProgression(ctx, SIM); const p2 = TE.recommendProgression(ctx, SIM);
  assert.deepEqual(p1, p2); // T53
  assert.deepEqual(TE.applyProposal(p1, ctx, 'reject', SIM), { applied: false, code: 'REJECTED_BY_USER', nextPlannedLoad: 60, historyUnchanged: true }); // T54
  assert.equal(TE.applyProposal(p1, ctx, 'accept', SIM).nextPlannedLoad, 62.5);
  const corrected = [hist[0], { ...hist[1], revision: 2, sets: hist[1].sets.map((s, i) => (i === 2 ? { ...s, reps: 11 } : s)) }];
  assert.equal(TE.applyProposal(p1, { ...ctx, exposures: corrected }, 'accept', SIM).code, 'PROPOSAL_STALE'); // T52
  assert.equal(TE.applyProposal(p1, { ...ctx, safety: { ...SAFE, excluded: true } }, 'accept', SIM).code, 'PROPOSAL_STALE'); // T55
  assert.equal(TE.applyProposal(p1, { ...ctx, planVersion: 'plan-2' }, 'accept', SIM).code, 'PROPOSAL_STALE');
  assert.equal(TE.recommendProgression(ctx).decision, 'REVIEW_DATA'); // echte DB: Übung unbekannt (sim.) → keine Automatik
  assert.equal(TE.PROGRESSION_RELEASED, false);
});

test('P3-10 Referenz für den Planer nur aus geeigneter neuester Einheit', () => {
  const { rirMin, ...p } = P;
  assert.equal(TE.findReference([ex('2026-12-08', [9, 9, 8])], p, ASOF).reference.load, 60);
  assert.equal(TE.findReference([ex('2026-12-01'), ex('2026-12-08', [12, 12])], p, ASOF).code, 'NEWEST_EXPOSURE_UNSUITABLE');
  assert.equal(TE.findReference([ex('2026-12-01'), ex('2026-12-08', [12, 12, 12], { kind: 'deload' })], p, ASOF).code, 'NEWEST_EXPOSURE_UNSUITABLE');
  assert.equal(TE.findReference([ex('2026-12-08', [12, 12, 12], {}, { technique: 'unsure' })], p, ASOF).code, 'NEWEST_EXPOSURE_UNSUITABLE');
  assert.equal(TE.findReference([ex('2026-12-08', [12, 12, 12], {}, { pain: 'unknown' })], p, ASOF).code, 'NEWEST_EXPOSURE_UNSUITABLE');
  assert.equal(TE.findReference([ex('2026-12-08', [12, 12, 12], {}, (i) => ({ load: 60 + i }))], p, ASOF).code, 'NEWEST_EXPOSURE_UNSUITABLE');
  assert.equal(TE.findReference([ex('2026-11-10')], p, ASOF).code, 'REFERENCE_TOO_OLD');
  assert.equal(TE.findReference([ex('2026-12-08')], p, '2026-13-01').code, 'AS_OF_INVALID');
});

test('P3-11 Bestleistungen und vergleichbare Reihe (nur regulär, sauber, keine 1RM-Behauptung)', () => {
  const h = [ex('2026-12-01', [10, 9, 8]), ex('2026-12-04', [12, 11, 10]), ex('2026-12-06', [12, 12, 12], { kind: 'deload' }, { load: 80 }),
    ex('2026-12-08', [8, 8, 8], {}, { load: 62.5 }), ex('2026-12-10', [12, 12, 12], {}, { load: 70, pain: 'present' })];
  const pb = TE.personalBests(h, P);
  assert.equal(pb.loadByReps['8'].load, 62.5); assert.equal(pb.repsByLoad['60'].reps, 12); assert.ok(!pb.loadByReps['12'] || pb.loadByReps['12'].load === 60);
  assert.equal(pb.bestVolumeLoad.value, 60 * 33); assert.match(pb.label, /kein gemessenes 1RM/);
  const cs = TE.comparableSeries(h, P, ASOF);
  assert.deepEqual(cs.series.map((s) => s.load), []); // letzte Einheit mit Schmerz unterbricht
  assert.ok(cs.breaks.length >= 1);
});

test('P3-12 Trend/Plateau M07 §7.1 (T40–T48)', () => {
  const dates = ['2026-11-15', '2026-11-19', '2026-11-23', '2026-11-27', '2026-12-01', '2026-12-09'];
  const seq = (repsList, rirList = null) => repsList.map((r, i) => ex(dates[i], r, {}, rirList ? { rir: rirList[i] } : {}));
  const same = Array(6).fill([10, 10, 10]);
  assert.equal(TE.trendAssessment(seq(same), P, ASOF).code, 'POSSIBLE_PLATEAU'); // T40 (24 Tage)
  assert.equal(TE.trendAssessment(seq(same).slice(1), P, ASOF).code, 'INSUFFICIENT_HISTORY'); // T41
  const short = same.map((r, i) => ex(`2026-12-0${i + 1}`, r));
  assert.equal(TE.trendAssessment(short, P, ASOF).code, 'INSUFFICIENT_HISTORY'); // T42
  assert.equal(TE.trendAssessment(seq([[10, 10, 10], [11, 10, 9], [10, 10, 10], [10, 10, 10], [9, 10, 11], [10, 10, 10]]), P, ASOF).code, 'TREND_UNCERTAIN'); // T43
  assert.equal(TE.trendAssessment(seq([[9, 9, 9], [9, 9, 9], [10, 9, 9], [10, 10, 10], [11, 10, 10], [11, 11, 10]]), P, ASOF).code, 'OBSERVED_IMPROVEMENT'); // T44
  assert.equal(TE.trendAssessment(seq([[9, 9, 9], [9, 9, 9], [9, 9, 9], [11, 11, 11], [11, 11, 11], [11, 11, 11]], [3, 3, 3, 1, 1, 1]), P, ASOF).code, 'MIXED_SIGNAL'); // T45
  assert.equal(TE.trendAssessment(seq(same, [2, 2, 2, 3, 3, 3]), P, ASOF).code, 'EFFORT_IMPROVEMENT_POSSIBLE'); // T46
  assert.equal(TE.trendAssessment(seq(Array(6).fill([12, 12, 12])), P, ASOF, { stepLimit: 'STEP_TOO_LARGE' }).code, 'STEP_TOO_LARGE'); // T47
  assert.equal(TE.trendAssessment(seq(same), P, ASOF, { maintenanceIntent: true }).code, 'MAINTENANCE'); // T48
  const broken = seq(same); broken[3] = ex(dates[3], [10, 10, 10], { protocol: { equipmentInstance: 'x' } });
  assert.equal(TE.trendAssessment(broken, P, ASOF).code, 'INSUFFICIENT_HISTORY'); // T49
  const plus = seq(same, [5, 5, 5, 5, 5, 5]).map((x) => ({ ...x, sets: x.sets.map((s) => ({ ...s, rirAtLeast: true })) }));
  assert.equal(TE.trendAssessment(plus, P, ASOF).code, 'INSUFFICIENT_HISTORY'); // 5+ nie exakt
  assert.equal(TE.trendAssessment(seq(same), P, ASOF).automaticChange, false);
});

test('P3-13 e1RM: aus, Modell nur mit ausdrücklicher Freigabe (T34–T38, T58)', () => {
  const c = { exerciseVerified: true, e1rmApproved: true, loadSemantics: 'total_external', firstPlannedWorkSet: true, kind: 'regular' };
  assert.deepEqual(TE.estimateE1rm(set(8), c), { enabled: false, value: null, code: 'E1RM_DISABLED' });
  const on = { enabled: true };
  const a = TE.estimateE1rm({ ...set(8), load: 60, rir: 2 }, c, on); assert.equal(a.epley, 80); assert.equal(a.brzycki, 80); // T34
  const b = TE.estimateE1rm({ ...set(5), load: 80, rir: 1 }, c, on); assert.equal(b.epley, 96); assert.ok(Math.abs(b.brzycki - 92.9032258) < 1e-6); // T35
  assert.equal(TE.estimateE1rm({ ...set(12), rir: 2 }, c, on).code, 'E1RM_NOT_ELIGIBLE'); // T36
  for (const o of [{ rir: null }, { rir: 5, rirAtLeast: true }, { rirConfidence: 'low' }, { load: Infinity }]) assert.equal(TE.estimateE1rm({ ...set(5), ...o }, c, on).code, 'E1RM_NOT_ELIGIBLE'); // T37/T58
  assert.equal(TE.estimateE1rm(set(5), { ...c, firstPlannedWorkSet: false }, on).code, 'E1RM_NOT_ELIGIBLE'); // T38
  assert.equal(TE.E1RM_ENABLED, false);
});

test('P3-14 Planer übernimmt bestätigte Last nur aus geeigneter Historie (Integration P2)', () => {
  const req = { accountRef: 'sim', goal: 'hypertrophy', experience: 'intermediate', daysPerWeek: 3, sessionMinutes: 60, equipment: { location: 'gym', home: [] }, exclusions: { exerciseIds: [], familyIds: [], unresolved: [] }, safety: { decisionRef: 'sim', released: true } };
  const plan = TE.buildWeekPlan(req, SIM);
  const e = plan.sessions[0].exercises.find((x) => x.role === 'main' && x.load.mode === 'calibrate');
  const x = SIM.byId(e.exerciseId);
  const proto = { exerciseId: x.exerciseId, variantVersion: 1, equipmentInstance: 'default', loadSemantics: x.load.semantics, unit: x.load.unit, sideContext: x.movement.sideMode, protocolVersion: TE.POLICY_VERSION, sets: e.sets, targetKind: 'reps', repMin: e.repRange[0], repMax: e.repRange[1], targetRir: e.targetRir, restSec: e.restSec, orderSlot: e.slotId };
  const mk = (o = {}) => ({ exposureId: 'p-' + JSON.stringify(o).length, performedOn: '2026-12-10', kind: 'regular', status: 'completed', protocol: proto, sets: Array.from({ length: e.sets }, (_, i) => set(10, { restSec: i ? e.restSec : null, ...o })) });
  const good = TE.buildWeekPlan({ ...req, history: { asOf: ASOF, exposures: [mk()] } }, SIM).sessions[0].exercises.find((y) => y.exerciseId === e.exerciseId);
  assert.equal(good.load.mode, 'absolute');
  const bad = TE.buildWeekPlan({ ...req, history: { asOf: ASOF, exposures: [mk({ pain: 'unknown' })] } }, SIM).sessions[0].exercises.find((y) => y.exerciseId === e.exerciseId);
  if (bad) assert.equal(bad.load.mode, 'calibrate');
});

test('P3-15 P4-Schnittstellen (GEÄNDERT in P4: strenges Check-in-Schema, Zeitfenster, Quellplan-Pflicht der Vorschau)', () => {
  assert.equal(TE.transitionPhase('regular', 'deload').code, 'TRANSITION_NOT_ALLOWED');
  assert.equal(TE.transitionPhase('deload_proposed', 'deload').code, 'USER_CONFIRMATION_REQUIRED');
  assert.equal(TE.transitionPhase('deload_proposed', 'deload', { userConfirmed: true }).ok, true);
  assert.equal(TE.transitionPhase('reentry_proposed', 'reentry', { userConfirmed: true, safetyHold: true }).code, 'SAFETY_HOLD_ACTIVE');
  assert.equal(TE.transitionPhase('paused', 'regular').code, 'TRANSITION_NOT_ALLOWED'); // kein Wiedereinstieg durch Zeitablauf
  const sum = TE.trainingLoadSummary([ex('2026-12-08'), ex('2026-12-11', [12, 12, 12], { kind: 'deload' })], '2026-12-01', ASOF);
  assert.equal(sum.score, null); assert.equal(sum.byKind.regular.workSets, 3); assert.equal(sum.byKind.deload.workSets, 3); assert.equal(sum.volumeLoadBySemantics['total_external:kg'], 60 * 72);
  assert.deepEqual(TE.validateCheckin({ checkinId: 'c', sessionId: 's', phase: 'post', recordedAt: '2026-12-11T19:00:00Z' }), []);
  assert.ok(TE.validateCheckin({ checkinId: 'c', sessionId: 's', phase: 'post', recordedAt: 'x', sleepMinutes: 3000 }).includes('sleepMinutes'));
  const s = (id, d, o = {}) => ({ sessionId: id, localDate: d, startedAt: d + 'T17:00:00Z', endedAt: d + 'T18:00:00Z', mode: 'regular', status: 'completed', performanceSignal: 'comparable_performance_drop', painOrSafetyEvent: false, ...o });
  const c = (id, d) => ({ checkinId: 'c-' + id, sessionId: id, phase: 'post', recordedAt: d + 'T20:00:00Z', recoveryConcern: 'unusual_fatigue', affectsTraining: true, alternativeExplanation: 'none_reported', scope: 'general' });
  assert.equal(TE.deloadCandidate([s('a', '2026-12-05'), s('b', '2026-12-10')], [c('a', '2026-12-05'), c('b', '2026-12-10')], ASOF).candidate, true);
  assert.equal(TE.deloadCandidate([s('a', '2026-12-10'), s('b', '2026-12-10')], [c('a', '2026-12-10'), c('b', '2026-12-10')], ASOF).candidate, false); // gleicher Tag
  assert.equal(TE.deloadCandidate([s('a', '2026-12-05'), s('b', '2026-12-10')], [c('a', '2026-12-05')], ASOF).candidate, false); // ohne Ermüdungsrückmeldung
  assert.equal(TE.deloadCandidate([s('a', '2026-11-25'), s('b', '2026-12-10')], [c('a', '2026-11-25'), c('b', '2026-12-10')], ASOF).candidate, false); // Fenster D−13
  const src = { planVersion: 'plan-1', mode: 'regular' };
  const pv = TE.reducedSessionPreview('deload', [{ exerciseId: 'e', sets: 3, rirRange: [2, 3], restSec: 120 }, { exerciseId: 'f', sets: 1, rirRange: [2, 3], restSec: 90 }], src);
  assert.deepEqual(pv.items.map((i) => [i.sets, i.rirRange, i.restSec]), [[1, [4, 5], 120], [1, [4, 5], 90]]);
  assert.equal(pv.applied, false); assert.equal(pv.items[0].load.automatic, false);
  assert.deepEqual(TE.reducedSessionPreview('reentry', [{ exerciseId: 'e', sets: 4, rirRange: [2, 3], restSec: 120 }], src).items[0].sets, 3);
  assert.equal(TE.adaptiveSignal(rec(two()), { code: 'POSSIBLE_PLATEAU' }).automaticDeload, false);
  assert.equal(TE.ADAPTATION_RELEASED, false);
});

test('P3-16 Begründung: jede Entscheidung trägt nutzerlesbare Erklärung, Codes vollständig abgebildet', () => {
  const cases = [rec([]), rec(two()), rec([ex('2026-12-11', [7, 7, 6])]), rec(two(), { safety: { ...SAFE, excluded: true } }), rec(two(), { availableLoads: { ...LOADS, values: [55, 60] } })];
  for (const r of cases) {
    assert.equal(r.explanation[0], TE.DECISION_TEXT[r.decision]);
    assert.ok(r.explanation.length >= 1 + (r.codes.length ? 1 : 0) || r.codes.every((c) => !TE.CODE_TEXT[c]));
  }
  assert.ok(rec(two()).explanation.some((t) => /Bestätigung/.test(t)));
});
