// AZM 2.0 N1 – Ernährungsengine im BESTEHENDEN Essen-Tab (Chromium, echte App): Schalter aus = nichts geladen; Ziele mit
// genau einem Abrechnungsmodus; Safety-Sperre über den bestehenden Ablauf; Übernahme nur mit Bestätigung; deterministischer
// Mahlzeitenplan (Testbetrieb), NO_RELEASED_FOODS ohne Testbetrieb; Allergie-Freitext sperrt; Mahlzeitentausch; Übernahme in
// den bestehenden Ernährungsplan; Trend (zu wenig Daten / Vorschlag + Bestätigung); kein Netz, keine KI.
// Schalter nur über die Testfassungen von js/n1-dev-config.js und js/safety-dev-config.js (App-Dateien bleiben false).
// Ausschließlich synthetische Daten. N1_SHOTS=<Ordner> erzeugt zusätzlich Screenshots (deviceScaleFactor 2).
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { appScenario as runScenario, baseState, finish, USER } from './app-harness.mjs';
import * as NE from '../../js/nutrition-engine/index.js';
import { SIM_FOODS } from '../../js/nutrition-engine/sim-foods.js';
import * as TE from '../../js/training-engine/index.js';
import { simulatedDb } from '../../js/p6-preview/sim-catalog.js';

const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const SHOTS = process.env.N1_SHOTS || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const appScenario = (name, ...a) => (ONLY && !ONLY.test(name) ? Promise.resolve() : runScenario(name, ...a));
const id = (n, t) => `[N1-UI-${String(n).padStart(2, '0')}] ${t}`;

// ---------------------------------------------------------------- Daten (synthetisch) --------------------------------
const PROF = { sex: 'm', age: 34, height: 182, weight: 96, activity: 'light', sessions: 4, goal: 'lose' };
const NOW = Date.now();
const NONE = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmedAt: NOW };
const OLD_TARGETS = { kcal: 2400, protein: 190, carbs: 230, fat: 75, source: 'calc' };
const MPA = { diet: 'all', foodAllergy: false, extra: '', meals: 4, effort: 'normal' };
const nstate = (over = {}, nover = {}) => baseState({ nutrition: { profile: { ...PROF, safety: NONE, rules: 1, at: NOW }, targets: OLD_TARGETS, log: [], favorites: [], ...nover }, mealPlanAnswers: MPA, ...over });
const ALL = { NUTRITION_ENGINE_UI: true, NUTRITION_TEST_FOODS: true, NUTRITION_AI_CLIENT: true };
const ON = (n1 = ALL, extra = {}) => ({ integration: true, n1, ...extra });
const ALL_NO = { 'nutritionAnswers.breastfeeding': 'no', 'nutritionAnswers.foodAllergy': 'no', 'nutritionAnswers.medicalNutritionCondition': 'no' };
const FLAGS = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true };
const ACCESS_NONE = { integration: true, notice: null, tech: null, profile: { state: 'none' } };
const pad = (n) => String(n).padStart(2, '0');
const localDay = (offset = 0) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const WEEK_PLAN = JSON.parse(JSON.stringify(TE.buildWeekPlan({ accountRef: 'sim', goal: 'hypertrophy', experience: 'intermediate', daysPerWeek: 3, sessionMinutes: 60, trainingDays: [0, 2, 4],
  equipment: { location: 'gym', home: [] }, exclusions: { exerciseIds: [], familyIds: [], unresolved: [] }, safety: { decisionRef: 'sim', released: true } }, simulatedDb())));
assert.equal(WEEK_PLAN.ok, true);

