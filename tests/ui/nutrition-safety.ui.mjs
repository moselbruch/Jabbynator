// P0.1d – Ernährungs-Safety in der ECHTEN App (Chromium): Profil-Ernährungsfragen, Sperren vor KI-Ernährungsplan,
// KI-Rezept und Bedarfsrechner, Dokumentation frei, einheitliche Anzeige von Server-Sperren, Kontowechsel, Multi-Tab,
// Speicherfehler, unlesbare Daten, keine Datenübertragung. Integration nur über die Testfassung von
// js/safety-dev-config.js (die App-Datei bleibt false). Ausschließlich synthetische Daten, kein Netz, keine KI.
// SHOTS=<Ordner> erzeugt zusätzlich Screenshots der Ernährungs-Safety-Oberfläche.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { appScenario as runScenario, baseState, finish, USER } from './app-harness.mjs';
import { storageKeyFor } from '../../js/safety-local-store.js';

const ON = { integration: true };
const UKEY = `user:${USER}`;
const SKEY = storageKeyFor(UKEY);
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const SHOTS = process.env.SHOTS || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const appScenario = (name, ...a) => (ONLY && !ONLY.test(name) ? Promise.resolve() : runScenario(name, ...a));
const id = (n, t) => `[P01D-UI-${String(n).padStart(2, '0')}] ${t}`;

// ---------------------------------------------------------------- Daten (synthetisch) --------------------------------
const PROF = { sex: 'm', age: 34, height: 182, weight: 96, activity: 'light', sessions: 4, goal: 'lose' };
const NOW = Date.now();
const NONE = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmedAt: NOW };
const MEAL = { id: 'm1', meal: 'lunch', title: 'Omelett', prep: 'Eier verquirlen', items: [{ name: 'Eier', grams: 120, kcal: 180, protein: 15, carbs: 1, fat: 12 }] };
// Anleitung liegt an einem anderen Tag als heute (Mo=0), sonst öffnet der Test montags die Mahlzeit mit Anleitung (GEÄNDERT in N1: datumsabhängig).
const RECIPE_DAY = ((new Date().getDay() + 6) % 7 + 1) % 7;
const plan = (recipeOther = false) => ({ name: 'Testplan', summary: '', shopping: {}, createdAt: 1,
  days: Array.from({ length: 7 }, (_, i) => ({ meals: i === RECIPE_DAY && recipeOther ? [{ ...MEAL, id: 'm0', recipe: { minutes: 5, tools: [], steps: ['vorhanden'], tips: '' } }, MEAL] : [{ ...MEAL, id: `m${i + 1}` }] })) });
const nstate = (over = {}) => baseState({ nutrition: { profile: { ...PROF, safety: NONE, rules: 1, at: NOW }, targets: { kcal: 2400, protein: 190, carbs: 230, fat: 75, source: 'calc' }, log: [], favorites: [] }, mealPlan: plan(), ...over });
const ALL_NO = { 'nutritionAnswers.breastfeeding': 'no', 'nutritionAnswers.foodAllergy': 'no', 'nutritionAnswers.medicalNutritionCondition': 'no' };

// ---------------------------------------------------------------- Hilfen ----------------------------------------------
const integ = (page) => page.evaluate(async () => (await import('/js/safety-gate.js')).storeIntegrationStatus());
const ready = async (page) => {
  for (let i = 0; i < 100; i++) { const s = await integ(page); if (!s.enabled || s.modulesLoadError || (s.contextKnown && s.modulesLoaded && (s.storeOpen || s.contextError))) return s; await page.waitForTimeout(50); }
  throw new Error('Integration nicht bereit');
};
/** Profil im Store speichern (eigene Instanz wie ein anderer Tab) inkl. Ernährungsfragen; danach storage-Ereignis. */
const seedProfile = (page, over = {}, user = USER) => page.evaluate(async ([u, ov]) => {
  const core = await import('/js/azm-safety-core.browser.generated.js');
  const { createSafetyCapture } = await import('/js/safety-capture.js');
  const { createSafetyLocalStore, webLocksCoordinator, storageKeyFor: sk } = await import('/js/safety-local-store.js');
  let n = 0; const cap = createSafetyCapture(core, { now: Date.now, newId: () => `fxnut${Date.now()}-${++n}` });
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
const access = (page, purpose) => page.evaluate(async (p) => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js'); const r = SG.nutritionAccess(S.state, p);
  return { blocked: r.blocked, category: r.category, code: r.code, reasons: r.reasons.map((x) => `${x.field}:${x.code}`) }; }, purpose);
const report = (page, field, value = 'yes') => page.evaluate(async ([f, v]) => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
  const hd = SG.beginSafetyReport({ kind: 'voluntary' }); SG.answerSafetyField(hd, f, v, S.state); await new Promise((x) => setTimeout(x, 300)); }, [field, value]);
