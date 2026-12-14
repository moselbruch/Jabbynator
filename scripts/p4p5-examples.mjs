// P4/P5: synthetische Beispielwochen (Kraft + Ausdauer), adaptive Steuerung, P6-Schnittstellenprüfung.
// Nur simulierter Katalog (sim.-IDs), alle Daten erfunden, keine Fachprüfung, keine Freigabe, keine KI-Aufrufe.
// Aufruf: node --import ./tests/setup/register.mjs scripts/p4p5-examples.mjs <Ausgabeordner>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as TE from '../js/training-engine/index.js';
import { simulatedDb } from '../tests/fixtures/training-engine/sim-db.mjs';

const out = process.argv[2];
if (!out) { console.error('Ausgabeordner fehlt'); process.exit(2); }
mkdirSync(out, { recursive: true });
const db = simulatedDb();
const ASOF = '2026-12-13';
const SAFE = { released: true, profileConfirmed: true, painOrWarning: false };
const REQ = { accountRef: 'sim', goal: 'hypertrophy', experience: 'intermediate', daysPerWeek: 3, sessionMinutes: 60, trainingDays: [0, 2, 4], equipment: { location: 'gym', home: [] },
  exclusions: { exerciseIds: [], familyIds: [], unresolved: [] }, safety: { decisionRef: 'sim', released: true } };
const BIND = { planVersion: 'plan-1', safetyRevision: 's-1' };
const slot = (id, weekday, o = {}) => ({ slotId: id, weekday, localStart: '18:00', budgetMinutes: 60, budgetKind: 'flexible', allowedBlocks: ['strength'], confirmed: true, ...o });
const SLOTS = [slot('mo', 0, { budgetMinutes: 90, allowedBlocks: ['strength', 'cardio'] }), slot('mi', 2), slot('fr', 4), slot('sa', 5, { localStart: '10:00', budgetMinutes: 45, budgetKind: 'hard', allowedBlocks: ['cardio'] })];
const cardio = (c = {}) => ({ preference: 'mixed', priority: 'strength', intent: 'moderate', mainMinutes: 20, baselineSource: 'user_reported', slots: SLOTS, ...c });
const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

/** Kompakte, lesbare Wochenform eines kombinierten Plans. */
function weekView(p) {
  if (!p.days) return { code: p.code, reasons: p.reasons || null };
  return {
    code: p.code, modality: p.modality ? p.modality.exerciseId : null,
    days: p.days.map((d, i) => `${DAYS[i]}: ${d.kind}`),
    slots: (p.slots || []).map((s) => ({ slotId: s.slotId, weekday: DAYS[s.weekday], kind: s.kind, order: s.order || null, orderOptions: s.orderOptions || null,
      minutes: s.minutes || null, budgetMinutes: s.budgetMinutes ?? null, budgetKind: s.budgetKind || null, status: s.status, options: s.options || [], autoShortened: s.autoShortened ?? false, notes: s.notes || [] })),
    cardioBlocks: (p.cardioBlocks || []).map((b) => ({ slotId: b.slotId, modality: b.modalityId || b.exerciseId || null, segments: (b.segments || []).map((s) => `${s.kind} ${s.durationSec / 60} min ${s.intensity}`),
      setupSec: b.setupSec, bufferSec: b.bufferSec, intensityIntent: b.intensityIntent || null })),
    plannedDose: p.plannedDose || null, separation: p.separation || null, reasons: p.reasons || [],
  };
}
const scenarios = [];
const add = (id, title, data) => scenarios.push({ id, title, ...data });

