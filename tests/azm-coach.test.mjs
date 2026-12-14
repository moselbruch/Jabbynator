// AZM 2.0 N2 – Gemeinsamer AZM-Coach (rein): Zielabbildung, gemeinsame Woche ohne Doppelzählung, Auswertung dokumentiert vs.
// geschätzt, Vorschläge mit Konfliktregeln, Bestätigungspflicht, Safety-Vorrang, Determinismus. Synthetische Daten, keine KI, kein Netz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as CO from '../js/azm-coach/index.js';
import * as NE from '../js/nutrition-engine/index.js';
import * as TE from '../js/training-engine/index.js';
import { simulatedDb } from './fixtures/training-engine/sim-db.mjs';

const SIM = simulatedDb();
const ASOF = '2026-12-13'; // Sonntag
const REQ = { accountRef: 'sim', goal: 'hypertrophy', experience: 'intermediate', daysPerWeek: 3, sessionMinutes: 60, trainingDays: [0, 2, 4], equipment: { location: 'gym', home: [] }, exclusions: { exerciseIds: [], familyIds: [], unresolved: [] }, safety: { decisionRef: 'sim', released: true } };
const PLAN_HYP = TE.buildWeekPlan(REQ, SIM);
const PLAN_GF = TE.buildWeekPlan({ ...REQ, goal: 'general_fitness' }, SIM);
const FLAGS = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true };
const ACCESS = { integration: true, notice: null, tech: null, profile: { state: 'none' } };
const PROFILE = { sex: 'm', age: 30, height: 180, weight: 80 };
const NUT = { profile: PROFILE, safety: { flags: FLAGS, access: ACCESS }, mealsPerDay: 4 };
const PAL = { mode: 'PAL_INCLUDES_TRAINING', pal: 1.7 };
const BASE = { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5 };
const SAFE = { released: true, profileConfirmed: true, painOrWarning: false };
const week = (o = {}) => CO.buildJointWeek({ coachGoal: 'muscle_gain', training: { plan: PLAN_HYP }, energy: PAL, nutrition: NUT, ...o });
const dayStr = (back) => new Date(Date.parse(ASOF + 'T00:00:00Z') - back * 864e5).toISOString().slice(0, 10);

// Dokumentierte Expositionen der ersten Planübung (vergleichbar: gleiche Last, exakte RIR, Technik/Schmerz bestätigt).
const EX = PLAN_HYP.sessions[0].exercises[0];
const SRC = SIM.byId(EX.exerciseId);
const PROTO = { exerciseId: EX.exerciseId, variantVersion: SRC.variantVersion, equipmentInstance: 'default', loadSemantics: SRC.load.semantics, unit: SRC.load.unit || 'none',
  sideContext: SRC.movement.sideMode, protocolVersion: TE.POLICY_VERSION, sets: EX.sets, targetKind: 'reps', repMin: EX.repRange[0], repMax: EX.repRange[1], targetRir: EX.targetRir, restSec: EX.restSec, orderSlot: EX.slotId, rirMin: EX.rirRange[0] };
const expo = (id, date, reps, rir = EX.rirRange[0]) => ({ exposureId: `x-${id}`, sessionId: id, performedOn: date, kind: 'regular', status: 'completed', revision: 1, protocol: PROTO,
  startedAt: `${date}T17:00:00Z`, endedAt: `${date}T18:00:00Z`,
  sets: Array.from({ length: EX.sets }, () => ({ kind: 'work', reps, load: 60, rir, rirConfidence: 'high', technique: 'confirmed', pain: 'none_confirmed', restSec: EX.restSec, failure: false })) });