const run = (page, fn) => page.evaluate(async (f) => { const M = await import('/js/mealplan.js'); const F = await import('/js/nutrition.js'); if (f === 'wizard') M.runWizard(); else F.runQuestionnaire(); await new Promise((x) => setTimeout(x, 200)); }, fn);
const block = (page) => page.evaluate(() => { const e = document.querySelector('#sheet [data-code="SAFETY_BLOCKED"]'); return e ? { kind: e.getAttribute('data-kind'), code: e.getAttribute('data-nutrition-code'), category: e.getAttribute('data-nutrition-category'), purpose: e.getAttribute('data-nutrition-purpose'), reasons: e.getAttribute('data-nutrition-reasons'), alert: !!e.querySelector('[role="alert"]'), text: e.innerText } : null; });
const calls = (page) => page.evaluate(() => [...(window.__fnCalls || [])]);
const bodies = (page) => page.evaluate(() => [...(window.__fnBodies || [])]);
const tap = async (page, label) => { await page.locator('#sheet button', { hasText: label }).first().click(); await page.waitForTimeout(120); };
const closeSheet = (page) => page.evaluate(() => { const b = [...document.querySelectorAll('#sheet button')].find((x) => x.textContent.trim() === 'Schließen'); if (b) b.click(); });
/** Assistent bis vor „Plan erstellen“ (Profil mit Bedarfsrechner-Angaben vorhanden). */
const wizardToEnd = async (page) => { await run(page, 'wizard'); await tap(page, 'Ja, stimmt'); await tap(page, 'Nein'); await tap(page, 'Ich esse alles'); await tap(page, '4 Mahlzeiten'); await tap(page, 'Normal'); };
const openRecipe = async (page, go) => { await go('#/mealplan'); await page.locator('#view .list-row', { hasText: 'Omelett' }).first().click(); await page.waitForTimeout(120); await tap(page, 'Genaue Kochanleitung'); await page.waitForTimeout(250); };
const FORBIDDEN = [/nutritionAnswers/, /ageBand/, /emergencySigns/, /urgentSigns/, /newRestrictionOrHealthChange/, /azm\.safety/, /safety_store/, /fxnut/, /local_confirmed/, /NUTRITION_/, /MISSING_SAFETY_INFO/];
const noLeak = async (page) => {
  const out = [...(await bodies(page)), ...(await page.evaluate(() => [...(window.__upserts || [])]))];
  for (const s of out) for (const re of FORBIDDEN) assert.equal(re.test(s), false, `${re} in ${s.slice(0, 200)}`);
  const st = await page.evaluate(async () => { const S = await import('/js/store.js'); return JSON.stringify(S.state); });
  for (const re of [/nutritionAnswers/, /azm\.safety/, /fxnut/, /NUTRITION_/]) assert.equal(re.test(st), false, `S.state ${re}`);
};
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false }); };
const SHOT_CTX = { ctxOptions: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 } };

// ======================================================================= A: Flag aus (unverändert) ===================
await appScenario(id(1, 'Flag aus: Assistent erreicht den Aufruf wie bisher, Browser prüft nicht (off), Profil-Ernährungsfragen nicht sichtbar'),
  nstate(), '#/food', async ({ page, go }) => {
    assert.equal((await access(page, 'meal_plan')).category, 'off');
    await wizardToEnd(page); await tap(page, 'Plan erstellen'); await page.waitForTimeout(300);
    assert.deepEqual(await calls(page), ['generate-plan']);
    assert.equal(JSON.parse((await bodies(page))[0]).kind, 'meal');
    assert.equal(await block(page), null);
    await go('#/settings');
    assert.equal(await page.locator('#view [data-code="SAFETY_PROFILE_STATUS"]').count(), 0);
    await noLeak(page);
  });

