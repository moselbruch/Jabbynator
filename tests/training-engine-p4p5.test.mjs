// P4 adaptive Steuerung, P5 Cardio, P6-Schnittstelle. Synthetische Daten, simulierter Katalog, keine KI-Aufrufe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as TE from '../js/training-engine/index.js';
import { simulatedDb } from './fixtures/training-engine/sim-db.mjs';

const SIM = simulatedDb();
const ASOF = '2026-12-13';
const SAFE = { released: true, profileConfirmed: true, painOrWarning: false };
const ck = (o = {}) => ({ checkinId: 'c1', sessionId: 's1', phase: 'post', recordedAt: '2026-12-10T20:00:00Z', ...o });
const sess = (id, d, o = {}) => ({ sessionId: id, domain: 'strength', localDate: d, startedAt: d + 'T17:00:00Z', endedAt: d + 'T18:00:00Z', mode: 'regular', status: 'completed', performanceSignal: 'comparable_performance_drop', painOrSafetyEvent: false, ...o });
const post = (id, d, o = {}) => ({ checkinId: 'p-' + id, sessionId: id, phase: 'post', recordedAt: d + 'T20:00:00Z', recoveryConcern: 'unusual_fatigue', affectsTraining: true, alternativeExplanation: 'none_reported', scope: 'general', ...o });
const REQ = { accountRef: 'sim', goal: 'hypertrophy', experience: 'intermediate', daysPerWeek: 3, sessionMinutes: 60, trainingDays: [0, 2, 4], equipment: { location: 'gym', home: [] }, exclusions: { exerciseIds: [], familyIds: [], unresolved: [] }, safety: { decisionRef: 'sim', released: true } };
const WEEK = TE.buildWeekPlan(REQ, SIM);
const SRC = { planVersion: 'plan-1', mode: 'regular' };

test('P4-01 Check-in-Schema streng; fehlend bleibt unbekannt', () => {
  assert.deepEqual(TE.validateCheckin(ck()), []);
  assert.ok(TE.validateCheckin(ck({ mood: 'gut' })).includes('unknownField:mood'));
  assert.ok(TE.validateCheckin(ck({ recordedAt: '2026-12-10 20:00' })).includes('recordedAt')); // Zone Pflicht
  assert.ok(TE.validateCheckin(ck({ recordedAt: '2026-02-30T10:00:00Z' })).includes('recordedAt'));
  assert.deepEqual(TE.validateCheckin(ck({ sleepMinutes: 0 })), []); // 0 = ausdrücklich kein Schlaf
  assert.ok(TE.validateCheckin(ck({ sleepMinutes: 1441 })).includes('sleepMinutes'));
  assert.ok(TE.validateCheckin(ck({ sleepMinutes: 7.5 })).includes('sleepMinutes'));
  assert.ok(TE.validateCheckin(ck({ fatigue: 'tired' })).includes('fatigue'));
  assert.deepEqual(TE.validateCheckin(ck({ soreness: { status: 'reported', regions: [{ region: 'quads', level: 'mild', affectsMovement: false }] } })), []);
  assert.ok(TE.validateCheckin(ck({ soreness: { status: 'none_reported', regions: [{ region: 'quads', level: 'mild', affectsMovement: false }] } })).includes('soreness.regions'));
  assert.ok(TE.validateCheckin(ck({ phase: 'pre', alternativeExplanation: 'none_reported' })).includes('alternativeExplanation.prePhase'));
  assert.ok(TE.validateCheckin(ck({ sessionRpe: { value: 8 } })).includes('sessionRpe')); // Skala Pflicht
  assert.deepEqual(TE.validateCheckin(null), ['CHECKIN_NOT_OBJECT']);
});

test('P4-02 Dubletten, Revisionen, Konflikte, Löschung, Originalzeit', () => {
  const a = ck({ fatigue: 'usual' });
  assert.equal(TE.dedupeCheckins([a, structuredClone(a)]).duplicates, 1);
  assert.deepEqual(TE.dedupeCheckins([a, { ...a, fatigue: 'mild' }]).conflicts, ['c1']);
  const r2 = { ...a, revision: 2, fatigue: 'mild', recordedAt: '2026-12-11T08:00:00Z', originalRecordedAt: a.recordedAt };
  assert.equal(TE.dedupeCheckins([a, r2]).checkins[0].fatigue, 'mild');
  assert.equal(TE.checkinTime(r2), Date.parse(a.recordedAt)); // Korrektur behält Originalzeit
  assert.deepEqual(TE.dedupeCheckins([a, { ...r2, originalRecordedAt: undefined }]).conflicts, ['c1']); // Korrektur ohne Originalzeit verschiebt Zeit → Konflikt
  assert.equal(TE.dedupeCheckins([a, { ...a, revision: 2, deleted: true, originalRecordedAt: a.recordedAt }]).checkins.length, 0);
  const other = ck({ checkinId: 'c2', recoveryConcern: 'none' });
  assert.deepEqual(TE.dedupeCheckins([ck({ recoveryConcern: 'unusual_fatigue' }), other]).sessionConflicts, ['s1|post']);
  assert.equal(TE.dedupeCheckins([{ ...a, phase: 'x' }]).invalid.length, 1);
});

test('P4-03 Zeitfenster: Post 0–24 h nach Ende, Pre ≤ 12 h vor Beginn', () => {
  const s = sess('s1', '2026-12-10');
  assert.equal(TE.checkinTiming(s, ck({ recordedAt: '2026-12-11T18:00:00Z' })).code, 'WITHIN_WINDOW'); // genau 24 h
  assert.equal(TE.checkinTiming(s, ck({ recordedAt: '2026-12-11T18:01:00Z' })).code, 'POST_CHECKIN_LATE');
  assert.equal(TE.checkinTiming(s, ck({ recordedAt: '2026-12-10T17:30:00Z' })).code, 'POST_BEFORE_SESSION_END');
  assert.equal(TE.checkinTiming({ ...s, endedAt: undefined }, ck()).code, 'SESSION_END_UNKNOWN');
  assert.equal(TE.checkinTiming(s, ck({ recordedAt: '2026-12-10T20:00:00+02:00' })).code, 'WITHIN_WINDOW'); // Zeitzone beachtet (18:00Z)
  const pre = ck({ phase: 'pre' });
  assert.equal(TE.checkinTiming(s, { ...pre, recordedAt: '2026-12-10T05:00:00Z' }).code, 'WITHIN_WINDOW');
  assert.equal(TE.checkinTiming(s, { ...pre, recordedAt: '2026-12-10T04:59:00Z' }).code, 'PRE_CHECKIN_STALE');
  assert.equal(TE.checkinTiming(s, { ...pre, recordedAt: '2026-12-10T17:01:00Z' }).code, 'PRE_AFTER_SESSION_START');
});