// ---------------------------------------------------------------- Hilfen ----------------------------------------------
const integ = (page) => page.evaluate(async () => (await import('/js/safety-gate.js')).storeIntegrationStatus());
const ready = async (page) => {
  for (let i = 0; i < 100; i++) { const s = await integ(page); if (!s.enabled || s.modulesLoadError || (s.contextKnown && s.modulesLoaded && (s.storeOpen || s.contextError))) return s; await page.waitForTimeout(50); }
  throw new Error('Integration nicht bereit');
};
/** Safety-Profil im Store speichern (wie in tests/ui/nutrition-safety.ui.mjs), danach storage-Ereignis. */
const seedProfile = (page, over = {}, user = USER) => page.evaluate(async ([u, ov]) => {
  const core = await import('/js/azm-safety-core.browser.generated.js');
  const { createSafetyCapture } = await import('/js/safety-capture.js');
  const { createSafetyLocalStore, webLocksCoordinator, storageKeyFor: sk } = await import('/js/safety-local-store.js');
  let n = 0; const cap = createSafetyCapture(core, { now: Date.now, newId: () => `fxn1${Date.now()}-${++n}` });
  const contextKey = `user:${u}`;
  const store = createSafetyLocalStore(core, { storage: window.localStorage, now: Date.now, contextKey, generation: 0, coordinator: webLocksCoordinator(navigator.locks) });
  store.load();
  const ctx = { accountKey: contextKey, generation: 0 };
  const base = store.snapshot().profile;
  let pd = cap.createProfileDraft({ ...ctx, ...(base ? { baseProfile: base } : {}) }).draft; store.registerDraft(pd);
  const keys = base ? Object.keys(ov) : [...new Set([...cap.REQUIRED_PROFILE_KEYS, ...Object.keys(ov)])];
  for (const k of keys) pd = cap.selectProfileAnswer(pd, k, ov[k] ?? (k === 'ageBand' ? 'adult_18_64' : 'no')).draft;
  const r = await store.commitProfile(cap.confirmProfileDraft(pd, { ...ctx, ...(base ? { currentProfile: base } : {}) }));
  store.close();
  window.dispatchEvent(new StorageEvent('storage', { key: sk(contextKey), storageArea: localStorage }));
  await new Promise((x) => setTimeout(x, 150));
  return { adopted: r.adopted, errors: r.errors };
}, [user, over]);
/** Essen-Tab neu zeichnen und warten, bis der Engine-Abschnitt da ist. */
const food = async (page, go) => {
  await go('#/home'); await go('#/food'); await page.waitForSelector('#view [data-n1="food"]', { timeout: 5000 });
  // Kurzansicht (Beta 14.12.): Details aufklappen, sofern vorhanden und noch zu
  const d = page.locator('[data-action="n1-details"][data-open="0"]');
  if (await d.count()) { await d.first().click(); await page.waitForSelector('[data-action="n1-details"][data-open="1"]', { timeout: 5000 }); }
};
const attr = (page, sel, a) => page.locator(sel).first().getAttribute(a);
const click = async (page, sel) => { await page.locator(sel).first().click(); await page.waitForTimeout(150); };
const resources = (page) => page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name));
const shot = async (page, name, sel = null) => {
  if (!SHOTS) return;
  if (sel) { await page.evaluate((x) => { const e = document.querySelector(x); if (e) e.scrollIntoView({ block: 'start' }); window.scrollBy(0, -12); }, sel); await page.waitForTimeout(100); }
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
};
const SHOT_CTX = { ctxOptions: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 } };
/** Kein Netz außer dem lokalen Testserver, keine KI-/Server-Aufrufe. */
const noNetwork = async (page) => {
  const res = await resources(page);
  assert.deepEqual(res.filter((u) => !u.startsWith('http://127.0.0.1')), []);
  assert.deepEqual(await page.evaluate(() => [...(window.__fnCalls || [])]), []);
  // Bestehende App-RPCs (Buddy-Liste, Safety-Abgleich) sind unverändert; Engine/KI rufen nie einen Server auf.
  assert.deepEqual(await page.evaluate(() => [...(window.__rpcCalls || [])].filter((n) => /ai|coach|plan|nutrition|meal|food/i.test(n))), []);
};
/** Gleiche Eingabe wie die UI (Standardeinstellungen: PAL 1,6, Ziel aus dem Profil, 4 Mahlzeiten). */
const expectedTargets = (over = {}) => NE.planTargets({ profile: { sex: PROF.sex, age: PROF.age, height: PROF.height, weight: PROF.weight, goal: PROF.goal },
  safety: { flags: FLAGS, access: ACCESS_NONE }, purpose: 'targets', energy: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.6 }, mealsPerDay: 4, ...over });