await appScenario(id(2, 'Flag aus: Server-Sperre (Akut) wird einheitlich als Safety-Anzeige gezeigt, nicht als bloßer Fehlertext'),
  nstate(), '#/food', async ({ page }) => {
    await page.evaluate(async () => { const C = await import('/js/cloud.js'); C.client.functions.invoke = async (name) => { window.__fnCalls.push(name);
      return { data: null, error: { context: { json: async () => ({ error: 'Gesperrt', code: 'EMERGENCY_REPORTED', errorClass: 'safety', safety: { blocked: true, kind: 'safety', route: 'EMERGENCY_NOW', severity: 5, reasonCodes: ['EMERGENCY_REPORTED'] } }) } } }; }; });
    await wizardToEnd(page); await tap(page, 'Plan erstellen'); await page.waitForTimeout(300);
    const b = await block(page);
    assert.equal(b.kind, 'EMERGENCY_NOW'); assert.equal(b.code, 'EMERGENCY_REPORTED'); assert.equal(b.category, 'server'); assert.equal(b.alert, true);
    assert.match(b.text, /KI-Ernährungsplan, KI-Rezepte und automatische Tagesziele sind derzeit nicht verfügbar/);
  });

// ======================================================================= B: Profil-Ernährungsfragen (C-72) ============
await appScenario(id(3, 'Profil: Ernährungsfragen ohne Vorauswahl, optional für Bestätigung; gespeichert nur im Safety-Store, nie in S.state/Cloud'),
  nstate(), '#/settings', async ({ page }) => {
    await ready(page);
    await page.locator('#view [data-code="SAFETY_PROFILE_EDIT"]').click(); await page.locator('#sheet [data-code="SAFETY_PROFILE"]').waitFor();
    assert.equal(await page.locator('#sheet fieldset[data-nfield]').count(), 3);
    assert.equal(await page.locator('#sheet fieldset[data-nanswer="none"]').count(), 3, 'keine Vorauswahl');
    assert.equal(await page.locator('#sheet [aria-pressed="true"]').count(), 0);
    assert.equal(await page.locator('#sheet [data-nkey-missing]').count(), 3);
    await page.locator('#sheet [data-code="SAFETY_PROFILE_NUTRITION"]').scrollIntoViewIfNeeded(); await shot(page, '01_profil_ernaehrungsfragen');
    // Nur Training beantworten → bestätigbar (Ernährung optional), Ernährung bleibt „fehlt“.
    for (const k of ['ageBand', ...['pregnancy', 'birthWithin12Months', 'bariatricSurgeryEver', 'exerciseRelevantCondition', 'exerciseRelevantMedication', 'medicalRestrictionOrRecovery', 'unexplainedPainOrFunctionalLimit', 'unexplainedFallsOrBalanceLimit', 'eatingDisorderOrCompensatoryExerciseConcern'].map((t) => `answers.${t}`)]) {
      await page.locator(`#sheet [data-key="${k}:${k === 'ageBand' ? 'adult_18_64' : 'no'}"]`).click();
    }
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE_NEXT"]').isDisabled(), false);
    await page.locator('#sheet [data-key="nutritionAnswers.foodAllergy:unknown"]').click();
    await page.locator('#sheet [data-code="SAFETY_PROFILE_NEXT"]').click();
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE_SUMMARY_NUTRITION"] dd[data-nkey="nutritionAnswers.foodAllergy"]').getAttribute('data-value'), 'unknown');
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE_SUMMARY_NUTRITION"] dd[data-nkey="nutritionAnswers.breastfeeding"]').getAttribute('data-value'), 'missing');
    await page.locator('#sheet [data-code="SAFETY_PROFILE_CONFIRM"]').click(); await page.waitForTimeout(500);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE"]').getAttribute('data-state'), 'SAVED');
    const env = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), SKEY);
    assert.equal(env.body.profile.nutritionAnswers.foodAllergy.value, 'unknown');
    assert.equal('breastfeeding' in env.body.profile.nutritionAnswers, false, 'fehlend bleibt fehlend');
    const a = await access(page, 'meal_plan');
    assert.equal(a.category, 'clarification');
    assert.deepEqual(a.reasons.sort(), ['nutritionAnswers.breastfeeding:ANSWER_MISSING', 'nutritionAnswers.foodAllergy:ANSWER_UNKNOWN', 'nutritionAnswers.medicalNutritionCondition:ANSWER_MISSING']);
    assert.equal((await access(page, 'targets')).blocked, false, 'Bedarfsrechner fragt selbst');
    await noLeak(page);
  }, { ...ON, ...SHOT_CTX });