test('P4-04 Deload-Detektor: konservativ bei spät, widersprüchlich, doppelt, Sicherheit; Kraft/Cardio getrennt', () => {
  const S = [sess('a', '2026-12-05'), sess('b', '2026-12-10')]; const C = [post('a', '2026-12-05'), post('b', '2026-12-10')];
  const ok = TE.deloadCandidate(S, C, ASOF);
  assert.equal(ok.candidate, true); assert.equal(ok.form, 'GENERAL_DELOAD_OPTION'); assert.equal(ok.automaticChange, false);
  const late = TE.deloadCandidate(S, [C[0], post('b', '2026-12-11', { recordedAt: '2026-12-11T19:00:00Z' })], ASOF);
  assert.equal(late.candidate, false); assert.ok(late.review.some((r) => r.code === 'POST_CHECKIN_LATE'));
  const conf = TE.deloadCandidate(S, [...C, { ...post('b', '2026-12-10'), checkinId: 'p-b2', recoveryConcern: 'none' }], ASOF);
  assert.equal(conf.candidate, false); assert.ok(conf.review.some((r) => r.code === 'CHECKIN_CONFLICT'));
  assert.equal(TE.deloadCandidate(S, [C[0], post('b', '2026-12-10', { alternativeExplanation: 'equipment_change' })], ASOF).candidate, false);
  assert.ok(TE.deloadCandidate(S, [C[0], post('b', '2026-12-10', { alternativeExplanation: 'unknown' })], ASOF).review.some((r) => r.code === 'ALTERNATIVE_EXPLANATION_UNCLEAR'));
  assert.equal(TE.deloadCandidate([S[0], { ...S[1], painOrSafetyEvent: true }], C, ASOF).code, 'SAFETY_REVIEW_FIRST');
  assert.equal(TE.deloadCandidate(S, [C[0], post('b', '2026-12-10', { symptomStatus: 'unsure' })], ASOF).code, 'SAFETY_REVIEW_FIRST');
  assert.equal(TE.deloadCandidate(S, C, ASOF, { safetyReports: [{ reportId: 'r1', kind: 'pain', status: 'open' }] }).code, 'SAFETY_REVIEW_FIRST');
  assert.equal(TE.deloadCandidate(S, C, ASOF, { consumedSessionIds: ['a'] }).candidate, false); // verbrauchter Trigger
  assert.equal(TE.deloadCandidate([S[0], S[0], S[1]], C, ASOF).qualifyingSessionIds.length, 2); // Duplikat zählt einmal
  assert.ok(TE.deloadCandidate([S[0], { ...S[0], performanceSignal: 'none' }, S[1]], C, ASOF).review.some((r) => r.code === 'SESSION_CONFLICT'));
  assert.equal(TE.deloadCandidate([S[0], { ...S[1], domain: 'cardio' }], C, ASOF).candidate, false); // kein addierter Score
  assert.equal(TE.deloadCandidate([{ ...S[0], domain: 'cardio' }, { ...S[1], domain: 'cardio' }], C, ASOF, { domain: 'cardio' }).candidate, true);
  assert.equal(TE.deloadCandidate(S, C.map((c) => ({ ...c, scope: 'local' })), ASOF).form, 'LOCAL_REVIEW_FIRST');
  assert.equal(TE.deloadCandidate(S, [C[0], post('b', '2026-12-10', { recordedAt: '2026-12-10T17:30:00Z' })], ASOF).candidate, false); // vor Sessionende
  assert.equal(TE.deloadCandidate([S[0], { ...S[1], mode: 'deload' }], C, ASOF).candidate, false);
  assert.equal(TE.deloadCandidate([S[0], { ...S[1], localDate: '2026-12-20' }], C, ASOF).candidate, false);
});

test('P4-05 Bereitschaft: Sicherheit zuerst, keine Selbstauflösung früherer Meldungen, Kontext ändert nichts', () => {
  const session = { sessionId: 's1', plannedStart: '2026-12-13T17:00:00Z' };
  const pre = (o = {}) => ({ checkinId: 'q', sessionId: 's1', phase: 'pre', recordedAt: '2026-12-13T09:00:00Z', ...o });
  const R = (o = {}) => TE.assessReadiness({ safety: SAFE, phase: 'regular', session, ...o });
  assert.equal(R({ safety: { ...SAFE, acuteRedFlag: true } }).decision, 'EMERGENCY_STOP');
  assert.equal(R({ safety: { released: true, profileConfirmed: true } }).decision, 'SAFETY_BLOCK'); // painOrWarning fehlt
  const open = [{ reportId: 'r1', kind: 'pain', status: 'open' }];
  assert.equal(R({ safetyReports: open, preCheckin: pre({ fatigue: 'usual', readiness: 'usual_or_better', symptomStatus: 'explicit_none' }) }).decision, 'SAFETY_BLOCK');
  assert.equal(R({ safetyReports: [{ reportId: 'r1', kind: 'pain', status: 'resolved' }] }).decision, 'SAFETY_BLOCK'); // ohne Safety-Flow keine Auflösung
  assert.equal(R({ safetyReports: [{ reportId: 'r1', kind: 'pain', status: 'resolved_by_safety_flow', resolution: { safetyFlowRef: 'sf-1', resolvedAt: '2026-12-12T10:00:00Z' } }] }).decision, 'REGULAR');
  assert.equal(R({ preCheckin: pre({ symptomStatus: 'unsure' }) }).decision, 'SAFETY_BLOCK');
  assert.equal(R({ preCheckin: pre({ fatigue: 'bad' }) }).decision, 'DATA_REVIEW');
  assert.equal(R({ phase: 'paused' }).decision, 'PAUSED');
  assert.equal(R({ preCheckin: pre({ userIntent: 'pause' }) }).decision, 'USER_REQUEST');
  assert.equal(R({ preCheckin: pre({ fatigue: 'severe' }) }).decision, 'RECOVERY_REVIEW');
  const a = R({ preCheckin: pre({ fatigue: 'unusual', affectsTraining: true }) }); assert.equal(a.decision, 'ACUTE_ADJUSTMENT'); assert.equal(a.progressionAllowed, false);
  const c = R({ preCheckin: pre({ sleepQuality: 'poor', stress: 'high' }) }); assert.equal(c.decision, 'CONTEXT_ONLY'); assert.equal(c.automaticChange, false);
  const stale = R({ preCheckin: pre({ recordedAt: '2026-12-12T09:00:00Z', fatigue: 'severe' }) });
  assert.equal(stale.decision, 'REGULAR'); assert.ok(stale.codes.includes('PRECHECKIN_PRE_CHECKIN_STALE')); assert.equal(stale.wellnessUnknown, true);
  assert.equal(R().wellnessUnknown, true); assert.doesNotMatch(R().explanation[0], /erholt sein/);
});

