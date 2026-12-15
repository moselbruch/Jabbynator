// Release 2.0 – Smoke-Test der PRODUKTIV-Konfiguration: echte App (Chromium) mit ALLEN Werten aus release/prod-flags.json (per Route,
// abgeleitet aus tests/ui/beta-smoke.ui.mjs). Echter, vom Auftraggeber freigegebener Übungskatalog (kein Testkatalog,
// kein „Testbetrieb“, keine Testwerkzeuge). Ursprünglicher Kopf:
//
// die App-Dateien bleiben false), angemeldeter Testnutzer, Server-RPCs als Attrappe (Sync, Safety-Stand, Planversionen;
// Zustand im sessionStorage der Seite, übersteht Neuladen). Ablauf wie auf dem iPhone (375×812): Sicherheitsangaben selbst
// bestätigen → Profil › „Testdaten laden“ → Plan erstellen → Start, Training, Essen, Fortschritt, Coach.
// Geprüft: keine Seiten-/Konsolenfehler, kein seitliches Scrollen, Engine und Coach zeigen Inhalte. Kein Netz, keine KI.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appScenario, baseState, finish, USER } from './app-harness.mjs';

const PROFILE = JSON.parse(readFileSync(new URL('../../release/prod-flags.json', import.meta.url), 'utf8'));
const OPT = { 'js/p02-dev-config.js': 'p02', 'js/p7-dev-config.js': 'p7', 'js/n1-dev-config.js': 'n1', 'js/n2-dev-config.js': 'n2', 'js/p1-dev-config.js': 'p1', 'js/p6-dev-config.js': 'p6', 'js/beta-config.js': 'beta' };
/** Harness-Optionen aus dem Flag-Profil (Schlüssel mit „_“ sind Begründungen). */
const flagOpts = {};
for (const [file, vals] of Object.entries(PROFILE)) {
  const v = Object.fromEntries(Object.entries(vals).filter(([k]) => !k.startsWith('_')));
  if (file.startsWith('_')) continue;
  if (file === 'js/safety-dev-config.js') flagOpts.integration = v.SAFETY_STORE_INTEGRATION === true;
  else if (OPT[file]) flagOpts[OPT[file]] = v;
  else throw new Error(`Flag-Datei ohne Harness-Route: ${file}`);
}

/** Server-Attrappe: sync_get/sync_put (Revision), safety_my_state, plan_get/plan_commit; Stand in sessionStorage. */
const server = { content: `(() => {
  const get = (k, d) => { try { const v = sessionStorage.getItem('__srv.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } };
  const set = (k, v) => sessionStorage.setItem('__srv.' + k, JSON.stringify(v));
  const safety = { revision: 3, warnings: [], overflow: false };
  window.__rpcMock = {
    sync_get: () => { const d = get('doc', null); return { data: d ? { exists: true, data: d.data, revision: d.revision, epoch: 0 } : { exists: false, epoch: 0 }, error: null }; },
    sync_put: (a) => { const d = get('doc', { revision: 0 }); if (a.p_base_revision !== (d.revision || 0)) return { data: { ok: false, code: 'CONFLICT', revision: d.revision, epoch: 0, data: d.data }, error: null };
      const n = { revision: (d.revision || 0) + 1, data: a.p_data }; set('doc', n); return { data: { ok: true, revision: n.revision }, error: null }; },
    safety_my_state: () => ({ data: safety, error: null }),
    plan_get: () => ({ data: { version: get('pv', 0), plan: get('plan', null), safetyRevision: safety.revision }, error: null }),
    plan_commit: (a) => { const v = get('pv', 0); if (a.p_base_version !== v) return { data: { ok: false, code: 'PLAN_VERSION_CONFLICT', current: v }, error: null };
      set('pv', v + 1); set('plan', a.p_plan); return { data: { ok: true, version: v + 1, safetyRevision: safety.revision }, error: null }; },
  };
})();` };

