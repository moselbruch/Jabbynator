// P0.2 – Asynchrone Ergebnisübernahme (Ernährungsplan, Rezept, Trainingsplan) und Ernährungs-Warncheck in der ECHTEN
// App (Chromium). Schalter nur über Testfassungen (js/p02-dev-config.js bzw. js/safety-dev-config.js); App-Dateien
// bleiben false. Synthetische Daten, kein Netz, keine KI (functions.invoke ist eine steuerbare Attrappe).
import assert from 'node:assert/strict';
import { appScenario as runScenario, baseState, finish } from './app-harness.mjs';

const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const appScenario = (name, ...a) => (ONLY && !ONLY.test(name) ? Promise.resolve() : runScenario(name, ...a));
const id = (n, t) => `[P02-UI-${String(n).padStart(2, '0')}] ${t}`;
const TX = { p02: { NUTRITION_CHECK_TRANSMIT: true } };

const PROF = { sex: 'm', age: 34, height: 182, weight: 96, activity: 'light', sessions: 4, goal: 'lose' };
const NOW = Date.now();
const NONE = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmedAt: NOW };
const MEAL = { id: 'm1', meal: 'lunch', title: 'Omelett', prep: 'Eier verquirlen', items: [{ name: 'Eier', grams: 120, kcal: 180, protein: 15, carbs: 1, fat: 12 }] };
const plan = () => ({ name: 'Alter Plan', summary: '', shopping: {}, createdAt: 1, days: Array.from({ length: 7 }, (_, i) => ({ meals: [{ ...MEAL, id: `m${i + 1}` }] })) });
const nstate = (over = {}) => baseState({ nutrition: { profile: { ...PROF, safety: NONE, rules: 1, at: NOW }, targets: { kcal: 2400, protein: 190, carbs: 230, fat: 75, source: 'calc' }, log: [], favorites: [] }, mealPlan: plan(), ...over });
const NEW_PLAN = { name: 'Neuer Plan', summary: '', days: [{ weekday: 'Montag', meals: [{ meal: 'lunch', title: 'Reis', prep: '', items: [{ name: 'Reis', grams: 100 }] }] }] };
const RECIPE = { minutes: 10, tools: ['Pfanne'], steps: ['Braten'], tips: '' };

const run = (page) => page.evaluate(async () => { const M = await import('/js/mealplan.js'); M.runWizard(); await new Promise((x) => setTimeout(x, 200)); });
const tap = async (page, label) => { await page.locator('#sheet button', { hasText: label }).first().click(); await page.waitForTimeout(120); };
const wizardToEnd = async (page) => { await run(page); await tap(page, 'Ja, stimmt'); await tap(page, 'Nein'); await tap(page, 'Ich esse alles'); await tap(page, '4 Mahlzeiten'); await tap(page, 'Normal'); };
/** functions.invoke: Antworten erst nach window.__release(); zählt Aufrufe und Körper. @param {any} data */
const deferInvoke = (page, data) => page.evaluate(async (d) => {
  const C = await import('/js/cloud.js');
  window.__pending = [];
  window.__release = () => { for (const r of window.__pending.splice(0)) r(); };
  C.client.functions.invoke = (name, o) => { window.__fnCalls.push(name); (window.__fnBodies = window.__fnBodies || []).push(JSON.stringify(o && o.body));
    return new Promise((res) => window.__pending.push(() => res({ data: JSON.parse(JSON.stringify(d)), error: null }))); };
}, data);
const release = async (page) => { await page.evaluate(() => window.__release()); await page.waitForTimeout(250); };
const calls = (page) => page.evaluate(() => [...(window.__fnCalls || [])]);
const bodies = (page) => page.evaluate(() => (window.__fnBodies || []).map((b) => JSON.parse(b)));
const toasts = (page) => page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | '));
const st = (page) => page.evaluate(async () => JSON.parse(JSON.stringify((await import('/js/store.js')).state)));

// ======================================================================= A: Ernährungs-Warncheck =======================
await appScenario(id(1, 'Schalter aus (Standard): kein Warncheck, Anfrage ohne check (unverändert)'), nstate(), '#/food', async ({ page }) => {
  await deferInvoke(page, NEW_PLAN);
  await wizardToEnd(page); await tap(page, 'Plan erstellen');
  assert.equal(await page.locator('#sheet [data-code="NUTRITION_CHECK"]').count(), 0);
  assert.deepEqual(await calls(page), ['generate-plan']);
  assert.equal('check' in (await bodies(page))[0], false);
  await release(page);
});

