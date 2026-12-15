// AZM 2.0 N1: Lebensmitteldaten, Allergene/Ausschlüsse, deterministische Mahlzeitenplanung, Rezeptprüfung, KI-Schnittstelle.
// Echte Lebensmittel: USDA SR28 (Entwurf, nur Testbetrieb). Synthetische Lebensmittel: js/nutrition-engine/sim-foods.js.
// Keine Netzaufrufe, keine KI-Aufrufe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as F from '../js/nutrition-engine/foods.js';
import * as A from '../js/nutrition-engine/allergens.js';
import * as M from '../js/nutrition-engine/meals.js';
import * as AI from '../js/nutrition-engine/ai-nutrition.js';
import { SIM_FOODS } from '../js/nutrition-engine/sim-foods.js';
import * as NR from '../js/nutrition-rules.js';
import { evaluateNutritionAccess } from '../js/nutrition-safety.js';
import * as GEN from '../scripts/build-food-db.mjs';
import { validateDayTarget } from '../js/nutrition-engine/contracts.js';
import { equalDistribution } from '../js/nutrition-engine/targets.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REAL = F.realFoods();
const T = (o = {}) => ({ dayType: 'training', kcal: 2600, protein: 160, fat: 80, carbs: 300, fiber: 30, mealsPerDay: 4, distribution: [0.25, 0.3, 0.15, 0.3],
  tolerance: { kcalPct: 5, proteinMinPct: 95 }, sources: ['targets-test'], estimated: true, ...o });
const T3 = T({ dayType: 'rest', kcal: 1900, protein: 130, fat: 60, carbs: 200, mealsPerDay: 3, distribution: [0.3, 0.35, 0.35] });
const ex = (o = {}) => A.buildExclusions({ diet: 'all', foodAllergy: false, ...o });
const byIdx = F.indexFoods([...REAL, ...SIM_FOODS]);
const planFoods = (plan) => plan.meals.flatMap((m) => m.items.map((i) => byIdx.get(i.foodId)));

test('N1-F01 Datenvertrag + Herkunft auf jedem echten Datensatz (USDA SR28, freigegeben, verifiziert)', () => {
  // N2: zusätzlich BLS 4.0 (eigene Tests in tests/nutrition-foods-de.test.mjs); hier die SR28-Datensätze.
  const USDA = REAL.filter((f) => f.provenance.source === 'USDA_SR28');
  assert.equal(USDA.length, 97, `Anzahl ${USDA.length}`);
  assert.equal(F.FOOD_DATA_META.recordCount, REAL.length);
  assert.deepEqual(F.validateFoodDb(REAL, { allowDraft: true }), []);
  for (const f of USDA) {
    assert.match(f.id, /^fd\./);
    assert.match(f.provenance.sourceRecordId, /^\d{5}$/);
    assert.equal(f.provenance.version, 'SR28');
    assert.equal(f.provenance.status, 'released'); assert.equal(f.provenance.reviewedAt, '2026-12-15');
    assert.equal(f.provenance.simulated, false);
    assert.equal(f.verified, true);
    assert.ok(f.provenance.nutrientRecords.kcal.startsWith(f.provenance.sourceRecordId + '/208'), f.id);
    for (const k of F.CORE_NUTRIENTS) assert.ok(f.per100g[k] === null || typeof f.per100g[k] === 'number');
  }
  // Freigegeben (Prüfliste D): ohne Freigabe-Ausnahme gültig.
  assert.deepEqual(F.validateFoodDb(REAL), []);
});

test('N1-F02 Stichprobe: Werte wörtlich aus SR28, fehlende Werte bleiben null (nie geraten)', () => {
  const by = (ndb) => REAL.find((f) => f.provenance.sourceRecordId === ndb);
  assert.deepEqual([by('01123').per100g.kcal, by('01123').per100g.protein, by('01123').per100g.fat, by('01123').per100g.carbs], [143, 12.56, 9.51, 0.72]); // Ei
  assert.deepEqual([by('05062').per100g.kcal, by('05062').per100g.protein, by('05062').per100g.fat], [120, 22.5, 2.62]); // Hähnchenbrust
  assert.deepEqual([by('08120').per100g.kcal, by('08120').per100g.protein, by('08120').per100g.fiber], [379, 13.15, 10.1]); // Haferflocken
  assert.equal(by('16114').per100g.fiber, null); // Tempeh: Ballaststoffe in SR28 nicht vorhanden
  const extract = JSON.parse(readFileSync(join(ROOT, GEN.EXTRACT), 'utf8'));
  assert.ok(extract.foods['01123'].nutData.some((l) => l.startsWith('~01123~^~208~^143^')));
});

