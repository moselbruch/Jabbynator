// Boxtraining in der echten App (Chromium, Produktivschalter für die Engine): Fragen beim ersten Mal, Uhr mit Pause/Weiter,
// Töne/Ansagen, Neuladen, Auswertung, Essen-Tab, Belastungshinweis, Sicherheitssperre. Zeit läuft über page.clock.
import assert from 'node:assert/strict';
import { appScenario, baseState, finish, USER } from './app-harness.mjs';

const P7 = { p7: { AZM_ENGINE_UI: true }, n1: { NUTRITION_ENGINE_UI: true }, integration: true };
const EMERGENCY = { schemaVersion: 3, checkId: 'fx-emergency', emergencySigns: 'yes', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' };
const PHONE = { ...P7, ctxOptions: { viewport: { width: 375, height: 812 }, hasTouch: true } };
const spy = (page) => page.evaluate(() => {
  window.__said = []; window.__osc = 0;
  window.speechSynthesis.speak = (u) => { window.__said.push(u.text); };
  const o = AudioContext.prototype.createOscillator; AudioContext.prototype.createOscillator = function () { window.__osc++; return o.call(this); };
});
const osc = (page) => page.evaluate(() => window.__osc);
/** Fragen beantworten: Antworten je Feld; null = überspringen. */
async function answer(sheet, a) {
  for (const [f, v] of a) {
    await sheet.locator(`[data-field="${f}"]`).waitFor();
    await (v === null ? sheet.locator('[data-action="box-skip"]') : sheet.locator(`[data-field="${f}"] [data-value="${v}"]`)).click();
  }
}
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
const phase = (page) => page.locator('[data-code="BOX_CLOCK"]').getAttribute('data-phase');
const weight = { bodyweight: [{ date: '2026-12-01', kg: 80 }] };

await appScenario('[BOX-UI-01] Erstes Boxtraining: Fragen einzeln, Uhr, Pause, Weiter, Neuladen, Auswertung, Essen, Hinweis an der Schulterübung',
  baseState({ sessions: [], ...weight, exercises: { sh: { id: 'sh', name: 'Seitheben', type: 'weight', step: 1, rest: 60 } }, days: [{ id: 'd1', name: 'Schultern', rest: false, items: [{ exId: 'sh', targets: [10, 10] }] }] }), '#/training',
  async ({ page, view, sheet, go, stored, reload }) => {
    await page.clock.install(); await spy(page);
    await view.locator('[data-action="box-open"]').click();
    await shot(page, 'q');
    await answer(sheet, [['bag', 'true'], ['partner', 'false'], ['gloves', 'true'], ['rope', null], ['level', 'some']]);
    await sheet.locator('[data-dialog="box-setup"]').waitFor();
    assert.deepEqual((await stored()).settings.box.gear, ['bag', 'gloves']);
    assert.match(await sheet.locator('[data-code="BOX_KINDS"]').innerText(), /Sandsack/);
    assert.equal(await sheet.locator('[data-toggle="partner"]').count(), 0);
    await sheet.locator('[data-value="hiit"]').click();
    assert.equal(await sheet.locator('[data-box-program] .sel').getAttribute('data-value'), 'cond', 'HIIT ohne Sicherheitsprofil gesperrt');
    await sheet.locator('[data-value="begin"]').click();
    await shot(page, 'setup');
    await sheet.locator('[data-action="box-tech"]').click();
    await sheet.locator('[data-tech="cross"] summary').click();
    assert.match(await sheet.locator('[data-tech="cross"] ol').innerText(), /Ferse dreht/); await shot(page, 'tech');
    assert.equal(await sheet.locator('.box-tech summary [data-art] svg').count(), 10, 'jede Erklärung mit Piktogramm');
    assert.ok(await sheet.locator('[data-tech="cross"] .box-tech-body [data-art="cross"] svg').isVisible(), 'großes Bild in der geöffneten Erklärung');
    await sheet.locator('[data-action="box-tech-back"]').click();
    await sheet.locator('[data-action="box-start"]').click();
    await page.clock.runFor(300);
    assert.equal(await phase(page), 'ready');
    await page.clock.runFor(10000); assert.equal(await phase(page), 'warmup');
    await view.locator('[data-action="box-next"]').click(); assert.equal(await phase(page), 'rest');
    const before = await osc(page);
    await page.clock.runFor(15500); assert.equal(await phase(page), 'round');
    assert.ok(await osc(page) > before + 5, 'Glocke zum Rundenstart');
    await page.clock.runFor(40000);
    assert.ok((await page.evaluate(() => window.__said)).some((x) => /Jab/.test(x)), 'Kombination angesagt');
    await shot(page, 'round');
    await view.locator('[data-action="box-pause"]').click();
    const t0 = await view.locator('[data-code="BOX_TIME"]').innerText();
    await page.clock.runFor(60000);
    assert.equal(await view.locator('[data-code="BOX_TIME"]').innerText(), t0, 'Pause hält die Uhr an');
    assert.ok((await stored()).active.pausedAt);
    await view.locator('[data-action="box-tech"]').click(); await sheet.locator('[data-code="BOX_TECH"]').waitFor(); await sheet.getByRole('button', { name: 'Schließen' }).click();
    await view.locator('[data-action="box-resume"]').click();
    await page.clock.runFor(1000); assert.match(await view.locator('[data-code="BOX_TIME"]').innerText(), /^[23]$/);
    await page.clock.runFor(4000); assert.match(await view.locator('[data-code="BOX_TIME"]').innerText(), /^1:/);
    // Runde 1 zu Ende, Pause, Runde 2
    await page.clock.runFor(100000); assert.equal(await phase(page), 'rest'); assert.equal(await view.locator('[data-code="BOX_TIP"]').count(), 1); await shot(page, 'rest');
    assert.equal(await view.locator('[data-code="BOX_TIP"] [data-art] svg').count(), 1, 'Pausentipp mit Piktogramm');
    await page.clock.runFor(45000); assert.equal(await phase(page), 'round');
    // Neuladen: angehalten, nichts verloren
    await reload(); await page.clock.runFor(500);
    assert.equal(await view.locator('[data-action="box-resume"]').count(), 1);
    assert.equal(await view.locator('[data-code="BOX_CLOCK"]').getAttribute('data-n'), '2');
    await view.locator('[data-action="box-resume"]').click(); await page.clock.runFor(4000);
    await page.clock.runFor(130000);
    await view.locator('[data-action="box-next"]').click(); // Pause überspringen
    await page.clock.runFor(125000); assert.equal(await phase(page), 'cooldown');
    await page.clock.runFor(190000);
    await view.locator('[data-code="BOX_DONE"]').waitFor(); await shot(page, 'done');
    await view.locator('[data-action="box-save"]').click();
    await sheet.locator('[data-effort="7"]').click(); await shot(page, 'effort');
    await sheet.getByText('Speichern und beenden').click(); await page.clock.runFor(500);
    await sheet.locator('[data-dialog="azm-post-steps"]').waitFor();
    assert.equal(await sheet.locator('[data-step]').innerText(), 'Frage 1 von 3', 'Anstrengung nicht noch einmal');
    await sheet.locator('[data-action="azm-post-steps-skip"]').click(); await page.clock.runFor(500);
    const sum = await sheet.locator('[data-code="BOX_SUMMARY"]').innerText();
    assert.match(sum, /3\s*Runden/); assert.match(sum, /7\/10/); assert.match(sum, /kcal/); await shot(page, 'summary');
    const e = (await stored()).sessions[0].entries[0];
    assert.equal(e.box.rounds, 3); assert.equal(e.cardio.done, true); assert.ok(e.box.kcal > 0);
    await sheet.getByText('Fertig').click();
    await go('#/food'); await page.clock.runFor(300);
    assert.match(await view.locator('[data-code="BOX_FOOD"]').innerText(), /ca\. \d+ kcal/); await shot(page, 'food');
    // Danach nur noch im Profil änderbar
    await go('#/settings'); await page.clock.runFor(300);
    await view.locator('[data-action="box-profile"]').click(); await view.locator('[data-toggle="rope"]').click();
    assert.deepEqual((await stored()).settings.box.gear, ['bag', 'gloves', 'rope']); await view.locator('[data-code="BOX_PROFILE"]').scrollIntoViewIfNeeded(); await shot(page, 'profile');
    // Belastung an der Schulterübung
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.startGuided({ id: 'd1', name: 'Schultern' }, [S.guidedEntry({ exId: 'sh', sets: 2 })]); });
    await go('#/training'); await page.clock.runFor(300);
    assert.match(await view.locator('[data-code="BOX_LOAD"]').innerText(), /Heute geboxt \(3 Runden\)/);
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.discardSession(); });
    // Zweites Mal ohne Fragen
    await go('#/'); await go('#/training'); await page.clock.runFor(300);
    await view.locator('[data-action="box-open"]').click();
    await sheet.locator('[data-dialog="box-setup"]').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  }, PHONE);