const DROP_EXPOS = [expo('s1', dayStr(6), 12), expo('s2', dayStr(4), 11), expo('s3', dayStr(2), 10)];
const post = (id, date) => ({ checkinId: `p-${id}`, sessionId: id, phase: 'post', recordedAt: `${date}T20:00:00Z`, recoveryConcern: 'unusual_fatigue', affectsTraining: true, alternativeExplanation: 'none_reported', scope: 'general', symptomStatus: 'explicit_none' });
const FATIGUE_CHECKINS = [post('s2', dayStr(4)), post('s3', dayStr(2))];
const sessionsOf = (xs) => xs.map((x) => ({ sessionId: x.sessionId, domain: 'strength', localDate: x.performedOn, startedAt: x.startedAt, endedAt: x.endedAt, mode: 'regular', status: 'completed', painOrSafetyEvent: false }));
// Gewichte: 15 Tage dokumentiert; Rate per Steigung einstellbar (kg pro Tag).
const weights = (slope, start = 80) => Array.from({ length: 15 }, (_, k) => ({ date: dayStr(14 - k), kg: Math.round((start + slope * k) * 100) / 100, source: 'documented' }));
const intake = (kcal) => Array.from({ length: 10 }, (_, k) => ({ date: dayStr(k), kcal, source: 'documented', complete: true }));
const progress = (o = {}) => CO.evaluateProgress({ asOf: ASOF, nutritionGoal: 'gain', weights: [], intake: [], exposures: [], trainingDays: [0, 2, 4], sessionDates: [], checkins: [], ...o });

test('N2-01 Zielabbildung: jedes Coach-Ziel → Trainingsziel mit Planungsregeln + verträgliches Ernährungsziel (Bridge)', () => {
  for (const g of CO.COACH_GOALS) {
    const r = CO.resolveGoal(g);
    assert.equal(r.ok, true, g);
    assert.ok(TE.GOALS_WITH_POLICY.includes(r.trainingGoal), g);
    assert.equal(NE.goalCompatibility(r.trainingGoal, r.nutritionGoal).compatible, true, g);
  }
  assert.deepEqual([CO.resolveGoal('muscle_gain').trainingGoal, CO.resolveGoal('muscle_gain').nutritionGoal], ['hypertrophy', 'gain']);
  assert.deepEqual([CO.resolveGoal('fat_loss').trainingGoal, CO.resolveGoal('fat_loss').nutritionGoal], ['general_fitness', 'lose']);
  assert.equal(CO.resolveGoal('maintain').nutritionGoal, 'keep');
});

test('N2-02 Widersprüchliche Kombinationen werden mit Code abgelehnt (nie still korrigiert)', () => {
  assert.equal(CO.resolveGoal('muscle_gain', { nutritionGoal: 'lose' }).code, 'NUTRITION_GOAL_NOT_ALLOWED');
  assert.equal(CO.resolveGoal('fat_loss', { trainingGoal: 'hypertrophy' }).code, 'TRAINING_GOAL_NOT_ALLOWED');
  assert.equal(CO.resolveGoal('bulk').code, 'COACH_GOAL_UNKNOWN');
  const inf = CO.inferGoal('hypertrophy', 'lose');
  assert.equal(inf.ok, false); assert.equal(inf.code, 'GOALS_INCONSISTENT'); assert.equal(inf.automaticChange, false);
  assert.equal(CO.inferGoal('general_fitness', 'lose').coachGoal, 'fat_loss');
  assert.equal(CO.inferGoal('hypertrophy', 'gain').coachGoal, 'muscle_gain');
  assert.equal(CO.buildJointWeek({ coachGoal: 'muscle_gain', goalOverride: { nutritionGoal: 'lose' }, energy: PAL, nutrition: NUT }).code, 'GOAL_INVALID');
});

