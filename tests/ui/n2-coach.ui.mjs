// AZM 2.0 N2 – Gemeinsamer AZM-Coach in der BESTEHENDEN Navigation (Chromium, echte App): Schalter aus = nichts geladen;
// Karte auf Start und Fortschritt, Ansicht #/coach mit Heute/Woche/gemeinsamem Fortschritt; Vorschläge nur nach Bestätigung
// über die bestehenden Wege (Ernährung: nutrition-engine-ui; Training: azm-engine-ui → commitPlan); Widersprüche werden
// zurückgestellt; Safety dominiert; kein Netz, keine KI. Schalter nur über Testfassungen der dev-config-Dateien (App: false).
// Ausschließlich synthetische Daten. N2_SHOTS=<Ordner> erzeugt zusätzlich Screenshots (deviceScaleFactor 2).
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { appScenario as runScenario, baseState, finish, USER } from './app-harness.mjs';
import * as NE from '../../js/nutrition-engine/index.js';
import * as TE from '../../js/training-engine/index.js';
import { simulatedDb } from '../../js/p6-preview/sim-catalog.js';

const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const SHOTS = process.env.N2_SHOTS || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const appScenario = (name, ...a) => (ONLY && !ONLY.test(name) ? Promise.resolve() : runScenario(name, ...a));
const id = (n, t) => `[N2-UI-${String(n).padStart(2, '0')}] ${t}`;

// ---------------------------------------------------------------- Daten (synthetisch) --------------------------------
const NOW = Date.now();
const PROF = { sex: 'm', age: 34, height: 182, weight: 96, activity: 'light', sessions: 4, goal: 'keep' };
const NONE = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmedAt: NOW };
const MPA = { diet: 'all', foodAllergy: false, extra: '', meals: 4, effort: 'normal' };
const FLAGS = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true };
const ACCESS_NONE = { integration: true, notice: null, tech: null, profile: { state: 'none' } };
const pad = (n) => String(n).padStart(2, '0');
const localDay = (offset = 0) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const SIM = simulatedDb();
const REQ = { accountRef: 'sim', goal: 'general_fitness', experience: 'intermediate', daysPerWeek: 3, sessionMinutes: 60, trainingDays: [0, 2, 4],
  equipment: { location: 'gym', home: [] }, exclusions: { exerciseIds: [], familyIds: [], unresolved: [] }, safety: { decisionRef: 'sim', released: true } };
const WEEK_PLAN = JSON.parse(JSON.stringify(TE.buildWeekPlan(REQ, SIM)));
assert.equal(WEEK_PLAN.ok, true);
const engine = (over = {}) => ({ v: 1, planVersion: 1, plan: WEEK_PLAN, safetyRevision: null, appliedDecisionIds: [], exposures: [], checkins: [], cardioLogs: [], history: [], request: { days: [0, 2, 4], minutes: 60, location: 'gym', home: [], goal: 'general_fitness', experience: 'intermediate' }, ...over });
const nstate = (over = {}, nover = {}) => baseState({ nutrition: { profile: { ...PROF, safety: NONE, rules: 1, at: NOW }, targets: { kcal: 2400, protein: 190, carbs: 230, fat: 75, source: 'calc' }, log: [], favorites: [],
  engineSettings: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.6, goal: 'keep', mealsPerDay: 4 }, ...nover }, mealPlanAnswers: MPA, ...over });
// Dokumentierte Expositionen der ersten Planübung mit Leistungsrückgang + Post-Check-ins (ungewöhnliche Ermüdung) an zwei Tagen.
const EX = WEEK_PLAN.sessions[0].exercises[0];
const SRC = SIM.byId(EX.exerciseId);
const PROTO = { exerciseId: EX.exerciseId, variantVersion: SRC.variantVersion, equipmentInstance: 'default', loadSemantics: SRC.load.semantics, unit: SRC.load.unit || 'none',
  sideContext: SRC.movement.sideMode, protocolVersion: TE.POLICY_VERSION, sets: EX.sets, targetKind: 'reps', repMin: EX.repRange[0], repMax: EX.repRange[1], targetRir: EX.targetRir, restSec: EX.restSec, orderSlot: EX.slotId, rirMin: EX.rirRange[0] };
const expo = (sid, date, reps) => ({ exposureId: `x-${sid}`, sessionId: sid, performedOn: date, kind: 'regular', status: 'completed', revision: 1, protocol: PROTO, startedAt: `${date}T08:00:00Z`, endedAt: `${date}T09:00:00Z`,
  sets: Array.from({ length: EX.sets }, () => ({ kind: 'work', reps, load: 60, rir: EX.rirRange[0], rirConfidence: 'high', technique: 'confirmed', pain: 'none_confirmed', restSec: EX.restSec, failure: false })) });
