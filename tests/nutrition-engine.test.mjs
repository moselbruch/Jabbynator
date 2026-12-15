// AZM 2.0 N1 – Ernährungsengine: Wissensbasis, Energie, Makros, Tagesarten, Brücke, Trend (ohne Netz, ohne KI).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as N from '../js/nutrition-engine/index.js';
import * as TE from '../js/training-engine/index.js';
import { macroKcal } from '../js/nutrition-rules.js';
import { simulatedDb } from './fixtures/training-engine/sim-db.mjs';

const SIM = simulatedDb();
const REQ = { accountRef: 'sim', goal: 'hypertrophy', experience: 'intermediate', daysPerWeek: 3, sessionMinutes: 60, trainingDays: [0, 2, 4], equipment: { location: 'gym', home: [] }, exclusions: { exerciseIds: [], familyIds: [], unresolved: [] }, safety: { decisionRef: 'sim', released: true } };
const WEEK = TE.buildWeekPlan(REQ, SIM);
const SUMMARY = N.trainingWeekSummary(WEEK);
const FLAGS = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true };
const ACCESS = { integration: true, notice: null, tech: null, profile: { state: 'none' } };
const PROFILE = { sex: 'm', age: 30, height: 180, weight: 80, goal: 'keep' };
const input = (o = {}) => ({ profile: { ...PROFILE, ...(o.profile || {}) }, safety: o.safety || { flags: FLAGS, access: ACCESS },
  energy: o.energy || { mode: 'PAL_INCLUDES_TRAINING', pal: 1.7 }, training: 'training' in o ? o.training : SUMMARY, ...(o.extra || {}) });
const sum = (/** @type {number[]} */ a) => a.reduce((x, y) => x + y, 0);

test('N1-01 Mifflin-St Jeor entspricht der Handrechnung (Mann/Frau)', () => {
  assert.equal(N.mifflinBmr({ sex: 'm', age: 30, height: 180, weight: 80 }).bmr, 10 * 80 + 6.25 * 180 - 5 * 30 + 5); // 1780
  assert.equal(N.mifflinBmr({ sex: 'f', age: 45, height: 165, weight: 62 }).bmr, 620 + 1031.25 - 225 - 161); // 1265,25
  assert.equal(N.mifflinBmr({ sex: 'x', age: 30, height: 180, weight: 80 }).ok, false);
  const r = N.planTargets(input());
  assert.equal(r.energy.bmr, 1780); assert.equal(r.energy.avgTee, Math.round(1780 * 1.7)); assert.equal(r.estimated, true);
  assert.ok(r.sources.includes('MIFFLIN_1990'));
});

test('N1-02 PAL-Grenzen 1,4–2,4 (FAO/WHO/UNU); Grund-PAL höchstens 2,0', () => {
  for (const pal of [1.39, 2.41, 1.2]) assert.equal(N.resolveAccounting({ mode: 'PAL_INCLUDES_TRAINING', pal }).code, 'PAL_OUT_OF_RANGE');
  for (const pal of [1.4, 2.4]) assert.equal(N.resolveAccounting({ mode: 'PAL_INCLUDES_TRAINING', pal }).ok, true);
  assert.equal(N.resolveAccounting({ mode: 'BASE_PAL_PLUS_TRAINING', basePal: 2.1 }).code, 'PAL_OUT_OF_RANGE');
  assert.equal(N.resolveAccounting({ mode: 'PAL_INCLUDES_TRAINING', pal: '1.6' }).code, 'INVALID_INPUT');
});