test('N2-03 Gemeinsame Woche: Trainingstage ↔ Tagesarten aus DERSELBEN Zusammenfassung', () => {
  const w = week();
  assert.equal(w.ok, true); assert.equal(w.nutrition.ok, true);
  assert.equal(w.nutrition.input.training, w.summary, 'genau eine Zusammenfassung');
  assert.deepEqual(w.days.map((d) => d.training.kind), ['strength_only', 'rest', 'strength_only', 'rest', 'strength_only', 'rest', 'rest']);
  assert.deepEqual(w.days.map((d) => d.nutrition.dayType), ['training', 'rest', 'training', 'rest', 'training', 'rest', 'rest']);
  assert.ok(w.days.every((d) => d.dayTypeConsistent === true));
  // Identisch zum direkten Engine-Aufruf (Coach rechnet nichts selbst).
  const direct = NE.planTargets({ profile: { ...PROFILE, goal: 'gain' }, safety: NUT.safety, energy: PAL, mealsPerDay: 4, training: NE.trainingWeekSummary(PLAN_HYP), trainingGoal: 'hypertrophy' });
  assert.deepEqual(w.days.map((d) => d.nutrition.kcal), direct.days.map((d) => d.kcal));
  assert.equal(w.estimated, true); assert.equal(w.documented, false);
});

test('N2-04 Keine Doppelzählung: BASE_PAL_PLUS_TRAINING nur mit Trainingsenergie aus dem Plan; PAL-Modus addiert nichts', () => {
  const pal = week();
  assert.equal(pal.accounting.mode, 'PAL_INCLUDES_TRAINING'); assert.equal(pal.accounting.trainingEnergyAdded, false); assert.equal(pal.accounting.summaryUsedForEnergy, false);
  assert.deepEqual(CO.checkNoDoubleCounting(pal), []);
  const base = week({ energy: BASE });
  assert.equal(base.accounting.trainingEnergySource, 'training_plan'); assert.equal(base.accounting.trainingEnergyAdded, true); assert.equal(base.accounting.summaryUsedForEnergy, true);
  assert.deepEqual(CO.checkNoDoubleCounting(base), []);
  assert.ok(!('pal' in base.nutrition.input.energy)); assert.ok(!('basePal' in pal.nutrition.input.energy));
  // Mischformen werden schon beim Modus abgelehnt.
  for (const e of [{ mode: 'PAL_INCLUDES_TRAINING', pal: 1.7, basePal: 1.5 }, { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5, trainingEnergyKcal: 300 }, { mode: ['PAL_INCLUDES_TRAINING', 'BASE_PAL_PLUS_TRAINING'], pal: 1.7 }, { pal: 1.7 }]) {
    const r = week({ energy: e });
    assert.equal(r.ok, false); assert.equal(r.code, 'ACCOUNTING_INVALID');
  }
  // Basis-Modus ohne Trainingsplan: Engine verlangt den Plan (keine andere Quelle für Trainingsenergie).
  const noPlan = week({ energy: BASE, training: {} });
  assert.equal(noPlan.nutrition.ok, false); assert.equal(noPlan.nutrition.code, 'TRAINING_SUMMARY_REQUIRED');
  // Manipulierte Woche wird erkannt.
  const bad = { ...base, nutrition: { ...base.nutrition, input: { ...base.nutrition.input, energy: { ...base.nutrition.input.energy, sessionEnergyKcal: 200 } } } };
  assert.ok(CO.checkNoDoubleCounting(bad).includes('EXTRA_ENERGY_FIELD:sessionEnergyKcal'));
});

test('N2-05 Woche: Plan aus Anfrage über die Trainingsengine; abweichendes Planziel wird gemeldet; Mahlzeiten aus gespeichertem Plan', () => {
  const fromReq = CO.buildJointWeek({ coachGoal: 'fat_loss', training: { request: REQ, db: SIM }, energy: PAL, nutrition: NUT });
  assert.equal(fromReq.training.source, 'engine_preview'); assert.equal(fromReq.training.planGoal, 'general_fitness');
  const stored = CO.buildJointWeek({ coachGoal: 'fat_loss', training: { plan: PLAN_HYP }, energy: PAL, nutrition: NUT,
    mealPlan: { days: [{ meals: [{ title: 'Haferbrei' }, { title: 'Salat' }] }, { meals: [] }, {}, {}, {}, {}, {}] } });
  assert.ok(stored.codes.includes('TRAINING_GOAL_DIFFERS'));
  assert.deepEqual(stored.days[0].meals, { planned: 2, titles: ['Haferbrei', 'Salat'], source: 'stored_meal_plan' });
  assert.equal(stored.days[2].meals, null);
});