test('P4-06 Vorschau: strenge Eingaben, reguläre Quelle, echte Reduktion, akute Optionen (M09 §7.3)', () => {
  const it = { exerciseId: 'e', sets: 4, rirRange: [2, 3], restSec: 120 };
  assert.equal(TE.reducedSessionPreview('deload', [it]).code, 'SOURCE_PLAN_MISSING');
  assert.equal(TE.reducedSessionPreview('deload', [it], { planVersion: 'p', mode: 'deload' }).code, 'SOURCE_NOT_REGULAR');
  for (const bad of [[], [{ ...it, sets: 0 }], [{ ...it, rirRange: [3, 2] }], [{ ...it, restSec: NaN }], [it, it], [{ ...it, extra: 1 }], [{ ...it, sets: 2.5 }], 'x'])
    assert.equal(TE.reducedSessionPreview('deload', bad, SRC).code, 'INPUT_INVALID', JSON.stringify(bad));
  assert.equal(TE.reducedSessionPreview('deload', [{ ...it, sets: 1 }], SRC).code, 'NO_REAL_REDUCTION_REVIEW');
  const d = TE.reducedSessionPreview('deload', [{ ...it, sets: 5, rirRange: [4, 6] }], SRC).items[0];
  assert.deepEqual([d.sets, d.rirRange, d.restSec], [3, [4, 6], 120]); // nie weniger Reserve als vorher
  const a = TE.acuteAdjustmentPreview([it], { options: ['A', 'B'], sourcePlan: SRC });
  assert.deepEqual([a.items[0].sets, a.items[0].rirRange, a.items[0].restSec], [3, [3, 4], 120]); assert.equal(a.countsForProgression, false);
  assert.equal(TE.acuteAdjustmentPreview([{ ...it, sets: 1, rirRange: [4, 5] }], { options: ['A', 'B'], sourcePlan: SRC }).code, 'NO_MEANINGFUL_REDUCTION_OFFER_PAUSE_OR_REVIEW');
  assert.equal(TE.acuteAdjustmentPreview([it], { options: ['C'], sourcePlan: SRC }).code, 'OPTION_INVALID');
  const local = TE.acuteAdjustmentPreview([it, { ...it, exerciseId: 'f' }], { options: ['A'], sourcePlan: SRC, scopeExerciseIds: ['f'] });
  assert.deepEqual(local.items.map((x) => x.sets), [4, 3]);
});

test('P4-07 Deload-Woche: Tage gleich, Sätze/Reserve reduziert, Pausen gleich, Zeit neu, Übernahme mit erneuter Prüfung', () => {
  assert.equal(TE.planDeload(WEEK, { planVersion: 'plan-1', safetyRevision: 's-1', durationDays: 7 }).code, 'NO_TRIGGER_OR_USER_REQUEST');
  assert.equal(TE.planDeload(WEEK, { planVersion: 'plan-1', safetyRevision: 's-1', userRequested: true }).code, 'DURATION_CHOICE_REQUIRED');
  assert.equal(TE.planDeload({ ...WEEK, phase: 'deload' }, { planVersion: 'plan-1', safetyRevision: 's-1', userRequested: true, durationDays: 7 }).code, 'SOURCE_NOT_REGULAR');
  const p = TE.planDeload(WEEK, { planVersion: 'plan-1', safetyRevision: 's-1', userRequested: true, durationDays: 6 });
  assert.equal(p.code, 'DELOAD_PROPOSAL'); assert.ok(p.weeklySets.after < p.weeklySets.before);
  assert.deepEqual(p.sessions.map((s) => s.weekday), WEEK.sessions.map((s) => s.weekday));
  for (const s of p.sessions) {
    assert.ok(s.minutesAfter.typical < s.minutesBefore.typical); assert.equal(s.freedTimeFilled, false);
    for (const e of s.exercises) { const o = WEEK.sessions[s.index].exercises.find((x) => x.exerciseId === e.exerciseId); assert.equal(e.restSec, o.restSec); assert.equal(e.sets, Math.max(1, Math.floor(o.sets * 0.6))); assert.ok(e.rirRange[0] >= 4); assert.equal(e.load.automatic, false); }
  }
  assert.equal(p.cardioAdded, false);
  const cur = { planVersion: 'plan-1', safetyRevision: 's-1', safety: SAFE, phase: 'deload_proposed' };
  const ok = TE.applyAdaptation(p.proposal, cur, 'accept');
  assert.equal(ok.code, 'APPLIED'); assert.equal(ok.phase, 'deload'); assert.equal(ok.transition.userConfirmed, true);
  assert.equal(TE.applyAdaptation(p.proposal, { ...cur, appliedProposalIds: [p.proposal.proposalId] }, 'accept').code, 'PROPOSAL_ALREADY_APPLIED');
  assert.equal(TE.applyAdaptation(p.proposal, { ...cur, safetyRevision: 's-2' }, 'accept').code, 'PROPOSAL_STALE');
  assert.equal(TE.applyAdaptation(p.proposal, { ...cur, safetyReports: [{ reportId: 'r', status: 'open' }] }, 'accept').code, 'SAFETY_BLOCK');
  assert.equal(TE.applyAdaptation(p.proposal, { ...cur, phase: 'regular' }, 'accept').code, 'PHASE_MISMATCH');
  assert.equal(TE.applyAdaptation(p.proposal, cur, 'reject').code, 'REJECTED_BY_USER');
});

test('P4-08 Wiedereinstieg: nur mit Bereitschaft und Sicherheit, Last kalibrieren, kein Nachholen', () => {
  const o = { planVersion: 'plan-1', safetyRevision: 's-1', lastTrainingDate: '2026-10-20', asOf: ASOF, safety: SAFE };
  assert.equal(TE.planReentry(WEEK, o).code, 'READINESS_CONFIRMATION_REQUIRED');
  assert.equal(TE.planReentry(WEEK, { ...o, readinessConfirmed: true, safetyReports: [{ reportId: 'r', status: 'open' }] }).code, 'SAFETY_BLOCK');
  assert.equal(TE.planReentry(WEEK, { ...o, readinessConfirmed: true, lastTrainingDate: '2026-12-20' }).code, 'DATES_INVALID');
  const r = TE.planReentry(WEEK, { ...o, readinessConfirmed: true });
  assert.equal(r.code, 'REENTRY_PROPOSAL'); assert.equal(r.interruption, true); assert.equal(r.gapDays, 54); assert.equal(r.noMakeUp, true);
  assert.ok(r.sessions.every((s) => s.exercises.every((e) => e.load.mode === 'calibrate' && e.rirRange[0] >= 3)));
  assert.equal(TE.transitionPhase('paused', 'reentry_proposed', { userConfirmed: true, reasonCode: 'INTERRUPTION' }).record.reasonText, 'Trainingsunterbrechung');
});