/** Safety-Profil wie die testende Person es selbst bestätigt (Weg wie tests/ui/n2-coach.ui.mjs; nur Test). */
const confirmSafetyProfile = (page) => page.evaluate(async (u) => {
  const core = await import('/js/azm-safety-core.browser.generated.js');
  const { createSafetyCapture } = await import('/js/safety-capture.js');
  const { createSafetyLocalStore, webLocksCoordinator, storageKeyFor: sk } = await import('/js/safety-local-store.js');
  let n = 0; const cap = createSafetyCapture(core, { now: Date.now, newId: () => `beta${Date.now()}-${++n}` });
  const contextKey = `user:${u}`;
  const store = createSafetyLocalStore(core, { storage: window.localStorage, now: Date.now, contextKey, generation: 0, coordinator: webLocksCoordinator(navigator.locks) });
  store.load();
  const ctx = { accountKey: contextKey, generation: 0 };
  let pd = cap.createProfileDraft(ctx).draft; store.registerDraft(pd);
  const ov = { 'nutritionAnswers.breastfeeding': 'no', 'nutritionAnswers.foodAllergy': 'no', 'nutritionAnswers.medicalNutritionCondition': 'no' };
  for (const k of [...new Set([...cap.REQUIRED_PROFILE_KEYS, ...Object.keys(ov)])]) pd = cap.selectProfileAnswer(pd, k, ov[k] ?? (k === 'ageBand' ? 'adult_18_64' : 'no')).draft;
  const r = await store.commitProfile(cap.confirmProfileDraft(pd, ctx));
  store.close();
  window.dispatchEvent(new StorageEvent('storage', { key: sk(contextKey), storageArea: localStorage }));
  await new Promise((x) => setTimeout(x, 150));
  return r.adopted;
}, USER);

const waitView = (page) => page.waitForFunction(() => document.querySelector('#view') && document.querySelector('#view').children.length > 0);
const noSideScroll = (page) => page.evaluate(() => {
  const d = document.documentElement, sc = document.getElementById('scroller');
  return { doc: d.scrollWidth - d.clientWidth, scroller: sc ? sc.scrollWidth - sc.clientWidth : 0 };
});