test('N2-06 Bereitschaft vorsichtig → Trainingstage wie Ruhetage (Engine), Woche bleibt konsistent', () => {
  const rd = TE.assessReadiness({ safety: SAFE, phase: 'regular', session: { sessionId: 'd', plannedStart: '2026-12-13T08:00:00Z' }, preCheckin: { checkinId: 'c', sessionId: 'd', phase: 'pre', recordedAt: '2026-12-13T07:00:00Z', fatigue: 'severe' } });
  assert.equal(rd.decision, 'RECOVERY_REVIEW');
  const w = week({ nutrition: { ...NUT, readiness: rd } });
  assert.ok(w.days.every((d) => d.nutrition.dayType === 'rest'));
  assert.ok(w.days.every((d) => d.dayTypeConsistent === true));
});

test('N2-07 Fortschritt: dokumentiert vs. geschätzt – geschätzte Gewichte werden ausgewiesen, nie verwendet', () => {
  const ws = [...weights(0.02), { date: dayStr(1), kg: 70, source: 'estimated' }, { date: dayStr(2), kg: 71, source: 'estimated' }];
  const p = progress({ weights: ws, intake: intake(2900), currentTargetKcal: 2900, estimatedTee: 2700 });
  assert.equal(p.weight.documentedCount, 15); assert.equal(p.weight.estimatedExcluded, 2);
  assert.equal(p.weight.lastDocumented.basis, 'documented'); assert.equal(p.weight.lastDocumented.kg, 80.28);
  assert.equal(p.weight.rateBasis, 'derived'); assert.equal(p.weight.targetBasis, 'estimated');
  assert.equal(p.labels.estimated, 'geschätzt'); assert.equal(p.labels.documented, 'dokumentiert');
  // Ohne Ziele kein Trend (keine eigene Rechnung des Coaches).
  const none = progress({ weights: ws });
  assert.equal(none.weight.code, 'INVALID_INPUT'); assert.equal(none.weight.ratePctPerWeek, null);
});

test('N2-08 Umsetzung: Einheiten erledigt vs. geplant (Plan-Wochentage), dokumentierte Ernährungstage', () => {
  const p = progress({ sessionDates: [dayStr(6), dayStr(4), dayStr(2), '2026-10-01'], intake: [{ date: dayStr(1), kcal: 2000, source: 'documented', complete: true }, { date: dayStr(2), kcal: 1500, source: 'documented', complete: false }, { date: dayStr(3), kcal: 1800, source: 'estimated', complete: true }] });
  // 14 Tage bis Sonntag 13.12.: Mo/Mi/Fr je 2× = 6 geplant.
  assert.equal(p.adherence.training.planned, 6); assert.equal(p.adherence.training.done, 3); assert.equal(p.adherence.training.pct, 50);
  assert.equal(p.adherence.nutrition.loggedDays, 2); assert.equal(p.adherence.nutrition.completeDays, 1);
  assert.equal(p.adherence.training.basis, 'documented');
  assert.equal(progress({ trainingDays: [] }).adherence.training.pct, null);
});

test('N2-09 Leistung: Rückgang aus dokumentierten Expositionen (Engine-Signal), Ermüdung aus Check-ins, Deload-Kandidat', () => {
  const p = progress({ exposures: DROP_EXPOS, checkins: FATIGUE_CHECKINS, strengthSessions: sessionsOf(DROP_EXPOS) });
  assert.equal(p.performance.status, 'dropping'); assert.equal(p.performance.drops, 2);
  assert.equal(p.fatigue.reported, true); assert.equal(p.fatigue.count, 2);
  assert.equal(p.deload.candidate, true); assert.equal(p.deload.form, 'GENERAL_DELOAD_OPTION');
});