// ── P5 Beispielwochen ──
add('01', 'Kombinierte Woche, Kraftpriorität (Mo Kraft→Rad, Sa Rad allein)', { week: weekView(TE.buildConcurrentWeekPlan({ ...REQ, cardio: cardio({ preferredModalityIds: ['sim.stationary_bike'] }) }, db)) });
add('02', 'Ausdauerpriorität: Cardio zuerst mit Hinweis', { week: weekView(TE.buildConcurrentWeekPlan({ ...REQ, cardio: cardio({ priority: 'endurance', preferredModalityIds: ['sim.stationary_bike'] }) }, db)) });
add('03', 'Gleiche Priorität: Reihenfolge ist Nutzerwahl', { week: weekView(TE.buildConcurrentWeekPlan({ ...REQ, cardio: cardio({ priority: 'equal' }) }, db)) });
add('04', 'Getrennte Einheiten (preference separate, eigener Cardio-Termin)', { week: weekView(TE.buildConcurrentWeekPlan({ ...REQ, cardio: cardio({ preference: 'separate', slots: [slot('mo', 0), slot('mi', 2), slot('fr', 4), SLOTS[3]] }) }, db)) });
add('05', 'Zeitkonflikt: Cardio passt nicht in 60-min-Termin, keine stille Kürzung', { week: weekView(TE.buildConcurrentWeekPlan({ ...REQ, cardio: cardio({ preference: 'included', slots: [slot('mo', 0, { allowedBlocks: ['strength', 'cardio'] }), slot('mi', 2), slot('fr', 4)] }) }, db)) });
const HOME = { location: 'home', home: ['db', 'bench', 'band'] };
add('06', 'Zuhause ohne Rad: Wunschmodalität nicht verfügbar; draußen nur, wenn bestätigt', {
  outdoorConfirmed: weekView(TE.buildConcurrentWeekPlan({ ...REQ, equipment: HOME, cardio: cardio({ preferredModalityIds: ['sim.stationary_bike'], outdoorAvailable: true }) }, db)),
  outdoorNotConfirmed: weekView(TE.buildConcurrentWeekPlan({ ...REQ, equipment: HOME, cardio: cardio({ preferredModalityIds: ['sim.stationary_bike'] }) }, db)),
  modalityFilter: TE.cardioModalities(db, { equipment: HOME }).dropped });
add('07', 'HIIT-Wunsch und Freitext „Tabata“ → gesperrt', { results: [TE.buildConcurrentWeekPlan({ ...REQ, cardio: cardio({ intent: 'vigorous' }) }, db).code, TE.buildConcurrentWeekPlan({ ...REQ, cardio: cardio({ freeText: 'Tabata bitte' }) }, db).code] });
const ref = { hrMax: { bpm: 180, source: 'qualified_measurement' }, hrRest: { bpm: 60, source: 'documented_rest_measurement' } };
add('08', 'Herzfrequenz: Rechnung nur als Kontext, keine Zielvorgabe', { hrReserve40: TE.hrReserveTarget(ref, 0.4), ageEstimate40: TE.hrMaxEstimate(40), guidance: TE.hrGuidance(ref, { hrAffectingFactor: false, reliability: 'confirmed' }),
  unclearFactor: TE.hrGuidance(ref, { hrAffectingFactor: null }) });

// Cardio-Progression 20 → 22 min
const BLOCK = { blockId: 'cardio_mo', slotId: 'mo', protocolId: 'bike|moderate|continuous', method: 'continuous', phase: 'regular',
  segments: [{ id: 's1', kind: 'warmup', durationSec: 180, intensity: 'easy', active: true }, { id: 's2', kind: 'work', durationSec: 1200, intensity: 'moderate', active: true }, { id: 's3', kind: 'cooldown', durationSec: 180, intensity: 'easy', active: true }], setupSec: 60, bufferSec: 120 };