const post = (sid, date) => ({ checkinId: `p-${sid}`, sessionId: sid, phase: 'post', recordedAt: `${date}T10:00:00Z`, recoveryConcern: 'unusual_fatigue', affectsTraining: true, alternativeExplanation: 'none_reported', scope: 'general', symptomStatus: 'explicit_none' });
const DROP = [expo('s1', localDay(-6), 12), expo('s2', localDay(-4), 11), expo('s3', localDay(-2), 10)];
const FATIGUE = [post('s2', localDay(-4)), post('s3', localDay(-2))];
// Ernährungstagebuch (vollständig: 3 Mahlzeiten) und dokumentierte Wiegungen.
const meal = (date, m, k) => ({ id: `${date}-${m}`, ts: new Date(date + 'T12:00').getTime(), date, meal: m, title: 'Testessen', items: [{ name: 'x', kcal: k, protein: 30, carbs: 50, fat: 10 }], factor: 1, source: 'manual' });
const logOf = (kcal, days = 12) => Array.from({ length: days }, (_, i) => localDay(-days + 1 + i)).flatMap((d) => [meal(d, 'breakfast', kcal / 3), meal(d, 'lunch', kcal / 3), meal(d, 'dinner', kcal / 3)]);
const weightsOf = (perWeekPct) => Array.from({ length: 8 }, (_, i) => ({ date: localDay(-21 + i * 3), kg: Math.round((96 * (1 + (perWeekPct / 100 / 7) * i * 3)) * 100) / 100 }));
const expected = (o = {}) => NE.planTargets({ profile: { sex: PROF.sex, age: PROF.age, height: PROF.height, weight: PROF.weight, goal: 'keep' }, safety: { flags: FLAGS, access: ACCESS_NONE }, purpose: 'targets', energy: { mode: 'PAL_INCLUDES_TRAINING', pal: NE.palFromActivity(PROF.activity, 7).pal }, mealsPerDay: 4, ...o });

const COACH = { n2: { AZM_COACH_UI: true } };
const ON = (extra = {}) => ({ integration: true, ...COACH, ...extra });
const TEST_CATALOG = { p7: { AZM_TEST_CATALOG: true } };
const SHOT_CTX = { ctxOptions: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 } };

// ---------------------------------------------------------------- Hilfen ----------------------------------------------
const integ = (page) => page.evaluate(async () => (await import('/js/safety-gate.js')).storeIntegrationStatus());
const ready = async (page) => {
  for (let i = 0; i < 100; i++) { const s = await integ(page); if (!s.enabled || s.modulesLoadError || (s.contextKnown && s.modulesLoaded && (s.storeOpen || s.contextError))) return s; await page.waitForTimeout(50); }
  throw new Error('Integration nicht bereit');
};
/** Safety-Profil im Store speichern (wie tests/ui/n1-nutrition.ui.mjs). */
const seedProfile = (page, over = {}, user = USER) => page.evaluate(async ([u, ov]) => {
  const core = await import('/js/azm-safety-core.browser.generated.js');
  const { createSafetyCapture } = await import('/js/safety-capture.js');
  const { createSafetyLocalStore, webLocksCoordinator, storageKeyFor: sk } = await import('/js/safety-local-store.js');
  let n = 0; const cap = createSafetyCapture(core, { now: Date.now, newId: () => `fxn2${Date.now()}-${++n}` });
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
const ALL_NO = { 'nutritionAnswers.breastfeeding': 'no', 'nutritionAnswers.foodAllergy': 'no', 'nutritionAnswers.medicalNutritionCondition': 'no' };
/** Coach-Ansicht öffnen (Modul wird bei Bedarf geladen). */
const coach = async (page, go) => { await go('#/'); await go('#/coach'); await page.waitForSelector('#view [data-n2="coach"]', { timeout: 5000 }); };
const attr = (page, sel, a) => page.locator(sel).first().getAttribute(a);
const resources = (page) => page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name));
const shot = async (page, name, sel = null) => {
  if (!SHOTS) return;
  if (sel) { await page.evaluate((x) => { const e = document.querySelector(x); if (e) e.scrollIntoView({ block: 'start' }); }, sel); await page.waitForTimeout(150); }
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
};
/** Vorschlag bestätigen: genau EIN Bestätigungsdialog (confirmSheet), dann bestehender Übernahmeweg. */
const confirmApply = async (page, sheet, pid) => {
  await page.locator(`[data-proposal="${pid}"] [data-action="n2-apply"]`).click();
  await sheet.getByRole('button', { name: 'Bestätigen und übernehmen' }).waitFor();
  await sheet.getByRole('button', { name: 'Bestätigen und übernehmen' }).click();
  await page.waitForTimeout(400);
};
const proposals = (page) => page.locator('[data-proposal]').evaluateAll((els) => els.map((e) => e.getAttribute('data-proposal')));
const suppressed = (page) => page.locator('[data-suppressed]').evaluateAll((els) => els.map((e) => [e.getAttribute('data-suppressed'), e.getAttribute('data-rule')]));
/** Kein Netz außer dem lokalen Testserver, keine KI-/Plan-/Ernährungs-Serveraufrufe. */
const noNetwork = async (page) => {
  const res = await resources(page);
  assert.deepEqual(res.filter((u) => !u.startsWith('http://127.0.0.1')), []);
  assert.deepEqual(await page.evaluate(() => [...(window.__fnCalls || [])]), []);
  assert.deepEqual(await page.evaluate(() => [...(window.__rpcCalls || [])].filter((n) => /ai|coach|plan|nutrition|meal|food/i.test(n))), []);
};

// ======================================================================= Schalter aus ===============================
await appScenario(id(1, 'Schalter aus: Start/Fortschritt unverändert, keine Coach-Route, Coach-Modul und -Engine werden nie geladen'),
  nstate({ azmEngine: engine() }), '', async ({ page, go }) => {
    await go('#/progress'); await go('#/coach'); await page.waitForTimeout(300);
    assert.equal(await page.locator('#view [data-n2]').count(), 0);
    assert.equal(await page.locator('#view .home-head').count(), 1, '#/coach fällt ohne Schalter auf Start zurück');
    assert.equal(await page.locator('[data-code="N2_HOME"]').count(), 0);
    await go('#/progress');
    assert.equal(await page.locator('[data-code="N2_PROGRESS_CARD"]').count(), 0);
    const res = await resources(page);
    assert.equal(res.some((u) => /azm-coach/.test(u)), false, res.filter((u) => /azm-coach/.test(u)).join());
    assert.ok(res.some((u) => u.endsWith('/js/n2-dev-config.js')), 'nur die Schalterdatei wird gelesen');
    await noNetwork(page);
  }, { integration: true });