test('P4-09 Stagnation vs. Gerätelimit, Frequenz nur per Wahl, Regenerationsplanung, Review ohne Kalender-Deload', () => {
  assert.equal(TE.classifyStagnation({ decision: 'STEP_TOO_LARGE', codes: [] }, { code: 'INSUFFICIENT_HISTORY' }).kind, 'equipment_limit');
  const pl = TE.classifyStagnation({ decision: 'HOLD', codes: [] }, { code: 'POSSIBLE_PLATEAU' });
  assert.equal(pl.kind, 'possible_plateau'); assert.equal(pl.automaticVolumeChange, false); assert.ok(pl.checklist.length > 0);
  assert.equal(TE.classifyStagnation({ decision: 'BLOCK_AUTOMATIC_PROGRESSION', codes: [] }, { code: 'POSSIBLE_PLATEAU' }).kind, 'blocked_or_data');
  const f = TE.frequencyChangeProposal(REQ, [1, 4], SIM, { planVersion: 'plan-1', safetyRevision: 's-1' });
  assert.equal(f.code, 'FREQUENCY_CHANGE_PROPOSAL'); assert.equal(f.plan.sessions.length, 2); assert.equal(f.requiresUserConfirmation, true);
  assert.equal(TE.frequencyChangeProposal(REQ, [1, 1], SIM, { planVersion: 'p', safetyRevision: 's' }).code, 'DAYS_INVALID');
  const consec = TE.buildWeekPlan({ ...REQ, daysPerWeek: 4, trainingDays: [0, 1, 3, 4] }, SIM);
  const rc = TE.recoveryPlanCheck(consec, SIM);
  assert.equal(rc.ok, true); assert.equal(rc.score, null);
  if (rc.consecutiveOverlaps.length) assert.equal(rc.code, 'CONSECUTIVE_DAY_OVERLAP_INFO');
  if (rc.reorderOption) assert.ok(rc.reorderOption.consecutiveOverlaps.length <= rc.consecutiveOverlaps.length);
  assert.equal(TE.recoveryPlanCheck({ ...WEEK, sessions: WEEK.sessions.map((s) => ({ ...s, weekday: null })) }, SIM).code, 'WEEKDAYS_UNKNOWN');
  assert.equal(TE.programReview({ phase: 'regular', phaseSince: '2026-11-01' }, ASOF).code, 'REVIEW_INTERVAL_CHOICE_REQUIRED');
  const rv = TE.programReview({ phase: 'regular', phaseSince: '2026-11-01', reviewWeeks: 4 }, ASOF);
  assert.equal(rv.code, 'PLANNED_REVIEW_DUE'); assert.equal(rv.automaticDeload, false);
  assert.equal(TE.programReview({ phase: 'regular', phaseSince: '2026-11-01', reviewWeeks: 8 }, ASOF).code, 'REVIEW_INTERVAL_INVALID');
});

test('P4-10 Anpassungsoptionen: Sicherheit vor allem, nie automatisch', () => {
  assert.equal(TE.adaptationOptions({ readiness: { decision: 'SAFETY_BLOCK' } }).progressionAllowed, false);
  const o = TE.adaptationOptions({ readiness: { decision: 'REGULAR' }, deload: { candidate: true, form: 'GENERAL_DELOAD_OPTION' }, stagnation: [{ kind: 'equipment_limit' }] });
  assert.equal(o.progressionAllowed, false); assert.ok(o.options.every((x) => x.automatic === false));
  assert.ok(o.options.some((x) => x.kind === 'deload_week_option')); assert.ok(o.options.some((x) => x.kind === 'equipment_limit'));
  assert.equal(TE.adaptationOptions({ readiness: { decision: 'CONTEXT_ONLY' } }).progressionAllowed, true);
});

// ───────────────────────── P5 ─────────────────────────
const interval = (rec = 5) => ({ method: 'interval', segments: [{ id: 'w', kind: 'warmup', durationSec: 300, intensity: 'easy', active: true },
  ...Array.from({ length: 6 }, (_, i) => [{ id: 'x' + i, kind: 'work', durationSec: 60, intensity: 'vigorous', active: true }, ...(i < rec ? [{ id: 'r' + i, kind: 'recovery', durationSec: 120, intensity: 'easy', active: i % 2 === 0 }] : [])]).flat(),
  { id: 'c', kind: 'cooldown', durationSec: 300, intensity: 'easy', active: true }] });

test('P5-01 Intensität: Sprechtest, eigene Skala, keine RIR-/Borg-Umrechnung (C11-025…029, 040)', () => {
  assert.equal(TE.classifyIntensity({ effort: { scaleId: 'aerobic_effort_0_10', value: 5 }, talkTest: 'talk_not_sing' }).intent, 'moderate'); // C11-026
  assert.equal(TE.classifyIntensity({ effort: { value: 8 } }).codes[0], 'CARDIO_SCALE_MISMATCH'); // C11-028
  assert.equal(TE.validateEffort({ scaleId: 'rir', value: 2 }), 'CARDIO_SCALE_MISMATCH'); // C11-025
  const b = TE.classifyIntensity({ effort: { scaleId: 'borg_6_20', value: 13 } }); assert.equal(b.intent, 'unknown'); assert.ok(b.codes.includes('SCALE_NOT_CONVERTED')); // C11-027
  assert.equal(TE.classifyIntensity({ talkTest: 'unknown' }).intent, 'unknown'); // C11-029
  assert.ok(TE.classifyIntensity({ effort: { scaleId: 'aerobic_effort_0_10', value: 8 }, talkTest: 'easy_talk' }).codes.includes('CARDIO_INTENSITY_CONFLICT'));
  assert.equal(TE.classifyIntensity({ effort: { scaleId: 'aerobic_effort_0_10', value: 3 } }).intent, 'easy');
});

test('P5-02 Herzfrequenz: Rechnung getrennt, nie Verordnung (C11-034…040)', () => {
  const ref = { hrMax: { bpm: 180, source: 'qualified_measurement' }, hrRest: { bpm: 60, source: 'documented_rest_measurement' } };
  assert.equal(TE.hrReserveTarget(ref, 0.4).targetBpm, 108); assert.equal(TE.hrReserveTarget(ref, 0.59).targetBpm, 130.8); // C11-034
  assert.equal(TE.hrMaxFraction(ref, 0.6).targetBpm, 108); assert.equal(TE.hrReserveTarget(ref, 0.6).targetBpm, 132); // C11-035
  const t = TE.hrMaxEstimate(40); assert.equal(t.bpm, 180); assert.equal(t.source, 'age_estimate'); assert.equal(t.usableForPrescription, false); // C11-036
  for (const bad of [{ ...ref, hrRest: { bpm: 190, source: 'documented_rest_measurement' } }, { ...ref, hrMax: { bpm: NaN, source: 'qualified_measurement' } }, { ...ref, hrMax: { bpm: -1, source: 'qualified_measurement' } }])
    assert.equal(TE.hrReserveTarget(bad, 0.5).code, 'HR_REFERENCE_INVALID'); // C11-037
  assert.equal(TE.hrReserveTarget({ ...ref, hrMax: { bpm: 175, source: 'observed_peak' } }, 0.5).code, 'HR_MAX_NOT_MEASURED'); // C11-038
  const g = TE.hrGuidance(ref, { hrAffectingFactor: null }); assert.equal(g.prescription, null); assert.ok(g.codes.includes('HR_AFFECTING_FACTOR_UNCLEAR')); // C11-039
  assert.equal(TE.hrGuidance(ref, { hrAffectingFactor: false, reliability: 'confirmed' }).code, 'HR_TARGET_UNSUPPORTED'); // Flag aus
  assert.equal(TE.intensityHrConflict('vigorous', 95, ref).code, 'CARDIO_INTENSITY_CONFLICT'); // C11-040
  assert.equal(TE.HR_TARGETS_RELEASED, false);
});