await appScenario('[BOX-UI-02] Alles übersprungen = Schattenboxen; unter einer Minute wird nichts gespeichert; Cardio nutzt nie die Boxübung',
  baseState({ sessions: [], exercises: {} }), '#/training', async ({ page, view, sheet, stored, go }) => {
    await page.clock.install(); await spy(page);
    await view.locator('[data-action="box-open"]').click();
    await answer(sheet, [['bag', null], ['partner', null], ['rope', null], ['level', null]]);
    assert.match(await sheet.locator('[data-code="BOX_KINDS"]').innerText(), /^\d× Schattenboxen, \d× Beinarbeit und Deckung$/);
    await sheet.locator('[data-action="box-start"]').click(); await page.clock.runFor(20000);
    await view.locator('[data-action="box-end"]').click();
    assert.ok((await stored()).active.pausedAt, 'Beenden hält die Uhr an');
    await sheet.getByText('Speichern und beenden').click(); await page.clock.runFor(500);
    const st = await stored(); assert.equal(st.active, null); assert.equal(st.sessions.length, 0);
    await go('#/training'); await page.clock.runFor(300);
    await view.getByText('Nur Cardio').click(); await page.clock.runFor(300);
    const a = await stored(); assert.equal(a.exercises[a.active.entries[0].exId].name, 'Cardio');
  }, PHONE);