const clog = (id, d, o = {}) => ({ logId: id, blockId: 'cardio_mo', protocolId: BLOCK.protocolId, modalityId: 'sim.stationary_bike', planRevision: 'plan-1', slotId: 'mo', localDate: d,
  startedAt: d + 'T07:00:00Z', endedAt: d + 'T07:30:00Z', status: 'completed', phase: 'regular', confirmed: true,
  actualSegments: [{ plannedId: 's1', durationSec: 180, intensity: 'easy', active: true }, { plannedId: 's2', durationSec: 1200, intensity: 'moderate', active: true }, { plannedId: 's3', durationSec: 180, intensity: 'easy', active: true }],
  mainEffort: { scaleId: 'aerobic_effort_0_10', value: 5 }, talkTest: 'talk_not_sing', symptomStatus: 'explicit_none', tolerance: 'as_planned', disruptiveFatigue: false, ...o });
const cp = (logs, o = {}) => TE.proposeCardioProgression({ safety: SAFE, readinessDecision: 'REGULAR', phase: 'regular', block: BLOCK, progressionOptIn: true, logs, asOf: ASOF, planRevision: 'plan-1', profileRevision: 'prof-1',
  time: { budgetSec: 3600, kind: 'flexible', otherTypicalSec: 0, otherLongSec: 0 }, ...o });
const L = [clog('l1', '2026-12-07', { performance: { distanceM: 8000, meanPowerW: null, speedKmh: null, meanHrBpm: null } }), clog('l2', '2026-12-10')];
const prop = cp(L);
add('09', 'Ausdauerprogression 20 → 22 min nach zwei vergleichbaren Einheiten, Übernahme nur bestätigt', {
  logs: L.map((l) => `${l.localDate} ${l.status} Hauptteil ${l.actualSegments[1].durationSec / 60} min, Anstrengung ${l.mainEffort.value}/10, Sprechtest ${l.talkTest}`),
  proposal: { code: prop.code, changes: prop.proposal && prop.proposal.changes, explanation: prop.explanation || null }, apply: TE.applyCardioProposal(prop.proposal, { planRevision: 'plan-1', profileRevision: 'prof-1', safety: SAFE }, 'accept'),
  holds: { optOut: cp(L, { progressionOptIn: false }).code, fewWords: cp([L[0], clog('b', '2026-12-10', { talkTest: 'few_words' })]).code, hardBudget: cp(L, { time: { budgetSec: 1800, kind: 'hard', otherTypicalSec: 0, otherLongSec: 0 } }).code, reentry: cp(L, { phase: 'reentry' }).code },
  performance: TE.cardioPerformance(L, BLOCK.protocolId),
});
const seg = (sec, intensity) => ({ durationSec: sec, intensity, active: true, classificationStatus: 'self_report' });
add('10', 'Wochendosis ohne Doppelzählung, keine Kalorien', { dose: TE.weeklyDose([{ activityId: 'a', segments: [seg(1200, 'moderate'), seg(360, 'easy')] }, { activityId: 'b', segments: [seg(1500, 'moderate')] }, { activityId: 'c', segments: [seg(600, 'unknown')] }]) });