// ======================================================================= Start + Heute ===============================
await appScenario(id(2, 'Start-Karte → Coach: Heute (Training aus App-Plan ohne Engine-Plan, Ernährungsziel mit Tagesart „geschätzt“, Check-in-Status), vorbelegtes Ziel'),
  nstate(), '', async ({ page, go }) => {
    await ready(page);
    await go('#/home'); await go('#/'); await page.waitForSelector('[data-code="N2_ONBOARDING"]');
    assert.match(await page.locator('[data-code="N2_ONBOARDING"]').innerText(), /Was ist dein Ziel\?/);
    assert.equal(await page.locator('[data-code="N2_HOME"]').count(), 0, 'keine Coach-Karte mehr auf Start');
    await coach(page, go);
    assert.equal(await page.locator('[data-code="N2_BANNER"]').count(), 1);
    // Ziel aus gespeicherten Einstellungen (Training: Standardanfrage hypertrophy, Ernährung keep) → konsistent, keine Vorschau.
    assert.equal(await attr(page, '[data-code="N2_GOAL"]', 'data-preview'), '0');
    assert.equal(await attr(page, '[data-code="N2_GOAL"]', 'data-goal'), 'muscle_gain');
    // Heute: kein Engine-Plan → der EINE Plan ist der eigene Plan (Brust an allen 7 Tagen); Tagesart wie im Essen-Tab aus seinen Trainingstagen.
    const exp = expected({ training: NE.trainingSummaryFromWeekdays([0, 1, 2, 3, 4, 5, 6]) });
    assert.match(await page.locator('[data-n2-today-training]').innerText(), /Brust \(eigener Plan\)/);
    assert.equal(await attr(page, '[data-n2-today-nutrition]', 'data-n2-today-nutrition'), 'training');
    const txt = await page.locator('[data-n2-today-nutrition]').innerText();
    assert.match(txt, new RegExp(exp.days[0].kcal.toLocaleString('de-DE')));
    assert.match(txt, /geschätzt/);
    assert.equal(await attr(page, '[data-n2-checkin]', 'data-n2-checkin'), 'none');
    assert.equal(await page.locator('[data-code="N2_CUSTOM_PLAN"]').count(), 1);
    assert.equal(await page.locator('[data-code="N2_NO_ENGINE_PLAN"]').count(), 0);
    await noNetwork(page);
  }, ON());

// ======================================================================= Woche ======================================
await appScenario(id(3, 'Woche: 7 Tage Training (Engine-Plan Mo/Mi/Fr) + Ernährung mit passender Tagesart; gespeicherter Mahlzeitenplan; ein Abrechnungsmodus'),
  nstate({ azmEngine: engine(), mealPlan: { name: 'Test', days: Array.from({ length: 7 }, (_, i) => ({ meals: [{ id: `m${i}`, meal: 'lunch', title: `Gericht ${i}`, items: [] }, { id: `n${i}`, meal: 'dinner', title: 'Suppe', items: [] }] })), shopping: {} } }), '', async ({ page, go }) => {
    await ready(page); await coach(page, go);
    const kinds = await page.locator('[data-n2-days] [data-day]').evaluateAll((els) => els.map((e) => [e.getAttribute('data-kind'), e.getAttribute('data-day-type')]));
    assert.deepEqual(kinds, [['strength_only', 'training'], ['rest', 'rest'], ['strength_only', 'training'], ['rest', 'rest'], ['strength_only', 'training'], ['rest', 'rest'], ['rest', 'rest']]);
    const exp = expected({ training: NE.trainingWeekSummary(WEEK_PLAN), trainingGoal: 'general_fitness', energy: { mode: 'PAL_INCLUDES_TRAINING', pal: NE.palFromActivity(PROF.activity, 3).pal } });
    for (let d = 0; d < 7; d++) assert.match(await page.locator(`[data-n2-days] [data-day="${d}"]`).innerText(), new RegExp(exp.days[d].kcal.toLocaleString('de-DE')));
    assert.equal(await attr(page, '[data-code="N2_WEEK"]', 'data-accounting'), 'PAL_INCLUDES_TRAINING');
    assert.match(await page.locator('[data-code="N2_WEEK"]').innerText(), /nicht zusätzlich gezählt/);
    // Heute: Mahlzeiten aus dem gespeicherten Plan (Index = Wochentag, 0 = Montag).
    const wd = (new Date().getDay() + 6) % 7;
    assert.equal(await attr(page, '[data-n2-today-meals]', 'data-n2-today-meals'), '2');
    assert.match(await page.locator('[data-n2-today-meals]').innerText(), new RegExp(`Gericht ${wd}`));
    assert.equal(await attr(page, '[data-n2-today-training]', 'data-n2-today-training'), [0, 2, 4].includes(wd) ? 'strength_only' : 'rest');
    await shot(page, '01_coach_heute_woche', '[data-code="N2_TODAY"]');
    // Basis-Modus aus den gespeicherten Einstellungen: Trainingsenergie nur aus dem Plan.
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.state.nutrition.engineSettings = { ...S.state.nutrition.engineSettings, mode: 'BASE_PAL_PLUS_TRAINING', basePal: 1.5 }; S.save(); });
    await coach(page, go);
    assert.equal(await attr(page, '[data-code="N2_WEEK"]', 'data-accounting'), 'BASE_PAL_PLUS_TRAINING');
    assert.match(await page.locator('[data-code="N2_WEEK"]').innerText(), /einmal gezählt/);
    await noNetwork(page);
  }, { ...ON(), ...SHOT_CTX });

