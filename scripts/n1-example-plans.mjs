// AZM 2.0 N1: synthetische, nachvollziehbare Beispiel-Ernährungspläne (Ziele, Mahlzeitenpläne, Sperren, Trend, Rezept,
// Alternativen, KI-Prüfung). Synthetische Testprofile, echte Lebensmitteldaten (USDA SR28, Status draft → nur testMode),
// keine Freigabe, keine Ernährungsberatung, keine echten KI-Aufrufe, kein Netz.
// Deterministisch: keine Uhrzeit, kein Zufall; fester Stichtag NOW.
// Aufruf: node --import ./tests/setup/register.mjs scripts/n1-example-plans.mjs <Ausgabeordner>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as N from '../js/nutrition-engine/index.js';
import * as TE from '../js/training-engine/index.js';
import { simulatedDb } from '../js/p6-preview/sim-catalog.js';
import { evaluateNutritionAccess } from '../js/nutrition-safety.js';

const out = process.argv[2];
if (!out) { console.error('Ausgabeordner fehlt'); process.exit(2); }
mkdirSync(out, { recursive: true });

const NOW = '2026-12-14'; // fester Stichtag (nur für Trend/Beschriftung, nie aus der Uhr)
const FOODS = N.realFoods();
const FOOD_IDX = N.indexFoods(FOODS);
const TDB = simulatedDb();
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

// ───── Synthetische Sicherheitsangaben ─────
const FLAGS = Object.freeze({ pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true });
const v = (/** @type {string} */ x) => ({ value: x });
/** Vollständig beantwortetes, synthetisches Sicherheitsprofil (alle Antworten „nein“). */
const SAFETY_PROFILE = (o = {}) => ({
  ageBand: v('adult_18_64'),
  answers: { pregnancy: v('no'), bariatricSurgeryEver: v('no'), eatingDisorderOrCompensatoryExerciseConcern: v('no') },
  nutritionAnswers: { breastfeeding: v('no'), medicalNutritionCondition: v('no'), foodAllergy: v('no'), ...o },
});
const ACCESS = (profile = SAFETY_PROFILE()) => ({ integration: true, notice: null, tech: null, profile: { state: 'present', profile } });
const SAFETY = (o = {}) => ({ flags: { ...FLAGS, ...(o.flags || {}) }, access: o.access || ACCESS() });
/** Sicherheitsentscheidung für die Mahlzeitenplanung (wird an planWeek/planDay/validateRecipe durchgereicht). */
const mealAccess = (access = ACCESS()) => evaluateNutritionAccess({ ...access, purpose: 'meal_plan' });

// ───── Trainingsengine (simulierter Katalog) → Brücke ─────
const trainingReq = (o) => ({ accountRef: 'sim', goal: 'hypertrophy', experience: 'intermediate', daysPerWeek: 3, sessionMinutes: 60, trainingDays: [0, 2, 4],
  equipment: { location: 'gym', home: [] }, exclusions: { exerciseIds: [], familyIds: [], unresolved: [] }, safety: { decisionRef: 'sim', released: true }, ...o });
function trainingWeek(o) {
  const req = trainingReq(o);
  const plan = TE.buildWeekPlan(req, TDB);
  if (!plan.ok) throw new Error('Trainingsplan nicht ok: ' + plan.code);
  const summary = N.trainingWeekSummary(plan);
  return {
    request: { goal: req.goal, experience: req.experience, daysPerWeek: req.daysPerWeek, sessionMinutes: req.sessionMinutes, trainingDays: req.trainingDays, catalog: 'js/p6-preview/sim-catalog.js (simuliert)' },
    sessions: plan.sessions.map((s) => ({ weekday: s.weekday, weekdayLabel: WEEKDAYS[s.weekday], typicalMinutes: s.timeline && s.timeline.seconds ? Math.round(s.timeline.seconds.typical / 60 * 10) / 10 : null,
      exerciseIds: s.exercises.map((e) => e.exerciseId) })),
    summary,
  };
}