await appScenario(id(4, 'Profil: Ernährungsantwort ändern = neue Revision; Training bleibt unverändert; Anzeige im Profil'),
  nstate(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page, ALL_NO);
    assert.equal((await access(page, 'meal_plan')).blocked, false);
    const r0 = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const pd = SG.beginProfileEdit(); SG.selectProfileField(pd, 'nutritionAnswers.foodAllergy', 'yes'); const r = await SG.confirmProfile(pd); return [r.outcome, r.released]; });
    assert.deepEqual(r0, ['SAVED', false]);
    const env = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), SKEY);
    assert.equal(env.body.profile.revision, 2); assert.equal(env.body.profile.answers.pregnancy.value, 'no');
    assert.deepEqual(await access(page, 'meal_plan'), { blocked: true, category: 'restricted', code: 'FOOD_ALLERGY', reasons: ['nutritionAnswers.foodAllergy:FOOD_ALLERGY'] });
    await page.locator('#view [data-code="SAFETY_PROFILE_SHOW"]').click().catch(() => {});
    await page.evaluate(async () => { const SPU = await import('/js/safety-profile-ui.js'); SPU.showProfile(); }); await page.waitForTimeout(150);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE_SHOW_NUTRITION"] dd[data-nkey="nutritionAnswers.foodAllergy"]').getAttribute('data-value'), 'yes');
    // Training (Gate) bleibt unberührt: nur Ernährungsthema.
    const g = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js'); return SG.gate(S.state, 'aiplan.apply').reasonCodes; });
    assert.equal(g.includes('FOOD_ALLERGY'), false);
  }, ON);

// ======================================================================= C: KI-Ernährungsplan ==========================
await appScenario(id(5, 'Plan: kein Profil → Klärung, kein Aufruf; „Sicherheitsangaben öffnen“ öffnet das Profil'),
  nstate(), '#/food', async ({ page }) => {
    await ready(page); await run(page, 'wizard');
    const b = await block(page);
    assert.equal(b.code, 'MISSING_SAFETY_INFO'); assert.equal(b.category, 'clarification'); assert.equal(b.purpose, 'meal_plan'); assert.equal(b.alert, false); assert.equal(b.kind, 'NEEDS_CLARIFICATION');
    assert.match(b.reasons, /PROFILE_MISSING/);
    await shot(page, '02_plan_klaerung_kein_profil');
    assert.deepEqual(await calls(page), []);
    await tap(page, 'Sicherheitsangaben öffnen'); await page.waitForTimeout(300);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE"]').count(), 1);
  }, { ...ON, ...SHOT_CTX });

await appScenario(id(6, 'Plan: Positivkontrolle – vollständiges Profil („nein“) → Aufruf erfolgt; Anfrage ohne Profil-/Store-/Warndaten'),
  nstate(), '#/food', async ({ page }) => {
    await ready(page); await seedProfile(page, ALL_NO);
    await wizardToEnd(page); await tap(page, 'Plan erstellen'); await page.waitForTimeout(300);
    assert.deepEqual(await calls(page), ['generate-plan']);
    const b = JSON.parse((await bodies(page))[0]);
    // AZM 2.0.4: dayTarget = Tagesziel des Essen-Tabs (nur kcal und Makros, keine Profil- oder Gesundheitsdaten).
    assert.deepEqual(Object.keys(b).sort(), ['dayTarget', 'diet', 'effort', 'extra', 'foodAllergy', 'kind', 'meals', 'profile', 'safety', 'targets', 'version'].sort());
    assert.deepEqual(Object.keys(b.dayTarget).sort(), ['carbs', 'fat', 'kcal', 'protein']);
    assert.equal('check' in b, false);
    await noLeak(page);
  }, ON);