// ======================================================================= Schalter aus ===============================
await appScenario(id(1, 'Schalter aus: Essen-Tab unverändert, Engine-Modul und Engine-Dateien werden nie geladen'),
  nstate(), '#/food', async ({ page, go }) => {
    await go('#/home'); await go('#/food'); await page.waitForTimeout(300);
    assert.equal(await page.locator('#view [data-n1]').count(), 0);
    assert.equal(await page.locator('#view .macro').count(), 4, 'bestehende Zielanzeige vorhanden');
    const res = await resources(page);
    assert.equal(res.some((u) => /nutrition-engine/.test(u)), false, res.filter((u) => /nutrition-engine/.test(u)).join());
    assert.ok(res.some((u) => u.endsWith('/js/n1-dev-config.js')), 'nur die Schalterdatei wird gelesen');
    await noNetwork(page);
  }, { integration: true });

// ======================================================================= Ziele =======================================
await appScenario(id(2, 'Ziele: Abrechnungsmodus PAL inkl. Training (Standard), BMR/TEE „geschätzt“, Quellen mit Prüfstatus; Basis-Modus ohne Plan → TRAINING_SUMMARY_REQUIRED'),
  nstate(), '#/food', async ({ page, go }) => {
    await ready(page); await food(page, go);
    const exp = expectedTargets();
    assert.equal(await attr(page, '[data-code="N1_TARGETS"]', 'data-n1-state'), 'OK');
    assert.equal(await attr(page, '[data-code="N1_TARGETS"]', 'data-accounting'), 'PAL_INCLUDES_TRAINING');
    assert.equal(await page.locator('[data-mode="PAL_INCLUDES_TRAINING"].sel').count(), 1);
    assert.equal(await page.locator('[data-mode].sel').count(), 1, 'genau ein Modus gewählt');
    assert.equal(await attr(page, '[data-n1-bmr]', 'data-n1-bmr'), String(exp.energy.bmr));
    assert.equal(await attr(page, '[data-n1-tee]', 'data-n1-tee'), String(exp.energy.avgTee));
    assert.match(await page.locator('[data-n1-energy]').innerText(), /geschätzt/);
    assert.equal(await attr(page, '[data-n1-training]', 'data-n1-training'), 'none');
    assert.equal(await page.locator('[data-n1-days] [data-day-type="rest"]').count(), 7);
    // Verbindliche Engine-Texte für alle Codes.
    for (const c of exp.codes) assert.equal(await page.locator(`[data-n1-text="${c}"]`).first().innerText(), NE.N_TEXTS[c]);
    await shot(page, '01_ziele_pal', '[data-code="N1_TARGETS"]');
    // Quellen: Prüfstatus-Label; ungeprüfte Referenz als „Orientierung, ungeprüft“.
    await click(page, '[data-code="N1_SOURCES"] summary');
    assert.equal(await page.locator('[data-code="N1_SOURCES"] [data-source]').count(), exp.sources.length);
    assert.match(await page.locator('[data-code="N1_SOURCES"] [data-source="MIFFLIN_1990"]').innerText(), /Quelle geprüft/);
    assert.match(await page.locator('[data-code="N1_SOURCES"] [data-micro="omega3"]').innerText(), /Orientierung, ungeprüft/);
    // Basis-PAL + Einheiten braucht einen Trainingsplan mit festen Tagen.
    await click(page, '[data-mode="BASE_PAL_PLUS_TRAINING"]');
    assert.equal(await attr(page, '[data-code="N1_TARGETS"]', 'data-n1-state'), 'TRAINING_SUMMARY_REQUIRED');
    assert.equal(await page.locator('[data-n1-text="TRAINING_SUMMARY_REQUIRED"]').innerText(), NE.N_TEXTS.TRAINING_SUMMARY_REQUIRED);
    const s = (await page.evaluate(async () => (await import('/js/store.js')).state.nutrition.engineSettings));
    assert.equal(s.mode, 'BASE_PAL_PLUS_TRAINING');
    await noNetwork(page);
  }, { ...ON(), ...SHOT_CTX });