test('N1-03 Keine Doppelzählung: genau ein Modus, Mischformen werden abgelehnt', () => {
  assert.equal(N.resolveAccounting(undefined).code, 'ACCOUNTING_MODE_MISSING');
  assert.equal(N.resolveAccounting({ pal: 1.6 }).code, 'ACCOUNTING_MODE_MISSING');
  assert.equal(N.resolveAccounting({ mode: ['PAL_INCLUDES_TRAINING', 'BASE_PAL_PLUS_TRAINING'], pal: 1.6 }).code, 'ACCOUNTING_MODE_CONFLICT');
  const conflicts = [
    { mode: 'PAL_INCLUDES_TRAINING', pal: 1.7, basePal: 1.4 },
    { mode: 'PAL_INCLUDES_TRAINING', pal: 1.7, sessionEnergyKcal: 300 },
    { mode: 'PAL_INCLUDES_TRAINING', pal: 1.7, addTrainingEnergy: true },
    { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5, pal: 1.8 },
    { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5, sportPalAddon: 0.3 },
    { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5, includesSport: true },
    { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5, sessions: 3 }, // Alt-Heuristik SESSION_FACTOR
    { mode: 'PAL_INCLUDES_TRAINING', pal: 1.7, activity: 'active' },
  ];
  for (const e of conflicts) assert.equal(N.planTargets(input({ energy: e })).code, 'ACCOUNTING_MODE_CONFLICT', JSON.stringify(e));
  const a = N.planTargets(input());
  assert.deepEqual({ ...a.accounting }, { mode: 'PAL_INCLUDES_TRAINING', trainingEnergyAdded: false, palIncludesTraining: true });
  const b = N.planTargets(input({ energy: { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5 } }));
  assert.deepEqual({ ...b.accounting }, { mode: 'BASE_PAL_PLUS_TRAINING', trainingEnergyAdded: true, palIncludesTraining: false });
  // PAL-Modus: Tagesbedarf ohne Einheitenenergie; Basis-Modus: Einheitenenergie nur an Trainingstagen.
  const ea = N.estimateEnergy(PROFILE, { mode: 'PAL_INCLUDES_TRAINING', pal: 1.7 }, SUMMARY);
  assert.ok(ea.days && ea.days.every((d) => d.trainingKcal === 0 && d.tee === 1780 * 1.7));
  const eb = N.estimateEnergy(PROFILE, { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5 }, SUMMARY);
  assert.ok(eb.days && eb.days.every((d) => (d.dayType === 'training') === (d.trainingKcal > 0)));
  assert.ok(eb.days && eb.days.every((d) => d.baseKcal === 1780 * 1.5));
});

test('N1-04 Einheitenenergie: Netto-MET (3,5 − 1) × kg × h, Basis-Modus verlangt feste Trainingstage', () => {
  const e = N.sessionEnergy({ strengthMinutes: 60, cardioMinutes: { easy: 0, moderate: 0 } }, 80);
  assert.equal(e, 2.5 * 80 * 1);
  assert.equal(N.planTargets(input({ energy: { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5 }, training: null })).code, 'TRAINING_SUMMARY_REQUIRED');
  const noDays = N.trainingWeekSummary(TE.buildWeekPlan({ ...REQ, trainingDays: undefined }, SIM));
  assert.equal(noDays.weekdaysKnown, false); assert.equal(noDays.code, 'TRAINING_DAYS_UNKNOWN');
  assert.equal(N.planTargets(input({ energy: { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5 }, training: noDays })).code, 'TRAINING_SUMMARY_REQUIRED');
  const r = N.planTargets(input({ training: noDays }));
  assert.equal(r.ok, true); assert.ok(r.codes.includes('TRAINING_DAYS_UNKNOWN'));
  assert.ok(r.days.every((d) => d.kcal === r.days[0].kcal));
});

test('N1-05 Ziele: Defizit min(15 %, 500), Überschuss min(10 %, 300), halten = 0; Raten aus Quellen', () => {
  const keep = N.planTargets(input({ training: null }));
  const lose = N.planTargets(input({ profile: { weight: 95, goal: 'lose' }, training: null }));
  const gain = N.planTargets(input({ profile: { goal: 'gain' }, training: null }));
  assert.equal(keep.energy.goalDeltaKcal, 0);
  assert.equal(lose.energy.goalDeltaKcal, -Math.round(Math.min(0.15 * lose.energy.avgTee, 500)));
  assert.equal(gain.energy.goalDeltaKcal, Math.round(Math.min(0.10 * gain.energy.avgTee, 300)));
  assert.deepEqual([lose.goalRate.min, lose.goalRate.max, lose.goalRate.source], [-1, -0.5, 'HELMS_2014']);
  assert.deepEqual([gain.goalRate.min, gain.goalRate.max, gain.goalRate.source], [0.25, 0.5, 'IRAKI_2019']);
  assert.equal(keep.goalRate.source, null); // H_DEV
});