await appScenario('[BOX-UI-03] App im Hintergrund hält die Uhr an; Geplantes Extra verschwindet erst nach dem Start',
  baseState({ sessions: [], settings: { defaultRest: 90, box: { asked: true, gear: [], level: 'new' } } }), '#/training', async ({ page, view, sheet, stored, go }) => {
    await page.clock.install(); await spy(page);
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.addExtra(new Date(), { t: 'box' }); });
    await go('#/'); await page.clock.runFor(300);
    await view.getByText('🥊 Boxtraining').click(); await sheet.getByText('Schließen').click();
    assert.equal(Object.keys((await stored()).extras).length, 1);
    await view.getByText('🥊 Boxtraining').click(); await sheet.locator('[data-action="box-start"]').click(); await page.clock.runFor(12000);
    assert.equal(Object.keys((await stored()).extras).length, 0);
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.clock.runFor(300);
    assert.equal(await view.locator('[data-code="BOX_GAP"]').count(), 1);
    assert.ok((await stored()).active.pausedAt);
  }, PHONE);

await appScenario('[BOX-UI-04] Notfallmeldung: kein Start, keine Boxübung',
  baseState({ sessions: [], exercises: {}, settings: { defaultRest: 90, box: { asked: true, gear: ['rope'], level: 'some' } } }), '#/training', async ({ page, view, sheet, stored, app }) => {
    await page.clock.install(); await spy(page);
    await view.locator('[data-action="box-open"]').click(); await sheet.locator('[data-dialog="box-setup"]').waitFor();
    await page.evaluate(async (c) => { (await import('/js/store.js')).state.safetyCheck = c; }, EMERGENCY);
    await sheet.locator('[data-action="box-start"]').click();
    await sheet.locator('[data-code="SAFETY_BLOCKED"]').waitFor();
    assert.equal((await app()).active, null); assert.deepEqual((await app()).exercises, {});
  }, PHONE);