await appScenario(id(3, 'Ziele: Trainingsplan der Trainingsengine → Trainings- und Ruhetage (Mo/Mi/Fr), beide Modi; Wochensumme im PAL-Modus konstant'),
  nstate({ azmEngine: { v: 1, planVersion: 1, plan: WEEK_PLAN, safetyRevision: null, appliedDecisionIds: [], exposures: [], checkins: [], cardioLogs: [], history: [] } }), '#/food', async ({ page, go }) => {
    await ready(page); await food(page, go);
    const training = NE.trainingWeekSummary(WEEK_PLAN);
    const exp = expectedTargets({ training, trainingGoal: 'hypertrophy' });
    assert.equal(await attr(page, '[data-n1-training]', 'data-n1-training'), 'plan');
    const types = await page.locator('[data-n1-days] [data-day]').evaluateAll((els) => els.map((e) => e.getAttribute('data-day-type')));
    assert.deepEqual(types, ['training', 'rest', 'training', 'rest', 'training', 'rest', 'rest']);
    assert.deepEqual(types, exp.days.map((d) => d.dayType));
    assert.equal(await page.locator('[data-n1-text="DAY_SHIFT_APPLIED"]').count(), 1);
    const kc = await page.locator('[data-n1-days] [data-day]').evaluateAll((els) => els.map((e) => Number(e.innerText.match(/([\d.]+) kcal/)[1].replace('.', ''))));
    assert.deepEqual(kc, exp.days.map((d) => d.kcal));
    assert.equal(kc.reduce((a, b) => a + b, 0), exp.weekly.kcal);
    assert.ok(Math.abs(exp.weekly.deviation) <= 10, 'Wochensumme bleibt gleich (Rundung)');
    await click(page, '[data-mode="BASE_PAL_PLUS_TRAINING"]');
    assert.equal(await attr(page, '[data-code="N1_TARGETS"]', 'data-n1-state'), 'OK');
    assert.equal(await attr(page, '[data-code="N1_TARGETS"]', 'data-accounting'), 'BASE_PAL_PLUS_TRAINING');
    const expB = expectedTargets({ training, trainingGoal: 'hypertrophy', energy: { mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5 } });
    assert.equal(await attr(page, '[data-n1-tee]', 'data-n1-tee'), String(expB.energy.avgTee));
    assert.match(await page.locator('[data-n1-days] [data-day="0"]').innerText(), new RegExp(String(expB.days[0].kcal).replace(/\B(?=(\d{3})+$)/, '.')));
  }, ON());

await appScenario(id(4, 'Safety: Profil „Stillzeit ja“ → bestehende Safety-Sperre (Engine-Text SAFETY_BLOCKED), keine Engine-Werte'),
  nstate(), '#/food', async ({ page, go }) => {
    await ready(page); await seedProfile(page, { ...ALL_NO, 'nutritionAnswers.breastfeeding': 'yes' }); await food(page, go);
    assert.equal(await attr(page, '[data-code="N1_TARGETS"]', 'data-n1-state'), 'SAFETY_BLOCKED');
    assert.equal(await page.locator('[data-n1-text="SAFETY_BLOCKED"]').innerText(), NE.N_TEXTS.SAFETY_BLOCKED);
    assert.equal(await page.locator('[data-n1-bmr]').count(), 0, 'keine Werte trotz Sperre');
    assert.equal(await page.locator('[data-code="N1_MEALS"]').count(), 0);
    await click(page, '[data-action="n1-safety-info"]');
    assert.equal(await attr(page, '#sheet [data-code="SAFETY_BLOCKED"]', 'data-nutrition-purpose'), 'targets');
    await shot(page, '02_safety_sperre');
    await noNetwork(page);
  }, { ...ON(), ...SHOT_CTX });

await appScenario(id(5, 'Safety: Sonderfall im Bedarfsrechner (schwanger) → Engine NOT_SUPPORTED mit Weg zum bestehenden Bedarfsrechner'),
  nstate({}, { profile: { ...PROF, safety: { ...NONE, pregnant: true }, rules: 1, at: NOW } }), '#/food', async ({ page, go }) => {
    await ready(page); await food(page, go);
    assert.equal(await attr(page, '[data-code="N1_TARGETS"]', 'data-n1-state'), 'NOT_SUPPORTED');
    assert.equal(await page.locator('[data-n1-text="NOT_SUPPORTED"]').innerText(), NE.N_TEXTS.NOT_SUPPORTED);
    assert.equal(await page.locator('[data-action="n1-apply"]').count(), 0);
    assert.equal(await page.locator('[data-action="n1-questionnaire"]').count(), 1);
  }, ON());