test('N1-06 Makrosummen stimmen je Tag (±2 kcal), Fettanteil 20–35 %, Ballaststoffe ≥ 30 g', () => {
  for (const goal of ['keep', 'gain']) {
    const r = N.planTargets(input({ profile: { goal } }));
    assert.equal(r.ok, true);
    for (const d of r.days) {
      assert.ok(Math.abs(macroKcal(d) - d.kcal) <= 2, `${goal} ${JSON.stringify(d)}`);
      const fs = (9 * d.fat) / d.kcal; assert.ok(fs >= 0.2 - 1e-9 && fs <= 0.35 + 1e-9, String(fs));
      assert.ok(d.fiber >= 30); assert.ok(d.carbs >= 0);
    }
  }
});

test('N1-07 Eiweiß: Punktwert im Quellbereich, nie unter DGE-Untergrenze, Referenzgewicht ab BMI 30', () => {
  for (const goal of ['keep', 'gain']) {
    const r = N.planTargets(input({ profile: { goal } }));
    assert.ok(r.protein.gPerKg >= r.protein.range[0] && r.protein.gPerKg <= r.protein.range[1]);
    assert.ok(r.protein.gPerKg >= 0.8);
  }
  const obese = N.planTargets(input({ profile: { weight: 120, goal: 'lose' } })); // BMI 37
  assert.equal(obese.ok, true); assert.ok(obese.codes.includes('PROTEIN_REFERENCE_WEIGHT'));
  assert.equal(obese.days[0].protein, Math.round(2.0 * 25 * 1.8 * 1.8));
  const senior = N.planTargets(input({ profile: { age: 70 } }));
  assert.ok(senior.protein.floorPerKg === 1.0 && senior.protein.gPerKg >= 1.0);
});

test('N1-08 Sicherheit: Sonderfälle, fehlende Angaben, Safety-Sperre und Minderjährige → keine Ziele', () => {
  for (const k of ['pregnant', 'breastfeeding', 'eatingDisorder', 'medical']) {
    const r = N.planTargets(input({ safety: { flags: { ...FLAGS, [k]: true }, access: ACCESS } }));
    assert.equal(r.code, 'NOT_SUPPORTED'); assert.equal(N.dayTargets(input({ safety: { flags: { ...FLAGS, [k]: true }, access: ACCESS } })).length, 0);
  }
  // Schlauchmagen (15.12.): keine Sperre, aber die Engine rechnet nicht selbst – Ziele kommen aus dem Bedarfsrechner.
  assert.equal(N.planTargets(input({ safety: { flags: { ...FLAGS, bariatric: true }, access: ACCESS } })).code, 'BARIATRIC_MODE');
  assert.equal(N.planTargets(input({ safety: { flags: { ...FLAGS, confirmed: false }, access: ACCESS } })).code, 'MISSING_SAFETY_INFO');
  assert.equal(N.planTargets(input({ safety: { flags: FLAGS } })).code, 'MISSING_SAFETY_INFO');
  const pregProfile = { state: 'present', profile: { answers: { pregnancy: { value: 'yes' } } } };
  const blocked = N.planTargets(input({ safety: { flags: FLAGS, access: { ...ACCESS, profile: pregProfile } } }));
  assert.equal(blocked.code, 'SAFETY_BLOCKED'); assert.equal(blocked.safetyCode, 'NOT_SUPPORTED');
  assert.equal(N.planTargets(input({ safety: { flags: FLAGS, access: { ...ACCESS, integration: false } } })).code, 'SAFETY_BLOCKED'); // „off“ ist keine Entwarnung
  assert.equal(N.planTargets(input({ safety: { flags: FLAGS, access: { ...ACCESS, tech: { code: 'STORE_UNREADABLE' } } } })).safetyCategory, 'technical');
  // meal_plan prüft vollständig: fehlendes Profil = Klärung
  assert.equal(N.planTargets({ ...input(), purpose: 'meal_plan' }).code, 'SAFETY_BLOCKED');
  assert.equal(N.planTargets(input({ profile: { age: 17 } })).code, 'MINOR');
  assert.equal(N.planTargets(input({ profile: { height: 1.8 } })).code, 'INVALID_INPUT');
});