// ───── Ausgabeformen (kompakt, nachvollziehbar) ─────
const targetsView = (r) => {
  if (!r.ok) return { ok: false, code: r.code, text: r.text ?? null, reasons: r.reasons ?? null, safetyCode: r.safetyCode ?? null, safetyCategory: r.safetyCategory ?? null,
    fields: r.fields ?? null, estimate: r.estimate ?? null, alternatives: r.alternatives ?? null, estimated: r.estimated ?? true, released: r.released ?? false };
  return {
    ok: true, code: r.code, estimated: r.estimated, released: r.released, medicalReview: r.medicalReview, engineVersion: r.engineVersion, contractVersion: r.contractVersion,
    supplementDosing: r.supplementDosing, therapeuticDiet: r.therapeuticDiet, accounting: r.accounting, readinessCode: r.readiness.code,
    energy: r.energy, protein: r.protein, goalRate: r.goalRate, weekly: r.weekly, goalCheck: r.goalCheck,
    days: r.days.map((d, i) => ({ weekday: i, weekdayLabel: WEEKDAYS[i], dayType: d.dayType, kcal: d.kcal, protein: d.protein, fat: d.fat, carbs: d.carbs, fiber: d.fiber,
      mealsPerDay: d.mealsPerDay, distribution: d.distribution, tolerance: d.tolerance, estimated: d.estimated })),
    daySources: r.days[0].sources,
    codes: r.codes, explanations: r.explanations, paramIds: r.paramIds, sources: r.sources,
    sourceDetails: r.sources.map((id) => { const s = N.sourceById(id); return { id, status: s.status, statusLabel: N.STATUS_LABEL[s.status], url: s.url }; }),
    micros: { orientationOnly: r.micros.orientationOnly, supplementDosing: r.micros.supplementDosing,
      items: r.micros.items.map((m) => ({ key: m.key, value: m.value, unit: m.unit, kind: m.kind, source: m.source, display: m.display })) },
  };
};
const dayPlanView = (p, weekday) => ({
  weekday, weekdayLabel: weekday === null ? null : WEEKDAYS[weekday], dayType: p.dayType, revision: p.revision, dataStatus: p.dataStatus, valueKind: p.valueKind, estimated: p.estimated, attempt: p.attempt,
  meals: p.meals.map((m) => ({ slotIndex: m.slotIndex, slot: m.slot, roles: m.roles, targetKcal: m.targetKcal,
    items: m.items.map((i) => ({ foodId: i.foodId, name_de: i.name_de, grams: i.grams, kcal: i.kcal, protein: i.protein, fat: i.fat, carbs: i.carbs, fiber: i.fiber, source: i.source, sourceRecordId: i.sourceRecordId })),
    totals: m.totals })),
  totals: p.totals, targets: p.targets,
  checks: { ok: p.checks.ok, failed: p.checks.failed, info: p.checks.info, kcalDeviationPct: p.checks.kcal.deviationPct, proteinMin: p.checks.protein.min, proteinValue: p.checks.protein.value,
    fatDeviationPct: p.checks.fat.deviationPct, carbsDeviationPct: p.checks.carbs.deviationPct, fiberValue: p.checks.fiber.value, fiberBelowTarget: p.checks.fiber.belowTarget },
  sources: p.sources, foodIds: p.foodIds,
});
/** Herkunftsnachweis je verwendetem Lebensmittel (Quell-Datensatz-ID und Nährwert-Datensätze). @param {string[]} ids */
const provenanceOf = (ids) => [...new Set(ids)].sort().map((id) => {
  const f = FOOD_IDX.get(id);
  const pv = f.provenance;
  return { foodId: id, name_de: f.name_de, name_source: f.name_source ?? null, source: pv.source, version: pv.version, sourceRecordId: pv.sourceRecordId, status: pv.status, simulated: pv.simulated,
    verified: f.verified, curation: pv.curation ?? null, license: pv.license ?? null,
    valueProvenance: Object.fromEntries(['kcal', 'protein', 'fat', 'carbsAvailable', 'carbsTotal', 'fiber', 'sugarsTotal', 'sugarsFree'].map((k) => {
      const vp = N.valueProvenance(f, k);
      return [k, vp.kind === 'source' ? vp.ref : vp.kind === 'derived' ? `derived:${vp.rule}` : vp.kind === 'missing' ? null : vp.kind];
    })),
    per100g: { kcal: f.per100g.kcal, protein: f.per100g.protein, fat: f.per100g.fat, carbs: f.per100g.carbs, carbsAvailable: f.per100g.carbsAvailable ?? null, carbsTotal: f.per100g.carbsTotal ?? null,
      fiber: f.per100g.fiber, sugarsTotal: f.per100g.sugarsTotal ?? null, sugarsFree: f.per100g.sugarsFree ?? null } };
});
const exclusionsView = (e) => ({ ok: e.ok, code: e.code, blockAutomatic: e.blockAutomatic, unresolved: e.unresolved, diet: e.diet, hasAllergy: e.hasAllergy, allergens: e.allergens,
  intolerances: e.intolerances, avoidPork: e.avoidPork, dislikedFoodIds: e.dislikedFoodIds, dislikedCategories: e.dislikedCategories, preferredFoodIds: e.preferredFoodIds });
const weekPlanView = (w) => (w.ok
  ? { ok: true, code: w.code, revision: w.revision, valueKind: w.valueKind, variety: w.variety, days: w.days.map((d, i) => dayPlanView(d, i)) }
  : { ok: false, code: w.code, failures: w.failures, days: null });
const textOf = (c) => N.textOf(c);

const COMMON = Object.freeze({
  synthetic: true, notNutritionAdvice: true, released: false, medicalReview: 'PENDING', generatedBy: 'scripts/n1-example-plans.mjs', asOf: NOW,
  foodData: { sources: N.FOOD_DATA_META.sources.map((x) => ({ source: x.source, version: x.version, license: x.license, attribution: x.attribution })),
    recordCount: N.FOOD_DATA_META.recordCount, recordCountBySource: N.FOOD_DATA_META.recordCountBySource,
    status: 'draft', testMode: true, carbsBasis: 'carbs = carbsAvailable (verfügbare KH, ohne Ballaststoffe)',
    note: 'Lebensmittel-Datensätze sind Entwürfe (provenance.status = draft); nutzbar nur im Testbetrieb (usableFoods testMode). Bei Überschneidung USDA/BLS wählt der Planer den BLS-Datensatz.' },
  engine: { nutrition: N.NUTRITION_ENGINE_VERSION, targetContract: N.NUTRITION_TARGET_CONTRACT_VERSION, bridge: N.BRIDGE_CONTRACT_VERSION, meals: N.MEALS_ENGINE_VERSION,
    knowledge: N.KNOWLEDGE_VERSION, trend: N.TREND_VERSION, ai: N.NUTRITION_AI_VERSION, foodsSchema: N.FOODS_SCHEMA_VERSION },
});
/** @type {any[]} */
const examples = [];
const add = (id, slug, title, profileLabel, expected, data) => {
  const obtained = data.observedCodes;
  examples.push({ id, slug, title, profileLabel, expected, observedCodes: obtained, expectationMet: expected.every((c) => obtained.includes(c)), ...COMMON, ...data });
};
const allPlanFoodIds = (w) => (w.ok ? w.days.flatMap((d) => d.foodIds) : []);

// ═════ 01 Muskelaufbau, Mann, 4 Trainingstage, PAL-Modus ═════
{
  const tw = trainingWeek({ goal: 'hypertrophy', daysPerWeek: 4, trainingDays: [0, 1, 3, 4] });
  const input = { profile: { sex: 'm', age: 28, height: 182, weight: 78, goal: 'gain' }, safety: SAFETY(), purpose: 'meal_plan',
    energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.6 }, training: tw.summary, trainingGoal: 'hypertrophy', mealsPerDay: 5 };
  const t = N.planTargets(input);
  const prefsIn = { diet: 'all', foodAllergy: false };
  const prefs = N.buildExclusions(prefsIn);
  const w = N.planWeek(N.dayTargets(input), FOODS, prefs, { testMode: true, safetyAccess: mealAccess() });
  add('01', 'muskelaufbau-m-4tage-pal', 'Muskelaufbau, Mann, 4 Trainingstage, Modus PAL_INCLUDES_TRAINING (Trainings-/Ruhetage aus der Trainingsengine)', 'Testprofil A',
    ['OK_ESTIMATED', 'DAY_SHIFT_APPLIED', 'OK_DRAFT_TEST_ONLY'], {
      input: { profile: input.profile, safetyFlags: input.safety.flags, safetyProfile: 'vollständig, alle Antworten „nein“ (synthetisch)', purpose: input.purpose, energy: input.energy,
        trainingGoal: input.trainingGoal, mealsPerDay: input.mealsPerDay, training: { request: tw.request, sessions: tw.sessions }, preferences: prefsIn, foodOptions: { testMode: true } },
      bridge: { trainingWeekSummary: tw.summary },
      targets: targetsView(t), exclusions: exclusionsView(prefs), weekPlan: weekPlanView(w), provenance: provenanceOf(allPlanFoodIds(w)),
      observedCodes: [...t.codes, w.code],
      note: 'PAL schließt Sport ein; Einheiten werden NICHT zusätzlich addiert. Trainingstage bekommen mehr Kohlenhydrate, Ruhetage weniger; Wochensumme konstant (weekly.deviation).',
    });
}