test('P5-03 Segmente und Zeit (C11-044…049)', () => {
  const t = TE.cardioTimeline(interval()); assert.equal(t.executionSec, 1560); assert.equal(t.activeByIntensity.vigorous, 360); // C11-044
  assert.equal(TE.cardioTimeline(interval(6)).executionSec, 1680); // C11-045
  const s = TE.cardioTimeline({ ...interval(), setupSec: 60, bufferSec: 120 }); assert.equal(s.totalSec, 1740); assert.equal(s.executionSec, 1560); // C11-046
  assert.ok(t.passiveSec > 0); assert.equal(t.activeSec + t.passiveSec, 1560); // C11-047
  for (const d of [-1, 0, NaN, Infinity, 1.5]) assert.equal(TE.cardioTimeline({ segments: [{ id: 'a', kind: 'work', durationSec: d, intensity: 'easy', active: true }] }).code, 'CARDIO_SEGMENT_INVALID'); // C11-048
  assert.equal(TE.cardioTimeline({ segments: Array.from({ length: 51 }, (_, i) => ({ id: 's' + i, kind: 'work', durationSec: 10, intensity: 'easy', active: true })) }).code, 'CARDIO_SEGMENT_INVALID');
  assert.equal(TE.cardioTimeline({ ...interval(), totalDurationSec: 1500 }).code, 'CARDIO_DURATION_MISMATCH'); // C11-049
});

test('P5-04 Freigabe-Gate: HIIT/SIT gesperrt, moderate Intervalle nicht freigegeben (C11-041…043)', () => {
  assert.equal(TE.cardioBlockGate(interval()).code, 'HIIT_NOT_AVAILABLE');
  assert.equal(TE.cardioBlockGate({ ...interval(), freeText: 'All-out Sprint am Ende' }).code, 'SIT_NOT_SUPPORTED');
  const mi = { method: 'interval', segments: [{ id: 'a', kind: 'work', durationSec: 300, intensity: 'moderate', active: true }, { id: 'b', kind: 'recovery', durationSec: 120, intensity: 'easy', active: true }, { id: 'c', kind: 'work', durationSec: 300, intensity: 'moderate', active: true }] };
  assert.equal(TE.cardioBlockGate(mi).code, 'MODERATE_INTERVALS_NOT_RELEASED');
  assert.equal(TE.cardioBlockGate({ method: 'continuous', segments: [{ id: 'm', kind: 'work', durationSec: 1200, intensity: 'moderate', active: true }] }).ok, true);
  assert.equal(TE.HIIT_ENABLED, false);
});

test('P5-05 Dosis und Tempo: keine Doppelzählung, unbekannt bleibt unbekannt, keine Kalorien (C11-074…079, 089/090)', () => {
  const seg = (sec, intensity, o = {}) => ({ durationSec: sec, intensity, active: true, classificationStatus: 'self_report', ...o });
  assert.equal(TE.weeklyDose([{ activityId: 'a', segments: [seg(3600, 'moderate')] }, { activityId: 'b', segments: [seg(1200, 'vigorous')] }]).equivalentModerateMin, 100); // C11-074
  const iv = TE.cardioTimeline(interval());
  assert.equal(TE.weeklyDose([{ activityId: 'i', segments: [seg(360, 'vigorous'), seg(iv.executionSec - 360, 'easy')] }]).equivalentModerateMin, 12); // C11-075
  const two = TE.weeklyDose([{ activityId: 'x', startedAt: '2026-12-10T10:00:00Z', endedAt: '2026-12-10T10:20:00Z', segments: [seg(1200, 'moderate')] }, { activityId: 'y', startedAt: '2026-12-10T10:00:00Z', endedAt: '2026-12-10T10:20:00Z', segments: [seg(1200, 'moderate')] }]);
  assert.equal(two.moderateMin, 20); assert.deepEqual(two.unclearActivityIds, ['y']); // C11-076
  assert.equal(TE.weeklyDose([]).complete, true); assert.equal(TE.weeklyDose([]).moderateMin, 0); // C11-077: keine Soll-Addition
  const m = TE.weeklyDose([{ activityId: 'z', segments: [seg(300, 'easy'), seg(180, 'moderate'), seg(120, 'unknown', { classificationStatus: 'unknown' })] }]);
  assert.equal(m.moderateMin, 3); assert.equal(m.complete, false); assert.equal(m.calories, null); // C11-078/079
  assert.deepEqual([TE.paceAndSpeed(3000, 1800).speedKmh, TE.paceAndSpeed(3000, 1800).paceSecPerKm], [6, 600]); // C11-089
  for (const [d, t] of [[0, 1800], [3000, 0], [-1, 10], [null, 10]]) assert.equal(TE.paceAndSpeed(d, t).code, 'PACE_NOT_COMPUTABLE'); // C11-090
});

const BLOCK = { blockId: 'cardio_mo', slotId: 'mo', protocolId: 'bike|moderate|continuous', method: 'continuous', phase: 'regular',
  segments: [{ id: 's1', kind: 'warmup', durationSec: 180, intensity: 'easy', active: true }, { id: 's2', kind: 'work', durationSec: 1200, intensity: 'moderate', active: true }, { id: 's3', kind: 'cooldown', durationSec: 180, intensity: 'easy', active: true }], setupSec: 60, bufferSec: 120 };
const log = (id, d, o = {}) => ({ logId: id, blockId: 'cardio_mo', protocolId: BLOCK.protocolId, modalityId: 'sim.stationary_bike', planRevision: 'plan-1', slotId: 'mo', localDate: d,
  startedAt: d + 'T07:00:00Z', endedAt: d + 'T07:30:00Z', status: 'completed', phase: 'regular', confirmed: true,
  actualSegments: [{ plannedId: 's1', durationSec: 180, intensity: 'easy', active: true }, { plannedId: 's2', durationSec: o.mainSec ?? 1200, intensity: 'moderate', active: true }, { plannedId: 's3', durationSec: 180, intensity: 'easy', active: true }],
  mainEffort: { scaleId: 'aerobic_effort_0_10', value: 5 }, talkTest: 'talk_not_sing', symptomStatus: 'explicit_none', tolerance: 'as_planned', disruptiveFatigue: false, ...o });
const CP = (logs, o = {}) => TE.proposeCardioProgression({ safety: SAFE, readinessDecision: 'REGULAR', phase: 'regular', block: BLOCK, progressionOptIn: true, logs, asOf: ASOF, planRevision: 'plan-1', profileRevision: 'prof-1',
  time: { budgetSec: 3600, kind: 'flexible', otherTypicalSec: 0, otherLongSec: 0 }, ...o });

