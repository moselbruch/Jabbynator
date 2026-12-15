// Beta – Smoke-Test der internen Testversion: echte App (Chromium) mit ALLEN Werten aus release/beta-flags.json (per Route,
// die App-Dateien bleiben false), angemeldeter Testnutzer, Server-RPCs als Attrappe (Sync, Safety-Stand, Planversionen;
// Zustand im sessionStorage der Seite, übersteht Neuladen). Ablauf wie auf dem iPhone (375×812): Sicherheitsangaben selbst
// bestätigen → Profil › „Testdaten laden“ → Plan erstellen → Start, Training, Essen, Fortschritt, Coach.
// Geprüft: keine Seiten-/Konsolenfehler, kein seitliches Scrollen, Engine und Coach zeigen Inhalte. Kein Netz, keine KI.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appScenario, baseState, finish, USER } from './app-harness.mjs';

const PROFILE = JSON.parse(readFileSync(new URL('../../release/beta-flags.json', import.meta.url), 'utf8'));
const OPT = { 'js/p02-dev-config.js': 'p02', 'js/p7-dev-config.js': 'p7', 'js/n1-dev-config.js': 'n1', 'js/n2-dev-config.js': 'n2', 'js/p1-dev-config.js': 'p1', 'js/p6-dev-config.js': 'p6', 'js/beta-config.js': 'beta' };
/** Harness-Optionen aus dem Flag-Profil (Schlüssel mit „_“ sind Begründungen). */
const flagOpts = {};
for (const [file, vals] of Object.entries(PROFILE)) {
  const v = Object.fromEntries(Object.entries(vals).filter(([k]) => !k.startsWith('_')));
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

await appScenario('[BETA-SMOKE-01] Profil aktiv, Testdaten laden, Start/Training/Essen/Fortschritt/Coach bei 375×812: keine Fehler, kein seitliches Scrollen, Engine/Coach mit Inhalt',
  baseState(), '#/settings', async ({ page, sheet, go, stored, consoleErrors, reload }) => {
    // Externe Anfragen (z. B. Übungsbilder-Datenbank auf GitHub) blockiert der Harness (kein Netz); ihre Ladefehler sind kein App-Fehler.
    const failed = []; page.on('requestfailed', (r) => failed.push(r.url()));
    assert.equal(await confirmSafetyProfile(page), true);
    // Profil › Testversion › Testdaten laden (mit Bestätigung, danach Neuladen)
    await page.locator('[data-code="BETA_TOOLS"] [data-action="beta-seed-load"]').click();
    await Promise.all([page.waitForEvent('load'), sheet.getByRole('button', { name: 'Testdaten laden' }).click()]);
    await waitView(page); await page.waitForTimeout(400);
    const s = await stored();
    assert.equal(s.betaSeed.synthetic, true);
    const doc = await page.evaluate(() => JSON.parse(sessionStorage.getItem('__srv.doc') || 'null'));
    assert.ok(doc && doc.data.betaSeed && doc.data.sessions.length === s.sessions.length, 'über den bestehenden Sync (sync_put) hochgeladen');

    // Training: Fragen-Assistent (Beta 15.12.) inkl. Ausdauer → Plan + Ausdauer übernommen (Serverversion, simulierter Katalog)
    await go('#/training');
    await page.waitForSelector('[data-code="AZM_WIZARD"]', { timeout: 8000 });
    assert.match(await page.locator('[data-code="AZM_TEST_BANNER"]').innerText(), /Testbetrieb/);
    assert.equal(await page.locator('#view [data-code="AZM_PLANNER"]').count(), 0, 'keine Formular-Auflistung im Training');
    await page.click('[data-action="azm-wizard-start"]');
    await page.waitForSelector('[data-dialog="azm-plan-wizard"]');
    await sheet.locator('[data-action="azm-wizard-next"]').click();
    for (const [f, v] of [['minutes', '60'], ['location', 'gym'], ['experience', 'beginner'], ['preference', 'included'], ['mainMinutes', '20'], ['intent', 'moderate'], ['progressionOptIn', 'false']]) {
      await sheet.locator(`[data-field="${f}"] [data-value="${v}"]`).click();
    }
    await page.waitForSelector('[data-dialog="azm-generate"] [data-code="AZM_WIZARD_CARDIO"]');
    await sheet.locator('[data-action="azm-generate-accept"]').click();
    await page.waitForSelector('[data-code="AZM_CARDIO_TRAIN"]', { timeout: 8000 });
    assert.equal((await stored()).azmEngine.plan.cardio.mainMinutes, 20);
    assert.ok(await page.locator('[data-azm-session]').count() >= 3, 'Engine-Plan mit Einheiten');
    // Danach im Training nur Link; im Profil eingeklappt, Planer + Ausdauer über „Mehr anzeigen“
    assert.equal(await page.locator('#view [data-code="AZM_PLANNER"], #view [data-code="AZM_CARDIO"], #view [data-code="AZM_PROGRESSION"]').count(), 0);
    assert.equal(await page.locator('[data-action="azm-plan-profile"]').getAttribute('href'), '#/settings');
    await page.evaluate(async () => { const m = await import('/js/azm-engine-ui.js'); m.takeMessage && m.takeMessage('training'); m.takeMessage && m.takeMessage('cardio'); });
    await go('#/settings'); await page.waitForSelector('[data-code="AZM_PROFILE_PLAN"]', { timeout: 8000 });
    if (await page.locator('[data-action="azm-profile-more"]').count()) await page.click('[data-action="azm-profile-more"]');
    await page.waitForSelector('[data-code="AZM_PROFILE_PLAN"] [data-action="azm-generate"]', { timeout: 8000 });
    await page.waitForSelector('[data-code="AZM_PROFILE_PLAN"] [data-code="AZM_CARDIO"]');
    assert.equal(await page.locator('[data-code="N2_PROFILE_GOAL"][data-collapsed="1"]').count(), 1, 'Ziel eingeklappt');
    assert.equal(await page.locator('[data-action="remind-more"]').count(), 1, 'Erinnerungen eingeklappt');
    await go('#/training'); await page.waitForSelector('[data-azm-session]');
    // „Letztes Training“ (Beta 15.12.): eingeklappt, „Mehr anzeigen“ zeigt Übungen und Sätze
    await page.waitForSelector('[data-code="LAST_SESSION"]', { timeout: 8000 });
    assert.equal(await page.locator('[data-code="LAST_SESSION_DETAIL"]').count(), 0);
    await page.click('[data-action="last-more"]'); await page.waitForSelector('[data-code="LAST_SESSION_DETAIL"] [data-detail-entry]');
    await page.click('[data-action="last-more"]');
    const pages = { training: await noSideScroll(page) };

    // Start
    await go('#/'); await page.waitForSelector('.hero', { timeout: 8000 });
    // Coach fragt einmal nach dem Ziel (Beta 14.12.), danach keine Coach-Karte auf Start
    await page.waitForSelector('[data-code="N2_ONBOARDING"]', { timeout: 8000 });
    await page.click('[data-action="n2-goal-later"]'); await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-code="N2_ONBOARDING"]').count(), 0);
    assert.equal((await stored()).settings.coachAsked, true);
    pages.home = await noSideScroll(page);
    // Startkarte folgt dem Engine-Plan (Beta-Befund: zeigte den alten App-Wochenplan, Coach den Engine-Plan)
    const heroTitle = (await page.locator('.hero h2').first().innerText()).trim();
    assert.doesNotMatch(heroTitle, /Brust|Rücken|Schultern|Arme/, 'Startkarte zeigt nicht den alten App-Plan');
    // Beta-Wünsche: Startknopf → Fragen (überspringen) → Aufzeichnung mit den Übungen der Engine-Einheit; Steigerung an der Übung
    const heroK = await page.locator('.hero .k').first().innerText();
    if (!/erledigt/.test(heroK)) {
      await page.locator('.hero .hero-btn').first().click();
      await page.waitForSelector('[data-dialog="azm-pre-steps"]');
      await sheet.locator('[data-action="azm-pre-steps-skip"]').click();
      // Fällige Steigerungen werden einzeln abgefragt (Beta 15.12.)
      let asked = 0;
      for (let k = 0; k < 12; k++) {
        await page.waitForFunction(() => document.querySelector('[data-dialog="azm-prog-ask"]') || document.querySelectorAll('.entry').length > 0, null, { timeout: 8000 });
        if (!(await page.locator('[data-dialog="azm-prog-ask"]').count())) break;
        asked++; await sheet.locator('[data-action="azm-prog-ask-no"]').click(); await page.waitForTimeout(100);
      }
      console.log('# Steigerungsfragen beim Start:', asked);
      await page.waitForFunction(() => document.querySelectorAll('.entry').length > 0, null, { timeout: 8000 });
      const st2 = await stored();
      assert.ok(st2.active && st2.active.entries.length >= 3, 'Einheit mit Übungen gestartet');
      // Geführtes Training (15.12.): Planübungen mit geplanter Satzzahl, Planzeile sichtbar, kein „Freie Aufzeichnung“-Banner
      assert.equal(st2.active.guided, true);
      assert.ok(st2.active.entries.every((e) => e.plan && (e.cardio || e.sets.length === e.plan.sets)), 'Satzzahl aus dem Plan');
      assert.equal(await page.locator('[data-code="NEUTRAL_RECORDING"]').count(), 0);
      assert.ok(await page.locator('[data-code="PLAN_LINE"]').count() >= 1);
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: false });
      const train = await noSideScroll(page);
      assert.deepEqual(train, { doc: 0, scroller: 0 });
      // Alle Einträge aufklappen ist nicht nötig: Hinweis erscheint an der offenen Übung, falls sie einen Vorschlag hat.
      console.log('# Steigerungshinweise im Training:', await page.locator('[data-code="AZM_TRAIN_PROG"], [data-code="AZM_TRAIN_PROG_ACCEPTED"]').count());
      await page.evaluate(async () => { const S = await import('/js/store.js'); S.state.active = null; S.save(); });
      await reload(); await waitView(page);
      await go('#/');
    }
    // Essen: Ernährungsengine mit Zielen
    await go('#/food'); await page.waitForSelector('[data-code="N1_SUMMARY"]', { timeout: 8000 });
    await page.click('[data-action="n1-details"]'); await page.waitForSelector('[data-code="N1_TARGETS"]', { timeout: 8000 });
    assert.equal(await page.locator('[data-code="N1_BANNER"]').count() >= 1, true);
    assert.notEqual(await page.locator('[data-code="N1_TARGETS"]').getAttribute('data-n1-state'), null);
    pages.food = await noSideScroll(page);
    // Training: keine Steigerungsliste mehr (Beta 15.12.); Fortschritt: Coach-Karte, gekürzte Listen
    await go('#/training'); await page.waitForSelector('[data-azm-session]', { timeout: 8000 });
    assert.equal(await page.locator('[data-code="AZM_PROGRESSION"]').count(), 0, 'Steigerungen nicht als Liste im Training');
    await go('#/progress'); await page.waitForSelector('[data-code="MONTH_REPORT"]', { timeout: 8000 });
    assert.equal(await page.locator('[data-code="AZM_PROGRESSION"]').count(), 0, 'Progression nicht mehr unter Fortschritt');
    assert.ok(await page.locator('[data-action="more-exercises"]').count() <= 1);
    pages.progress = await noSideScroll(page);
    // Coach: Heute, Woche, Fortschritt
    await go('#/coach'); await page.waitForSelector('#view [data-n2="coach"]', { timeout: 8000 });
    for (const c of ['N2_BANNER', 'N2_TODAY', 'N2_WEEK', 'N2_PROGRESS']) assert.ok(await page.locator(`[data-code="${c}"]`).count() >= 1, c);
    assert.equal(await page.locator('[data-code="N2_NO_ENGINE_PLAN"]').count(), 0);
    assert.ok(await page.locator('[data-n2-days] [data-day]').count() === 7);
    pages.coach = await noSideScroll(page);
    await go('#/settings'); await page.waitForSelector('[data-code="BETA_TOOLS"]');
    pages.settings = await noSideScroll(page);

    for (const [k, v] of Object.entries(pages)) assert.deepEqual(v, { doc: 0, scroller: 0 }, `seitliches Scrollen: ${k}`);
    assert.deepEqual(failed.filter((u) => u.startsWith('http://127.0.0.1')), [], 'lokale Ladefehler');
    assert.deepEqual(consoleErrors.filter((m) => m !== 'Failed to load resource: net::ERR_FAILED'), [], 'Konsolenfehler');
    assert.ok(consoleErrors.length <= failed.length, 'jeder Ladefehler gehört zu einer blockierten externen Anfrage');
    // Kein Netz außer dem lokalen Testserver; keine Edge Function (KI) aufgerufen.
    const res = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name));
    assert.deepEqual(res.filter((u) => !u.startsWith('http://127.0.0.1') && !failed.includes(u)), [], 'externe Anfragen nur blockiert');
    assert.deepEqual(await page.evaluate(() => window.__fnCalls), []);
  }, { ...flagOpts, rpcMock: server, ctxOptions: { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } });

process.exit(await finish() ? 1 : 0);