// ── P4 adaptive Steuerung ──
const WEEK = TE.buildWeekPlan(REQ, db);
const sess = (id, d, o = {}) => ({ sessionId: id, domain: 'strength', localDate: d, startedAt: d + 'T17:00:00Z', endedAt: d + 'T18:00:00Z', mode: 'regular', status: 'completed', performanceSignal: 'comparable_performance_drop', painOrSafetyEvent: false, ...o });
const post = (id, d, o = {}) => ({ checkinId: 'p-' + id, sessionId: id, phase: 'post', recordedAt: d + 'T20:00:00Z', recoveryConcern: 'unusual_fatigue', affectsTraining: true, alternativeExplanation: 'none_reported', scope: 'general', ...o });
const S = [sess('a', '2026-12-05'), sess('b', '2026-12-10')]; const C = [post('a', '2026-12-05'), post('b', '2026-12-10')];
const dc = (r) => ({ code: r.code, candidate: r.candidate, form: r.form || null, review: (r.review || []).map((x) => x.code) });
add('11', 'Deload-Detektor: Kandidat und konservative Fälle', {
  candidate: dc(TE.deloadCandidate(S, C, ASOF)),
  postLate25h: dc(TE.deloadCandidate(S, [C[0], post('b', '2026-12-11', { recordedAt: '2026-12-11T19:00:00Z' })], ASOF)),
  contradictory: dc(TE.deloadCandidate(S, [...C, { ...C[1], checkinId: 'p-b2', recoveryConcern: 'none' }], ASOF)),
  duplicateSession: dc(TE.deloadCandidate([S[0], S[0], S[1]], C, ASOF)),
  openPainReport: dc(TE.deloadCandidate(S, C, ASOF, { safetyReports: [{ reportId: 'r1', kind: 'pain', status: 'open' }] })),
  strengthPlusCardioNotAdded: dc(TE.deloadCandidate([S[0], { ...S[1], domain: 'cardio' }], C, ASOF)),
});
const dl = TE.planDeload(WEEK, { ...BIND, userRequested: true, durationDays: 7 });
add('12', 'Deload-Woche (Nutzerwunsch, 7 Tage): Sätze ×0,6, Reserve ≥4, Pausen gleich, freie Zeit bleibt frei', {
  weeklySets: dl.weeklySets, sessions: dl.sessions.map((s) => ({ weekday: DAYS[s.weekday], minutesBefore: s.minutesBefore, minutesAfter: s.minutesAfter, exercises: s.exercises.map((e) => `${e.exerciseId}: ${e.sets} Sätze, RIR ${e.rirRange.join('–')}, Pause ${e.restSec} s, Last ${e.load.automatic ? 'auto' : 'zur Prüfung'}`) })),
  apply: TE.applyAdaptation(dl.proposal, { ...BIND, safety: SAFE, phase: 'deload_proposed' }, 'accept'),
  applyAfterSafetyChange: TE.applyAdaptation(dl.proposal, { ...BIND, safetyRevision: 's-2', safety: SAFE, phase: 'deload_proposed' }, 'accept').code,
});
const re = TE.planReentry(WEEK, { ...BIND, lastTrainingDate: '2026-10-20', asOf: ASOF, safety: SAFE, readinessConfirmed: true });
add('13', 'Wiedereinstieg nach 54 Tagen Pause: Sätze ×0,75, RIR ≥3, Last kalibrieren, nichts nachholen', {
  withoutConfirmation: TE.planReentry(WEEK, { ...BIND, lastTrainingDate: '2026-10-20', asOf: ASOF, safety: SAFE }).code,
  code: re.code, gapDays: re.gapDays, noMakeUp: re.noMakeUp, sessions: re.sessions.map((s) => ({ weekday: DAYS[s.weekday], exercises: s.exercises.map((e) => `${e.exerciseId}: ${e.sets} Sätze, RIR ${e.rirRange.join('–')}, Last ${e.load.mode}`) })),
});
const session = { sessionId: 's1', plannedStart: '2026-12-13T17:00:00Z' };
const pre = (o = {}) => ({ checkinId: 'q', sessionId: 's1', phase: 'pre', recordedAt: '2026-12-13T09:00:00Z', ...o });
const R = (o = {}) => { const r = TE.assessReadiness({ safety: SAFE, phase: 'regular', session, ...o }); return { decision: r.decision, progressionAllowed: r.progressionAllowed, wellnessUnknown: r.wellnessUnknown, explanation: r.explanation }; };
add('14', 'Freiwillige Check-ins vor dem Training: Entscheidungen', {
  noCheckin: R(), contextOnly: R({ preCheckin: pre({ sleepQuality: 'poor', stress: 'high' }) }), acute: R({ preCheckin: pre({ fatigue: 'unusual', affectsTraining: true }) }),
  severe: R({ preCheckin: pre({ fatigue: 'severe' }) }), stale: R({ preCheckin: pre({ recordedAt: '2026-12-12T09:00:00Z', fatigue: 'severe' }) }),
  oldPainSelfMarkedResolved: R({ safetyReports: [{ reportId: 'r1', kind: 'pain', status: 'resolved' }] }),
  acutePreview: TE.acuteAdjustmentPreview([{ exerciseId: 'sim.bench_press_barbell', sets: 4, rirRange: [2, 3], restSec: 120 }], { options: ['A', 'B'], sourcePlan: { planVersion: 'plan-1', mode: 'regular' } }),
});
add('15', 'Stagnation vs. Gerätelimit und Anpassungsoptionen', {
  equipmentLimit: TE.classifyStagnation({ decision: 'STEP_TOO_LARGE', codes: [] }, { code: 'INSUFFICIENT_HISTORY' }),
  plateau: TE.classifyStagnation({ decision: 'HOLD', codes: [] }, { code: 'POSSIBLE_PLATEAU' }),
  options: TE.adaptationOptions({ readiness: { decision: 'REGULAR' }, deload: { candidate: true, form: 'GENERAL_DELOAD_OPTION' }, stagnation: [{ kind: 'equipment_limit' }, { kind: 'possible_plateau' }] }),
});
const fq = TE.frequencyChangeProposal(REQ, [1, 4], db, BIND);
add('16', 'Frequenzänderung nur als gewählter neuer Tagesplan; Regenerationsprüfung aufeinanderfolgender Tage', {
  frequency: { code: fq.code, sessions: fq.plan && fq.plan.sessions.map((s) => `${DAYS[s.weekday]} ${s.type}`), requiresUserConfirmation: fq.requiresUserConfirmation },
  recoveryCheck4Days: TE.recoveryPlanCheck(TE.buildWeekPlan({ ...REQ, daysPerWeek: 4, trainingDays: [0, 1, 3, 4] }, db), db),
  programReview: TE.programReview({ phase: 'regular', phaseSince: '2026-11-01', reviewWeeks: 4 }, ASOF),
});