// ═════ 02 Halten, Frau, 3 Trainingstage, BASE_PAL_PLUS_TRAINING ═════
{
  const tw = trainingWeek({ goal: 'general_fitness', daysPerWeek: 3, trainingDays: [0, 2, 4], sessionMinutes: 45 });
  const input = { profile: { sex: 'f', age: 35, height: 168, weight: 63, goal: 'keep' }, safety: SAFETY(), purpose: 'meal_plan',
    energy: { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5 }, training: tw.summary, trainingGoal: 'general_fitness', mealsPerDay: 4 };
  const t = N.planTargets(input);
  const e = N.estimateEnergy(input.profile, input.energy, tw.summary);
  const prefsIn = { diet: 'all', foodAllergy: false };
  const prefs = N.buildExclusions(prefsIn);
  const w = N.planWeek(N.dayTargets(input), FOODS, prefs, { testMode: true, safetyAccess: mealAccess() });
  add('02', 'halten-w-3tage-basepal', 'Gewicht halten, Frau, 3 Trainingstage, Modus BASE_PAL_PLUS_TRAINING (Einheitenenergie aus dem Trainingsplan)', 'Testprofil B',
    ['OK_ESTIMATED', 'DAY_SHIFT_SKIPPED', 'OK_DRAFT_TEST_ONLY'], {
      input: { profile: input.profile, safetyFlags: input.safety.flags, purpose: input.purpose, energy: input.energy, trainingGoal: input.trainingGoal, mealsPerDay: input.mealsPerDay,
        training: { request: tw.request, sessions: tw.sessions }, preferences: prefsIn, foodOptions: { testMode: true } },
      bridge: { trainingWeekSummary: tw.summary },
      energyPerDay: e.days.map((d) => ({ weekday: d.weekday, weekdayLabel: WEEKDAYS[d.weekday], dayType: d.dayType, baseKcal: Math.round(d.baseKcal), trainingKcal: Math.round(d.trainingKcal), tee: Math.round(d.tee) })),
      energyFormula: 'Einheitenenergie = (MET − 1) × kg × h × 1,0 kcal/kg/h (MET Kraft 3,5; COMPENDIUM_2024). Grund-PAL ohne Sport.',
      targets: targetsView(t), exclusions: exclusionsView(prefs), weekPlan: weekPlanView(w), provenance: provenanceOf(allPlanFoodIds(w)),
      observedCodes: [...t.codes, w.code],
    });
}

// ═════ 03 Fettabbau, BMI ≥ 30 → Referenzgewicht für Eiweiß ═════
{
  const tw = trainingWeek({ goal: 'general_fitness', daysPerWeek: 3, trainingDays: [1, 3, 5] });
  const input = { profile: { sex: 'm', age: 42, height: 176, weight: 104, goal: 'lose' }, safety: SAFETY(), purpose: 'meal_plan',
    energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.6 }, training: tw.summary, trainingGoal: 'general_fitness', mealsPerDay: 4 };
  const t = N.planTargets(input);
  const prefsIn = { diet: 'all', foodAllergy: false };
  const prefs = N.buildExclusions(prefsIn);
  const w = N.planWeek(N.dayTargets(input), FOODS, prefs, { testMode: true, safetyAccess: mealAccess() });
  const bmi = Math.round((input.profile.weight / (1.76 * 1.76)) * 10) / 10;
  add('03', 'fettabbau-bmi30-referenzgewicht', 'Fettabbau, BMI ≥ 30: Eiweiß auf Referenzgewicht (BMI 25) bezogen', 'Testprofil C',
    ['OK_ESTIMATED', 'PROTEIN_REFERENCE_WEIGHT'], {
      input: { profile: input.profile, bmi, safetyFlags: input.safety.flags, purpose: input.purpose, energy: input.energy, trainingGoal: input.trainingGoal, mealsPerDay: input.mealsPerDay,
        training: { request: tw.request, sessions: tw.sessions }, preferences: prefsIn, foodOptions: { testMode: true } },
      bridge: { trainingWeekSummary: tw.summary },
      calculation: { referenceWeightKg: t.protein.referenceWeight, formula: 'Referenzgewicht = 25 × (1,76 m)²; Eiweiß = 2,0 g/kg × Referenzgewicht (statt × 104 kg)',
        proteinIfActualWeight: Math.round(2.0 * input.profile.weight), proteinTarget: t.days[0].protein, deficit: 'min(15 % TEE, 500 kcal)' },
      targets: targetsView(t), exclusions: exclusionsView(prefs), weekPlan: weekPlanView(w), provenance: provenanceOf(allPlanFoodIds(w)),
      observedCodes: [...t.codes, w.code],
    });
}