await appScenario(id(2, 'Warncheck: vier Fragen ohne Vorauswahl, Weiter erst bei allen Antworten; vier „Nein“ → genau vier Felder im check'), nstate(), '#/food', async ({ page }) => {
  await deferInvoke(page, NEW_PLAN);
  await wizardToEnd(page); await tap(page, 'Plan erstellen');
  const c = page.locator('#sheet [data-code="NUTRITION_CHECK"]');
  await c.waitFor();
  assert.equal(await c.locator('[data-field]').count(), 4);
  assert.equal(await c.locator('.chip.sel').count(), 0, 'keine Vorauswahl');
  assert.equal(await page.locator('#sheet [data-code="NUTRITION_CHECK_SUBMIT"]').isDisabled(), true);
  for (const f of ['emergencySigns', 'urgentSigns', 'newPainOrAcuteIllness']) await c.locator(`[data-field="${f}"] [data-value="no"]`).click();
  assert.equal(await page.locator('#sheet [data-code="NUTRITION_CHECK_SUBMIT"]').isDisabled(), true, 'drei von vier → noch gesperrt');
  assert.deepEqual(await calls(page), []);
  await c.locator('[data-field="newRestrictionOrHealthChange"] [data-value="no"]').click();
  await page.locator('#sheet [data-code="NUTRITION_CHECK_SUBMIT"]').click(); await page.waitForTimeout(200);
  assert.deepEqual(await calls(page), ['generate-plan']);
  const b = (await bodies(page))[0];
  assert.deepEqual(b.check, { emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' });
  for (const k of ['checkId', 'capturedAt', 'sessionId', 'action']) assert.equal(JSON.stringify(b).includes(k), false, k);
  await release(page);
  assert.equal((await st(page)).mealPlan.name, 'Alter Plan', 'Ersetzen erst nach Bestätigung');
  await tap(page, 'Ersetzen');
  assert.equal((await st(page)).mealPlan.name, 'Neuer Plan');
}, TX);

await appScenario(id(3, 'Warncheck: „Ja“ bei Dringend wirkt sofort (Anzeige mit Vorrang, lokal aufbewahrt), keine Anfrage'), nstate(), '#/food', async ({ page }) => {
  await deferInvoke(page, NEW_PLAN);
  await wizardToEnd(page); await tap(page, 'Plan erstellen');
  await page.locator('#sheet [data-field="urgentSigns"] [data-value="yes"]').click(); await page.waitForTimeout(200);
  assert.ok(await page.locator('#sheet [role="alert"]').count() > 0, 'Akutanzeige');
  assert.deepEqual(await calls(page), []);
  const w = (await st(page)).safetyWarnings;
  assert.ok(w.some((x) => x.reasonCodes.includes('URGENT_REPORTED') && x.source === 'nutrition.check.meal_plan'));
  assert.equal(JSON.stringify(w).includes('"urgentSigns"'), false, 'keine Antworten in der Aufbewahrung');
}, TX);

await appScenario(id(4, 'Warncheck: neue Einschränkung oder „Weiß ich nicht“ → keine Anfrage, Klärungshinweis'), nstate(), '#/food', async ({ page }) => {
  await deferInvoke(page, NEW_PLAN);
  for (const [field, value, code] of [['newRestrictionOrHealthChange', 'yes', 'SAFETY_CHANGED'], ['urgentSigns', 'unknown', 'CHECK_WARNING_UNCLEAR']]) {
    await wizardToEnd(page); await tap(page, 'Plan erstellen');
    const c = page.locator('#sheet [data-code="NUTRITION_CHECK"]');
    for (const f of ['emergencySigns', 'urgentSigns', 'newPainOrAcuteIllness', 'newRestrictionOrHealthChange']) await c.locator(`[data-field="${f}"] [data-value="${f === field ? value : 'no'}"]`).click();
    await page.locator('#sheet [data-code="NUTRITION_CHECK_SUBMIT"]').click(); await page.waitForTimeout(150);
    assert.equal(await page.locator('#sheet [data-code="NUTRITION_CHECK_STOP"]').getAttribute('data-nutrition-code'), code);
  }
  assert.deepEqual(await calls(page), []);
}, TX);

await appScenario(id(5, 'Warncheck abgebrochen (Dialog geschlossen) → keine Anfrage'), nstate(), '#/food', async ({ page }) => {
  await deferInvoke(page, NEW_PLAN);
  await wizardToEnd(page); await tap(page, 'Plan erstellen');
  await page.locator('#sheet [data-code="NUTRITION_CHECK"]').waitFor();
  await page.evaluate(async () => (await import('/js/ui.js')).closeSheet());
  await page.waitForTimeout(150);
  assert.deepEqual(await calls(page), []);
}, TX);

// ======================================================================= B: asynchrone Übernahme =======================
await appScenario(id(6, 'Kontowechsel während der Anfrage: Ergebnis verworfen, weder neues noch altes Konto verändert'), nstate(), '#/food', async ({ page }) => {
  await deferInvoke(page, NEW_PLAN);
  await wizardToEnd(page); await tap(page, 'Plan erstellen');
  await page.evaluate(async () => { const S = await import('/js/store.js'); S.useAccount('anderes-konto'); });
  await release(page);
  assert.equal((await st(page)).mealPlan ?? null, null, 'neues Konto ohne Plan');
  assert.match(await toasts(page), /nicht übernommen/);
  await page.evaluate(async () => { const S = await import('/js/store.js'); S.useAccount('ui-app-user'); });
  assert.equal((await st(page)).mealPlan.name, 'Alter Plan');
});

await appScenario(id(7, 'Neue Warnung während der Anfrage: Ergebnis verworfen'), nstate(), '#/food', async ({ page }) => {
  await deferInvoke(page, NEW_PLAN);
  await wizardToEnd(page); await tap(page, 'Plan erstellen');
  await page.evaluate(async () => { const S = await import('/js/store.js'); const SG = await import('/js/safety-gate.js');
    SG.retainNutritionCheck(S.state, { source: 'test', check: { schemaVersion: 3, checkId: 'x', emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'yes', newRestrictionOrHealthChange: 'no' } }); S.save(); });
  await release(page);
  assert.equal((await st(page)).mealPlan.name, 'Alter Plan');
  assert.match(await toasts(page), /Sicherheitsangaben/);
});

await appScenario(id(8, 'Veralteter Bestätigungsdialog: Warnung nach Anzeige von „Plan ersetzen?“ → Ersetzen übernimmt nichts; geänderter Plan ebenso'), nstate(), '#/food', async ({ page }) => {
  await deferInvoke(page, NEW_PLAN);
  await wizardToEnd(page); await tap(page, 'Plan erstellen'); await release(page);
  assert.match(await page.locator('#sheet').innerText(), /Plan ersetzen/);
  await page.evaluate(async () => { const S = await import('/js/store.js'); const SG = await import('/js/safety-gate.js');
    SG.retainNutritionCheck(S.state, { source: 'test', check: { schemaVersion: 3, checkId: 'y', emergencySigns: 'no', urgentSigns: 'yes', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' } }); S.save(); });
  await tap(page, 'Ersetzen');
  assert.equal((await st(page)).mealPlan.name, 'Alter Plan');
});

await appScenario(id(9, 'Plan während offenem Bestätigungsdialog anderswo geändert → nicht überschrieben'), nstate(), '#/food', async ({ page }) => {
  await deferInvoke(page, NEW_PLAN);
  await wizardToEnd(page); await tap(page, 'Plan erstellen'); await release(page);
  await page.evaluate(async () => { const S = await import('/js/store.js'); S.adopt({ ...S.state, mealPlan: { ...S.state.mealPlan, name: 'Vom anderen Gerät' } }); });
  await tap(page, 'Ersetzen');
  assert.equal((await st(page)).mealPlan.name, 'Vom anderen Gerät');
  assert.match(await toasts(page), /inzwischen geändert/);
});

await appScenario(id(10, 'Doppelanfrage: zweiter Start während laufender Anfrage wird abgewiesen (ein Aufruf)'), nstate(), '#/food', async ({ page }) => {
  await deferInvoke(page, RECIPE);
  await page.evaluate(async () => { const M = await import('/js/mealplan.js'); const S = await import('/js/store.js'); const m = S.state.mealPlan.days[0].meals[0];
    M._loadRecipe(m, 0, true); await new Promise((x) => setTimeout(x, 50)); M._loadRecipe(m, 0, true); await new Promise((x) => setTimeout(x, 50)); });
  assert.deepEqual(await calls(page), ['generate-plan']);
  assert.match(await toasts(page), /schon erstellt/);
  await release(page);
  assert.equal((await st(page)).mealPlan.days[0].meals[0].recipe.steps[0], 'Braten');
});

await appScenario(id(11, 'Rezept: Plan während der Anfrage ersetzt → Anleitung nicht gespeichert; Abmelden während Anfrage → verworfen'), nstate(), '#/food', async ({ page }) => {
  await deferInvoke(page, RECIPE);
  await page.evaluate(async () => { const M = await import('/js/mealplan.js'); const S = await import('/js/store.js'); M._loadRecipe(S.state.mealPlan.days[0].meals[0], 0, true); });
  await page.waitForTimeout(100);
  await page.evaluate(async () => { const M = await import('/js/mealplan.js'); M._applyData({ name: 'Ersatz', days: [{ weekday: 'Montag', meals: [{ meal: 'lunch', title: 'Omelett', items: [] }] }] }); });
  await release(page);
  const s = await st(page);
  assert.equal(s.mealPlan.name, 'Ersatz'); assert.equal(JSON.stringify(s.mealPlan).includes('Braten'), false);
  await page.evaluate(async () => { const M = await import('/js/mealplan.js'); const S = await import('/js/store.js'); M._loadRecipe(S.state.mealPlan.days[0].meals[0], 0, true); });
  await page.waitForTimeout(100);
  await page.evaluate(async () => { const S = await import('/js/store.js'); S.useAccount(null); });
  await release(page);
  assert.equal(JSON.stringify(await st(page)).includes('Braten'), false);
});

await appScenario(id(12, 'Trainingsplan: Antwort nach Kontowechsel verworfen, keine Vorschau'), baseState(), '#/plan', async ({ page }) => {
  const DATA = { name: 'KI', summary: '', tips: '', days: ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'].map((weekday, i) => ({ weekday, rest: i !== 0, name: i ? 'Ruhetag' : 'Ganzkörper', exercises: i ? [] : [{ name: 'Liegestütze', type: 'reps', targets: ['12', '12', '12'], rest_seconds: 90, note: '' }] })) };
  await deferInvoke(page, DATA);
  const A = { sex: 'm', age: 'adult', goal: 'muscle', focus: 'balanced', level: 'beginner', days: ['Montag'], minutes: 45, equipment: 'bodyweight', cardio: 'none', pains: [], extra: '' };
  await page.evaluate(async (a) => { const P = await import('/js/aiplan.js'); P._generate(a); }, A);
  await page.waitForTimeout(150);
  await page.evaluate(async () => { const S = await import('/js/store.js'); S.useAccount('anderes-konto'); });
  await release(page);
  assert.match(await toasts(page), /nicht übernommen/);
  assert.equal(await page.locator('#sheet button', { hasText: 'Plan übernehmen' }).count(), 0);
});

// ======================================================================= C: Revisionssync in der App ===================
await appScenario(id(13, 'SERVER_SYNC_V2: Speichern synchronisiert per sync_put mit Revision, kein upsert (kein Last-write-wins); Konflikt wird zusammengeführt'), nstate(), '#/food', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const C = await import('/js/cloud.js'); const S = await import('/js/store.js');
    const srv = { row: { data: { ...S.state, sessions: [...S.state.sessions, { id: 'remote-s', start: 5, end: 6, entries: [] }], updatedAt: 1 }, revision: 4, epoch: 0 } };
    window.__upserts = []; const rpcs = [];
    C.client.rpc = async (name, a) => {
      rpcs.push({ name, base: a && a.p_base_revision });
      if (name === 'sync_get') return { data: { exists: true, data: srv.row.data, revision: srv.row.revision, epoch: 0 }, error: null };
      if (name === 'sync_put') {
        if (a.p_base_revision !== srv.row.revision) return { data: { ok: false, code: 'CONFLICT', revision: srv.row.revision, epoch: 0, data: srv.row.data }, error: null };
        srv.row = { data: a.p_data, revision: srv.row.revision + 1, epoch: 0 }; return { data: { ok: true, revision: srv.row.revision, epoch: 0 }, error: null };
      }
      return { data: null, error: { message: 'x' } };
    };
    localStorage.setItem('azm.sync.v2.ui-app-user', JSON.stringify({ revision: 2, epoch: 0 })); // veraltet
    S.state.settings.marker = 'lokal'; S.save({ silent: true });
    await C.push();
    return { rpcs, upserts: window.__upserts.length, srvSessions: srv.row.data.sessions.map((x) => x.id), marker: srv.row.data.settings.marker, rev: srv.row.revision,
      meta: JSON.parse(localStorage.getItem('azm.sync.v2.ui-app-user')), err: C.status.error };
  });
  assert.equal(r.upserts, 0, 'kein upsert');
  assert.deepEqual(r.rpcs.map((x) => [x.name, x.base]), [['sync_put', 2], ['sync_put', 4]]);
  assert.ok(r.srvSessions.includes('remote-s'), 'Serverstand nicht überschrieben (zusammengeführt)');
  assert.equal(r.marker, 'lokal'); assert.equal(r.rev, 5); assert.deepEqual(r.meta, { revision: 5, epoch: 0 }); assert.equal(r.err, null);
}, { p02: { SERVER_SYNC_V2: true } });

const failed = await finish();
process.exit(failed ? 1 : 0);