test('N2-10 Vorschläge: Entlastung aus der Trainingsengine, Bestätigung erforderlich, Engine-Text verbindlich', () => {
  const p = progress({ exposures: DROP_EXPOS, checkins: FATIGUE_CHECKINS, strengthSessions: sessionsOf(DROP_EXPOS) });
  const r = CO.recommend({ goal: CO.resolveGoal('muscle_gain'), stored: { trainingGoal: 'hypertrophy', nutritionGoal: 'gain' }, safety: {}, week: week(), progress: p, training: { plan: PLAN_HYP, planVersion: 1 } });
  const dl = r.proposals.find((x) => x.id === 'training_deload');
  assert.ok(dl); assert.equal(dl.source, 'training'); assert.equal(dl.requiresConfirmation, true); assert.equal(dl.automaticChange, false);
  assert.deepEqual(dl.action, { engine: 'training', kind: 'commitPlan', planKind: 'deload', durationDays: 7 });
  assert.equal(dl.bindingText, TE.planDeload(PLAN_HYP, { planVersion: '1', safetyRevision: 'lokal', trigger: p.deload, durationDays: 7 }).explanation.join(' '));
  assert.equal(CO.confirmProposal(dl, 'decline').action, null);
  const c = CO.confirmProposal(dl, 'accept');
  assert.equal(c.code, 'CONFIRMED'); assert.equal(c.confirmed, true); assert.equal(c.action.planKind, 'deload');
  assert.equal(CO.confirmProposal({ ...dl, requiresConfirmation: false }, 'accept').code, 'NOTHING_TO_APPLY');
});

test('N2-11 Konflikt: Entlastung → keine Kalorienreduktion in dieser Woche; Leistungsabfall + Ermüdung blockiert „Abnehmen“', () => {
  // Fett verlieren, Gewicht sinkt zu langsam → Engine schlägt Reduktion vor.
  const ws = weights(0); const p0 = { weights: ws, intake: intake(2500), currentTargetKcal: 2500, estimatedTee: 2900, nutritionGoal: 'lose' };
  const calm = progress(p0);
  assert.equal(calm.weight.code, 'TREND_PROPOSAL'); assert.ok(calm.weight.proposal.deltaKcal < 0);
  const fl = CO.resolveGoal('fat_loss');
  const base = { goal: fl, stored: { trainingGoal: 'general_fitness', nutritionGoal: 'lose' }, safety: {}, week: CO.buildJointWeek({ coachGoal: 'fat_loss', training: { plan: PLAN_GF }, energy: PAL, nutrition: NUT }), training: { plan: PLAN_GF, planVersion: 1 } };
  assert.ok(CO.recommend({ ...base, progress: calm }).proposals.some((x) => x.id === 'nutrition_trend'), 'ohne Konflikt vorhanden');
  const tired = progress({ ...p0, exposures: DROP_EXPOS, checkins: FATIGUE_CHECKINS, strengthSessions: sessionsOf(DROP_EXPOS) });
  const r = CO.recommend({ ...base, progress: tired });
  assert.ok(!r.proposals.some((x) => x.id === 'nutrition_trend'));
  const s = r.suppressed.find((x) => x.id === 'nutrition_trend');
  assert.equal(s.rule, 'RECOVERY_NO_DEFICIT'); assert.equal(s.by, 'training_deload');
  assert.ok(r.proposals.find((x) => x.id === 'training_deload').conflictsResolved.includes('RECOVERY_NO_DEFICIT'));
  // Ohne Deload-Kandidat (keine Sitzungen übergeben), aber Leistungsabfall + Ermüdung: Zielwechsel auf „Abnehmen“ blockiert.
  const decl = progress({ ...p0, nutritionGoal: 'keep', exposures: DROP_EXPOS, checkins: FATIGUE_CHECKINS });
  const r2 = CO.recommend({ ...base, stored: { trainingGoal: 'general_fitness', nutritionGoal: 'keep' }, progress: decl });
  assert.ok(!r2.proposals.some((x) => x.id === 'goal_align'));
  assert.equal(r2.suppressed.find((x) => x.id === 'goal_align').rule, 'NO_FAT_LOSS_WHILE_DECLINING');
});