// ======================================================================= Fortschritt =================================
await appScenario(id(4, 'Gemeinsamer Fortschritt: Gewicht (dokumentiert/berechnet), Leistung, Umsetzung Training/Ernährung; Karte im Tab Fortschritt'),
  nstate({ azmEngine: engine({ exposures: DROP, checkins: FATIGUE }), bodyweight: weightsOf(0).map((w) => ({ date: w.date, kg: w.kg })) }, { log: logOf(2500, 5) }), '', async ({ page, go }) => {
    await ready(page);
    await go('#/progress'); await page.waitForSelector('#view .page, #view h1');
    assert.equal(await page.locator('[data-code="N2_PROGRESS_CARD"]').count(), 0, 'keine Coach-Karte mehr unter Fortschritt');
    await coach(page, go);
    await page.waitForSelector('[data-code="N2_PROGRESS"]');
    const p = page.locator('[data-code="N2_PROGRESS"]');
    // App-Wiegungen sind dokumentiert; die Rate ist daraus berechnet (Engine-Trend), Ziele/Bedarf bleiben geschätzt.
    assert.equal(await p.locator('[data-n2-weight]').getAttribute('data-documented'), '8');
    assert.equal(await p.locator('[data-n2-weight] [data-basis]').getAttribute('data-basis'), 'derived');
    assert.match(await p.locator('[data-n2-weight]').innerText(), /96,0 kg · 0,00 % pro Woche/);
    assert.equal(await p.locator('[data-n2-performance] [data-basis]').getAttribute('data-basis'), 'documented');
    assert.match(await p.innerText(), /geschätzt = Formel/);
    // Umsetzung: 3 dokumentierte Einheiten in 14 Tagen; Plan Mo/Mi/Fr = 6 geplant; 5 Ernährungstage eingetragen.
    const planned = await p.locator('[data-n2-adherence]').innerText();
    assert.match(planned, /3 von 6 geplant/);
    assert.equal(await p.locator('[data-n2-nutrition-days]').getAttribute('data-n2-nutrition-days'), '5');
    assert.equal(await p.locator('[data-n2-fatigue]').getAttribute('data-n2-fatigue'), '2');
    await shot(page, '02_coach_fortschritt', '[data-code="N2_PROGRESS"]');
    await noNetwork(page);
  }, { ...ON(), ...SHOT_CTX });

// ======================================================================= Ziel =======================================
await appScenario(id(5, 'Widersprüchliche gespeicherte Ziele → Hinweis + Angleich-Vorschlag; Ernährungsvorschläge warten (GOAL_FIRST); nach einer Bestätigung beide Einstellungen gesetzt'),
  nstate({ azmEngine: engine({ request: { days: [0, 2, 4], minutes: 60, location: 'gym', home: [], goal: 'hypertrophy', experience: 'intermediate' } }) }, { profile: { ...PROF, goal: 'lose', safety: NONE, rules: 1, at: NOW } }), '', async ({ page, go, sheet, stored }) => {
    await ready(page); await coach(page, go);
    assert.equal(await page.locator('[data-code="N2_GOALS_INCONSISTENT"]').count(), 1);
    assert.equal(await attr(page, '[data-code="N2_GOAL"]', 'data-preview'), '1');
    assert.ok((await proposals(page)).includes('goal_align'));
    assert.equal(await attr(page, '[data-proposal="goal_align"] [data-binding]', 'data-binding'), 'GOAL_MISMATCH_TRAINING');
    assert.equal(await page.locator('[data-proposal="goal_align"] [data-binding]').innerText(), NE.N_TEXTS.GOAL_MISMATCH_TRAINING);
    assert.deepEqual((await suppressed(page)).find((x) => x[0] === 'nutrition_apply_targets'), ['nutrition_apply_targets', 'GOAL_FIRST']);
    // Anderes Ziel wählen = nur Vorschau, nichts gespeichert.
    await page.click('[data-coach-goal="fat_loss"]'); await page.waitForTimeout(150);
    assert.equal(await attr(page, '[data-code="N2_GOAL"]', 'data-goal'), 'fat_loss');
    assert.equal((await stored()).nutrition.profile.goal, 'lose');
    await page.click('[data-coach-goal="muscle_gain"]'); await page.waitForTimeout(150);
    // Feinauswahl innerhalb des Coach-Ziels (Trainingsschwerpunkt/Ernährung) – nur Vorschau bis zur Bestätigung.
    assert.deepEqual(await page.locator('[data-n2-goal-detail="training"] [data-goal-option]').evaluateAll((e) => e.map((x) => x.dataset.goalOption)), ['hypertrophy', 'max_strength']);
    await confirmApply(page, sheet, 'goal_align');
    const s = await stored();
    // Eine Quelle: Ernährungsziel steht im Bedarfsrechner-Profil (gleiche Angabe wie Essen-Tab und Bedarfsrechner).
    assert.equal(s.nutrition.profile.goal, 'gain'); assert.equal(s.nutrition.engineSettings.goal, 'gain'); assert.equal(s.azmEngine.request.goal, 'hypertrophy');
    assert.equal(await attr(page, '[data-n2-msg]', 'data-n2-msg'), 'N2_GOALS_SET');
    await coach(page, go);
    assert.equal(await page.locator('[data-code="N2_GOALS_INCONSISTENT"]').count(), 0);
    assert.ok(!(await proposals(page)).includes('goal_align'));
    // Plan wurde für general_fitness erstellt → Hinweis zum Neu-Erstellen im Training (keine stille Änderung).
    assert.ok((await proposals(page)).includes('training_replan'));
    assert.equal(s.azmEngine.planVersion, 1, 'Trainingsplan unverändert');
    await noNetwork(page);
  }, ON());