test('N1-09 Bindende Produktregeln: BMI/Alter und 1.200-kcal-Ausschluss', () => {
  assert.equal(N.planTargets(input({ profile: { weight: 70, goal: 'lose' } })).code, 'GOAL_NOT_ALLOWED'); // BMI 21,6
  assert.equal(N.planTargets(input({ profile: { weight: 55, goal: 'gain' } })).code, 'GOAL_NOT_ALLOWED'); // BMI < 18,5
  assert.equal(N.planTargets(input({ profile: { weight: 95, age: 66, goal: 'lose' } })).code, 'GOAL_NOT_ALLOWED');
  const low = N.planTargets(input({ profile: { sex: 'f', age: 64, height: 148, weight: 55, goal: 'lose' }, energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.4 }, training: null }));
  assert.equal(low.code, 'TARGET_TOO_LOW'); assert.deepEqual(low.alternatives, ['keep']);
});

test('N1-10 Trainings-/Ruhetage: Wochensumme konstant, nur Kohlenhydrate verschieben, Tagesarten aus Wochenplan', () => {
  const r = N.planTargets(input({ profile: { goal: 'gain' } }));
  assert.deepEqual(r.days.map((d) => d.dayType), ['training', 'rest', 'training', 'rest', 'training', 'rest', 'rest']);
  assert.ok(Math.abs(r.weekly.deviation) <= 4, String(r.weekly.deviation));
  assert.equal(r.weekly.expected, 7 * (r.days.reduce((a, d) => a + d.kcal, 0) - r.weekly.deviation) / 7);
  const tr = r.days.find((d) => d.dayType === 'training'); const rs = r.days.find((d) => d.dayType === 'rest');
  assert.ok(tr && rs && tr.kcal > rs.kcal && tr.carbs > rs.carbs && tr.protein === rs.protein && tr.fat === rs.fat);
  assert.ok(r.codes.includes('DAY_SHIFT_APPLIED'));
  // Basis-Modus: Wochensumme = Σ Tagesbedarf + 7 × Ziel-Delta
  const b = N.planTargets(input({ energy: { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5 } }));
  assert.ok(Math.abs(b.weekly.deviation) <= 4); assert.equal(b.energy.shiftKcal, 0);
});

test('N1-11 Bereitschaft darf Ziele nie erhöhen (konservativ: keine Trainingsverschiebung)', () => {
  const normal = N.planTargets(input({ profile: { goal: 'gain' } }));
  for (const decision of ['RECOVERY_REVIEW', 'PAUSED', 'SAFETY_BLOCK', 'ACUTE_ADJUSTMENT']) {
    const r = N.planTargets(input({ profile: { goal: 'gain' }, extra: { readiness: { decision } } }));
    assert.equal(r.ok, true); assert.ok(r.codes.includes('READINESS_CONSERVATIVE'));
    for (let d = 0; d < 7; d++) assert.ok(r.days[d].kcal <= Math.max(...normal.days.map((x) => x.kcal)));
    assert.ok(r.days.every((d) => d.dayType === 'rest'));
    assert.equal(sum(r.days.map((d) => d.kcal)), r.weekly.expected);
  }
  assert.equal(N.planTargets(input({ extra: { readiness: { decision: 'EMERGENCY_STOP' } } })).code, 'SAFETY_BLOCKED');
  assert.equal(N.readinessToNutrition({ decision: 'REGULAR' }).conservative, false);
  assert.equal(N.readinessToNutrition({ decision: 'REGULAR' }).raiseAllowed, false);
});

test('N1-12 Vertrag dayTargets für den Mahlzeitenplaner (exakte Form, Verteilung = 1)', () => {
  assert.equal(N.NUTRITION_TARGET_CONTRACT_VERSION, 'n1-day-targets-1.0.0');
  for (const meals of [3, 4, 5, 6]) {
    const days = N.dayTargets(input({ extra: { mealsPerDay: meals } }));
    assert.equal(days.length, 7);
    for (const d of days) {
      assert.deepEqual(N.validateDayTarget(d), []);
      assert.deepEqual(Object.keys(d).sort(), ['carbs', 'dayType', 'distribution', 'estimated', 'fat', 'fiber', 'kcal', 'mealsPerDay', 'protein', 'sources', 'tolerance'].sort());
      assert.equal(sum(d.distribution), 1);
      assert.ok(Object.isFrozen(d));
    }
  }
  assert.equal(N.planTargets(input({ extra: { mealsPerDay: 7 } })).code, 'INVALID_INPUT');
  assert.ok(N.validateDayTarget({ ...N.dayTargets(input())[0], estimated: false }).includes('estimated'));
  assert.ok(N.validateDayTarget({ ...N.dayTargets(input())[0], extra: 1 }).includes('unexpected:extra'));
});