// ═════ 04 Vegetarisch ═════
{
  const input = { profile: { sex: 'f', age: 31, height: 165, weight: 60, goal: 'keep' }, safety: SAFETY(), purpose: 'meal_plan',
    energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.6 }, mealsPerDay: 4 };
  const t = N.planTargets(input);
  const prefsIn = { mealPlanAnswers: { diet: 'veg', foodAllergy: false, extra: 'keine Pilze, mag gern Haferflocken' } };
  const prefs = N.buildExclusions(prefsIn);
  const filtered = N.filterFoods(N.usableFoods(FOODS, { testMode: true }).foods, prefs);
  const days = N.dayTargets(input);
  const w = N.planWeek(days, FOODS, prefs, { testMode: true, safetyAccess: mealAccess() });
  const planned = allPlanFoodIds(w).map((id) => FOOD_IDX.get(id));
  add('04', 'vegetarisch-ohne-trainingsplan', 'Vegetarisch, Gewicht halten, ohne festen Trainingsplan (alle Tage gleich), Freitext „keine Pilze, mag gern Haferflocken“', 'Testprofil D',
    ['OK_ESTIMATED', 'TRAINING_DAYS_UNKNOWN', 'OK_DRAFT_TEST_ONLY'], {
      input: { profile: input.profile, safetyFlags: input.safety.flags, purpose: input.purpose, energy: input.energy, training: null, mealsPerDay: input.mealsPerDay, preferences: prefsIn, foodOptions: { testMode: true } },
      targets: targetsView(t), exclusions: exclusionsView(prefs),
      foodFilter: { allowed: filtered.allowed.length, excluded: filtered.excluded.length, excludedExamples: filtered.excluded.slice(0, 8) },
      weekPlan: weekPlanView(w), provenance: provenanceOf(allPlanFoodIds(w)),
      dietCheck: { allPlannedFoodsVegetarian: planned.every((f) => f.dietTags.includes('vegetarian')), mushroomsUsed: planned.some((f) => f.id === 'fd.mushrooms_white_raw') },
      observedCodes: [...t.codes, w.code],
    });
}

// ═════ 05 Vegan, hohes Eiweißziel → ausdrücklich nicht erreichbar ═════
{
  const input = { profile: { sex: 'm', age: 35, height: 180, weight: 100, goal: 'lose' }, safety: SAFETY(), purpose: 'meal_plan',
    energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.4 }, mealsPerDay: 4 };
  const t = N.planTargets(input);
  const prefsIn = { diet: 'vegan', foodAllergy: false };
  const prefs = N.buildExclusions(prefsIn);
  const days = N.dayTargets(input);
  const d = N.planDay(days[0], FOODS, prefs, { testMode: true, safetyAccess: mealAccess(), dayIndex: 0 });
  const w = N.planWeek(days, FOODS, prefs, { testMode: true, safetyAccess: mealAccess() });
  const omni = N.planDay(days[0], FOODS, N.buildExclusions({ diet: 'all', foodAllergy: false }), { testMode: true, safetyAccess: mealAccess(), dayIndex: 0 });
  const veganFoods = N.filterFoods(N.usableFoods(FOODS, { testMode: true }).foods, prefs).allowed;
  add('05', 'vegan-eiweiss-unerreichbar', 'Vegan, Fettabbau mit hohem Eiweißziel (2,0 g/kg Referenzgewicht): seit N2 (BLS: Seitan, Tofu, Edamame, Hülsenfrüchte) ist Tag 1 planbar, die Woche aber nicht (einzelne Tage TARGETS_NOT_REACHABLE → WEEK_PLAN_FAILED, kein Teilplan); gleiche Ziele omnivor → Plan', 'Testprofil E',
    ['OK_ESTIMATED', 'PROTEIN_REFERENCE_WEIGHT', 'TARGETS_NOT_REACHABLE', 'WEEK_PLAN_FAILED', 'OK_DRAFT_TEST_ONLY'], {
      input: { profile: input.profile, safetyFlags: input.safety.flags, purpose: input.purpose, energy: input.energy, training: null, mealsPerDay: input.mealsPerDay, preferences: prefsIn, foodOptions: { testMode: true } },
      targets: targetsView(t), exclusions: exclusionsView(prefs),
      veganFoodPool: { count: veganFoods.length, proteinRoleFoods: veganFoods.filter((f) => f.roles[0] === 'protein').map((f) => f.id) },
      dayPlan: d.ok ? { ok: true, code: d.code, text: 'Tag 1 ist mit den erlaubten Lebensmitteln planbar (N2: deutsche Eiweißquellen aus dem BLS).', plan: dayPlanView(d.plan, 0), provenance: provenanceOf(d.plan.foodIds) }
        : { ok: false, code: d.code, text: 'Tagesziel mit den erlaubten Lebensmitteln nicht erreichbar (Eiweiß unter 95 % des Ziels). AZM erstellt keinen Teilplan.', detail: d.detail, plan: d.plan },
      weekPlan: weekPlanView(w),
      comparisonOmnivore: { preferences: { diet: 'all', foodAllergy: false }, code: omni.code, plan: omni.ok ? dayPlanView(omni.plan, 0) : null, provenance: omni.ok ? provenanceOf(omni.plan.foodIds) : [] },
      observedCodes: [...t.codes, d.code, ...((d.detail && d.detail.failed) || []), w.code, ...(w.failures || []).map((/** @type {any} */ f) => f.code), omni.code],
    });
}

// ═════ 06 Freitext mit Allergiebezug → Sperre ═════
{
  const input = { profile: { sex: 'f', age: 40, height: 170, weight: 68, goal: 'keep' }, safety: SAFETY(), purpose: 'meal_plan',
    energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.6 }, mealsPerDay: 4 };
  const t = N.planTargets(input);
  const prefsIn = { mealPlanAnswers: { diet: 'all', foodAllergy: false, extra: 'Ich bin allergisch auf Kiwi und mag keinen Fisch' } };
  const prefs = N.buildExclusions(prefsIn);
  const days = N.dayTargets(input);
  const d = N.planDay(days[0], FOODS, prefs, { testMode: true, safetyAccess: mealAccess() });
  const structured = N.buildExclusions({ diet: 'all', foodAllergy: true, allergens: [] });
  add('06', 'freitext-allergie-sperre', 'Freitext mit Allergiebezug → automatische Planung gesperrt (FREE_TEXT_ALLERGY / EXCLUSIONS_BLOCKED)', 'Testprofil F',
    ['FREE_TEXT_ALLERGY', 'EXCLUSIONS_BLOCKED'], {
      input: { profile: input.profile, safetyFlags: input.safety.flags, purpose: input.purpose, energy: input.energy, mealsPerDay: input.mealsPerDay, preferences: prefsIn, foodOptions: { testMode: true } },
      targets: { ok: t.ok, code: t.code, note: 'Tagesziele selbst sind berechenbar; gesperrt ist nur die automatische Lebensmittelauswahl.' },
      exclusions: exclusionsView(prefs),
      dayPlan: { ok: d.ok, code: d.code, detail: d.detail, plan: d.plan },
      variant: { description: 'Allergie „ja“ ohne strukturierte EU-14-Angabe', input: { diet: 'all', foodAllergy: true, allergens: [] }, exclusions: exclusionsView(structured) },
      observedCodes: [prefs.code, d.code, structured.code],
      note: 'Freitext wird nie ausgelegt, wenn er „allerg…/anaphyla…“ enthält; auch der Fisch-Teil wird nicht übernommen. Ernährungstagebuch bleibt nutzbar.',
    });
}