// ======================================================================= Ernährung übernehmen ========================
{
  const keep = expected();
  const kcal = Math.round(keep.weekly.kcal / 7);
  const tgt = { kcal, protein: keep.days[0].protein, carbs: 0, fat: keep.days[0].fat, source: 'manual', at: NOW, origin: { kind: 'nutrition_engine', engineVersion: NE.NUTRITION_ENGINE_VERSION, estimated: true, date: localDay(-20), accounting: 'PAL_INCLUDES_TRAINING', goal: 'keep' } };
  await appScenario(id(6, 'Trend-Vorschlag der Ernährungsengine: Abbrechen ändert nichts; nach EINER Bestätigung über den bestehenden Weg übernommen (+100 kcal)'),
    nstate({ bodyweight: weightsOf(-0.5).map((w) => ({ date: w.date, kg: w.kg })) }, { targets: tgt, log: logOf(kcal) }), '', async ({ page, go, sheet, stored }) => {
      await ready(page); await coach(page, go);
      assert.ok((await proposals(page)).includes('nutrition_trend'));
      assert.equal(await attr(page, '[data-proposal="nutrition_trend"]', 'data-source'), 'nutrition');
      assert.equal(await attr(page, '[data-proposal="nutrition_trend"]', 'data-confirm'), '1');
      assert.match(await page.locator('[data-proposal="nutrition_trend"] [data-binding]').innerText(), /erst, wenn du sie bestätigst/);
      await shot(page, '03_coach_vorschlaege', '[data-code="N2_PROPOSALS"]');
      // Dialog öffnen und schließen → nichts geändert.
      await page.locator('[data-proposal="nutrition_trend"] [data-action="n2-apply"]').click();
      await sheet.getByRole('button', { name: 'Bestätigen und übernehmen' }).waitFor();
      await page.evaluate(async () => (await import('/js/ui.js')).closeSheet());
      await page.waitForTimeout(200);
      assert.equal((await stored()).nutrition.engineSettings.adjustment ?? null, null);
      await confirmApply(page, sheet, 'nutrition_trend');
      const s = await stored();
      assert.equal(s.nutrition.engineSettings.adjustment.deltaKcal, 100); assert.equal(s.nutrition.engineSettings.adjustment.confirmed, true);
      const adj = expected({ adjustment: { deltaKcal: 100, confirmed: true } });
      assert.equal(s.nutrition.targets.kcal, Math.round(adj.weekly.kcal / 7));
      assert.equal(await attr(page, '[data-n2-msg]', 'data-n2-msg'), 'ADJUSTMENT_APPLIED');
      await noNetwork(page);
    }, { ...ON(), ...SHOT_CTX });
}

await appScenario(id(7, 'Tagesziele übernehmen: Vorschlag nur nach Bestätigung, Herkunft „nutrition_engine“ (gleicher Weg wie im Essen-Tab)'),
  nstate(), '', async ({ page, go, sheet, stored }) => {
    await ready(page); await coach(page, go);
    assert.ok((await proposals(page)).includes('nutrition_apply_targets'));
    assert.equal(await page.locator('[data-proposal="nutrition_apply_targets"] [data-binding]').innerText(), NE.N_TEXTS.OK_ESTIMATED);
    assert.equal((await stored()).nutrition.targets.source, 'calc');
    await confirmApply(page, sheet, 'nutrition_apply_targets');
    const s = await stored();
    const exp = expected();
    assert.equal(s.nutrition.targets.origin.kind, 'nutrition_engine'); assert.equal(s.nutrition.targets.kcal, Math.round(exp.weekly.kcal / 7));
    assert.equal(s.nutrition.targets.source, 'engine', 'C-178');
    assert.equal(s.nutrition.targets.origin.accounting, 'PAL_INCLUDES_TRAINING');
    await coach(page, go);
    assert.ok(!(await proposals(page)).includes('nutrition_apply_targets'), 'danach kein erneuter Vorschlag');
    await noNetwork(page);
  }, ON());