test('N2-12 Konflikt: Muskelaufbau + Gewicht steigt zu schnell → Ernährung zuerst; Entlastung unterdrückt Steigerungen', () => {
  const p = progress({ weights: weights(0.15), intake: intake(3200), currentTargetKcal: 3200, estimatedTee: 3000, nutritionGoal: 'gain' });
  assert.equal(p.weight.risingTooFast, true); assert.equal(p.weight.code, 'TREND_PROPOSAL');
  const dec = { decision: 'PROPOSE_LOAD_INCREASE', proposal: { currentLoad: 60, nextLoad: 62.5, unit: 'kg' }, explanation: ['Steigerung möglich.'] };
  const r = CO.recommend({ goal: CO.resolveGoal('muscle_gain'), stored: { trainingGoal: 'hypertrophy', nutritionGoal: 'gain' }, safety: {}, week: week(), progress: p, training: { plan: PLAN_HYP, planVersion: 1 }, progressions: [{ exerciseId: 'x', name: 'Übung', decision: dec }] });
  assert.equal(r.proposals[0].id, 'nutrition_trend');
  assert.ok(r.proposals[0].conflictsResolved.includes('GAIN_TOO_FAST_NUTRITION_FIRST'));
  assert.ok(r.proposals.some((x) => x.id === 'training_progression:x'));
  const tired = progress({ exposures: DROP_EXPOS, checkins: FATIGUE_CHECKINS, strengthSessions: sessionsOf(DROP_EXPOS) });
  const r2 = CO.recommend({ goal: CO.resolveGoal('muscle_gain'), stored: { trainingGoal: 'hypertrophy', nutritionGoal: 'gain' }, safety: {}, week: week(), progress: tired, training: { plan: PLAN_HYP, planVersion: 1 }, progressions: [{ exerciseId: 'x', name: 'Übung', decision: dec }] });
  assert.equal(r2.suppressed.find((x) => x.id === 'training_progression:x').rule, 'DELOAD_NO_PROGRESSION');
});

test('N2-13 Safety-Sperre dominiert alles (Training, Ernährung, Bereitschaft, Schmerzmeldung)', () => {
  const p = progress({ exposures: DROP_EXPOS, checkins: FATIGUE_CHECKINS, strengthSessions: sessionsOf(DROP_EXPOS), weights: weights(0), intake: intake(2500), currentTargetKcal: 2500, estimatedTee: 2900, nutritionGoal: 'lose' });
  const base = { goal: CO.resolveGoal('fat_loss'), stored: { trainingGoal: 'hypertrophy', nutritionGoal: 'lose' }, week: week(), progress: p, training: { plan: PLAN_HYP, planVersion: 1 } };
  assert.ok(CO.recommend({ ...base, safety: {} }).proposals.length >= 2);
  for (const safety of [{ trainingBlocked: true }, { nutritionBlocked: true }]) {
    const r = CO.recommend({ ...base, safety });
    assert.deepEqual(r.proposals.map((x) => x.id), ['safety_review']);
    assert.equal(r.dominant, 'safety'); assert.equal(r.proposals[0].requiresConfirmation, false);
    assert.ok(r.suppressed.length >= 2 && r.suppressed.every((x) => x.rule === 'SAFETY_DOMINATES'));
  }
  assert.equal(CO.recommend({ ...base, safety: { nutritionBlocked: true } }).proposals[0].bindingText, NE.N_TEXTS.SAFETY_BLOCKED);
  const blockRd = TE.assessReadiness({ safety: { ...SAFE, painOrWarning: true }, phase: 'regular', session: { sessionId: 'd' } });
  const r3 = CO.recommend({ ...base, safety: {}, progress: { ...p, readiness: { ...p.readiness, decision: blockRd.decision } } });
  assert.deepEqual(r3.proposals.map((x) => x.id), ['safety_review']); assert.equal(r3.proposals[0].bindingText, TE.READINESS_TEXT.SAFETY_BLOCK);
});