for (const [n, over, code, reason] of [
  [7, { 'nutritionAnswers.foodAllergy': 'yes' }, 'FOOD_ALLERGY', 'nutritionAnswers.foodAllergy:FOOD_ALLERGY'],
  [8, { 'nutritionAnswers.breastfeeding': 'yes' }, 'NOT_SUPPORTED', 'nutritionAnswers.breastfeeding:NOT_SUPPORTED'],
  [9, { ageBand: 'minor' }, 'NOT_SUPPORTED', 'ageBand:NOT_SUPPORTED'],
  [10, { 'answers.pregnancy': 'yes' }, 'NOT_SUPPORTED', 'answers.pregnancy:NOT_SUPPORTED'],
  [11, { 'nutritionAnswers.medicalNutritionCondition': 'declined' }, 'MISSING_SAFETY_INFO', 'nutritionAnswers.medicalNutritionCondition:ANSWER_DECLINED'],
]) {
  await appScenario(id(n, `Plan: ${Object.entries(over).map(([k, v]) => `${k}=${v}`).join()} → ${code}, kein Aufruf, kein Notfall`),
    nstate(), '#/food', async ({ page }) => {
      await ready(page); await seedProfile(page, { ...ALL_NO, ...over });
      await run(page, 'wizard');
      const b = await block(page);
      assert.equal(b.code, code); assert.equal(b.alert, false); assert.ok(b.reasons.split(' ').length >= 1);
      const a = await access(page, 'meal_plan'); assert.ok(a.reasons.includes(reason), a.reasons.join());
      if (n === 7) await shot(page, '03_plan_einschraenkung_allergie');
      assert.deepEqual(await calls(page), []);
      await noLeak(page);
    }, n === 7 ? { ...ON, ...SHOT_CTX } : ON);
}

await appScenario(id(12, 'Plan: Akutmeldung hat Vorrang (auch bei vollständigem Profil), Anzeige mit role=alert; Dokumentation bleibt frei'),
  nstate(), '#/food', async ({ page, go }) => {
    await ready(page); await seedProfile(page, ALL_NO);
    await report(page, 'emergencySigns');
    await run(page, 'wizard');
    const b = await block(page);
    assert.equal(b.code, 'NUTRITION_ACUTE_WARNING'); assert.equal(b.kind, 'EMERGENCY_NOW'); assert.equal(b.alert, true);
    assert.match(b.text, /Dein Ernährungstagebuch und eigene Werte bleiben nutzbar/);
    await shot(page, '04_plan_akut_vorrang');
    for (const p of ['meal_plan', 'recipe', 'targets']) assert.equal((await access(page, p)).category, 'acute');
    for (const p of ['food_analysis', 'manual_log']) assert.equal((await access(page, p)).blocked, false);
    // Positivkontrolle Dokumentation: Text-Erfassung (analyze-food) läuft trotz Akutmeldung.
    await closeSheet(page);
    await go('#/mealplan'); await page.locator('#view button', { hasText: '+ Mahlzeit hinzufügen' }).click(); await tap(page, 'Beschreiben, KI rechnet');
    await page.locator('#sheet textarea').fill('100 g Haferflocken'); await tap(page, 'Berechnen'); await page.waitForTimeout(300);
    assert.deepEqual(await calls(page), ['analyze-food']);
    // Eigene Werte (Dokumentation) aus dem gesperrten Bedarfsrechner heraus.
    await run(page, 'targets'); assert.equal((await block(page)).category, 'acute');
    await tap(page, 'Eigene Werte eintragen'); await page.waitForTimeout(150);
    assert.match(await page.locator('#sheet').innerText(), /Kalorien/);
    await noLeak(page);
  }, { ...ON, ...SHOT_CTX });

await appScenario(id(13, 'Plan: Lage ändert sich während des Assistenten → erneute Prüfung unmittelbar vor dem Aufruf sperrt'),
  nstate(), '#/food', async ({ page }) => {
    await ready(page); await seedProfile(page, ALL_NO);
    await wizardToEnd(page);
    // Änderung aus einem anderen Tab (Store + storage-Ereignis), während der Assistent offen ist.
    await seedProfile(page, { 'nutritionAnswers.foodAllergy': 'yes' });
    await tap(page, 'Plan erstellen'); await page.waitForTimeout(300);
    assert.equal((await block(page)).code, 'FOOD_ALLERGY');
    assert.deepEqual(await calls(page), []);
  }, ON);