// ======================================================================= Training + Konflikte ========================
{
  // „Halten“ + dokumentiert steigendes Gewicht (~0,5 %/Woche) → Ernährungsengine schlägt −100 kcal vor (Reduktion).
  const keep = expected({ training: NE.trainingWeekSummary(WEEK_PLAN), trainingGoal: 'general_fitness' });
  const kcal = Math.round(keep.weekly.kcal / 7);
  const tgt = { kcal, protein: keep.days[0].protein, carbs: 0, fat: keep.days[0].fat, source: 'manual', at: NOW, origin: { kind: 'nutrition_engine', estimated: true, date: localDay(-20), accounting: 'PAL_INCLUDES_TRAINING', goal: 'keep' } };
  const st = (o = {}) => nstate({ azmEngine: engine({ exposures: DROP, checkins: FATIGUE, ...o }), bodyweight: weightsOf(0.5).map((w) => ({ date: w.date, kg: w.kg })) },
    { targets: tgt, log: logOf(kcal) });
  await appScenario(id(8, 'Konflikt: Entlastung (Trainingsengine) → Kalorienreduktion dieser Woche zurückgestellt (RECOVERY_NO_DEFICIT, H_DEV); Entlastung nach Bestätigung über commitPlan'),
    st(), '', async ({ page, go, sheet, stored }) => {
      await ready(page); await coach(page, go);
      const ps = await proposals(page);
      assert.ok(ps.includes('training_deload'), ps.join());
      assert.ok(!ps.includes('nutrition_trend'));
      assert.deepEqual((await suppressed(page)).find((x) => x[0] === 'nutrition_trend'), ['nutrition_trend', 'RECOVERY_NO_DEFICIT']);
      assert.match(await attr(page, '[data-proposal="training_deload"] [data-resolved]', 'data-resolved'), /RECOVERY_NO_DEFICIT/);
      assert.equal(await attr(page, '[data-proposal="training_deload"]', 'data-source'), 'training');
      assert.match(await page.locator('[data-proposal="training_deload"] [data-binding]').innerText(), /erst nach deiner Bestätigung/);
      assert.equal((await stored()).azmEngine.planVersion, 1, 'nichts automatisch');
      await confirmApply(page, sheet, 'training_deload');
      const s = (await stored()).azmEngine;
      assert.equal(s.planVersion, 2); assert.equal(s.plan.phase, 'deload'); assert.equal(s.history.at(-1).kind, 'deload');
      assert.equal(await attr(page, '[data-n2-msg]', 'data-n2-msg'), 'N2_DELOAD_APPLIED');
      // Während der Entlastung: weiterhin keine Kalorienreduktion, kein weiterer Entlastungsvorschlag.
      await coach(page, go);
      assert.ok(!(await proposals(page)).includes('training_deload'));
      assert.ok(!(await proposals(page)).includes('nutrition_trend'));
      await noNetwork(page);
    }, ON(TEST_CATALOG));

  await appScenario(id(13, 'Gegenprobe: gleiche Ernährungsdaten ohne Leistungsrückgang/Ermüdung → Kalorienvorschlag sichtbar (Regel greift nur bei Konflikt)'),
    st({ exposures: [], checkins: [] }), '', async ({ page, go }) => {
      await ready(page); await coach(page, go);
      assert.ok((await proposals(page)).includes('nutrition_trend'));
      assert.ok(!(await proposals(page)).includes('training_deload'));
      assert.equal((await suppressed(page)).length, 0);
      assert.match(await page.locator('[data-proposal="nutrition_trend"] strong').innerText(), /→/);
      await noNetwork(page);
    }, ON());

  await appScenario(id(9, 'Übernahme bleibt beim bestehenden Gate: ohne Testbetrieb/Serverautorität wird die Entlastung NICHT angewendet (sichtbarer Grund)'),
    st(), '', async ({ page, go, sheet, stored }) => {
      await ready(page); await coach(page, go);
      await confirmApply(page, sheet, 'training_deload');
      assert.equal((await stored()).azmEngine.planVersion, 1);
      assert.equal(await attr(page, '[data-n2-msg]', 'data-n2-msg'), 'SERVER_AUTHORITY_UNAVAILABLE');
      await noNetwork(page);
    }, ON());
}

// ======================================================================= Safety =====================================
await appScenario(id(10, 'Safety dominiert: Ernährungs-Sicherheitssperre → nur der Sicherheitshinweis, alle anderen Vorschläge zurückgestellt; bestehende Safety-Anzeige'),
  nstate({ azmEngine: engine({ exposures: DROP, checkins: FATIGUE }) }), '', async ({ page, go }) => {
    await ready(page); await seedProfile(page, { ...ALL_NO, 'nutritionAnswers.breastfeeding': 'yes' });
    await go('#/food'); await page.waitForSelector('[data-code="N2_FOOD_PROPOSALS"] [data-proposal="safety_review"]');
    await coach(page, go);
    assert.deepEqual(await proposals(page), ['safety_review']);
    assert.equal(await attr(page, '[data-code="N2_PROPOSALS"]', 'data-dominant'), 'safety');
    assert.equal(await page.locator('[data-proposal="safety_review"] [data-binding]').innerText(), NE.N_TEXTS.SAFETY_BLOCKED);
    assert.equal(await page.locator('[data-action="n2-apply"]').count(), 0, 'nichts übernehmbar');
    const sup = await suppressed(page);
    assert.ok(sup.length >= 1 && sup.every((x) => x[1] === 'SAFETY_DOMINATES'), JSON.stringify(sup));
    assert.match(await page.locator('[data-n2-today-nutrition]').innerText(), /Gesperrt/);
    await page.click('[data-action="n2-safety"]');
    await page.waitForSelector('#sheet [data-code="SAFETY_DISPLAY"]');
    await page.evaluate(async () => (await import('/js/ui.js')).closeSheet()); await page.waitForTimeout(300);
    await shot(page, '04_coach_safety', '[data-code="N2_PROPOSALS"]');
    await noNetwork(page);
  }, { ...ON(), ...SHOT_CTX });

// ======================================================================= Kombination ================================
await appScenario(id(11, 'Kombinierbar mit P7/N1: Engine-Bereiche bleiben, Coach-Karte zusätzlich; Essen-Tab zeigt weiter die Ernährungsengine; keine Seitenfehler'),
  nstate({ azmEngine: engine() }), '', async ({ page, go }) => {
    await ready(page);
    await go('#/home'); await go('#/'); await page.waitForSelector('.hero');
    await page.waitForSelector('.hero');
    await go('#/food'); await page.waitForSelector('#view [data-n1="food"]');
    await go('#/progress'); await page.waitForSelector('#view h1');
    assert.equal(await page.locator('[data-code="AZM_PROGRESSION"], [data-code="N2_PROGRESS_CARD"]').count(), 0);
    await go('#/training'); await page.waitForSelector('[data-code="AZM_TRAINING"]');
    assert.equal(await page.locator('[data-code="AZM_PROGRESSION"]').count(), 0, 'Steigerungen stehen an der Übung, nicht als Liste');
    await coach(page, go);
    assert.equal(await page.locator('[data-code="N2_RULES"] [data-rule]').count(), 6);
    await noNetwork(page);
  }, ON({ p7: { AZM_ENGINE_UI: true, AZM_TEST_CATALOG: true }, n1: { NUTRITION_ENGINE_UI: true } }));