test('N2-14 Ziel zuerst: Zielabweichung → Angleich-Vorschlag (Bridge-Text), Ernährungsvorschläge warten', () => {
  const r = CO.recommend({ goal: CO.resolveGoal('muscle_gain'), stored: { trainingGoal: 'hypertrophy', nutritionGoal: 'lose' }, safety: {}, week: week(), progress: progress(), training: { plan: PLAN_HYP, planVersion: 1 }, currentTargets: null });
  const g = r.proposals.find((x) => x.id === 'goal_align');
  assert.equal(g.bindingText, NE.N_TEXTS.GOAL_MISMATCH_TRAINING);
  assert.deepEqual(g.action, { engine: 'both', kind: 'set_goals', trainingGoal: 'hypertrophy', nutritionGoal: 'gain', from: { trainingGoal: 'hypertrophy', nutritionGoal: 'lose' } });
  assert.equal(r.suppressed.find((x) => x.id === 'nutrition_apply_targets').rule, 'GOAL_FIRST');
  // Ohne Abweichung: Tagesziele übernehmen (Engine-Text OK_ESTIMATED).
  const r2 = CO.recommend({ goal: CO.resolveGoal('muscle_gain'), stored: { trainingGoal: 'hypertrophy', nutritionGoal: 'gain' }, safety: {}, week: week(), progress: progress(), training: { plan: PLAN_HYP, planVersion: 1 }, currentTargets: { kcal: 2500 } });
  const a = r2.proposals.find((x) => x.id === 'nutrition_apply_targets');
  assert.equal(a.bindingText, NE.N_TEXTS.OK_ESTIMATED); assert.equal(a.requiresConfirmation, true);
  // Bereits aus der Engine übernommen und aktuell → kein Vorschlag.
  const cur = { kcal: 2500, origin: { kind: 'nutrition_engine', accounting: 'PAL_INCLUDES_TRAINING', goal: 'gain' } };
  assert.ok(!CO.recommend({ goal: CO.resolveGoal('muscle_gain'), stored: { trainingGoal: 'hypertrophy', nutritionGoal: 'gain' }, safety: {}, week: week(), progress: progress(), training: { plan: PLAN_HYP }, currentTargets: cur }).proposals.some((x) => x.id === 'nutrition_apply_targets'));
});

test('N2-15 Jeder Vorschlag vollständig: id, Quelle, Engine-Text, Bestätigung, Aktion, gelöste Konflikte; Regeln als H_DEV markiert', () => {
  const p = progress({ exposures: DROP_EXPOS, checkins: FATIGUE_CHECKINS, strengthSessions: sessionsOf(DROP_EXPOS), weights: weights(0), intake: intake(2500), currentTargetKcal: 2500, estimatedTee: 2900, nutritionGoal: 'lose' });
  const r = CO.recommend({ goal: CO.resolveGoal('muscle_gain'), stored: { trainingGoal: 'general_fitness', nutritionGoal: 'lose' }, safety: {}, week: week(), progress: p, training: { plan: PLAN_GF, planVersion: 1 } });
  assert.ok(r.proposals.length >= 2);
  for (const x of r.proposals) {
    for (const k of ['id', 'source', 'title', 'bindingText', 'bindingCode', 'requiresConfirmation', 'action', 'conflictsResolved', 'bindingSource']) assert.ok(k in x, `${x.id}.${k}`);
    assert.equal(typeof x.bindingText, 'string'); assert.ok(x.bindingText.length > 10);
    assert.equal(x.automaticChange, false); assert.ok(Object.isFrozen(x));
    if (x.action.kind === 'commitPlan' || x.action.kind === 'trend_adjustment' || x.action.kind === 'apply_targets' || x.action.kind === 'set_goals') assert.equal(x.requiresConfirmation, true);
  }
  assert.ok(CO.CONFLICT_RULES.every((x) => x.status === 'H_DEV'));
  assert.ok(Object.values(CO.GOAL_MAP).every((x) => x.status === 'H_DEV'));
  assert.equal(CO.H_DEV_PROGRESS.adherenceWindowDays.status, 'H_DEV');
});