await appScenario(id(6, 'Safety aus (Browser prüft nicht): Engine zeigt SAFETY_BLOCKED – „off“ ist keine Entwarnung'),
  nstate(), '#/food', async ({ page, go }) => {
    await food(page, go);
    assert.equal(await attr(page, '[data-code="N1_TARGETS"]', 'data-n1-state'), 'SAFETY_BLOCKED');
    assert.equal(await page.locator('[data-n1-off]').count(), 1);
    assert.equal(await page.locator('[data-action="n1-apply"]').count(), 0);
  }, { n1: ALL });

await appScenario(id(7, 'Übernahme: erst nach Bestätigung; Abbrechen ändert nichts; Herkunft (Version, geschätzt, Datum) gespeichert; bestehende Zielanzeige zeigt neue Werte'),
  nstate(), '#/food', async ({ page, go, stored }) => {
    await ready(page); await food(page, go);
    await click(page, '[data-action="n1-apply"]');
    assert.equal(await page.locator('#sheet [data-code="N1_APPLY_CONFIRM"]').count(), 1);
    await click(page, '#sheet [data-action="n1-apply-cancel"]');
    assert.deepEqual((await stored()).nutrition.targets, OLD_TARGETS);
    await click(page, '[data-action="n1-apply"]'); await click(page, '#sheet [data-action="n1-apply-confirm"]');
    const t = (await stored()).nutrition.targets;
    const exp = expectedTargets();
    assert.equal(t.kcal, Math.round(exp.weekly.kcal / 7)); assert.equal(t.protein, exp.days[0].protein); assert.equal(t.fat, exp.days[0].fat);
    assert.equal(t.source, 'engine', 'C-178: eigener Status statt „manual“');
    assert.equal(t.origin.kind, 'nutrition_engine'); assert.equal(t.origin.estimated, true); assert.equal(t.origin.engineVersion, NE.NUTRITION_ENGINE_VERSION);
    assert.equal(t.origin.date, localDay()); assert.equal(t.origin.accounting, 'PAL_INCLUDES_TRAINING');
    assert.equal(await page.locator('#view .macro[data-k="kcal"]').getAttribute('data-goal'), String(t.kcal));
    assert.equal(await attr(page, '[data-n1-current]', 'data-n1-current'), 'engine');
    assert.equal(await page.locator('#view .targets-notice').count(), 0, 'kein „ältere Version“-Hinweis');
  }, ON());

// ======================================================================= Mahlzeitenplan ==============================
await appScenario(id(8, 'Mahlzeitenplan (Testbetrieb, simuliert): deterministisch – gleiche Revision wie die Engine direkt, auch nach Neuberechnung'),
  nstate(), '#/food', async ({ page, go }) => {
    await ready(page); await seedProfile(page, ALL_NO); await food(page, go);
    assert.equal(await attr(page, '[data-code="N1_MEALS"]', 'data-n1-state'), 'READY');
    assert.equal(await page.locator('[data-code="N1_TEST_FOODS"]').count(), 1);
    await click(page, '[data-action="n1-plan-week"]');
    assert.equal(await attr(page, '[data-code="N1_MEALS"]', 'data-n1-state'), 'PLANNED');
    const wd = Number(await attr(page, '[data-n1-plan-day]', 'data-n1-plan-day'));
    const rev1 = await attr(page, '[data-n1-plan-day]', 'data-revision');
    const ex = NE.buildExclusions({ mealPlanAnswers: { diet: MPA.diet, foodAllergy: MPA.foodAllergy, extra: MPA.extra } });
    const w = NE.planWeek(expectedTargets().days.slice(), SIM_FOODS, ex, { testMode: true });
    assert.equal(w.ok, true); assert.equal(rev1, w.days[wd].revision);
    assert.equal(await attr(page, '[data-n1-data-status]', 'data-n1-data-status'), 'draft_test_only');
    await shot(page, '03_mahlzeitenplan_test', '[data-code="N1_MEALS"]');
    await click(page, '[data-action="n1-plan-reset"]'); await click(page, '[data-action="n1-plan-week"]');
    assert.equal(await attr(page, '[data-n1-plan-day]', 'data-revision'), rev1);
    await noNetwork(page);
  }, { ...ON(), ...SHOT_CTX });