test('P5-06 Ausdauerprogression (C11-056…073, 084/085)', () => {
  const L = [log('l1', '2026-12-07'), log('l2', '2026-12-10')];
  const p = CP(L); assert.equal(p.code, 'PROPOSE_DURATION_INCREASE'); assert.equal(p.proposal.changes.workDurationSec.to, 1320); assert.equal(p.requiresUserConfirmation, true); // C11-056 (20 → 22)
  assert.equal(TE.cardioStepMinutes(45 * 60), 4); assert.equal(TE.cardioStepMinutes(8 * 60), 0); assert.equal(TE.cardioStepMinutes(60 * 60), 5); // C11-057/058
  const short = { ...BLOCK, segments: BLOCK.segments.map((s) => (s.id === 's2' ? { ...s, durationSec: 480 } : s)) };
  assert.equal(CP([log('a', '2026-12-07', { mainSec: 480 }), log('b', '2026-12-10', { mainSec: 480 })], { block: short }).code, 'HOLD_SMALL_STEP');
  assert.equal(CP([L[1], structuredClone(L[1])]).code, 'HOLD_INSUFFICIENT_DATA'); // C11-059
  assert.equal(CP([log('a', '2026-12-10'), log('b', '2026-12-10', { startedAt: '2026-12-10T17:00:00Z', endedAt: '2026-12-10T17:30:00Z' })]).code, 'HOLD_INSUFFICIENT_DATA'); // C11-060
  assert.equal(CP([log('a', '2026-11-29'), log('b', '2026-12-10')]).code, 'HOLD_INSUFFICIENT_DATA'); // C11-061 (Tag 14 außerhalb 0–13)
  assert.equal(CP([log('a', '2026-11-30'), log('b', '2026-12-10')]).code, 'PROPOSE_DURATION_INCREASE'); // Tag 13 innerhalb
  assert.equal(CP([...L, log('f', '2026-12-20')]).code, 'HOLD_REVIEW'); // C11-062
  assert.equal(CP([...L, log('x', '2026-12-12', { status: 'stopped' })]).code, 'HOLD_REVIEW'); // C11-063 kein Cherry-Picking
  assert.equal(CP([...L, { logId: 'sk', blockId: 'cardio_mo', protocolId: BLOCK.protocolId, modalityId: 'sim.stationary_bike', planRevision: 'plan-1', slotId: 'mo', localDate: '2026-12-12', status: 'skipped', phase: 'regular' }]).code, 'PROPOSE_DURATION_INCREASE'); // C11-064
  assert.equal(CP([log('a', '2026-12-07'), log('b', '2026-12-10', { protocolId: 'tread|moderate|continuous' })]).code, 'HOLD_REVIEW'); // C11-065
  assert.equal(CP(L, { progressionOptIn: false }).code, 'HOLD_MAINTENANCE'); // C11-066
  assert.equal(CP([L[0], log('b', '2026-12-10', { tolerance: 'unknown' })]).code, 'HOLD_REVIEW'); // C11-067
  assert.equal(CP([L[0], log('b', '2026-12-10', { disruptiveFatigue: true })]).code, 'HOLD_OR_REVIEW_SAFETY'); // C11-068
  assert.equal(CP(L, { competingProposal: true }).code, 'REVIEW_CONFLICT'); // C11-071
  assert.equal(CP(L, { phase: 'reentry' }).code, 'HOLD_PHASE'); // C11-073
  assert.equal(CP(L, { readinessDecision: 'ACUTE_ADJUSTMENT' }).code, 'HOLD_OR_REVIEW_SAFETY');
  assert.equal(CP([L[0], log('b', '2026-12-10', { symptomStatus: 'unsure' })]).code, 'HOLD_OR_REVIEW_SAFETY');
  assert.equal(CP([L[0], log('b', '2026-12-10', { talkTest: 'few_words' })]).code, 'HOLD_REVIEW'); // Anstrengung außerhalb Rahmen
  assert.equal(CP(L, { time: { budgetSec: 1800, kind: 'hard', otherTypicalSec: 0, otherLongSec: 0 } }).code, 'HOLD_TIME_OR_CONFLICT');
  assert.equal(CP([L[0], { ...L[1], revision: 1, mainEffort: { scaleId: 'aerobic_effort_0_10', value: 6 } }, L[1]]).code, 'HOLD_REVIEW'); // Konflikt
  const cur = { planRevision: 'plan-1', profileRevision: 'prof-1', safety: SAFE };
  assert.equal(TE.applyCardioProposal(p.proposal, cur, 'accept').newWorkDurationSec, 1320);
  assert.equal(TE.applyCardioProposal(p.proposal, { ...cur, profileRevision: 'prof-2' }, 'accept').code, 'PROPOSAL_STALE'); // C11-084
  assert.equal(TE.applyCardioProposal(p.proposal, { ...cur, appliedProposalIds: [p.proposal.proposalId] }, 'accept').code, 'PROPOSAL_ALREADY_APPLIED'); // C11-085
});

const slot = (id, weekday, o = {}) => ({ slotId: id, weekday, localStart: '18:00', budgetMinutes: 60, budgetKind: 'flexible', allowedBlocks: ['strength'], confirmed: true, ...o });
const SLOTS = [slot('mo', 0, { budgetMinutes: 90, allowedBlocks: ['strength', 'cardio'] }), slot('mi', 2), slot('fr', 4), slot('sa', 5, { localStart: '10:00', budgetMinutes: 45, budgetKind: 'hard', allowedBlocks: ['cardio'] })];
const CC = (cardio, o = {}) => TE.buildConcurrentWeekPlan({ ...REQ, ...o, cardio: { preference: 'mixed', priority: 'strength', intent: 'moderate', mainMinutes: 20, baselineSource: 'user_reported', slots: SLOTS, ...cardio } }, SIM);