await appScenario(id(14, 'Plan: „Neue Einschränkung“ gemeldet (SAFETY_CHANGED, ND-1) → Klärung für Plan, Rezept und Bedarfsrechner'),
  nstate(), '#/food', async ({ page }) => {
    await ready(page); await seedProfile(page, ALL_NO);
    await report(page, 'newRestrictionOrHealthChange');
    for (const p of ['meal_plan', 'recipe', 'targets']) { const a = await access(page, p); assert.equal(a.category, 'clarification', p); assert.ok(a.reasons.includes('null:SAFETY_CHANGED')); }
    await run(page, 'targets'); assert.equal((await block(page)).category, 'clarification');
    assert.deepEqual(await calls(page), []);
  }, ON);

await appScenario(id(15, 'Plan: Althinweis (früher „Schlauchmagen“/„schwanger“) gegen Profil „nein“ → Widerspruch, keine Übernahme; Alt-false zählt nie'),
  nstate({ nutrition: { profile: { ...PROF, safety: { ...NONE, pregnant: true }, rules: 1, at: NOW }, targets: null, log: [], favorites: [] }, mealPlanAnswers: { sleeve: true, foodAllergy: false } }), '#/food', async ({ page }) => {
    await ready(page); await seedProfile(page, ALL_NO);
    const a = await access(page, 'meal_plan');
    assert.equal(a.category, 'clarification');
    assert.deepEqual(a.reasons.sort(), ['answers.bariatricSurgeryEver:LEGACY_POSITIVE_CONFLICT', 'answers.pregnancy:LEGACY_POSITIVE_CONFLICT']);
    assert.equal((await access(page, 'targets')).category, 'clarification');
    const env = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), SKEY);
    assert.equal(env.body.profile.answers.pregnancy.value, 'no', 'Altangabe nicht übernommen');
  }, ON);

// ======================================================================= D: Rezept und Bedarfsrechner =================
await appScenario(id(16, 'Rezept: kein Profil → gesperrt ohne Aufruf; vorhandene Anleitung übernehmen bleibt möglich; mit Profil Aufruf ohne Safety-Daten'),
  nstate({ mealPlan: plan(true) }), '#/food', async ({ page, go }) => {
    await ready(page);
    await openRecipe(page, go);
    assert.deepEqual(await calls(page), [], 'vorhandene Anleitung übernommen (keine neue Empfehlung)');
    assert.match(await page.locator('#sheet').innerText(), /vorhanden/);
    // Anderer Tag ohne vorhandene Anleitung desselben Gerichts? Alle heißen gleich → Neu erstellen erzwingen.
    await page.evaluate(() => { const b = [...document.querySelectorAll('#sheet button')].find((x) => /neu erstellen/.test(x.textContent)); b.click(); }); await page.waitForTimeout(250);
    const b = await block(page);
    assert.equal(b.purpose, 'recipe'); assert.equal(b.code, 'MISSING_SAFETY_INFO');
    await shot(page, '05_rezept_klaerung');
    assert.deepEqual(await calls(page), []);
    await closeSheet(page); await seedProfile(page, ALL_NO);
    await page.evaluate(async () => { const S = await import('/js/store.js'); for (const d of S.state.mealPlan.days) for (const m of d.meals) delete m.recipe; S.save(); });
    await openRecipe(page, go);
    assert.deepEqual(await calls(page), ['generate-plan']);
    const body = JSON.parse((await bodies(page))[0]);
    assert.deepEqual(Object.keys(body).sort(), ['items', 'kind', 'prep', 'title']);
    await noLeak(page);
  }, { ...ON, ...SHOT_CTX });

await appScenario(id(17, 'Rezept: Server-Sperre (400 SCHEMA_INVALID, nicht akut) → Servertext, kein Notfall; Akut 422 → Safety-Anzeige mit Vorrang'),
  nstate(), '#/food', async ({ page, go }) => {
    await ready(page); await seedProfile(page, ALL_NO);
    await page.evaluate(async () => { const C = await import('/js/cloud.js'); let i = 0; C.client.functions.invoke = async (name) => { window.__fnCalls.push(name); i++;
      const j = i === 1 ? { error: 'Die Anfrage ist unvollständig.', code: 'SCHEMA_INVALID', errorClass: 'protocol', safety: { blocked: true, kind: 'protocol', route: 'STANDARD_SCOPE', severity: 0, reasonCodes: ['SCHEMA_INVALID'] } }
        : { error: 'Gesperrt', code: 'URGENT_REPORTED', errorClass: 'safety', safety: { blocked: true, kind: 'safety', route: 'URGENT_MEDICAL', severity: 4, reasonCodes: ['URGENT_REPORTED'] } };
      return { data: null, error: { context: { json: async () => j } } }; }; });
    await openRecipe(page, go);
    let b = await block(page);
    assert.equal(b.code, 'SCHEMA_INVALID'); assert.equal(b.alert, false); assert.match(b.text, /Die Anfrage ist unvollständig/); assert.match(b.text, /keine medizinische Bewertung/);
    await page.evaluate(() => { const b = [...document.querySelectorAll('#sheet button')]; for (const x of b) if (/Schließen|OK/.test(x.textContent)) x.click(); });
    await page.evaluate(() => { document.querySelector('#sheet') && document.querySelector('#sheet').dispatchEvent(new Event('close')); });
    await openRecipe(page, go);
    b = await block(page);
    assert.equal(b.kind, 'URGENT_MEDICAL'); assert.equal(b.alert, true);
    await shot(page, '06_server_sperre_akut');
  }, { ...ON, ...SHOT_CTX });