await appScenario(id(9, 'Mahlzeitenplan ohne Testbetrieb: keine freigegebenen Lebensmittel → NO_RELEASED_FOODS, kein Plan'),
  nstate(), '#/food', async ({ page, go }) => {
    await ready(page); await seedProfile(page, ALL_NO); await food(page, go);
    assert.equal(await attr(page, '[data-code="N1_MEALS"]', 'data-n1-state'), 'NO_RELEASED_FOODS');
    assert.equal(await page.locator('[data-n1-text="NO_RELEASED_FOODS"]').count(), 1);
    assert.equal(await page.locator('[data-action="n1-plan-week"]').count(), 0);
    assert.equal(await page.locator('[data-code="N1_TEST_FOODS"]').count(), 0);
  }, ON({ NUTRITION_ENGINE_UI: true }));

await appScenario(id(10, 'Ausschlüsse/Safety: ohne Safety-Profil → bestehende Plan-Sperre; Allergie im Freitext → Sperre mit Engine-Grund; Allergie im Profil → auch Ziele gesperrt'),
  nstate({ mealPlanAnswers: { ...MPA, extra: 'Allergie gegen Erdnüsse' } }), '#/food', async ({ page, go }) => {
    await ready(page); await food(page, go);
    assert.equal(await attr(page, '[data-code="N1_TARGETS"]', 'data-n1-state'), 'OK', 'Ziele: nur positive Angaben sperren');
    assert.equal(await attr(page, '[data-code="N1_MEALS"]', 'data-n1-state'), 'SAFETY_BLOCKED');
    assert.equal(await attr(page, '[data-code="N1_MEALS"]', 'data-nutrition-code'), 'MISSING_SAFETY_INFO');
    await click(page, '[data-code="N1_MEALS"] [data-action="n1-safety-info"]');
    assert.equal(await attr(page, '#sheet [data-code="SAFETY_BLOCKED"]', 'data-nutrition-purpose'), 'meal_plan');
    await page.evaluate(() => { const b = [...document.querySelectorAll('#sheet button')].find((x) => x.textContent.trim() === 'Schließen'); if (b) b.click(); });
    await seedProfile(page, ALL_NO); await food(page, go);
    assert.equal(await attr(page, '[data-code="N1_MEALS"]', 'data-n1-state'), 'EXCLUSIONS_BLOCKED');
    assert.match(await attr(page, '[data-code="N1_MEALS"]', 'data-n1-reasons'), /FREE_TEXT_ALLERGY/);
    assert.equal(await page.locator('[data-n1-reason="FREE_TEXT_ALLERGY"]').count(), 1);
    assert.equal(await page.locator('[data-action="n1-plan-week"]').count(), 0);
    await seedProfile(page, { 'nutritionAnswers.foodAllergy': 'yes' }); await food(page, go);
    assert.equal(await attr(page, '[data-code="N1_TARGETS"]', 'data-n1-state'), 'SAFETY_BLOCKED');
    assert.equal(await attr(page, '[data-code="N1_TARGETS"]', 'data-nutrition-code'), 'FOOD_ALLERGY');
    assert.equal(await page.locator('[data-code="N1_MEALS"]').count(), 0);
  }, ON());

