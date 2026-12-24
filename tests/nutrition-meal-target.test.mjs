// AZM 2.0.4: EIN Tagesziel auch im KI-Ernährungsplan. Die App schickt ihr Tagesziel (F.todayTarget) als dayTarget mit;
// der Server prüft es auf Plausibilität und nutzt es, sonst rechnet er mit derselben Formel wie die Ernährungsengine.
// Sicherheitsprüfungen (Sonderfälle, Schlauchmagen) bleiben unverändert. Kein echter KI-Aufruf.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import './setup/dom.mjs';
import { mod, call, reset, anthropic } from './setup/edge.mjs';

const NE = await import('../js/nutrition-engine/index.js');
const KN = await import('../js/nutrition-engine/knowledge.js');
const S = await import('../js/store.js');
const M = await import('../js/mealplan.js');

const NONE = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false };
const adult = (over = {}) => ({ sex: 'm', age: 30, height: 180, weight: 80, activity: 'light', sessions: 3, goal: 'keep', ...over });
const body = (over = {}) => ({ kind: 'meal', version: 2, profile: adult(), safety: { ...NONE, confirmed: true }, foodAllergy: false, diet: 'all', meals: 4, effort: 'normal', extra: '', ...over });
const prompt = () => anthropic.calls[0].messages[0].content;
const line = (t) => `Zielwerte pro Tag: ${t.kcal} kcal, ${t.protein} g Eiweiß, ${t.carbs} g Kohlenhydrate, ${t.fat} g Fett`;
const ACCESS = { integration: true, notice: null, tech: null, profile: { state: 'none' } };

beforeEach(() => { reset(); });

test('Server-Konstanten entsprechen der Wissensbasis der Engine', () => {
  const E = mod.ENGINE_MEAL;
  for (const k of ['activityPal', 'sportPalSteps', 'palRange', 'lossShare', 'lossMax', 'gainShare', 'gainMaxSurplus', 'minKcal', 'proteinPoint', 'proteinFloor', 'proteinRefBmi', 'proteinRefFromBmi', 'fatShare', 'fatShareMin', 'fatShareMax', 'fatMinPerKg']) {
    assert.deepEqual(E[k], KN.param(k), k);
  }
});

test('Server-Schätzung = Ernährungsengine (planTargets, gleiche Antworten, ohne Trainingstage) für viele Profile', () => {
  let n = 0;
  for (const sex of ['m', 'f']) for (const age of [18, 30, 64, 70]) for (const height of [155, 170, 190]) for (const weight of [55, 75, 100, 140])
    for (const activity of ['sitting', 'light', 'active', 'very']) for (const sessions of [0, 2, 4, 6]) for (const goal of ['gain', 'keep', 'lose']) {
      const p = { sex, age, height, weight, activity, sessions, goal };
      const pal = NE.palFromActivity(activity, sessions);
      const r = NE.planTargets({ profile: { sex, age, height, weight, goal }, safety: { flags: { ...NONE, confirmed: true }, access: ACCESS }, energy: { mode: 'PAL_INCLUDES_TRAINING', pal: pal.pal }, training: null });
      const s = mod.engineMealTargets(p);
      if (!r.ok) continue; // Gate-Fälle (BMI, Alter) prüft assessNutrition auf dem Server
      assert.ok(s.ok, JSON.stringify(p));
      const d = r.days[0];
      assert.deepEqual(s.targets, { kcal: d.kcal, protein: d.protein, carbs: d.carbs, fat: d.fat }, JSON.stringify(p));
      n++;
    }
  assert.ok(n > 1500, `${n} Profile verglichen`);
});

test('Plausibles App-Tagesziel wird genutzt und in der Antwort zurückgegeben', async () => {
  const est = mod.engineMealTargets(adult()).targets;
  const kcal = est.kcal + 200; const protein = 150; const fat = 80; const carbs = Math.round((kcal - 4 * protein - 9 * fat) / 4);
  const dt = { kcal, protein, carbs, fat };
  const r = await call(body({ dayTarget: dt, targets: { kcal: 9000, protein: 1, carbs: 1, fat: 1 } }));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(prompt().includes(line(dt)), prompt());
  assert.deepEqual(r.json.dayTarget, { ...dt, source: 'app' });
});

test('Unplausibles App-Tagesziel wird verworfen, der Server nutzt seine Schätzung', async () => {
  const est = mod.engineMealTargets(adult()).targets;
  const bad = [
    { kcal: 900, protein: 60, carbs: 100, fat: 20 }, // zu niedrig
    { kcal: Math.round(est.kcal * 1.5 / 10) * 10, protein: 150, carbs: 0, fat: 0 }, // unstimmig
    { kcal: 5000, protein: 150, carbs: 917, fat: 80 }, // zu weit weg
    { kcal: est.kcal, protein: 300, carbs: Math.round((est.kcal - 1200 - 9 * 60) / 4), fat: 60 }, // Eiweiß > 3 g/kg
    { kcal: est.kcal, protein: 'x', carbs: 1, fat: 1 },
    'zweitausend',
  ];
  for (const dt of bad) {
    reset();
    const r = await call(body({ dayTarget: dt }));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(prompt().includes(line(est)), `${JSON.stringify(dt)} → ${prompt()}`);
    assert.equal(r.json.dayTarget.source, 'server');
  }
});

test('Sicherheit unverändert: Sonderfälle bleiben gesperrt, Schlauchmagen nutzt immer die Phasenziele', async () => {
  const dt = { kcal: 2500, protein: 150, carbs: 290, fat: 80 };
  let r = await call(body({ dayTarget: dt, safety: { ...NONE, eatingDisorder: true, confirmed: true } }));
  assert.equal(r.status, 422); assert.equal(r.json.code, 'NOT_SUPPORTED'); assert.equal(anthropic.calls.length, 0);
  reset();
  r = await call(body({ dayTarget: dt, profile: adult({ goal: 'lose' }) }));
  assert.equal(r.status, 422); assert.equal(r.json.code, 'GOAL_NOT_ALLOWED'); assert.equal(anthropic.calls.length, 0);
  reset();
  r = await call(body({ dayTarget: dt, safety: { ...NONE, bariatric: true, confirmed: true }, profile: adult({ bariatricPhase: '3-6', weight: 110 }) }));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(prompt().includes('Zielwerte pro Tag: 1000 kcal'), prompt());
  assert.ok(prompt().includes('Portionen: sehr klein'));
  assert.equal(r.json.dayTarget.source, 'server');
});

test('App: buildMealRequest schickt das Tagesziel aus dem Essen-Tab, eigene Werte nicht', () => {
  const prof = { ...adult(), safety: { ...NONE, confirmedAt: 1 } };
  S.state.nutrition = { profile: prof, targets: { kcal: 2600, protein: 128, carbs: 345, fat: 76, source: 'calc', rules: 1 }, log: [], favorites: [] };
  const a = { diet: 'all', meals: 4, effort: 'normal', extra: '', foodAllergy: false, confirmed: true };
  assert.deepEqual(M.buildMealRequest(a, prof).dayTarget, { kcal: 2600, protein: 128, carbs: 345, fat: 76 });
  S.state.nutrition.targets = { kcal: 1800, protein: 120, carbs: null, fat: null, source: 'manual' };
  assert.equal(M.buildMealRequest(a, prof).dayTarget, undefined);
  S.state.nutrition.targets = null;
  assert.equal(M.buildMealRequest(a, prof).dayTarget, undefined);
});