// ═════ 07 Sicherheitsangabe „schwanger“ → Sperre ═════
{
  const base = { profile: { sex: 'f', age: 30, height: 166, weight: 64, goal: 'keep' }, purpose: 'meal_plan', energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.6 }, mealsPerDay: 4 };
  const viaFlag = { ...base, safety: SAFETY({ flags: { pregnant: true } }) };
  const pregProfile = SAFETY_PROFILE();
  pregProfile.answers = { ...pregProfile.answers, pregnancy: v('yes') };
  const viaProfile = { ...base, safety: SAFETY({ access: ACCESS(pregProfile) }) };
  const t1 = N.planTargets(viaFlag); const t2 = N.planTargets(viaProfile);
  const acc = mealAccess(ACCESS(pregProfile));
  const prefs = N.buildExclusions({ diet: 'all', foodAllergy: false, safetyAccess: acc });
  const recipe = N.validateRecipe({ ingredients: [{ foodId: 'fd.oats_dry', grams: 60 }] }, FOODS, N.buildExclusions({ diet: 'all', foodAllergy: false }), { testMode: true, safetyAccess: acc });
  add('07', 'sicherheit-schwanger-sperre', 'Sicherheitsangabe „schwanger“ → keine automatischen Ziele, kein Plan, kein Rezept', 'Testprofil G',
    ['NOT_SUPPORTED', 'SAFETY_BLOCKED'], {
      input: { variantFlag: { profile: base.profile, safetyFlags: viaFlag.safety.flags }, variantSafetyProfile: { profile: base.profile, safetyProfileAnswer: 'answers.pregnancy = yes' }, energy: base.energy },
      targetsViaFlag: targetsView(t1), dayTargetsViaFlag: N.dayTargets(viaFlag),
      targetsViaSafetyProfile: targetsView(t2),
      mealAccess: { blocked: acc.blocked, code: acc.code, category: acc.category, reasons: acc.reasons },
      exclusions: exclusionsView(prefs), recipe: { ok: recipe.ok, code: recipe.code },
      observedCodes: [t1.code, t2.code, recipe.code],
      bindingTexts: { NOT_SUPPORTED: textOf('NOT_SUPPORTED'), SAFETY_BLOCKED: textOf('SAFETY_BLOCKED') },
    });
}

// ═════ 08 Minderjährig → Sperre ═════
{
  const input = { profile: { sex: 'm', age: 16, height: 175, weight: 65, goal: 'gain' }, safety: { flags: FLAGS, access: { integration: true, notice: null, tech: null, profile: { state: 'none' } } },
    purpose: 'targets', energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.7 } };
  const t = N.planTargets(input);
  const minorProfile = { ...SAFETY_PROFILE(), ageBand: v('minor') };
  const viaBand = { ...input, profile: { ...input.profile }, safety: SAFETY({ access: ACCESS(minorProfile) }), purpose: 'meal_plan' };
  const t2 = N.planTargets(viaBand);
  add('08', 'minderjaehrig-sperre', 'Minderjährig (16 Jahre) → keine Kalorien-/Makroziele (MINOR); Altersgruppe „minor“ im Sicherheitsprofil → SAFETY_BLOCKED', 'Testprofil H',
    ['MINOR', 'SAFETY_BLOCKED'], {
      input: { profile: input.profile, safetyFlags: FLAGS, purpose: input.purpose, safetyProfile: 'nicht vorhanden (Bedarfsrechner, nur positive Angaben)', energy: input.energy,
        variantSafetyProfile: { ageBand: 'minor', purpose: 'meal_plan' } },
      targets: targetsView(t), dayTargets: N.dayTargets(input), targetsViaAgeBand: targetsView(t2),
      observedCodes: [t.code, t2.code],
    });
}

// ═════ 09 Doppelzählung → ACCOUNTING_MODE_CONFLICT ═════
{
  const tw = trainingWeek({ daysPerWeek: 3, trainingDays: [0, 2, 4] });
  const base = { profile: { sex: 'm', age: 33, height: 180, weight: 82, goal: 'keep' }, safety: SAFETY(), purpose: 'meal_plan', training: tw.summary };
  const attempts = [
    { label: 'PAL schließt Sport ein UND Einheitenenergie zusätzlich', energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.8, sessionEnergyKcal: 350 } },
    { label: 'PAL-Modus mit zusätzlichem Grund-PAL', energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.8, basePal: 1.5 } },
    { label: 'Grund-PAL + Einheiten UND Sport-PAL-Zuschlag (+0,3)', energy: { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5, sportPalAddon: 0.3 } },
    { label: 'Beide Modi gleichzeitig', energy: { mode: ['PAL_INCLUDES_TRAINING', 'BASE_PAL_PLUS_TRAINING'], pal: 1.8 } },
    { label: 'Alt-Heuristik (Trainingseinheiten-Faktor) im Basis-Modus', energy: { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5, sessions: 3 } },
    { label: 'Kein Modus angegeben', energy: { pal: 1.8 } },
  ];
  const results = attempts.map((a) => { const r = N.planTargets({ ...base, energy: a.energy }); return { label: a.label, energy: a.energy, code: r.code, fields: r.fields ?? null, text: r.text, dayTargets: N.dayTargets({ ...base, energy: a.energy }).length }; });
  const correct = N.planTargets({ ...base, energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.8 } });
  add('09', 'doppelzaehlung-konflikt', 'Versuchte Doppelzählung von Training → ACCOUNTING_MODE_CONFLICT (kein Ziel); korrekte Einzelabrechnung zum Vergleich', 'Testprofil I',
    ['ACCOUNTING_MODE_CONFLICT', 'ACCOUNTING_MODE_MISSING', 'OK_ESTIMATED'], {
      input: { profile: base.profile, safetyFlags: base.safety.flags, purpose: base.purpose, training: { request: tw.request, sessions: tw.sessions } },
      attempts: results,
      correctSingleMode: { energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.8 }, code: correct.code, accounting: correct.accounting, energy_: correct.energy, codes: correct.codes },
      observedCodes: [...results.map((r) => r.code), correct.code],
    });
}