test('P5-07 Wochenplanung Kraft + Ausdauer (C11-001…022, 050/051)', () => {
  const p = CC({ preferredModalityIds: ['sim.stationary_bike'] });
  assert.equal(p.code, 'OK_CONCURRENT_SIMULATED'); assert.equal(p.modality.exerciseId, 'sim.stationary_bike'); // C11-001
  assert.deepEqual(p.slots.find((s) => s.slotId === 'mo').order, ['strength', 'cardio']); // C11-002
  assert.deepEqual(p.days.map((d) => d.kind), ['combined', 'rest', 'strength_only', 'rest', 'strength_only', 'cardio_only', 'rest']); // C11-014
  assert.equal(p.cardioBlocks.find((b) => b.slotId === 'mo').bufferSec, 0); // Puffer nicht doppelt (C11-054)
  assert.equal(p.cardioBlocks[0].intensityIntent.heartRateTarget, null);
  assert.deepEqual(CC({ priority: 'endurance' }).slots[0].order, ['cardio', 'strength']); // C11-004
  assert.equal(CC({ priority: 'equal' }).slots[0].orderOptions.length, 2);
  assert.equal(CC({ priority: undefined }).code, 'CARDIO_PRIORITY_MISSING');
  assert.equal(CC({ preference: undefined }).code, 'CARDIO_PREF_MISSING'); // C11-018
  const none = CC({ preference: 'none' }); assert.equal(none.code, 'OK_STRENGTH_ONLY'); assert.equal(none.cardioBlocks.length, 0); // C11-017
  assert.equal(CC({ preference: 'included' }).code, 'PREFERENCE_SLOT_CONFLICT'); // C11-019
  assert.equal(CC({ slots: [...SLOTS.slice(0, 3), { ...SLOTS[3], confirmed: false }] }).code, 'CARDIO_SLOT_NOT_CONFIRMED'); // C11-012
  assert.equal(CC({ restDays: [5] }).code, 'DAY_KIND_MISMATCH'); // C11-015
  assert.equal(CC({ preferredModalityIds: ['sim.unbekannt'] }).code, 'CARDIO_MODALITY_UNKNOWN'); // C11-021
  const ex = CC({ preferredModalityIds: ['sim.stationary_bike'], excludedModalityIds: ['sim.stationary_bike'] });
  assert.notEqual(ex.modality.exerciseId, 'sim.stationary_bike'); assert.ok(ex.reasons.some((r) => r.code === 'PREFERRED_MODALITY_UNAVAILABLE')); // C11-022
  const home = CC({ preferredModalityIds: ['sim.stationary_bike'] }, { equipment: { location: 'home', home: ['db', 'bench'] } });
  assert.ok(['REVIEW_NO_CANDIDATE', 'STRENGTH_PLAN_FAILED'].includes(home.code) || home.modality.exerciseId !== 'sim.stationary_bike'); // C11-020
  assert.equal(CC({ intent: 'vigorous' }).code, 'HIIT_NOT_AVAILABLE');
  assert.equal(CC({ freeText: 'Tabata bitte' }).code, 'SIT_NOT_SUPPORTED');
  assert.equal(CC({ mainMinutes: undefined }).code, 'CLARIFY_BASELINE');
  const tight = CC({ slots: [slot('mo', 0, { allowedBlocks: ['strength', 'cardio'] }), slot('mi', 2), slot('fr', 4)], preference: 'included', mainMinutes: 20 });
  assert.equal(tight.code, 'NO_FEASIBLE_PLAN'); assert.equal(tight.slots[0].status, 'CARDIO_TIME_EXCEEDED'); assert.equal(tight.slots[0].autoShortened, false); // C11-051
  assert.equal(CC({ slots: [...SLOTS, slot('mo2', 0, { localStart: '19:00', allowedBlocks: ['cardio'] })] }).code, 'NO_FEASIBLE_PLAN'); // C11-050 Überlappung
  assert.equal(CC({ goal: 'fat_loss_support' }).reasons.some((r) => r.code === 'NO_FAT_LOSS_PROMISE_NO_CALORIES'), true);
  assert.equal(CC({}, { phase: 'deload' }).reasons.some((r) => r.code === 'NO_EXTRA_CARDIO_IN_DELOAD'), true); // C11-072
  assert.equal(TE.buildConcurrentWeekPlan({ ...REQ, safety: { released: false }, cardio: {} }, SIM).code, 'CARDIO_SAFETY_REVIEW'); // C11-082
  assert.equal(CC({ slots: [slot('x', 1)] }).code, 'STRENGTH_DAY_NOT_IN_CONFIRMED_SLOT');
});

test('P5-08 Abstand am selben Tag: Ende→Beginn, unbekannt, 3 h nur weich (C11-006…009)', () => {
  assert.equal(TE.slotSeparation(slot('a', 0, { localStart: '07:00', durationMinutes: 60 }), slot('b', 0, { localStart: '10:00' })).gapSec, 2 * 3600); // C11-009
  assert.equal(TE.slotSeparation(slot('a', 0, { localStart: null }), slot('b', 0)).code, 'SEPARATION_UNKNOWN'); // C11-008
  const g = TE.slotSeparation(slot('a', 0, { localStart: '07:00', durationMinutes: 60 }), slot('b', 0, { localStart: '11:00' }));
  assert.equal(g.softPreferenceMet, true); assert.equal(g.safetyGuarantee, false); // C11-006
  assert.equal(TE.slotSeparation(slot('a', 0, { localStart: '07:00', durationMinutes: 60 }), slot('b', 0, { localStart: '10:59' })).code, 'SEPARATED'); // C11-007
});

test('P5-09 Cardio-Leistungsdaten getrennt von Kraft', () => {
  const perf = TE.cardioPerformance([log('a', '2026-12-07', { performance: { distanceM: 8000, meanPowerW: null, speedKmh: null, meanHrBpm: null } }), log('b', '2026-12-10')], BLOCK.protocolId);
  assert.equal(perf.sessions.length, 2); assert.equal(perf.sessions[0].speedKmh, 18.46); assert.equal(perf.separateFromStrength, true); assert.equal(perf.e1rm, null);
  assert.equal(TE.recommendProgression({ safety: { ...SAFE, excluded: false }, protocol: {}, exposures: [log('a', '2026-12-07')], asOf: ASOF }, SIM).decision, 'REVIEW_DATA'); // Cardio-Log ist keine Kraftexposition
});