await appScenario(id(12, 'Deterministisch: gleiche Daten → gleiche Vorschläge und Übersicht nach Neuladen; ohne Bestätigung keine Änderung am Zustand'),
  nstate({ azmEngine: engine({ exposures: DROP, checkins: FATIGUE }) }), '', async ({ page, go, reload, stored }) => {
    await ready(page); await coach(page, go);
    const before = await stored();
    const a = [await proposals(page), await suppressed(page), await page.locator('[data-n2-days]').innerText()];
    await reload(); await ready(page); await coach(page, go);
    const b = [await proposals(page), await suppressed(page), await page.locator('[data-n2-days]').innerText()];
    assert.deepEqual(a, b);
    const after = await stored();
    assert.deepEqual(after.azmEngine, before.azmEngine); assert.deepEqual(after.nutrition, before.nutrition);
    await noNetwork(page);
  }, ON());

// ======================================================================= AZM 2.0: Bedienwege + eine Quelle ===========
/** Zustand im Seitenkontext ändern (gleiche Store-Instanz wie die App) und speichern. */
const patchState = (page, src, arg) => page.evaluate(async ([c, a]) => { const S = await import('/js/store.js'); (new Function('s', 'a', c))(S.state, a); S.save(); }, [src, arg ?? null]);
{
  const slots = [0, 2, 4].map((d) => ({ slotId: `azm-d${d}`, weekday: d, localStart: '18:00', budgetMinutes: 90, budgetKind: 'flexible', allowedBlocks: ['strength', 'cardio'], confirmed: true }));
  const w = TE.buildConcurrentWeekPlan({ ...REQ, planRevision: 'plan-1', cardio: { preference: 'included', priority: 'strength', intent: 'moderate', mainMinutes: 20, baselineSource: 'user_chosen', slots } }, SIM);
  assert.equal(w.ok, true, w.code);
  const cardioPlan = JSON.parse(JSON.stringify({ ...WEEK_PLAN, cardio: { preference: 'included', mainMinutes: 20, intent: 'moderate', budget: 90, progressionOptIn: false, modality: w.modality, blocks: w.cardioBlocks, slots: w.slots, days: w.days, appliedProposalIds: [] } }));
  const ended = { id: 's9', start: NOW - 2 * 3600e3, end: NOW - 3600e3, dayId: 'd1', name: 'Brust', entries: [] };
  await appScenario(id(14, 'C-150 Erfassen im Coach: Check-in nach der Einheit (Ermüdung/Beschwerden/Anstrengung) und Ausdauer-Protokoll über die Dialoge der Trainingsengine'),
    nstate({ azmEngine: engine({ plan: cardioPlan }), sessions: [ended] }), '', async ({ page, go, sheet, stored }) => {
      await ready(page); await coach(page, go);
      assert.equal(await page.locator('[data-code="N2_LOG"]').count(), 1);
      await page.locator('[data-n2-post="app-s9"] [data-action="n2-post-open"]').click();
      await page.waitForSelector('[data-dialog="azm-post"]');
      for (const [f, v] of [['recoveryConcern', 'unusual_fatigue'], ['affectsTraining', 'true'], ['scope', 'general'], ['symptomStatus', 'explicit_none']]) await sheet.locator(`[data-field="${f}"] [data-value="${v}"]`).click();
      await sheet.locator('[data-field="sessionRpe"] [data-value="7"]').click();
      await sheet.locator('[data-action="azm-post-save"]').click();
      await page.waitForSelector('[data-n2-msg="POST_CHECKIN_SAVED"]');
      const c = (await stored()).azmEngine.checkins.find((k) => k.phase === 'post');
      assert.deepEqual([c.sessionId, c.recoveryConcern, c.symptomStatus, c.sessionRpe.value], ['app-s9', 'unusual_fatigue', 'explicit_none', 7]);
      assert.equal(await page.locator('[data-n2-post="app-s9"]').count(), 0, 'erledigt');
      // Ausdauer-Protokoll (C-164) aus dem Coach.
      assert.equal(await page.locator('[data-n2-cardio]').count(), 3);
      await page.locator('[data-action="n2-cardio-log"]').first().click();
      await page.waitForSelector('[data-dialog="azm-cardio-log"]');
      await sheet.locator('[data-f="date"]').fill(localDay(-1));
      await sheet.locator('[data-f="start"]').fill('07:00');
      await sheet.locator('[data-f="talk"]').selectOption('talk_not_sing');
      await sheet.locator('[data-action="azm-cardio-log-save"]').click();
      await page.waitForSelector('[data-n2-msg="CARDIO_LOG_SAVED"]');
      assert.equal((await stored()).azmEngine.cardioLogs.length, 1);
      assert.equal(await attr(page, '[data-n2-cardio-logs]', 'data-n2-cardio-logs'), '1');
      assert.equal((await stored()).azmEngine.planVersion, 1, 'Erfassen ändert den Plan nicht');
      await noNetwork(page);
    }, ON(TEST_CATALOG));
}