test('N1-13 Brücke: Zielabbildung vollständig, nur Vorschlag; Cardio-Minuten aus kombiniertem Plan', () => {
  for (const g of TE.GOALS) assert.ok(N.TRAINING_TO_NUTRITION_GOAL[g], g);
  assert.equal(N.goalCompatibility('hypertrophy', 'lose').code, 'GOAL_MISMATCH_TRAINING');
  assert.equal(N.goalCompatibility('hypertrophy', 'gain').automaticChange, false);
  const r = N.planTargets(input({ profile: { weight: 95, goal: 'lose' }, extra: { trainingGoal: 'hypertrophy' } }));
  assert.ok(r.codes.includes('GOAL_MISMATCH_TRAINING')); assert.equal(r.ok, true);
  assert.equal(SUMMARY.version, N.BRIDGE_CONTRACT_VERSION); assert.equal(SUMMARY.totals.sessions, 3);
  const fake = { ok: true, strength: WEEK, cardioBlocks: [{ slotId: 'c1', segments: [{ durationSec: 300, intensity: 'easy', active: true }, { durationSec: 1200, intensity: 'moderate', active: true }] }], slots: [{ slotId: 'c1', weekday: 1 }] };
  const s = N.trainingWeekSummary(fake);
  assert.equal(s.days[1].kind, 'cardio_only'); assert.deepEqual(s.days[1].cardioMinutes, { easy: 5, moderate: 20 });
  assert.deepEqual(N.validateTrainingSummary(s), []);
  assert.equal(N.trainingWeekSummary({ ok: false }).ok, false);
});

// ───── Trend ─────
const dates = (n, start = '2026-11-16') => Array.from({ length: n }, (_, k) => new Date(Date.parse(start + 'T00:00:00Z') + k * 86400000).toISOString().slice(0, 10));
const series = (n, kg0, perDay, source = 'documented') => dates(n).map((date, k) => ({ date, kg: Math.round((kg0 + perDay * k) * 10) / 10, source }));
const intake = (n, kcal, source = 'documented') => dates(n).map((date) => ({ date, kcal, source, complete: true }));
const T = (o = {}) => ({ goal: 'lose', asOf: '2026-12-13', currentTargetKcal: 2500, estimatedTee: 2850, weights: series(28, 95, -0.02), intake: intake(28, 2500), ...o });

test('N1-14 Trend: zu wenige/zu kurze Daten → kein Vorschlag mit Begründung', () => {
  assert.equal(N.analyzeTrend(T({ weights: series(5, 95, -0.02) })).code, 'TREND_INSUFFICIENT_WEIGHTS');
  const short = dates(10).slice(0, 10).map((date) => ({ date, kg: 95, source: 'documented' })).slice(-8);
  assert.equal(N.analyzeTrend(T({ weights: short })).code, 'TREND_SPAN_TOO_SHORT');
  assert.equal(N.analyzeTrend(T({ intake: intake(5, 2500) })).code, 'TREND_INTAKE_INSUFFICIENT');
  for (const c of ['TREND_INSUFFICIENT_WEIGHTS', 'TREND_SPAN_TOO_SHORT', 'TREND_INTAKE_INSUFFICIENT']) assert.ok(N.N_TEXTS[c]);
});