await appScenario('[BOX-UI-04b] Notfallmeldung während der Einheit: Uhr stoppt, Sicherheitsinformation statt Uhr',
  baseState({ sessions: [], settings: { defaultRest: 90, box: { asked: true, gear: ['rope'], level: 'some' } } }), '#/training', async ({ page, view, sheet, stored }) => {
    await page.clock.install(); await spy(page);
    await view.locator('[data-action="box-open"]').click(); await sheet.locator('[data-action="box-start"]').click(); await page.clock.runFor(20000);
    assert.equal(await phase(page), 'warmup');
    await page.evaluate(async (c) => { (await import('/js/store.js')).state.safetyCheck = c; }, EMERGENCY); await page.clock.runFor(500);
    assert.equal(await view.locator('[data-code="BOX_CLOCK"]').count(), 0);
    const st = await stored(); assert.equal(st.active.box.run.endAt, null); assert.ok(st.active.pausedAt);
  }, PHONE);

for (const [nr, name, over, want] of [['05', 'HIIT wählbar mit bestätigtem, unauffälligem Sicherheitsprofil', {}, 'hiit'], ['06', 'HIIT gesperrt bei relevanter Erkrankung', { 'answers.exerciseRelevantCondition': 'yes' }, 'cond']]) await appScenario(`[BOX-UI-${nr}] ${name}`,
  baseState({ sessions: [], settings: { defaultRest: 90, box: { asked: true, gear: ['bag', 'gloves'], level: 'some' } } }), '#/training', async ({ page, view, sheet }) => {
    const confirm = (answers) => page.evaluate(async ([u, ov]) => {
      const core = await import('/js/azm-safety-core.browser.generated.js');
      const { createSafetyCapture } = await import('/js/safety-capture.js');
      const { createSafetyLocalStore, webLocksCoordinator, storageKeyFor } = await import('/js/safety-local-store.js');
      let n = 0; const cap = createSafetyCapture(core, { now: Date.now, newId: () => `box${Date.now()}-${++n}` });
      const contextKey = `user:${u}`; const ctx = { accountKey: contextKey, generation: 0 };
      const store = createSafetyLocalStore(core, { storage: localStorage, now: Date.now, contextKey, generation: 0, coordinator: webLocksCoordinator(navigator.locks) });
      store.load(); let pd = cap.createProfileDraft(ctx).draft; store.registerDraft(pd);
      for (const k of cap.REQUIRED_PROFILE_KEYS) pd = cap.selectProfileAnswer(pd, k, ov[k] ?? (k === 'ageBand' ? 'adult_18_64' : 'no')).draft;
      const r = await store.commitProfile(cap.confirmProfileDraft(pd, ctx)); store.close();
      dispatchEvent(new StorageEvent('storage', { key: storageKeyFor(contextKey), storageArea: localStorage })); await new Promise((x) => setTimeout(x, 150));
      return r.adopted;
    }, [USER, answers]);
    const pick = async () => {
      await view.locator('[data-action="box-open"]').click(); await sheet.locator('[data-box-program] [data-value="hiit"]').click();
      const v = await sheet.locator('[data-box-program] .sel').getAttribute('data-value'); await sheet.getByText('Schließen').click(); return v;
    };
    assert.equal(await confirm(over), true); assert.equal(await pick(), want);
  }, PHONE);

await finish();