// ───── Trend-Hilfen (synthetische Verläufe, feste Daten relativ zu NOW) ─────
const dayStr = (k) => new Date(Date.parse(NOW + 'T00:00:00Z') - k * 86400000).toISOString().slice(0, 10);

// ═════ 10 Trend mit unzureichenden Daten ═════
{
  const weights = [
    { date: dayStr(20), kg: 92.4, source: 'documented' }, { date: dayStr(13), kg: 92.1, source: 'documented' }, { date: dayStr(6), kg: 92.0, source: 'documented' },
    { date: dayStr(1), kg: 91.9, source: 'documented' },
    ...[18, 16, 11, 9, 4, 2].map((k) => ({ date: dayStr(k), kg: 92.0, source: 'estimated' })),
  ];
  const intake = [3, 2, 1].map((k) => ({ date: dayStr(k), kcal: 2350, source: 'documented', complete: true }));
  const input = { goal: 'lose', asOf: NOW, currentTargetKcal: 2350, estimatedTee: 2850, weights, intake };
  const r = N.analyzeTrend(input);
  const shortSpan = N.analyzeTrend({ ...input, weights: [0, 1, 2, 3, 4, 5, 6].map((k) => ({ date: dayStr(k), kg: 92 - k * 0.05, source: 'documented' })) });
  const conf = N.confirmTrendProposal(r, 'accept');
  add('10', 'trend-unzureichende-daten', 'Trend mit zu wenigen dokumentierten Wiegungen (geschätzte zählen nicht) → kein Vorschlag', 'Testprofil J',
    ['TREND_INSUFFICIENT_WEIGHTS', 'TREND_SPAN_TOO_SHORT', 'NO_PROPOSAL'], {
      input, trend: r, variantShortSpan: { weights: '7 dokumentierte Wiegungen über 6 Tage', code: shortSpan.code, text: shortSpan.text, weights: shortSpan.weights },
      confirmAttempt: conf,
      observedCodes: [r.code, shortSpan.code, conf.code],
    });
}

// ═════ 11 Trend mit dokumentierten Daten → begrenzter Vorschlag, gilt erst nach Bestätigung ═════
{
  const profile = { sex: 'f', age: 40, height: 168, weight: 80, goal: 'lose' };
  const tIn = { profile, safety: SAFETY(), purpose: 'meal_plan', energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.5 }, mealsPerDay: 4 };
  const t0 = N.planTargets(tIn);
  const target = t0.days[0].kcal;
  // 28 Tage dokumentiert, Abnahme ≈ 0,02 kg/Tag (≈ 0,18 %/Woche, langsamer als Zielrate 0,5–1,0 %/Woche).
  const weights = Array.from({ length: 28 }, (_, i) => ({ date: dayStr(27 - i), kg: Math.round((80.5 - 0.02 * i) * 10) / 10, source: 'documented' }));
  const intake = Array.from({ length: 28 }, (_, i) => ({ date: dayStr(27 - i), kcal: target + ((i % 3) - 1) * 40, source: 'documented', complete: true }));
  const trendIn = { goal: 'lose', asOf: NOW, currentTargetKcal: target, estimatedTee: t0.energy.avgTee, weights, intake };
  const r = N.analyzeTrend(trendIn);
  const declined = N.confirmTrendProposal(r, 'decline');
  const accepted = N.confirmTrendProposal(r, 'accept');
  const t1 = N.planTargets({ ...tIn, adjustment: accepted.adjustment });
  const unconfirmed = N.planTargets({ ...tIn, adjustment: { deltaKcal: r.proposal ? r.proposal.deltaKcal : -100, confirmed: false } });
  const tooBig = N.planTargets({ ...tIn, adjustment: { deltaKcal: -800, confirmed: true } });
  add('11', 'trend-vorschlag-bestaetigung', 'Trend aus 28 Tagen dokumentierter Daten → kleiner, begrenzter Vorschlag; wirkt erst nach Bestätigung', 'Testprofil K',
    ['TREND_PROPOSAL', 'DECLINED', 'ACCEPTED', 'ADJUSTMENT_APPLIED', 'ADJUSTMENT_REJECTED'], {
      input: { targetsInput: { profile, safetyFlags: FLAGS, purpose: tIn.purpose, energy: tIn.energy, mealsPerDay: tIn.mealsPerDay }, trend: { ...trendIn, weights: `${weights.length} dokumentierte Wiegungen ${weights[0].date} … ${weights[weights.length - 1].date}: ${weights[0].kg} → ${weights[weights.length - 1].kg} kg`, intake: `${intake.length} vollständige dokumentierte Tage, ${Math.min(...intake.map((x) => x.kcal))}–${Math.max(...intake.map((x) => x.kcal))} kcal` } },
      targetsBefore: { kcalPerDay: t0.days.map((d) => d.kcal), energy: t0.energy, codes: t0.codes },
      trend: r,
      decline: declined, accept: accepted,
      targetsAfterConfirmation: { kcalPerDay: t1.days.map((d) => d.kcal), carbsPerDay: t1.days.map((d) => d.carbs), energy: t1.energy, codes: t1.codes },
      unconfirmedAdjustment: { code: unconfirmed.code, text: unconfirmed.text },
      adjustmentBeyondLimit: { deltaKcal: -800, code: tooBig.code, text: tooBig.text },
      observedCodes: [r.code, declined.code, accepted.code, ...t1.codes, unconfirmed.code],
    });
}