test('N1-15 Trend: nur dokumentierte Werte zählen; Widersprüche blockieren', () => {
  const est = N.analyzeTrend(T({ weights: series(28, 95, -0.02, 'estimated') }));
  assert.equal(est.code, 'TREND_INSUFFICIENT_WEIGHTS'); assert.equal(est.weights.estimatedExcluded, 28); assert.equal(est.weights.documented, 0);
  assert.equal(N.analyzeTrend(T({ intake: intake(28, 2500, 'estimated') })).code, 'TREND_INTAKE_INSUFFICIENT');
  const dup = [...series(28, 95, -0.02), { date: '2026-12-01', kg: 99, source: 'documented' }];
  assert.equal(N.analyzeTrend(T({ weights: dup })).code, 'TREND_DATA_CONFLICT');
  const jump = series(28, 95, -0.02).map((w, k) => (k === 10 ? { ...w, kg: 105 } : w));
  assert.equal(N.analyzeTrend(T({ weights: jump })).code, 'TREND_DATA_CONFLICT');
  assert.equal(N.analyzeTrend(T({ intake: intake(28, 2900) })).code, 'TREND_ADHERENCE_GAP');
});

test('N1-16 Trend: Regression, begrenzter Schritt, Bestätigung nötig, Grenzen bindend', () => {
  const slow = N.analyzeTrend(T()); // −0,02 kg/Tag ≈ −0,15 %/Woche < 0,5
  assert.equal(slow.code, 'TREND_PROPOSAL'); assert.equal(slow.proposal.deltaKcal, -100);
  assert.equal(slow.proposal.requiresUserConfirmation, true); assert.equal(slow.applied, false);
  assert.ok(slow.rate.observedPctPerWeek > -0.5 && slow.rate.observedPctPerWeek < 0);
  assert.ok(slow.sources.includes('HALL_2011')); assert.match(N.N_TEXTS.TREND_PROPOSAL, /7\.000-kcal/);
  const ok = N.analyzeTrend(T({ weights: series(28, 95, -0.09) })); // ≈ −0,67 %/Woche
  assert.equal(ok.code, 'TREND_ON_TRACK'); assert.equal(ok.proposal, null);
  const fast = N.analyzeTrend(T({ weights: series(28, 95, -0.2) })); // ≈ −1,5 %/Woche
  assert.equal(fast.proposal.deltaKcal, 100);
  // Grenze: Defizit bereits 500 kcal → kein weiterer Abzug
  assert.equal(N.analyzeTrend(T({ currentTargetKcal: 2400, intake: intake(28, 2400) })).code, 'TREND_LIMIT_REACHED');
  const gainOpp = N.analyzeTrend(T({ goal: 'gain', currentTargetKcal: 3000, estimatedTee: 2850, intake: intake(28, 3000), weights: series(28, 80, -0.02) }));
  assert.equal(gainOpp.proposal.deltaKcal, 100); assert.ok(gainOpp.codes.includes('TREND_DIRECTION_OPPOSITE'));
  // Bestätigung → Anpassung in planTargets, außerhalb der Grenzen abgelehnt
  assert.equal(N.confirmTrendProposal(slow, 'decline').adjustment, null);
  const adj = N.confirmTrendProposal(slow, 'accept').adjustment;
  const base = input({ profile: { weight: 85, goal: 'lose' }, energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.4 }, training: null });
  const before = N.planTargets(base); const after = N.planTargets({ ...base, adjustment: adj });
  assert.equal(after.days[0].kcal, before.days[0].kcal - 100); assert.ok(after.codes.includes('ADJUSTMENT_APPLIED'));
  assert.equal(N.planTargets({ ...base, adjustment: { deltaKcal: -100 } }).code, 'ADJUSTMENT_REJECTED'); // unbestätigt
  assert.equal(N.planTargets({ ...base, adjustment: { deltaKcal: -400, confirmed: true } }).code, 'ADJUSTMENT_REJECTED'); // > 500 Defizit
});