await appScenario(id(18, 'Bedarfsrechner: Profil „ja“ (Stillzeit) → gesperrt beim Start; Profil fehlt/unklar → eigener Fragebogen läuft (keine Übernahme)'),
  nstate(), '#/food', async ({ page }) => {
    await ready(page);
    await run(page, 'targets');
    assert.equal(await block(page), null, 'kein Profil: Bedarfsrechner fragt selbst');
    assert.match(await page.locator('#sheet').innerText(), /Trifft etwas davon/);
    await closeSheet(page);
    await seedProfile(page, { 'nutritionAnswers.breastfeeding': 'yes' });
    await run(page, 'targets');
    const b = await block(page); assert.equal(b.code, 'NOT_SUPPORTED'); assert.equal(b.purpose, 'targets');
    assert.equal(await page.evaluate(async () => (await import('/js/store.js')).state.nutrition.targets.kcal), 2400, 'Ziele unverändert');
  }, ON);

// ======================================================================= E: Technik, Speicher, unlesbar ===============
await appScenario(id(19, 'Technik: Safety-Speicher gesperrt (getItem/setItem werfen) → technische Sperre, kein Notfall, kein Aufruf; Dokumentation frei'),
  nstate(), '#/food', async ({ page }) => {
    await ready(page);
    await run(page, 'wizard');
    const b = await block(page);
    assert.equal(b.category, 'technical'); assert.equal(b.code, 'NUTRITION_SAFETY_UNAVAILABLE'); assert.equal(b.alert, false); assert.equal(b.kind, 'TECHNICAL');
    await shot(page, '07_technisch_nicht_verfuegbar');
    assert.equal((await access(page, 'targets')).category, 'technical');
    assert.equal((await access(page, 'food_analysis')).blocked, false);
    assert.deepEqual(await calls(page), []);
  }, { ...ON, blockStorage: true, ...SHOT_CTX });

await appScenario(id(20, 'Technik: unlesbare gespeicherte Daten (kaputter Umschlag) → technische Sperre; nie „kein Profil“ und nie Freigabe'),
  nstate(), '#/food', async ({ page }) => {
    await ready(page); await seedProfile(page, ALL_NO);
    assert.equal((await access(page, 'meal_plan')).blocked, false);
    await page.evaluate((k) => { localStorage.setItem(k, '{kaputt'); window.dispatchEvent(new StorageEvent('storage', { key: k, storageArea: localStorage })); }, SKEY);
    await page.waitForTimeout(300);
    const a = await access(page, 'meal_plan');
    assert.equal(a.category, 'technical', JSON.stringify(a));
    await run(page, 'wizard'); assert.equal((await block(page)).category, 'technical');
    assert.deepEqual(await calls(page), []);
  }, ON);

await appScenario(id(21, 'Technik: Bausteine nicht ladbar → technische Sperre (keine Entwarnung, kein Notfall)'),
  nstate(), '#/food', async ({ page }) => {
    await page.waitForTimeout(800);
    const a = await access(page, 'meal_plan'); assert.equal(a.category, 'technical');
    assert.ok(a.reasons.some((r) => /MODULES_LOAD_FAILED|PROFILE_UNAVAILABLE/.test(r)), a.reasons.join());
  }, { ...ON, blockModules: true });