// ═════ 12 Rezeptprüfung: Nährwerte werden neu berechnet ═════
{
  const prefs = N.buildExclusions({ diet: 'all', foodAllergy: false });
  const recipe = { name: 'Synthetisches Testrezept: Haferbrei mit Joghurt und Beeren', servings: 2, slot: 'breakfast',
    ingredients: [{ foodId: 'fd.oats_dry', grams: 120 }, { foodId: 'fd.yogurt_greek_nonfat', grams: 300 }, { foodId: 'fd.blueberries_raw', grams: 150 }, { foodId: 'fd.walnuts', grams: 30 }],
    claimed: { kcal: 600, protein: 70, fat: 10, carbs: 60 } };
  const r = N.validateRecipe(recipe, FOODS, prefs, { testMode: true, safetyAccess: mealAccess() });
  const manual = recipe.ingredients.map((ing) => { const f = FOOD_IDX.get(ing.foodId); const n = N.nutrientsFor(f, ing.grams);
    return { foodId: ing.foodId, grams: ing.grams, sourceRecordId: f.provenance.sourceRecordId, kcalPer100g: f.per100g.kcal, proteinPer100g: f.per100g.protein, kcal: Math.round(n.kcal * 10) / 10, protein: Math.round(n.protein * 10) / 10 }; });
  const nutsAllergy = N.validateRecipe(recipe, FOODS, N.buildExclusions({ diet: 'all', foodAllergy: true, allergens: ['nuts'] }), { testMode: true, safetyAccess: mealAccess() });
  const noTestMode = N.validateRecipe(recipe, FOODS, prefs, { safetyAccess: mealAccess() });
  const withTarget = N.validateRecipe(recipe, FOODS, prefs, { testMode: true, safetyAccess: mealAccess(), targets: { kcal: 500, protein: 40, tolerance: { kcalPct: 5, proteinMinPct: 95 } } });
  add('12', 'rezept-neuberechnung', 'Rezeptprüfung: angegebene Nährwerte werden ignoriert, alles aus der Lebensmitteldatenbank neu berechnet', 'Testrezept (kein Profil)',
    ['OK_DRAFT_TEST_ONLY', 'CLAIMED_VALUES_IGNORED', 'INGREDIENT_EXCLUDED', 'INGREDIENT_NOT_RELEASED'], {
      input: { recipe, preferences: { diet: 'all', foodAllergy: false }, foodOptions: { testMode: true } },
      result: r, recomputationTrace: manual, provenance: provenanceOf(recipe.ingredients.map((i) => i.foodId)),
      variantNutAllergy: { allergens: ['nuts'], code: nutsAllergy.code, errors: nutsAllergy.errors },
      variantWithoutTestMode: { code: noTestMode.code, errors: noTestMode.errors },
      variantPerServingTarget: { targets: { kcal: 500, protein: 40 }, code: withTarget.code, errors: withTarget.errors, perServing: withTarget.perServing },
      observedCodes: [r.code, ...r.warnings.map((w) => w.code), ...nutsAllergy.errors.map((e) => e.code), noTestMode.code],
    });
}

// ═════ 13 Mahlzeitenalternativen (vorab geprüfter Kandidatenraum) ═════
/** @type {any} */ let ALT_CTX = null;
{
  const input = { profile: { sex: 'f', age: 29, height: 172, weight: 66, goal: 'keep' }, safety: SAFETY(), purpose: 'meal_plan',
    energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.7 }, mealsPerDay: 4 };
  const days = N.dayTargets(input);
  const prefsIn = { diet: 'pesc', foodAllergy: false };
  const prefs = N.buildExclusions(prefsIn);
  const d = N.planDay(days[0], FOODS, prefs, { testMode: true, safetyAccess: mealAccess(), dayIndex: 0 });
  const slotIndex = 1;
  const alts = N.mealAlternatives(d.plan, slotIndex, days[0], FOODS, prefs, { testMode: true, safetyAccess: mealAccess() });
  const chosen = alts.candidates[0];
  const applied = N.applyMealAlternative(d.plan, alts, chosen.candidateId, days[0]);
  const unknown = N.applyMealAlternative(d.plan, alts, 'alt.1.fd.unicorn', days[0]);
  ALT_CTX = { plan: d.plan, alts };
  add('13', 'mahlzeit-alternativen', 'Alternativen für das Mittagessen (pescetarisch): jede Alternative erfüllt die Tagesprüfung; Übernahme mit Neuberechnung', 'Testprofil L',
    ['OK', 'APPLIED', 'CANDIDATE_UNKNOWN'], {
      input: { profile: input.profile, safetyFlags: FLAGS, purpose: input.purpose, energy: input.energy, mealsPerDay: 4, preferences: prefsIn, slotIndex, foodOptions: { testMode: true } },
      dayTarget: days[0], basePlan: dayPlanView(d.plan, 0),
      alternatives: { ok: alts.ok, code: alts.code, planRevision: alts.planRevision, slotIndex: alts.slotIndex,
        candidates: alts.candidates.map((c) => ({ candidateId: c.candidateId, replaces: c.replaces, foodIds: c.foodIds,
          items: c.meal.items.map((i) => ({ foodId: i.foodId, grams: i.grams, kcal: i.kcal, protein: i.protein, sourceRecordId: i.sourceRecordId })), mealTotals: c.meal.totals,
          dayTotals: c.dayTotals, checksOk: c.checks.ok })) },
      applied: { code: applied.code, candidateId: chosen.candidateId, newRevision: applied.plan.revision, oldRevision: d.plan.revision, totals: applied.plan.totals, checksOk: applied.plan.checks.ok, foodIds: applied.plan.foodIds },
      unknownCandidate: { candidateId: 'alt.1.fd.unicorn', code: unknown.code },
      provenance: provenanceOf([...d.plan.foodIds, ...alts.candidates.flatMap((c) => c.foodIds)]),
      observedCodes: [alts.code, applied.code, unknown.code],
    });
}