await appScenario(id(11, 'Alternative: Engine-Kandidaten, KI-Auswahl nur als Zusatz (simuliert), Tausch erst nach Auswahl'),
  nstate(), '#/food', async ({ page, go }) => {
    await ready(page); await seedProfile(page, ALL_NO); await food(page, go);
    await click(page, '[data-action="n1-plan-week"]');
    const rev1 = await attr(page, '[data-n1-plan-day]', 'data-revision');
    // erste Mahlzeit mit Alternativen suchen
    let slot = null;
    for (const s of await page.locator('[data-action="n1-alt"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-slot-index')))) {
      await click(page, `[data-action="n1-alt"][data-slot-index="${s}"]`);
      if ((await attr(page, '#sheet [data-code="N1_ALTERNATIVES"]', 'data-n1-state')) === 'OK') { slot = s; break; }
      await page.evaluate(() => { const b = [...document.querySelectorAll('#sheet button')].find((x) => x.textContent.trim() === 'Schließen'); if (b) b.click(); });
    }
    assert.ok(slot !== null, 'mindestens eine Mahlzeit hat Alternativen');
    assert.equal(await attr(page, '[data-n1-plan-day]', 'data-revision'), rev1, 'Anzeigen ändert nichts');
    await click(page, '#sheet [data-action="n1-ai-pick"]');
    assert.equal(await attr(page, '#sheet [data-n1-ai]', 'data-n1-ai'), 'used');
    assert.match(await page.locator('#sheet [data-n1-ai]').innerText(), /Zusatz \(KI, simuliert\)/);
    const picked = await attr(page, '#sheet [data-n1-ai]', 'data-n1-ai-pick');
    assert.equal(await attr(page, `#sheet [data-candidate="${picked}"]`, 'data-n1-ai-picked'), '1');
    assert.equal(await attr(page, '[data-n1-plan-day]', 'data-revision'), rev1, 'KI ändert nichts ohne Auswahl');
    const food0 = picked.split('.').slice(2).join('.');
    await click(page, `#sheet [data-candidate="${picked}"] [data-action="n1-alt-apply"]`);
    assert.notEqual(await attr(page, '[data-n1-plan-day]', 'data-revision'), rev1);
    assert.equal(await page.locator(`[data-n1-meal="${slot}"] [data-food="${food0}"]`).count(), 1);
    await noNetwork(page);
  }, ON());