test('N2-16 Determinismus: gleiche Eingabe → gleiches Ergebnis; Eingaben werden nicht verändert', () => {
  const inp = { exposures: DROP_EXPOS, checkins: FATIGUE_CHECKINS, strengthSessions: sessionsOf(DROP_EXPOS), weights: weights(0.15), intake: intake(3200), currentTargetKcal: 3200, estimatedTee: 3000 };
  const snap = JSON.stringify(inp);
  const run = () => JSON.stringify(CO.recommend({ goal: CO.resolveGoal('muscle_gain'), stored: { trainingGoal: 'hypertrophy', nutritionGoal: 'keep' }, safety: {}, week: week(), progress: progress(inp), training: { plan: PLAN_HYP, planVersion: 1 } }));
  assert.equal(run(), run());
  assert.equal(JSON.stringify(week()), JSON.stringify(week()));
  assert.equal(JSON.stringify(inp), snap);
});

test('N2-17 Rein: keine DOM-/Netz-/KI-/Zeit-/Zufallszugriffe in js/azm-coach/', () => {
  for (const f of ['goals', 'week', 'progress', 'recommend', 'index']) {
    const src = readFileSync(new URL(`../js/azm-coach/${f}.js`, import.meta.url), 'utf8');
    for (const bad of [/\bdocument\./, /\bwindow\./, /\bfetch\(/, /localStorage/, /Date\.now\(/, /new Date\(\)/, /Math\.random/, /ai-adapter|coachExplain|runAiStep|runNutritionAiStep/]) assert.ok(!bad.test(src), `${f}: ${bad}`);
  }
});

test('AZM20-COACH-01 C-150: Entlastung läuft die vorgesehene Dauer → Vorschlag „Entlastungswoche beenden“ (Bestätigung, phase_end); vorher nicht; Wiedereinstieg nie automatisch', () => {
  const dplan = { ...PLAN_HYP, phase: 'deload', phaseStartedOn: dayStr(7), phaseDurationDays: 7 };
  const base = { goal: CO.resolveGoal('muscle_gain'), stored: { trainingGoal: 'hypertrophy', nutritionGoal: 'gain' }, safety: {}, week: week(), progress: progress({}) };
  const r = CO.recommend({ ...base, training: { plan: dplan, planVersion: 2, phaseDays: 7 } });
  const pe = r.proposals.find((x) => x.id === 'training_phase_end');
  assert.ok(pe); assert.equal(pe.requiresConfirmation, true); assert.equal(pe.automaticChange, false);
  assert.deepEqual(pe.action, { engine: 'training', kind: 'commitPlan', planKind: 'phase_end', phase: 'deload' });
  assert.match(pe.bindingText, /nicht automatisch erhöht/);
  assert.ok(!CO.recommend({ ...base, training: { plan: dplan, planVersion: 2, phaseDays: 6 } }).proposals.some((x) => x.id === 'training_phase_end'));
  assert.ok(!CO.recommend({ ...base, training: { plan: { ...dplan, phase: 'reentry' }, planVersion: 2, phaseDays: 30 } }).proposals.some((x) => x.id === 'training_phase_end'));
  // Sicherheitslage dominiert auch hier.
  const s = CO.recommend({ ...base, safety: { trainingBlocked: true }, training: { plan: dplan, planVersion: 2, phaseDays: 9 } });
  assert.deepEqual(s.proposals.map((x) => x.id), ['safety_review']);
  assert.ok(s.suppressed.some((x) => x.id === 'training_phase_end' && x.rule === 'SAFETY_DOMINATES'));
});