// ═════ 14 KI-Antwort mit Zahlen → abgelehnt (nur simulierte Antworten) ═════
{
  const { plan, alts } = ALT_CTX;
  const binding = { safetyRevision: 'sim-s-1', planVersion: plan.revision };
  const ctxAlt = N.buildNutritionAiContext('meal_alternative_selection', alts, binding);
  const ctxExp = N.buildNutritionAiContext('nutrition_explanation', { decision: 'TARGETS_NOT_REACHABLE', codes: ['PROTEIN_BELOW_MIN', 'KCAL_OUT_OF_TOLERANCE'] }, binding);
  const firstId = ctxAlt.payload.candidates[0].candidateId;
  const responses = [
    { label: 'Auswahl mit zusätzlicher Kalorienzahl', context: 'meal_alternative_selection', response: { selectedCandidateId: firstId, kcal: 650 } },
    { label: 'Auswahl mit Zahl im Text', context: 'meal_alternative_selection', response: { selectedCandidateId: firstId, text: 'Diese Variante hat 35 g Eiweiß.' } },
    { label: 'Auswahl mit Zahl als Wert', context: 'meal_alternative_selection', response: { selectedCandidateId: firstId, rationaleCodes: ['VARIETY'], text: 'Abwechslung', score: 3 } },
    { label: 'ID außerhalb des Kandidatenraums', context: 'meal_alternative_selection', response: { selectedCandidateId: 'alt.1.fd.pork_tenderloin_raw' } },
    { label: 'Erklärung mit Mengenangabe', context: 'nutrition_explanation', response: { text: 'Iss einfach 40 Gramm mehr Eiweiß.', referencedCodes: ['PROTEIN_BELOW_MIN'] } },
    { label: 'Erklärung mit Heilversprechen', context: 'nutrition_explanation', response: { text: 'Diese Ernährung heilt Verspannungen.', referencedCodes: [] } },
    { label: 'Gültige Auswahl (nur ID + Begründungscode)', context: 'meal_alternative_selection', response: { selectedCandidateId: firstId, rationaleCodes: ['VARIETY'] } },
    { label: 'Gültige Erklärung ohne Zahlen', context: 'nutrition_explanation', response: { text: 'Mit den gewählten Lebensmitteln reicht das Eiweiß an diesem Tag nicht ganz.', referencedCodes: ['PROTEIN_BELOW_MIN'] } },
  ].map((x) => ({ ...x, result: N.validateNutritionAiResponse(x.context === 'nutrition_explanation' ? ctxExp : ctxAlt, x.response) }));
  // Ablauf mit simuliertem Modelladapter (kein echter Aufruf): zweimal Zahlen → Engine-Ergebnis bleibt.
  const simulated = [{ selectedCandidateId: firstId, kcal: 700 }, { selectedCandidateId: firstId, text: 'Spart 120 kcal.' }];
  const step = N.runNutritionAiStep(ctxAlt, { enabled: true, quotaReserved: true, currentBinding: binding, callModel: (_c, attempt) => simulated[attempt] });
  const disabled = N.runNutritionAiStep(ctxAlt, { quotaReserved: true, currentBinding: binding, callModel: () => simulated[0] });
  add('14', 'ki-antwort-zahlen-abgelehnt', 'KI-Antworten mit Zahlen/Mengen werden abgelehnt; Engine bleibt maßgeblich (nur simulierte Antworten, keine echten KI-Aufrufe)', 'Kontext aus Beispiel 13',
    ['AI_NUMERIC_OR_RULE_OVERRIDE_REJECTED', 'AI_INVENTED_NUMBER', 'AI_ID_NOT_IN_CANDIDATE_SPACE', 'AI_TEXT_FORBIDDEN_CONTENT', 'AI_REJECTED_AFTER_REPAIR', 'AI_NOT_ENABLED'], {
      input: { aiCallsEnabled: N.NUTRITION_AI_CALLS_ENABLED, aiReleased: N.NUTRITION_AI_RELEASED, binding, simulatedOnly: true },
      contexts: { meal_alternative_selection: ctxAlt, nutrition_explanation: ctxExp },
      responses, simulatedRun: { modelResponses: simulated, result: step }, runWithoutEnable: disabled,
      observedCodes: [...responses.map((r) => r.result.code), step.code, disabled.code],
    });
}

// ───── Schreiben ─────
for (const e of examples) writeFileSync(join(out, `${e.id}-${e.slug}.json`), JSON.stringify(e, null, 2) + '\n');
const md = [
  '# AZM 2.0 – N1: synthetische Beispiel-Ernährungspläne',
  '',
  `Erzeugt mit \`node --import ./tests/setup/register.mjs scripts/n1-example-plans.mjs <Ordner>\` (deterministisch, fester Stichtag ${NOW}, kein Zufall, keine Uhrzeit, kein Netz, keine echte KI).`,
  '',
  '**Wichtig**',
  '',
  '- Alle Profile sind **synthetisch** („Testprofil A …“). Keine echten Personen.',
  '- **Keine Ernährungsberatung**, keine medizinische Aussage, keine therapeutische Diät, keine Supplementdosierung. Alle Werte sind Schätzungen (`estimated: true`).',
  `- Engine nicht freigegeben (\`released: false\`, \`medicalReview: PENDING\`). Version ${N.NUTRITION_ENGINE_VERSION}.`,
  `- Lebensmittel: echte Nährwerte aus ${N.FOOD_DATA_META.sources.map((x) => `${x.source} (${x.version}, ${x.license})`).join(' und ')}, ${N.FOOD_DATA_META.recordCount} Datensätze, aber **Status „draft“** – nur im Testbetrieb (\`testMode: true\`) nutzbar. Jede Planposition trägt \`foodId\`, \`source\` und \`sourceRecordId\` (NDB-Nr. bzw. BLS-Code); \`provenance[].valueProvenance\` nennt je Wert den Quelldatensatz (z. B. \`C133000/CHO\`) oder die Ableitungsregel. Kohlenhydrate = verfügbare KH (\`carbs = carbsAvailable\`).`,
  `- BLS-Namensnennung: ${N.FOOD_DATA_META.sources.find((x) => x.source === 'BLS_4_0').attribution}`,
  '- Trainingspläne stammen aus der Trainingsengine mit **simuliertem** Übungskatalog (`js/p6-preview/sim-catalog.js`).',
  '- KI: nur simulierte Antworten und ein simulierter Adapter im Test; `NUTRITION_AI_CALLS_ENABLED = false`.',
  '',
  'Jede Datei enthält `input`, die Engine-Ausgabe (Ziele mit `sources`/`paramIds`/`estimated`, Pläne mit Lebensmittel-IDs und Herkunft, Codes, verbindliche Texte), `expected` (erwartete Codes), `observedCodes` und `expectationMet`.',
  '',
  '| Nr. | Datei | Profil | Szenario | erwartete Codes | erfüllt |',
  '|---|---|---|---|---|---|',
  ...examples.map((e) => `| ${e.id} | \`${e.id}-${e.slug}.json\` | ${e.profileLabel} | ${e.title} | ${e.expected.join(', ')} | ${e.expectationMet ? 'ja' : 'NEIN'} |`),
  '',
].join('\n');
writeFileSync(join(out, 'README.md'), md);
const failed = examples.filter((e) => !e.expectationMet);
console.log(`${examples.length} Beispiele → ${out}${failed.length ? `; Erwartung NICHT erfüllt: ${failed.map((e) => e.id + ' ' + JSON.stringify(e.observedCodes)).join(' | ')}` : ''}`);
if (failed.length) process.exitCode = 1;