{
  const st = () => nstate({ azmEngine: engine({ exposures: DROP, checkins: FATIGUE }) });
  await appScenario(id(15, 'C-150/C-174 Entlastung im Coach übernehmen → nach 7 Tagen Vorschlag „Entlastungswoche beenden“ → Bestätigung → phase_end, regulärer Plan ohne gespeicherten Doppelplan'),
    st(), '', async ({ page, go, sheet, stored }) => {
      await ready(page); await coach(page, go);
      await confirmApply(page, sheet, 'training_deload');
      let s = (await stored()).azmEngine;
      assert.equal(s.plan.phase, 'deload'); assert.ok(!s.plan.basePlan); assert.equal(s.plan.phaseRestore.sessions.length, 3); assert.equal(s.plan.phaseDurationDays, 7);
      const deloadSets = s.plan.sessions.reduce((n, x) => n + x.exercises.reduce((m, e) => m + e.sets, 0), 0);
      await coach(page, go);
      assert.ok(!(await proposals(page)).includes('training_phase_end'), 'vor Ablauf kein Vorschlag');
      assert.equal(await page.locator('[data-n2-phase="deload"]').count(), 1, 'Beenden trotzdem erreichbar');
      await patchState(page, "const d = new Date(Date.now() - 7 * 864e5); s.azmEngine.plan.phaseStartedOn = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;");
      await coach(page, go);
      assert.ok((await proposals(page)).includes('training_phase_end'));
      await confirmApply(page, sheet, 'training_phase_end');
      s = (await stored()).azmEngine;
      assert.equal(s.planVersion, 3); assert.equal(s.history.at(-1).kind, 'phase_end'); assert.ok(!s.plan.phase); assert.equal(s.plan.phaseEnded, 'deload');
      assert.ok(!s.plan.phaseRestore && !s.plan.basePlan);
      assert.deepEqual(s.plan.sessions.map((x) => x.exercises.map((e) => e.sets)), WEEK_PLAN.sessions.map((x) => x.exercises.map((e) => e.sets)), 'Sätze wie im regulären Plan');
      assert.ok(s.plan.sessions.reduce((n, x) => n + x.exercises.reduce((m, e) => m + e.sets, 0), 0) > deloadSets);
      assert.equal(await attr(page, '[data-n2-msg]', 'data-n2-msg'), 'N2_PHASE_END_APPLIED');
      await noNetwork(page);
    }, ON(TEST_CATALOG));
}

await appScenario(id(16, 'Eine Quelle: Ziel aus dem Bedarfsrechner in Essen-Tab, Training und Coach gleich; Änderung im Profil („ändern“); Gewichtsgrundlage sichtbar'),
  nstate({ bodyweight: [{ date: localDay(0), kg: 93.4 }] }, { profile: { ...PROF, goal: 'keep', safety: NONE, rules: 1, at: NOW - 10 * 864e5 } }), '', async ({ page, go, sheet, stored }) => {
    await ready(page);
    await go('#/food'); await page.waitForSelector('#view [data-n1="food"] [data-code="N1_SUMMARY"]');
    await page.click('[data-action="n1-details"]'); await page.waitForSelector('#view [data-n1="food"] [data-code="N1_TARGETS"]');
    assert.equal(await attr(page, '[data-n1-goal]', 'data-n1-goal'), 'keep');
    assert.equal(await attr(page, '[data-n1-goal]', 'data-goal-source'), 'profile');
    assert.equal(await page.locator('[data-code="N1_TARGETS"] [data-goal]').count(), 0, 'keine zweite Zieleingabe');
    assert.equal(await attr(page, '[data-n1-basis]', 'data-n1-basis'), 'differs');
    assert.deepEqual(await page.locator('[data-meals]').evaluateAll((e) => e.map((x) => x.dataset.meals)), ['3', '4', '5']);
    await go('#/settings'); await page.waitForSelector('[data-code="AZM_PROFILE_PLAN"]');
    if (await page.locator('[data-action="azm-profile-more"]').count()) await page.click('[data-action="azm-profile-more"]');
    await page.waitForSelector('[data-code="AZM_REQUEST"]');
    assert.equal(await page.locator('[data-code="AZM_REQUEST"] [data-goal]').count(), 0);
    assert.equal(await page.locator('[data-action="azm-goal-change"]').getAttribute('href'), '#/settings');
    // Ziel ändern im Profil (Beta 14.12.), gleiche Zielkarte wie im Coach; eingeklappt bis „Mehr anzeigen“ (Beta 15.12.)
    await page.waitForSelector('[data-code="N2_PROFILE_GOAL"][data-collapsed="1"]');
    await page.click('[data-action="n2-goal-more"]'); await page.waitForSelector('[data-code="N2_PROFILE_GOAL"] [data-coach-goal]');
    await coach(page, go);
    assert.equal(await attr(page, '[data-n2-ngoal]', 'data-n2-ngoal'), 'keep');
    assert.equal(await attr(page, '[data-n2-weight-basis]', 'data-n2-weight-basis'), 'differs');
    await page.click('[data-coach-goal="fat_loss"]'); await page.waitForTimeout(150);
    await page.click('[data-n2-goal-detail="nutrition"] [data-goal-option="lose"]'); await page.waitForTimeout(150);
    await confirmApply(page, sheet, 'goal_align');
    const s = await stored();
    assert.equal(s.nutrition.profile.goal, 'lose'); assert.equal(s.azmEngine.request.goal, 'general_fitness');
    await go('#/food'); await page.waitForSelector('[data-n1-goal]');
    assert.equal(await attr(page, '[data-n1-goal]', 'data-n1-goal'), 'lose');
    await noNetwork(page);
  }, ON({ p7: { AZM_ENGINE_UI: true, AZM_TEST_CATALOG: true }, n1: { NUTRITION_ENGINE_UI: true } }));

process.exit(await finish() ? 1 : 0);