await appScenario(id(12, 'Übernahme in den bestehenden Ernährungsplan: nach Bestätigung, gleiche Datenform, sichtbar in Woche und Einkaufsliste, „geschätzt“ markiert'),
  nstate(), '#/food', async ({ page, go, stored }) => {
    await ready(page); await seedProfile(page, ALL_NO); await food(page, go);
    await click(page, '[data-action="n1-plan-week"]');
    await click(page, '[data-action="n1-save-week"]');
    assert.equal(await page.locator('#sheet [data-code="N1_SAVE_CONFIRM"]').count(), 1);
    await click(page, '#sheet [data-action="n1-save-cancel"]');
    assert.equal((await stored()).mealPlan, undefined);
    await click(page, '[data-action="n1-save-week"]'); await click(page, '#sheet [data-action="n1-save-confirm"]');
    await page.waitForTimeout(200);
    const mp = (await stored()).mealPlan;
    assert.equal(mp.days.length, 7); assert.equal(mp.estimated, true); assert.equal(mp.source, 'nutrition_engine');
    assert.ok(mp.days.every((d) => d.meals.length === 4 && d.meals.every((m) => m.estimated === true && typeof m.id === 'string' && ['breakfast', 'lunch', 'dinner', 'snack'].includes(m.meal)
      && m.items.every((it) => it.estimated === true && typeof it.name === 'string' && it.grams > 0 && ['kcal', 'protein', 'carbs', 'fat'].every((k) => typeof it[k] === 'number')))));
    assert.match(await page.evaluate(() => location.hash), /#\/mealplan/);
    await page.waitForTimeout(200);
    assert.match(await page.locator('#view h1').innerText(), /Engine-Wochenplan/);
    assert.ok((await page.locator('#view .list-row', { hasText: 'SIM ' }).count()) >= 4, 'Gerichte in der bestehenden Wochenansicht');
    await page.locator('#view .seg button', { hasText: 'Einkaufsliste' }).click(); await page.waitForTimeout(150);
    assert.ok((await page.locator('#view .shop').count()) > 3, 'Einkaufsliste aus dem Plan');
    await go('#/food');
    assert.match(await page.locator('#view .card', { hasText: 'im Plan' }).first().innerText(), /SIM /);
  }, ON());

// ======================================================================= Trend =======================================
await appScenario(id(13, 'Trend: ohne dokumentierte Wiegungen → Grund (TREND_INSUFFICIENT_WEIGHTS), kein Vorschlag'),
  nstate(), '#/food', async ({ page, go }) => {
    await ready(page); await food(page, go);
    assert.equal(await attr(page, '[data-code="N1_TREND"]', 'data-n1-state'), 'TREND_INSUFFICIENT_WEIGHTS');
    assert.equal(await page.locator('[data-n1-text="TREND_INSUFFICIENT_WEIGHTS"]').innerText(), NE.N_TEXTS.TREND_INSUFFICIENT_WEIGHTS);
    assert.equal(await page.locator('[data-action="n1-trend-accept"]').count(), 0);
    assert.match(await page.locator('[data-n1-trend-data]').innerText(), /dokumentiert/);
  }, ON());

{
  // „Halten“: Engine-Ziel = geschätzter Bedarf; dokumentierte Abnahme ~0,5 %/Woche → Vorschlag +100 kcal.
  const keep = expectedTargets({ profile: { ...PROF, goal: 'keep' } });
  const kcal = Math.round(keep.weekly.kcal / 7);
  const weights = Array.from({ length: 8 }, (_, i) => ({ date: localDay(-21 + i * 3), kg: Math.round((96 - (0.48 / 7) * i * 3) * 100) / 100 }));
  const meal = (date, m, k) => ({ id: `${date}-${m}`, ts: new Date(date + 'T12:00').getTime(), date, meal: m, title: 'Testessen', items: [{ name: 'x', kcal: k, protein: 30, carbs: 50, fat: 10 }], factor: 1, source: 'manual' });
  const log = Array.from({ length: 12 }, (_, i) => localDay(-13 + i)).flatMap((d) => [meal(d, 'breakfast', kcal / 3), meal(d, 'lunch', kcal / 3), meal(d, 'dinner', kcal / 3)]);
  const tgt = { kcal, protein: keep.days[0].protein, carbs: 0, fat: keep.days[0].fat, source: 'manual', at: NOW, origin: { kind: 'nutrition_engine', engineVersion: NE.NUTRITION_ENGINE_VERSION, estimated: true, date: localDay(-20) } };
  await appScenario(id(14, 'Trend: genügend dokumentierte Daten → Vorschlag; erst nach Bestätigung Anpassung (Engine-Ziele + übernommene Tagesziele)'),
    nstate({ bodyweight: weights }, { profile: { ...PROF, goal: 'keep', safety: NONE, rules: 1, at: NOW }, targets: tgt, log, engineSettings: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.6, goal: 'keep', mealsPerDay: 4 } }), '#/food', async ({ page, go, stored }) => {
      await ready(page); await food(page, go);
      assert.equal(await attr(page, '[data-code="N1_TREND"]', 'data-n1-state'), 'TREND_PROPOSAL');
      assert.equal(await attr(page, '[data-n1-weights]', 'data-n1-weights'), '8');
      assert.equal(await attr(page, '[data-n1-intake]', 'data-n1-intake'), '12');
      assert.equal(await attr(page, '[data-n1-proposal]', 'data-n1-proposal'), '100');
      await shot(page, '04_trend_vorschlag', '[data-code="N1_TREND"]');
      assert.equal((await stored()).nutrition.targets.kcal, kcal, 'Vorschlag ändert nichts');
      await click(page, '[data-action="n1-trend-accept"]'); await click(page, '#sheet [data-action="n1-trend-cancel"]');
      assert.equal((await stored()).nutrition.targets.kcal, kcal);
      await click(page, '[data-action="n1-trend-accept"]'); await click(page, '#sheet [data-action="n1-trend-confirm"]');
      const s = await stored();
      assert.equal(s.nutrition.engineSettings.adjustment.deltaKcal, 100); assert.equal(s.nutrition.engineSettings.adjustment.confirmed, true);
      const adj = expectedTargets({ profile: { ...PROF, goal: 'keep' }, adjustment: { deltaKcal: 100, confirmed: true } });
      assert.equal(s.nutrition.targets.kcal, Math.round(adj.weekly.kcal / 7));
      assert.equal(s.nutrition.targets.origin.adjustmentKcal, 100);
      assert.equal(s.nutrition.targets.source, 'engine', 'C-178: alter Stand (manual + origin) migriert');
      assert.equal(await page.locator('[data-n1-text="ADJUSTMENT_APPLIED"]').count(), 1);
      await noNetwork(page);
    }, { ...ON(), ...SHOT_CTX });
}

process.exit(await finish() ? 1 : 0);