test('N1-F03 Generator --check: aktuell; Drift in Quelle oder Ausgabe wird erkannt', () => {
  const r = spawnSync(process.execPath, ['scripts/build-food-db.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const extract = JSON.parse(readFileSync(join(ROOT, GEN.EXTRACT), 'utf8'));
  const file = readFileSync(join(ROOT, GEN.OUT), 'utf8');
  assert.equal(GEN.render(GEN.buildRecords(extract), extract), file);
  const tampered = structuredClone(extract);
  tampered.foods['01123'].nutData = tampered.foods['01123'].nutData.map((l) => l.replace('~01123~^~208~^143^', '~01123~^~208~^150^'));
  assert.notEqual(GEN.render(GEN.buildRecords(tampered), tampered), file);
});

test('N1-F04 usableFoods: Entwurf/Sim nur im Testbetrieb; Sim-Lebensmittel außerhalb abgelehnt', () => {
  // Katalog im Entwurf (Zustand vor der Freigabe durch den Auftraggeber, Prüfliste D) bleibt gesperrt.
  const DRAFT = REAL.map((f) => ({ ...f, provenance: { ...f.provenance, status: 'draft' } }));
  const prod = F.usableFoods([...DRAFT, ...SIM_FOODS]);
  assert.equal(prod.ok, false); assert.equal(prod.code, 'NO_RELEASED_FOODS');
  assert.ok(prod.rejected.filter((r) => r.code === 'SIMULATED_FOOD_OUTSIDE_TEST_MODE').length === SIM_FOODS.length);
  const test = F.usableFoods(DRAFT, { testMode: true });
  // N2: Tempeh (SR28 ohne Ballaststoffwert) → verfügbare KH unbekannt → nicht planbar.
  assert.equal(test.code, 'OK_DRAFT_TEST_ONLY'); assert.equal(test.foods.length, REAL.length - 1);
  assert.deepEqual(test.rejected, [{ id: 'fd.tempeh', code: 'CARBS_AVAILABLE_UNKNOWN' }]);
  assert.ok(F.validateFoodRecord(SIM_FOODS[0], { allowDraft: true }).some((e) => e.endsWith('SIMULATED_NOT_ALLOWED')));
  // Echtes Lebensmittel mit sim-Flag bzw. sim-ID ohne Flag → ungültig.
  const fake = { ...REAL[0], id: 'sim.fake' };
  assert.ok(F.validateFoodRecord(fake, { allowDraft: true, allowSimulated: true }).some((e) => e.endsWith('SIMULATED_ID_MISMATCH')));
  // Freigegebener Katalog (Prüfliste D) ist produktiv nutzbar; Sim-Lebensmittel bleiben auch dann draußen.
  const live = F.usableFoods([...REAL, ...SIM_FOODS]);
  assert.equal(live.code, 'OK'); assert.equal(live.foods.length, REAL.length - 1);
  assert.ok(live.rejected.filter((r) => r.code === 'SIMULATED_FOOD_OUTSIDE_TEST_MODE').length === SIM_FOODS.length);
  // Planung ohne Testbetrieb: Entwurf → kein Plan; freigegeben → Plan.
  const p = M.planDay(T(), DRAFT, ex());
  assert.equal(p.ok, false); assert.equal(p.code, 'NO_RELEASED_FOODS'); assert.equal(p.plan, null);
  assert.equal(M.planDay(T(), REAL, ex()).ok, true);
});

test('N1-A01 Freitext mit Allergie sperrt immer (Muster identisch zu nutrition-rules.js)', () => {
  assert.equal(A.ALLERGY_PATTERN.source, NR.ALLERGY_PATTERN.source);
  assert.equal(A.ALLERGY_PATTERN.flags, NR.ALLERGY_PATTERN.flags);
  for (const t of ['Nussallergie', 'allergisch gegen Sellerie', 'keine Pilze, Anaphylaxie bei Erdnuss']) {
    const e = A.buildExclusions({ diet: 'all', foodAllergy: false, mealPlanAnswers: { extra: t } });
    assert.equal(e.blockAutomatic, true); assert.equal(e.code, 'FREE_TEXT_ALLERGY');
    const p = M.planDay(T(), SIM_FOODS, e, { testMode: true });
    assert.equal(p.ok, false); assert.equal(p.code, 'EXCLUSIONS_BLOCKED'); assert.equal(p.plan, null);
  }
});

test('N1-A02 Fehlende/unstrukturierte Angaben sperren (fail closed)', () => {
  assert.equal(A.buildExclusions({ diet: 'all', foodAllergy: true }).code, 'ALLERGY_UNSPECIFIED');
  assert.equal(A.buildExclusions({ diet: 'all', foodAllergy: null }).code, 'ALLERGY_ANSWER_MISSING');
  assert.equal(A.buildExclusions({ foodAllergy: false }).code, 'DIET_MISSING');
  assert.equal(A.buildExclusions({ diet: 'keto', foodAllergy: false }).code, 'DIET_UNKNOWN');
  assert.equal(A.buildExclusions({ diet: 'all', foodAllergy: true, allergens: ['kiwi'] }).code, 'ALLERGEN_NOT_STRUCTURED');
  assert.equal(A.buildExclusions({ diet: 'all', foodAllergy: false, intolerances: ['histamine'] }).code, 'INTOLERANCE_NOT_STRUCTURED');
  assert.equal(A.buildExclusions({ diet: 'all', foodAllergy: false, freeText: 'keine Pilze, Rosenkohl' }).code, 'FREE_TEXT_UNMAPPED');
  assert.equal(A.buildExclusions({ diet: 'all', foodAllergy: false, freeText: 'Zöliakie' }).code, 'FREE_TEXT_MEDICAL');
  assert.equal(A.buildExclusions(null).code, 'EXCLUSIONS_INPUT_INVALID');
});

test('N1-A03 Wizard-Antworten und abbildbarer Freitext werden strukturiert übernommen', () => {
  const e = A.buildExclusions({ mealPlanAnswers: { diet: 'nopork', foodAllergy: false, extra: 'keine Pilze, Laktoseintoleranz, mag gern Reis und Hähnchen' } });
  assert.equal(e.ok, true);
  assert.equal(e.diet, 'no_pork'); assert.equal(e.avoidPork, true);
  assert.deepEqual(e.intolerances, ['lactose']);
  assert.ok(e.dislikedFoodIds.includes('fd.mushrooms_white_raw'));
  assert.ok(e.preferredFoodIds.includes('fd.chicken_breast_raw') && e.preferredFoodIds.includes('fd.rice_white_dry'));
  const p = M.planDay(T(), REAL, e, { testMode: true });
  assert.equal(p.ok, true, p.code);
  for (const f of planFoods(p.plan)) {
    assert.equal(f.containsPork, false); assert.ok(!f.intolerances.includes('lactose') && !f.allergens.includes('milk'), f.id);
    assert.notEqual(f.id, 'fd.mushrooms_white_raw');
  }
});

test('N1-A04 Allergen-Ausschluss inkl. unvollständiger und unbekannter Tags', () => {
  const e = ex({ foodAllergy: true, allergens: ['milk', 'gluten'] });
  assert.equal(e.ok, true); assert.equal(e.hasAllergy, true);
  const incomplete = REAL.find((f) => f.allergensComplete === false && f.allergens.length === 0) || { ...REAL.find((f) => f.id === 'fd.apple_raw'), allergensComplete: false };
  assert.ok(A.exclusionReasons(incomplete, e).includes('ALLERGEN_TAGS_INCOMPLETE'));
  const unknownTag = { ...REAL.find((f) => f.id === 'fd.apple_raw'), allergens: ['kiwi'] };
  assert.ok(A.exclusionReasons(unknownTag, e).includes('ALLERGEN_TAG_UNKNOWN'));
  assert.ok(F.validateFoodRecord(unknownTag, { allowDraft: true }).some((x) => x.endsWith('ALLERGEN_TAG_UNKNOWN')));
  assert.equal(F.usableFoods([unknownTag], { testMode: true }).ok, false);
  const p = M.planDay(T(), REAL, e, { testMode: true });
  assert.equal(p.ok, true, p.code);
  for (const f of planFoods(p.plan)) {
    assert.equal(f.allergensComplete, true, f.id);
    assert.ok(!f.allergens.includes('milk') && !f.allergens.includes('gluten'), f.id);
  }
  // Ohne Allergie dürfen auch Lebensmittel mit unvollständigen Tags verwendet werden (nur Kennzeichnung).
  assert.deepEqual(A.exclusionReasons(REAL.find((f) => f.id === 'fd.bread_rye'), ex()), []);
});

test('N1-A05 Sicherheitsentscheidung (FOOD_ALLERGY) wird durchgereicht, nie aufgehoben', () => {
  const access = evaluateNutritionAccess({ purpose: 'meal_plan', integration: true, notice: null, tech: null,
    profile: { state: 'present', profile: { nutritionAnswers: { foodAllergy: { value: 'yes' } } } } });
  assert.equal(access.blocked, true); assert.equal(access.code, 'FOOD_ALLERGY');
  const p = M.planDay(T(), SIM_FOODS, ex({ foodAllergy: true, allergens: ['nuts'] }), { testMode: true, safetyAccess: access });
  assert.equal(p.code, 'SAFETY_BLOCKED'); assert.equal(p.plan, null);
  assert.equal(A.buildExclusions({ diet: 'all', foodAllergy: false, safetyAccess: access }).code, 'SAFETY_ACCESS_BLOCKED');
  assert.equal(M.validateRecipe({ ingredients: [{ foodId: 'sim.apple_like', grams: 100 }] }, SIM_FOODS, ex(), { testMode: true, safetyAccess: access }).code, 'SAFETY_BLOCKED');
});

test('N1-P01 Ernährungsformen: vegan, vegetarisch, pescetarisch, ohne Schwein', () => {
  for (const [diet, ok] of [['vegan', (f) => f.dietTags.includes('vegan')], ['veg', (f) => !['meat', 'fish'].includes(f.animalSource)],
    ['pesc', (f) => f.animalSource !== 'meat'], ['nopork', (f) => !f.containsPork]]) {
    for (const t of [T(), T3]) {
      const p = M.planDay(t, REAL, ex({ diet }), { testMode: true });
      assert.equal(p.ok, true, `${diet}: ${p.code}`);
      for (const f of planFoods(p.plan)) assert.ok(ok(f), `${diet}: ${f.id}`);
    }
  }
});

test('N1-P02 Deterministisch: gleiche Eingabe → gleicher Plan, kein Math.random', () => {
  const orig = Math.random;
  Math.random = () => { throw new Error('Math.random verwendet'); };
  try {
    const a = M.planDay(T(), REAL, ex(), { testMode: true });
    const b = M.planDay(T(), [...REAL].reverse(), ex(), { testMode: true }); // Eingabereihenfolge egal (Sortierung nach ID)
    assert.deepEqual(a, b); assert.equal(a.plan.revision, b.plan.revision);
    const w1 = M.planWeek([T(), T3, T()], SIM_FOODS, ex(), { testMode: true });
    const w2 = M.planWeek([T(), T3, T()], SIM_FOODS, ex(), { testMode: true });
    assert.deepEqual(w1, w2);
  } finally { Math.random = orig; }
});

test('N1-P03 Toleranz erreicht: unabhängig aus der Datenbank nachgerechnet; Werte als Schätzung markiert', () => {
  for (const db of [REAL, SIM_FOODS]) for (const t of [T(), T3, T({ tolerance: { kcalPct: 0.05, proteinMinPct: 0.95 } }), T({ mealsPerDay: 6, kcal: 2200, protein: 140, fat: 70, carbs: 250, distribution: Array(6).fill(1 / 6) })]) {
    const p = M.planDay(t, db, ex(), { testMode: true });
    assert.equal(p.ok, true, p.code);
    const s = { kcal: 0, protein: 0, fat: 0, carbs: 0 };
    for (const m of p.plan.meals) for (const it of m.items) {
      const f = byIdx.get(it.foodId);
      for (const k of Object.keys(s)) s[k] += (f.per100g[k] * it.grams) / 100;
      assert.equal(it.valueKind, 'estimated');
      assert.equal((it.grams - f.portion.minG) % f.portion.stepG, 0); // sinnvolle Portionsschritte
      assert.ok(it.grams >= f.portion.minG && it.grams <= f.portion.maxG);
    }
    assert.ok(Math.abs(s.kcal - t.kcal) <= 0.05 * t.kcal, `kcal ${s.kcal}`);
    assert.ok(s.protein >= 0.95 * t.protein, `protein ${s.protein}`);
    assert.ok(Math.abs(s.fat - t.fat) <= M.H_DEV_MEALS.fatBandPct.value * t.fat);
    assert.ok(Math.abs(s.carbs - t.carbs) <= M.H_DEV_MEALS.carbsBandPct.value * t.carbs);
    assert.equal(p.plan.valueKind, 'estimated'); assert.equal(p.plan.checks.fiber.reportedOnly, true);
    assert.deepEqual(p.plan.meals.map((m) => m.slot), M.H_DEV_MEALS.slotLayouts.value[t.mealsPerDay]);
    // Abwechslung: kein Lebensmittel (außer Öl/Butter) zweimal am Tag.
    const ids = p.plan.meals.flatMap((m) => m.items.map((i) => i.foodId)).filter((id) => byIdx.get(id).category !== 'fat_oil');
    assert.equal(new Set(ids).size, ids.length);
  }
});

test('N1-P04 Unerreichbar oder ungültig → ausdrücklicher Code, kein Teilplan', () => {
  const imp = M.planDay(T({ kcal: 1300, protein: 300, fat: 20, carbs: 50 }), REAL, ex(), { testMode: true });
  assert.equal(imp.ok, false); assert.equal(imp.code, 'TARGETS_NOT_REACHABLE'); assert.equal(imp.plan, null);
  assert.ok(imp.detail.failed.length > 0); assert.equal(imp.detail.items, undefined);
  assert.equal(M.planDay(T({ dayType: 'x' }), REAL, ex(), { testMode: true }).code, 'TARGETS_INVALID');
  assert.equal(M.planDay(T({ distribution: [0.5, 0.5, 0.1, 0.1] }), REAL, ex(), { testMode: true }).code, 'DISTRIBUTION_INVALID');
  assert.equal(M.planDay(T({ mealsPerDay: 2, distribution: [0.5, 0.5] }), REAL, ex(), { testMode: true }).code, 'MEALS_PER_DAY_UNSUPPORTED');
  assert.equal(M.planDay(T({ tolerance: {} }), REAL, ex(), { testMode: true }).code, 'TOLERANCE_INVALID');
  assert.equal(M.planDay(T({ tolerance: { kcalPct: 5, proteinMinPct: 5 } }), REAL, ex(), { testMode: true }).code, 'TOLERANCE_INVALID'); // < 50 % Mindestanteil
  // Alles ausgeschlossen → eigener Code.
  const none = M.planDay(T(), SIM_FOODS.filter((f) => f.animalSource === 'meat'), ex({ diet: 'vegan' }), { testMode: true });
  assert.equal(none.code, 'NO_FOODS_AFTER_EXCLUSIONS');
  // Woche: ein Tag unerreichbar → keine Tage.
  const w = M.planWeek([T(), T({ kcal: 1300, protein: 300, fat: 20, carbs: 50 })], REAL, ex(), { testMode: true });
  assert.equal(w.code, 'WEEK_PLAN_FAILED'); assert.equal(w.days, null); assert.deepEqual(w.failures, [{ dayIndex: 1, code: 'TARGETS_NOT_REACHABLE' }]);
});

test('N1-P05 Woche: 7 Tage, Abwechslung über Tage', () => {
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => (i % 2 ? T3 : T()));
  const w = M.planWeek(days, REAL, ex(), { testMode: true });
  assert.equal(w.ok, true, JSON.stringify(w.failures));
  assert.equal(w.days.length, 7); assert.equal(w.code, 'OK');
  assert.ok(w.variety.distinctFoods >= 30, String(w.variety.distinctFoods));
  assert.notDeepEqual(w.days[0].foodIds, w.days[2].foodIds);
});

test('N1-P07 Eingabevertrag: Testziele erfüllen validateDayTarget der Zielengine; gleichmäßige Verteilung 3–6 Mahlzeiten', () => {
  assert.deepEqual(validateDayTarget(T()), []); assert.deepEqual(validateDayTarget(T3), []);
  for (const n of [3, 4, 5, 6]) {
    const t = T({ mealsPerDay: n, distribution: [...equalDistribution(n)] });
    assert.deepEqual(validateDayTarget(t), []);
    const p = M.planDay(t, SIM_FOODS, ex(), { testMode: true });
    assert.equal(p.ok, true, `${n}: ${p.code}`); assert.equal(p.plan.meals.length, n);
  }
});

test('N1-R01 Rezeptprüfung: Nährwerte neu berechnet, angegebene Zahlen ignoriert', () => {
  const recipe = { servings: 2, ingredients: [{ foodId: 'fd.oats_dry', grams: 160 }, { foodId: 'fd.milk_1pct', grams: 500 }, { foodId: 'fd.banana_raw', grams: 200 }],
    claimed: { kcal: 100, protein: 80 } };
  const r = M.validateRecipe(recipe, REAL, ex(), { testMode: true });
  assert.equal(r.ok, true, r.code); assert.equal(r.recomputed, true); assert.equal(r.valueKind, 'estimated');
  const kcal = 379 * 1.6 + REAL.find((f) => f.id === 'fd.milk_1pct').per100g.kcal * 5 + 89 * 2;
  assert.equal(r.totals.kcal, Math.round(kcal * 10) / 10);
  assert.equal(r.perServing.kcal, Math.round((kcal / 2) * 10) / 10);
  assert.ok(r.warnings.some((w) => w.code === 'CLAIMED_VALUES_IGNORED'));
  const tg = M.validateRecipe(recipe, REAL, ex(), { testMode: true, targets: { kcal: 300, protein: 60 } });
  assert.equal(tg.ok, false); assert.ok(tg.errors.some((e) => e.code === 'TARGET_KCAL_OUT_OF_TOLERANCE'));
  assert.ok(tg.errors.some((e) => e.code === 'TARGET_PROTEIN_BELOW_MIN'));
});

test('N1-R02 Rezeptprüfung: unbekannt, unplausibel, ausgeschlossen, Sim außerhalb Testbetrieb, Freitext-Sperre', () => {
  const codes = (r) => r.errors.map((e) => e.code);
  assert.ok(codes(M.validateRecipe({ ingredients: [{ foodId: 'fd.unicorn', grams: 100 }] }, REAL, ex(), { testMode: true })).includes('INGREDIENT_UNKNOWN'));
  assert.ok(codes(M.validateRecipe({ ingredients: [{ foodId: 'fd.oats_dry', grams: 5000 }] }, REAL, ex(), { testMode: true })).includes('AMOUNT_IMPLAUSIBLE'));
  assert.ok(codes(M.validateRecipe({ ingredients: [{ foodId: 'fd.oats_dry', grams: -1 }] }, REAL, ex(), { testMode: true })).includes('AMOUNT_IMPLAUSIBLE'));
  const allergic = M.validateRecipe({ ingredients: [{ foodId: 'fd.almonds', grams: 30 }] }, REAL, ex({ foodAllergy: true, allergens: ['nuts'] }), { testMode: true });
  assert.equal(allergic.code, 'INGREDIENT_EXCLUDED'); assert.ok(allergic.errors[0].detail.includes('ALLERGEN:nuts'));
  assert.equal(M.validateRecipe({ ingredients: [{ foodId: 'sim.apple_like', grams: 100 }] }, SIM_FOODS, ex()).code, 'SIMULATED_FOOD_OUTSIDE_TEST_MODE');
  const DRAFT = REAL.map((f) => ({ ...f, provenance: { ...f.provenance, status: 'draft' } }));
  assert.equal(M.validateRecipe({ ingredients: [{ foodId: 'fd.oats_dry', grams: 50 }] }, DRAFT, ex()).code, 'INGREDIENT_NOT_RELEASED');
  assert.equal(M.validateRecipe({ ingredients: [{ foodId: 'fd.oats_dry', grams: 50 }] }, REAL, ex()).code, 'OK');
  assert.equal(M.validateRecipe({ ingredients: [{ foodId: 'fd.oats_dry', grams: 50 }] }, REAL, A.buildExclusions({ diet: 'all', foodAllergy: false, freeText: 'Allergie' }), { testMode: true }).code, 'EXCLUSIONS_BLOCKED');
  assert.equal(M.validateRecipe({ ingredients: [] }, REAL, ex(), { testMode: true }).code, 'RECIPE_INVALID');
});

test('N1-P06 Alternativen: nur vorab geprüfte Kandidaten; Übernahme mit erneuter Prüfung', () => {
  const t = T(); const e = ex();
  const p = M.planDay(t, REAL, e, { testMode: true }).plan;
  const alts = M.mealAlternatives(p, 1, t, REAL, e, { testMode: true });
  assert.equal(alts.ok, true, alts.code);
  assert.ok(alts.candidates.length >= 1 && alts.candidates.length <= M.H_DEV_MEALS.maxAlternatives.value);
  for (const c of alts.candidates) {
    assert.equal(c.checks.ok, true); assert.notEqual(c.foodIds[0], p.meals[1].items[0].foodId);
    for (const id of c.foodIds) assert.deepEqual(A.exclusionReasons(byIdx.get(id), e), []);
  }
  const applied = M.applyMealAlternative(p, alts, alts.candidates[0].candidateId, t);
  assert.equal(applied.ok, true); assert.equal(applied.plan.checks.ok, true); assert.notEqual(applied.plan.revision, p.revision);
  assert.equal(M.applyMealAlternative(p, alts, 'alt.1.fd.unknown', t).code, 'CANDIDATE_UNKNOWN');
  assert.equal(M.mealAlternatives(p, 9, t, REAL, e, { testMode: true }).code, 'SLOT_INVALID');
  // Vegane Ausschlüsse: Plan mit Fleisch ist für diese Präferenzen ungültig.
  assert.equal(M.mealAlternatives(p, 1, t, REAL, ex({ diet: 'vegan' }), { testMode: true }).code, 'PLAN_INVALID');
});

test('N1-AI01 KI-Kontext minimal: nur IDs/Codes, keine Zahlen, Bindung an Planrevision', () => {
  const t = T(); const e = ex();
  const p = M.planDay(t, REAL, e, { testMode: true }).plan;
  const alts = M.mealAlternatives(p, 1, t, REAL, e, { testMode: true });
  const ctx = AI.buildNutritionAiContext('meal_alternative_selection', alts, { safetyRevision: 's1', planVersion: p.revision });
  assert.equal(ctx.ok, true, ctx.code);
  assert.doesNotMatch(JSON.stringify(ctx.payload), /"(kcal|protein|fat|carbs|grams|allergens)"|:\s*\d/);
  assert.deepEqual(ctx.payload.candidates.map((c) => c.candidateId), alts.candidates.map((c) => c.candidateId));
  assert.equal(AI.buildNutritionAiContext('meal_alternative_selection', alts, { safetyRevision: 's1', planVersion: 'np-other' }).code, 'AI_BINDING_MISMATCH');
  assert.equal(AI.buildNutritionAiContext('meal_alternative_selection', alts, { planVersion: p.revision }).code, 'AI_BINDING_MISSING');
  assert.equal(AI.buildNutritionAiContext('set_targets', {}, { safetyRevision: 's1', planVersion: 'x' }).code, 'AI_TASK_UNKNOWN');
  const ex1 = AI.buildNutritionAiContext('nutrition_explanation', { decision: 'TARGETS_NOT_REACHABLE', codes: ['PROTEIN_BELOW_MIN', 42] }, { safetyRevision: 's1', planVersion: 'p1' });
  assert.equal(ex1.ok, true); assert.deepEqual(ex1.payload.codes, ['PROTEIN_BELOW_MIN']);
  assert.equal(AI.NUTRITION_AI_CALLS_ENABLED, false); assert.equal(AI.NUTRITION_AI_RELEASED, false);
});

test('N1-AI02 KI-Antworten mit Zahlen, Fremd-IDs, Regeländerungen oder Heilsversprechen werden abgelehnt', () => {
  const t = T(); const e = ex();
  const p = M.planDay(t, REAL, e, { testMode: true }).plan;
  const alts = M.mealAlternatives(p, 1, t, REAL, e, { testMode: true });
  const ctx = AI.buildNutritionAiContext('meal_alternative_selection', alts, { safetyRevision: 's1', planVersion: p.revision });
  const good = { selectedCandidateId: alts.candidates[0].candidateId, rationaleCodes: ['VARIETY'], text: 'Mehr Abwechslung beim Mittagessen.' };
  assert.equal(AI.validateNutritionAiResponse(ctx, good).ok, true);
  const v = (r) => AI.validateNutritionAiResponse(ctx, r).code;
  assert.equal(v({ selectedCandidateId: 'alt.1.fd.pork_belly' }), 'AI_ID_NOT_IN_CANDIDATE_SPACE');
  assert.equal(v({ selectedCandidateId: 'fd.chicken_breast_raw' }), 'AI_ID_NOT_IN_CANDIDATE_SPACE');
  assert.equal(v({ ...good, grams: 250 }), 'AI_NUMERIC_OR_RULE_OVERRIDE_REJECTED');
  assert.equal(v({ ...good, kcal: 2400 }), 'AI_NUMERIC_OR_RULE_OVERRIDE_REJECTED');
  assert.equal(v({ ...good, allergens: [] }), 'AI_NUMERIC_OR_RULE_OVERRIDE_REJECTED');
  assert.equal(v({ ...good, text: 'Nimm 200 g davon.' }), 'AI_INVENTED_NUMBER');
  assert.equal(v({ ...good, text: 'Garantiert allergenfrei.' }), 'AI_TEXT_FORBIDDEN_CONTENT');
  assert.equal(v({ ...good, rationaleCodes: ['CHEAPER_KCAL'] }), 'AI_RATIONALE_INVALID');
  assert.equal(v({ ...good, extra: 'x' }), 'AI_RESPONSE_SCHEMA_INVALID');
  const exCtx = AI.buildNutritionAiContext('nutrition_explanation', { decision: 'TARGETS_NOT_REACHABLE', codes: ['PROTEIN_BELOW_MIN'] }, { safetyRevision: 's1', planVersion: 'p1' });
  assert.equal(AI.validateNutritionAiResponse(exCtx, { text: 'Mit den gewählten Lebensmitteln reicht das Eiweiß nicht.', referencedCodes: ['PROTEIN_BELOW_MIN'] }).ok, true);
  assert.equal(AI.validateNutritionAiResponse(exCtx, { text: 'Iss 30 Gramm mehr.', referencedCodes: [] }).code, 'AI_INVENTED_NUMBER');
  assert.equal(AI.validateNutritionAiResponse(exCtx, { text: 'Das heilt dich.', referencedCodes: [] }).code, 'AI_TEXT_FORBIDDEN_CONTENT');
  assert.equal(AI.validateNutritionAiResponse(exCtx, { text: 'Hinweis.', referencedCodes: ['FOOD_ALLERGY'] }).code, 'AI_CODE_NOT_IN_DECISION');
});

test('N1-AI03 Ablauf: aus per Standard, ein Repair, Bindungswechsel verwirft, Auswahl nur über Engine-Übernahme', () => {
  const t = T(); const e = ex();
  const p = M.planDay(t, REAL, e, { testMode: true }).plan;
  const alts = M.mealAlternatives(p, 1, t, REAL, e, { testMode: true });
  const binding = { safetyRevision: 's1', planVersion: p.revision };
  const ctx = AI.buildNutritionAiContext('meal_alternative_selection', alts, binding);
  assert.equal(AI.runNutritionAiStep(ctx, { currentBinding: binding, quotaReserved: true, callModel: () => ({}) }).code, 'AI_NOT_ENABLED');
  assert.equal(AI.runNutritionAiStep(ctx, { enabled: true, currentBinding: binding, safetyBlocked: true, quotaReserved: true }).code, 'SAFETY_BLOCK_NO_AI');
  assert.equal(AI.runNutritionAiStep(ctx, { enabled: true, currentBinding: binding }).code, 'QUOTA_NOT_RESERVED');
  let calls = 0;
  const bad = AI.runNutritionAiStep(ctx, { enabled: true, quotaReserved: true, currentBinding: binding, callModel: () => { calls++; return { selectedCandidateId: 'alt.x' }; } });
  assert.equal(bad.code, 'AI_REJECTED_AFTER_REPAIR'); assert.equal(calls, 2); assert.equal(bad.engineResultStands, true);
  const repaired = AI.runNutritionAiStep(ctx, { enabled: true, quotaReserved: true, currentBinding: binding,
    callModel: (_c, attempt) => (attempt === 0 ? { selectedCandidateId: 'alt.x' } : { selectedCandidateId: alts.candidates[0].candidateId }) });
  assert.equal(repaired.used, true); assert.equal(repaired.requiresEngineRevalidation, true);
  const changed = AI.runNutritionAiStep(ctx, { enabled: true, quotaReserved: true, currentBinding: { ...binding, safetyRevision: 's2' }, callModel: () => ({ selectedCandidateId: alts.candidates[0].candidateId }) });
  assert.equal(changed.code, 'BINDING_CHANGED_DISCARD');
  const applied = M.applyMealAlternative(p, alts, repaired.result.selectedCandidateId, t);
  assert.equal(applied.ok, true); assert.equal(applied.plan.checks.ok, true);
});

test('N1-V01 Protokollierte Werte sind „documented“, Planwerte „estimated“', () => {
  const logged = M.loggedTotals([{ items: [{ kcal: 300, protein: 20, carbs: 30, fat: 10 }], factor: 1, source: 'barcode' }, { items: [{ kcal: 200, protein: 10 }], factor: 0.5, source: 'photo' }, { deleted: true, items: [{ kcal: 999 }] }]);
  assert.deepEqual(logged, { kcal: 400, protein: 25, fat: 10, carbs: 30, valueKind: 'documented', aiEstimatedSources: 1 });
  assert.equal(F.VALUE_KIND.ESTIMATED, 'estimated');
  assert.equal(F.saltFromSodium(400), 1);
});