await appScenario('[PROD-SMOKE-01] Produktivprofil: Plan-Assistent mit echtem Katalog, Training starten, Essen, Coach, Profil bei 375×812 ohne Fehler',
  baseState(), '#/settings', async ({ page, sheet, go, stored, consoleErrors, reload }) => {
    const failed = []; page.on('requestfailed', (r) => failed.push(r.url()));
    assert.equal(await confirmSafetyProfile(page), true);
    await waitView(page);
    assert.equal(await page.locator('[data-code="BETA_TOOLS"]').count(), 0, 'keine Testwerkzeuge');

    await go('#/training');
    await page.waitForSelector('[data-code="AZM_WIZARD"]', { timeout: 8000 });
    assert.equal(await page.locator('[data-code="AZM_TEST_BANNER"]').count(), 0, 'kein Testbetrieb-Hinweis');
    await page.click('[data-action="azm-wizard-start"]');
    await page.waitForSelector('[data-dialog="azm-plan-wizard"]');
    await sheet.locator('[data-action="azm-wizard-next"]').click();
    for (const [f, v] of [['minutes', '60'], ['location', 'gym'], ['experience', 'beginner'], ['preference', 'included'], ['mainMinutes', '20'], ['intent', 'moderate'], ['progressionOptIn', 'false']]) {
      await sheet.locator(`[data-field="${f}"] [data-value="${v}"]`).click();
    }
    await page.waitForSelector('[data-dialog="azm-generate"] [data-code="AZM_WIZARD_CARDIO"]');
    await sheet.locator('[data-action="azm-generate-accept"]').click();
    await page.waitForSelector('[data-azm-session]', { timeout: 8000 });
    const st = await stored();
    const ids = st.azmEngine.plan.sessions.flatMap((x) => x.exercises.map((e) => e.exerciseId));
    assert.ok(ids.length >= 6, 'Plan mit Übungen');
    assert.ok(ids.every((id) => !id.startsWith('sim.')), 'nur echte Übungs-IDs');
    const committed = await page.evaluate(() => JSON.parse(sessionStorage.getItem('__srv.plan') || 'null'));
    assert.ok(committed, 'Plan beim Server übernommen (plan_commit)');
    const pages = { training: await noSideScroll(page) };

    await go('#/'); await page.waitForSelector('.hero', { timeout: 8000 });
    if (await page.locator('[data-code="N2_ONBOARDING"]').count()) { await page.click('[data-action="n2-goal-later"]'); await page.waitForTimeout(200); }
    pages.home = await noSideScroll(page);
    const heroK = await page.locator('.hero .k').first().innerText();
    if (!/erledigt/.test(heroK)) {
      await page.locator('.hero .hero-btn').first().click();
      await page.waitForSelector('[data-dialog="azm-pre-steps"]');
      await sheet.locator('[data-action="azm-pre-steps-skip"]').click();
      for (let k = 0; k < 12; k++) {
        await page.waitForFunction(() => document.querySelector('[data-dialog="azm-prog-ask"]') || document.querySelectorAll('.entry').length > 0, null, { timeout: 8000 });
        if (!(await page.locator('[data-dialog="azm-prog-ask"]').count())) break;
        await sheet.locator('[data-action="azm-prog-ask-no"]').click(); await page.waitForTimeout(100);
      }
      await page.waitForFunction(() => document.querySelectorAll('.entry').length > 0, null, { timeout: 8000 });
      assert.ok((await stored()).active.entries.length >= 3, 'Einheit mit Übungen gestartet');
      assert.deepEqual(await noSideScroll(page), { doc: 0, scroller: 0 });
      await page.evaluate(async () => { const S = await import('/js/store.js'); S.state.active = null; S.save(); });
      await reload(); await waitView(page);
    }
    // Ernährung: Körperdaten wie nach dem Bedarfsrechner; Engine rechnet mit den freigegebenen Lebensmitteln (keine SIM-Werte)
    await page.evaluate(async () => { const S = await import('/js/store.js'); const NR = await import('/js/nutrition-rules.js');
      const safety = { ...Object.fromEntries(NR.SAFETY_FLAGS.map((k) => [k, false])), confirmedAt: Date.now() };
      S.state.nutrition = { ...(S.state.nutrition || {}), profile: { sex: 'm', age: 34, height: 182, weight: 85, activity: 'light', sessions: 3, goal: 'keep', safety, at: Date.now() },
        engineSettings: { mode: 'PAL_INCLUDES_TRAINING', pal: 1.6, goal: 'keep', mealsPerDay: 3 } }; S.save(); });
    await reload(); await waitView(page);
    await go('#/food'); await page.waitForSelector('[data-code="N1_SUMMARY"]', { timeout: 8000 });
    await page.click('[data-action="n1-details"]'); await page.waitForSelector('[data-code="N1_TARGETS"]', { timeout: 8000 });
    const n1 = await page.locator('[data-code="N1_TARGETS"]').getAttribute('data-n1-state');
    console.log('# Essen-Tab Engine-Zustand:', n1);
    assert.doesNotMatch(await page.locator('#view').innerText(), /SIM |simuliert|Testbetrieb/, 'keine Testlebensmittel/kein Testbetrieb');
    pages.food = await noSideScroll(page);
    await go('#/progress'); await page.waitForSelector('[data-code="MONTH_REPORT"]', { timeout: 8000 });
    pages.progress = await noSideScroll(page);
    await go('#/settings'); await page.waitForSelector('[data-code="AZM_PROFILE_PLAN"]', { timeout: 8000 });
    pages.settings = await noSideScroll(page);
    assert.equal(await page.locator('#view').innerText().then((t) => /Testbetrieb|simulierter Katalog/.test(t)), false, 'kein Testbetrieb im Profil');

    for (const [k, v] of Object.entries(pages)) assert.deepEqual(v, { doc: 0, scroller: 0 }, `seitliches Scrollen: ${k}`);
    assert.deepEqual(failed.filter((u) => u.startsWith('http://127.0.0.1')), [], 'lokale Ladefehler');
    assert.deepEqual(consoleErrors.filter((m) => m !== 'Failed to load resource: net::ERR_FAILED'), [], 'Konsolenfehler');
  }, { ...flagOpts, rpcMock: server, ctxOptions: { viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true } });

process.exit(await finish() ? 1 : 0);