test('N1-17 Wissensbasis: jede Quelle mit Status/Scope/Datum; jeder Parameter mit Quelle ODER H_DEV', () => {
  const ids = new Set();
  for (const s of N.SOURCES) {
    assert.ok(!ids.has(s.id)); ids.add(s.id);
    assert.ok(N.SOURCE_STATUS.includes(s.status), s.id);
    for (const k of ['citation', 'url', 'supports', 'scope', 'checkedAt']) assert.ok(typeof s[k] === 'string' && s[k].length > 3, `${s.id}.${k}`);
    assert.match(s.url, /^https:\/\//);
  }
  for (const [id, p] of Object.entries(N.PARAMS)) {
    assert.ok((p.source === null) !== (p.hDev === null), `${id}: genau Quelle oder H_DEV`);
    if (p.source) assert.ok(ids.has(p.source), `${id}: unbekannte Quelle ${p.source}`);
    if (p.hDev) assert.ok(p.hDev.length > 10, id);
    assert.ok(p.unit && p.scope, id);
  }
  // Ergebnisse nennen nur bekannte Quellen und Parameter
  const r = N.planTargets(input({ profile: { goal: 'gain' } }));
  for (const s of r.sources) assert.ok(ids.has(s));
  for (const p of r.paramIds) assert.ok(N.PARAMS[p], p);
});

test('N1-18 Engine-Quelltext: keine nackten Zahlen außerhalb der Wissensbasis (Stichprobe), Flags aus', () => {
  assert.equal(N.NUTRITION_ENGINE_RELEASED, false); assert.equal(N.MEDICAL_REVIEW.medicalReview, 'PENDING');
  const r = N.planTargets(input());
  assert.equal(r.released, false); assert.equal(r.supplementDosing, false); assert.equal(r.therapeuticDiet, false);
  for (const f of ['energy.js', 'targets.js', 'trend.js']) {
    const src = readFileSync(new URL(`../js/nutrition-engine/${f}`, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const bad of ['1200', '500', '0.15', '1.6', '2.2', '0.25', '3500', '7700', '0.8']) assert.ok(!new RegExp(`[^\\w.]${bad.replace('.', '\\.')}[^\\w]`).test(src), `${f}: ${bad}`);
    assert.ok(!/fetch\(|XMLHttpRequest|Math\.random|Date\.now/.test(src), f);
  }
});

test('N1-19 Mikronährstoffe nach Geschlecht; ungeprüfte Werte als „Orientierung, ungeprüft“', () => {
  const m = N.microTargets('m', { kcal: 2000 }); const f = N.microTargets('f');
  assert.equal(m.items.find((x) => x.key === 'vitC').value, 110); assert.equal(f.items.find((x) => x.key === 'vitC').value, 95);
  assert.equal(f.items.find((x) => x.key === 'iron').value, 16);
  assert.equal(m.items.find((x) => x.key === 'sugar').value, 50);
  for (const it of [...m.items, ...f.items]) {
    assert.ok(N.SOURCE_STATUS.includes(it.status));
    if (it.status === 'CITED_NOT_VERIFIED') { assert.equal(it.display, 'Orientierung, ungeprüft'); assert.equal(it.unverified, true); }
  }
  assert.equal(m.supplementDosing, false);
  assert.equal(N.microTargets('x').ok, false);
});

test('N1-20 Deterministisch und eingefroren', () => {
  assert.deepEqual(N.planTargets(input()), N.planTargets(input()));
  assert.deepEqual(N.analyzeTrend(T()), N.analyzeTrend(T()));
  assert.ok(Object.isFrozen(N.SOURCES) && Object.isFrozen(N.PARAMS) && Object.isFrozen(N.dayTargets(input())));
  for (const code of Object.values(N.N_CODES)) assert.ok(typeof N.N_TEXTS[code] === 'string', code);
});

test('AZM20-N-01 C-179: Deutsche Texte für alle Fehler-Codes der Mahlzeitenplanung und der Ausschlüsse zentral in der Engine', () => {
  for (const code of Object.values(N.MEAL_CODES)) {
    if (code === 'OK' || code === 'OK_DRAFT_TEST_ONLY') continue;
    assert.equal(typeof N.mealTextOf(code), 'string', code);
  }
  for (const code of Object.values(N.EXCLUSION_CODES)) if (code !== 'OK') assert.equal(typeof N.exclusionTextOf(code), 'string', code);
  assert.equal(N.exclusionTextOf('SAFETY_ACCESS_BLOCKED:X'), N.EXCLUSION_TEXTS.SAFETY_ACCESS_BLOCKED);
  assert.equal(typeof N.exclusionTextOf('ALLERGY_ANSWER_INCONSISTENT'), 'string');
  assert.match(N.MEAL_HINTS.TARGETS_NOT_REACHABLE, /Tagesziele bleiben gültig/);
  assert.equal(N.mealTextOf('GIBT_ES_NICHT'), null);
});

test('AZM20-N-02 C-178: Engine-Tagesziele haben eigenen Status „engine“; alter Stand (manual + origin) wird beim Lesen umgestellt', async () => {
  await import('./setup/dom.mjs');
  const S = await import('../js/store.js');
  const F = await import('../js/nutrition.js');
  if (!S.state.nutrition) S.state.nutrition = { profile: null, targets: null, log: [], favorites: [] };
  const origin = { kind: 'nutrition_engine', estimated: true, date: '2026-12-01', accounting: 'PAL_INCLUDES_TRAINING', goal: 'keep' };
  S.state.nutrition.targets = { kcal: 2400, protein: 150, carbs: 280, fat: 70, source: 'manual', at: 1, origin };
  assert.equal(F.N().targets.source, 'engine');
  assert.deepEqual(F.N().targets.origin, origin);
  assert.equal(F.targetsStatus().status, 'engine');
  S.state.nutrition.targets = { kcal: 2400, protein: 150, carbs: 280, fat: 70, source: 'manual', at: 1 };
  assert.equal(F.targetsStatus().status, 'manual', 'eigene Werte bleiben eigene Werte');
  S.state.nutrition.targets = { kcal: 1000, protein: 300, carbs: 280, fat: 70, source: 'engine', at: 1, origin };
  assert.equal(F.targetsStatus().status, 'invalid');
});

// ───────────── Paket Punkt 3: ein Energiemodell, Bedarfsrechner-Antworten → Aktivitätswert ─────────────
test('N1-30 Ein Modell: Alltag + Training pro Woche → Aktivitätswert (deterministische, dokumentierte Tabelle)', () => {
  assert.deepEqual({ ...N.ACTIVITY_PAL }, { sitting: 1.4, light: 1.6, active: 1.8, very: 2.0 });
  const pal = (a, s) => N.palFromActivity(a, s).pal;
  assert.deepEqual([0, 1, 2, 3, 4, 5, 7].map((s) => N.sportPalAddon(s)), [0, 0.1, 0.1, 0.2, 0.2, 0.3, 0.3]);
  // „überwiegend sitzend“ wird nicht mehr ignoriert (vorher fest 1,6).
  assert.equal(pal('sitting', 0), 1.4); assert.equal(pal('sitting', 3), 1.6); assert.equal(pal('sitting', 5), 1.7);
  assert.equal(pal('light', 3), 1.8); assert.equal(pal('very', 7), 2.3);
  assert.ok(pal('very', 14) <= N.PARAMS.palRange.value[1]);
  assert.equal(N.palFromActivity('very', 3).basePal, 2.0, 'Basis-Modus: ohne Zuschlag, höchstens basePalMax');
  assert.equal(N.palFromActivity('sofa', 3).ok, false);
  assert.equal(N.palFromActivity('light', -1).sessions, 0);
  // Mehr Alltag/Training → nie weniger Energie (monoton).
  const tee = (a, s) => N.estimateEnergy(PROFILE, { mode: 'PAL_INCLUDES_TRAINING', pal: pal(a, s) }).avgTee;
  assert.ok(tee('sitting', 0) < tee('sitting', 3) && tee('sitting', 3) < tee('light', 3) && tee('light', 3) < tee('active', 3));
  for (const id of ['activityPal', 'sportPalSteps']) assert.ok(N.PARAMS[id], id);
});

test('N1-31 Ein Plan: Trainingstage des eigenen App-Plans → gültige Wochenzusammenfassung (nur Tagesart)', () => {
  const s = N.trainingSummaryFromWeekdays([0, 2, 4, 4, 9]);
  assert.equal(s.ok, true); assert.deepEqual(N.validateTrainingSummary(s), []);
  assert.deepEqual(s.days.map((d) => d.kind), ['strength_only', 'rest', 'strength_only', 'rest', 'strength_only', 'rest', 'rest']);
  assert.equal(s.totals.sessions, 3);
  const r = N.planTargets(input({ training: s }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.days.map((d) => d.dayType), ['training', 'rest', 'training', 'rest', 'training', 'rest', 'rest']);
  // Basis-Modus braucht Minuten → ohne Engine-Plan nicht möglich (kein Raten).
  assert.equal(N.planTargets(input({ training: s, energy: { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5 } })).code, 'TRAINING_SUMMARY_REQUIRED');
  assert.equal(N.trainingSummaryFromWeekdays([]).ok, false);
});