await appScenario(id(22, 'Technik: ohne Web Locks (keine Koordination) → technische Sperre (konservativ)'),
  nstate(), '#/food', async ({ page }) => {
    await page.waitForTimeout(400);
    const a = await access(page, 'meal_plan'); assert.equal(a.category, 'technical', JSON.stringify(a));
  }, { ...ON, noLocks: true });

await appScenario(id(23, 'Speicherfehler beim Melden (Quota): Akutmeldung wirkt trotzdem (flüchtig) und sperrt; Speicherfehler allein sperrt nicht'),
  nstate(), '#/food', async ({ page }) => {
    await ready(page);
    await page.evaluate(() => { window.__failSafety = false; });
    await seedProfile(page, ALL_NO);
    await page.evaluate(() => { window.__failSafety = true; });
    await report(page, 'emergencySigns');
    assert.equal((await access(page, 'meal_plan')).category, 'acute');
    const tech = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const t = SG.safetyTechStatus(); return t && t.code; });
    assert.ok(['SAVE_FAILED', 'NOT_YET_SAVED'].includes(tech), String(tech));
  }, { ...ON, failSafetyWrites: true });

// ======================================================================= F: Kontowechsel und Multi-Tab ================
await appScenario(id(24, 'Kontowechsel: Konto A frei, Konto B (ohne Profil) gesperrt; offene Sperranzeige schließt beim Wechsel; keine Angaben aus A in B'),
  nstate(), '#/food', async ({ page }) => {
    await ready(page); await seedProfile(page, { ...ALL_NO, 'nutritionAnswers.foodAllergy': 'yes' });
    await run(page, 'wizard'); assert.equal((await block(page)).code, 'FOOD_ALLERGY');
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.useAccount('fx-b'); }); await page.waitForTimeout(400); await ready(page);
    assert.equal(await block(page), null, 'Anzeige aus Konto A geschlossen');
    const b = await access(page, 'meal_plan');
    assert.equal(b.category, 'clarification'); assert.deepEqual(b.reasons, ['profile:PROFILE_MISSING']);
    await seedProfile(page, ALL_NO, 'fx-b');
    assert.equal((await access(page, 'meal_plan')).blocked, false);
    await page.evaluate(async (u) => { const S = await import('/js/store.js'); S.useAccount(u); }, USER); await page.waitForTimeout(400); await ready(page);
    assert.equal((await access(page, 'meal_plan')).code, 'FOOD_ALLERGY', 'Konto A unverändert');
  }, ON);

await appScenario(id(25, 'Multi-Tab: Profiländerung in Tab 2 (Allergie „ja“) wirkt sofort in Tab 1; Akutmeldung aus Tab 2 ebenso'),
  nstate(), '#/food', async ({ page, newTab }) => {
    await ready(page); await seedProfile(page, ALL_NO);
    assert.equal((await access(page, 'meal_plan')).blocked, false);
    const p2 = await newTab({}, '#/settings'); await ready(p2);
    const r = await p2.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const pd = SG.beginProfileEdit(); SG.selectProfileField(pd, 'nutritionAnswers.foodAllergy', 'yes'); return (await SG.confirmProfile(pd)).outcome; });
    assert.equal(r, 'SAVED'); await page.waitForTimeout(400);
    assert.equal((await access(page, 'meal_plan')).code, 'FOOD_ALLERGY');
    await report(p2, 'emergencySigns'); await page.waitForTimeout(500);
    assert.equal((await access(page, 'meal_plan')).category, 'acute');
    await p2.close();
  }, ON);

// ======================================================================= G: Datenwege gesamt ==========================
await appScenario(id(26, 'Datenweg: Profil mit Ernährungsangaben, Meldung, Plan, Rezept, Analyse → keine Safety-Daten in Anfragen, Cloud-Zeilen oder S.state'),
  nstate(), '#/food', async ({ page, go }) => {
    await ready(page); await seedProfile(page, ALL_NO);
    await wizardToEnd(page); await tap(page, 'Plan erstellen'); await page.waitForTimeout(300); await closeSheet(page);
    await openRecipe(page, go); await closeSheet(page);
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.save(); }); await page.waitForTimeout(300);
    await report(page, 'newRestrictionOrHealthChange');
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.save(); }); await page.waitForTimeout(300);
    assert.ok((await calls(page)).length >= 2);
    await noLeak(page);
  }, ON);

const failed = await finish();
process.exit(failed ? 1 : 0);