// ── P6 Schnittstelle (ohne Aufruf) ──
const space = TE.aiCandidateSpace(REQ, db); const ctx = TE.buildAiContext('exercise_selection', { candidateSpace: space }, BIND);
const pat = Object.keys(space.byPattern)[0]; const id0 = space.byPattern[pat][0];
add('17', 'KI-Antwortprüfung: nur IDs aus dem Kandidatenraum, keine Zahlen/Regeln', {
  immutableRules: ctx.immutableRules,
  accepted: TE.validateAiResponse(ctx, { selectedIds: { [pat]: [id0] }, rationaleCodes: ['PREFERENCE'] }).code,
  inventedId: TE.validateAiResponse(ctx, { selectedIds: { [pat]: ['sim.erfunden'] } }).code,
  setsOverride: TE.validateAiResponse(ctx, { selectedIds: { [pat]: [id0] }, sets: 5 }).code,
  safetyOverride: TE.validateAiResponse(ctx, { selectedIds: { [pat]: [id0] }, safety: { released: true } }).code,
  medicalText: TE.validateAiResponse(TE.buildAiContext('explanation', { decision: 'HOLD', codes: [] }, BIND), { text: 'Das ist Übertraining.', referencedCodes: [] }).code,
  disabledRun: TE.runAiStep(ctx, { currentBinding: BIND }).code,
});

for (const s of scenarios) writeFileSync(join(out, `${s.id}.json`), JSON.stringify(s, null, 2) + '\n');
const md = ['# P4/P5 synthetische Beispiele', '', 'Simulierter Katalog, erfundene Daten, Entwicklungswerte (H-Dev), keine Freigabe. Erzeugt mit scripts/p4p5-examples.mjs (deterministisch).', '',
  ...scenarios.map((s) => `- ${s.id}.json: ${s.title}`), ''].join('\n');
writeFileSync(join(out, 'README.md'), md);
console.log(`${scenarios.length} Beispiele → ${out}`);