// ───────────────────────── P6 ─────────────────────────
test('P6-01 KI-Schnittstelle: Engine maßgeblich, nur IDs/Text, keine Zahlen/Regeln, ein Repair, Bindung', () => {
  const space = TE.aiCandidateSpace(REQ, SIM);
  const bind = { safetyRevision: 's-1', planVersion: 'plan-1' };
  const ctx = TE.buildAiContext('exercise_selection', { candidateSpace: space }, bind);
  assert.equal(ctx.ok, true); assert.ok(ctx.immutableRules.includes('NO_SAFETY_OVERRIDE'));
  assert.equal(JSON.stringify(ctx).includes('released'), false);
  const pattern = Object.keys(space.byPattern)[0]; const id = space.byPattern[pattern][0];
  assert.equal(TE.validateAiResponse(ctx, { selectedIds: { [pattern]: [id] }, rationaleCodes: ['PREFERENCE'] }).ok, true);
  assert.equal(TE.validateAiResponse(ctx, { selectedIds: { [pattern]: ['sim.erfunden'] } }).code, 'AI_ID_NOT_IN_CANDIDATE_SPACE');
  assert.equal(TE.validateAiResponse(ctx, { selectedIds: { [pattern]: [id] }, sets: 5 }).code, 'AI_NUMERIC_OR_RULE_OVERRIDE_REJECTED');
  assert.equal(TE.validateAiResponse(ctx, { selectedIds: { [pattern]: [{ id, load: 100 }] } }).code, 'AI_NUMERIC_OR_RULE_OVERRIDE_REJECTED');
  assert.equal(TE.validateAiResponse(ctx, { selectedIds: { [pattern]: [id] }, text: 'Mach 5 Sätze mehr' }).code, 'AI_INVENTED_NUMBER');
  assert.equal(TE.validateAiResponse(ctx, { selectedIds: { [pattern]: [id] }, text: 'Danach HIIT' }).code, 'AI_TEXT_FORBIDDEN_CONTENT');
  assert.equal(TE.validateAiResponse(ctx, { selectedIds: { [pattern]: [id] }, safety: { released: true } }).code, 'AI_NUMERIC_OR_RULE_OVERRIDE_REJECTED');
  const ex = TE.buildAiContext('explanation', { decision: 'PROPOSE_LOAD_INCREASE', codes: ['TWO_QUALIFIED_EXPOSURES'], numbers: [60, 62.5] }, bind);
  assert.equal(TE.validateAiResponse(ex, { text: 'Von 60 auf 62,5 kg, nur nach deiner Bestätigung.', referencedCodes: ['TWO_QUALIFIED_EXPOSURES'] }).ok, true);
  assert.equal(TE.validateAiResponse(ex, { text: 'Von 60 auf 65 kg.', referencedCodes: [] }).code, 'AI_INVENTED_NUMBER');
  assert.equal(TE.validateAiResponse(ex, { text: 'Gut.', referencedCodes: ['PAIN_REPORTED'] }).code, 'AI_CODE_NOT_IN_DECISION');
  assert.equal(TE.validateAiResponse(ex, { text: 'Das ist Übertraining.', referencedCodes: [] }).code, 'AI_TEXT_FORBIDDEN_CONTENT');
  // Ablauf: aus → Engine bleibt; kein Kontingent → kein Aufruf; Sicherheit → kein Aufruf.
  let calls = 0; const model = () => { calls++; return { selectedIds: { [pattern]: ['sim.erfunden'] } }; };
  assert.equal(TE.runAiStep(ctx, { currentBinding: bind, callModel: model }).code, 'AI_NOT_ENABLED');
  assert.equal(TE.runAiStep(ctx, { enabled: true, currentBinding: bind, callModel: model }).code, 'QUOTA_NOT_RESERVED');
  assert.equal(TE.runAiStep(ctx, { enabled: true, quotaReserved: true, safetyBlocked: true, currentBinding: bind, callModel: model }).code, 'SAFETY_BLOCK_NO_AI');
  assert.equal(calls, 0);
  const r = TE.runAiStep(ctx, { enabled: true, quotaReserved: true, currentBinding: bind, callModel: model });
  assert.equal(r.code, 'AI_REJECTED_AFTER_REPAIR'); assert.equal(r.attemptsCounted, 2); assert.equal(calls, 2); assert.equal(r.engineResultStands, true);
  assert.equal(TE.runAiStep(ctx, { enabled: true, quotaReserved: true, currentBinding: { ...bind, safetyRevision: 's-2' }, callModel: () => ({ selectedIds: { [pattern]: [id] } }) }).code, 'BINDING_CHANGED_DISCARD'); // MASTER-T22
  const okRun = TE.runAiStep(ctx, { enabled: true, quotaReserved: true, currentBinding: bind, callModel: (_c, a) => (a === 0 ? { selectedIds: { x: [] } } : { selectedIds: { [pattern]: [id] } }) });
  assert.equal(okRun.code, 'OK'); assert.equal(okRun.attemptsCounted, 2); assert.equal(okRun.requiresEngineRevalidation, true);
  // Übernahme: nur Austausch innerhalb des Musters gegen Alternativen; Zahlen bleiben Engine-Werte.
  const e0 = WEEK.sessions[0].exercises[0]; const alt = e0.alternatives[0];
  const ap = TE.applyAiSelection(WEEK, { [e0.pattern]: [alt] });
  const n0 = ap.plan.sessions[0].exercises[0];
  assert.equal(n0.exerciseId, alt); assert.equal(n0.sets, e0.sets); assert.deepEqual(n0.repRange, e0.repRange); assert.equal(n0.restSec, e0.restSec); assert.equal(n0.load.mode, 'calibrate'); assert.equal(ap.requiresValidator, true);
  assert.equal(TE.AI_CALLS_ENABLED, false); assert.equal(TE.AI_INTEGRATION_RELEASED, false);
});

test('AZM20-TE-01 C-174: Muskelversagen „unbekannt“ (null) ist zulässig, zählt aber nie als Vergleich; ungültige Werte abgewiesen', () => {
  const ok = { kind: 'work', reps: 10, load: 60, rir: 2, rirConfidence: 'medium', technique: 'confirmed', pain: 'none_confirmed', restSec: 120, failure: false };
  assert.deepEqual(TE.validateSetLog({ ...ok, failure: null }), []);
  assert.deepEqual(TE.validateSetLog({ ...ok, failure: 'unknown' }), ['failure']);
  assert.deepEqual(TE.validateSetLog({ ...ok, failure: undefined }), ['failure']);
  const proto = { exerciseId: 'e', variantVersion: 1, equipmentInstance: 'default', loadSemantics: 'total_external', unit: 'kg', sideContext: 'bilateral', protocolVersion: 'p', sets: 1, targetKind: 'reps', repMin: 8, repMax: 12, targetRir: 2, restSec: 120, orderSlot: 'a', rirMin: 2 };
  const x = { exposureId: 'x1', performedOn: '2026-12-01', kind: 'regular', status: 'completed', revision: 1, protocol: proto, sets: [{ ...ok, failure: null }] };
  const a = TE.assessExposure(x, proto, '2026-12-02');
  assert.ok(a.data.includes('FAILURE_STATUS_UNKNOWN')); assert.notEqual(a.class, 'top');
  assert.ok(!TE.assessExposure({ ...x, sets: [ok] }, proto, '2026-12-02').codes.includes('FAILURE_STATUS_UNKNOWN'));
  assert.equal(TE.CODE_TEXT.FAILURE_STATUS_UNKNOWN, 'Angabe zum Muskelversagen fehlt.');
});

test('AZM20-TE-02 C-175: Cardio-Modalitäten in plan.cardio gegen den Katalog (unbekannt, keine Ausdauer, nicht empfehlbar, Gate)', () => {
  const w = CC({});
  assert.equal(w.ok, true, w.code);
  const cardio = { preference: 'included', modality: w.modality, blocks: w.cardioBlocks };
  assert.deepEqual(TE.validateCardioPlanModalities(cardio, SIM), { ok: true, code: 'OK' });
  assert.equal(TE.validateCardioPlanModalities(null, SIM).ok, true);
  assert.equal(TE.validateCardioPlanModalities({ preference: 'none', blocks: [] }, SIM).ok, true);
  assert.equal(TE.validateCardioPlanModalities({ preference: 'none', blocks: w.cardioBlocks }, SIM).code, 'CARDIO_PLAN_INVALID');
  assert.deepEqual(TE.validateCardioPlanModalities({ ...cardio, modality: { exerciseId: 'sim.gibt_es_nicht' } }, SIM), { ok: false, code: 'CARDIO_MODALITY_UNKNOWN', path: 'cardio.modality' });
  const strength = SIM.exercises().find((e) => e.category === 'resistance');
  assert.equal(TE.validateCardioPlanModalities({ ...cardio, blocks: [{ ...w.cardioBlocks[0], modalityId: strength.exerciseId }] }, SIM).code, 'CARDIO_MODALITY_NOT_CARDIO');
  const notRec = { ...SIM, recommendable: () => false };
  assert.equal(TE.validateCardioPlanModalities(cardio, notRec).code, 'CARDIO_MODALITY_NOT_ALLOWED');
  const vig = { ...w.cardioBlocks[0], segments: w.cardioBlocks[0].segments.map((s) => (s.kind === 'work' ? { ...s, intensity: 'vigorous' } : s)) };
  assert.equal(TE.validateCardioPlanModalities({ ...cardio, blocks: [vig] }, SIM).code, 'HIIT_NOT_AVAILABLE');
});
