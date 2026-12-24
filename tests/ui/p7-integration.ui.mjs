// P7 – AZM-Trainingsengine in den BESTEHENDEN Tabs der echten App (Chromium). Schalter nur in der Testfassung von
// js/p7-dev-config.js; die App-Datei bleibt bei allen Schaltern false. Server-RPCs (safety_my_state, plan_get, plan_commit)
// werden über die Supabase-Attrappe des Harness simuliert; keine echten KI-Aufrufe, kein Netz.
// Optional: P7_SHOTS=<Ordner> legt Bildschirmfotos (390×844, Faktor 2) ab.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { appScenario as runScenario, baseState, finish, KEY } from './app-harness.mjs';

const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const appScenario = (name, ...a) => (ONLY && !ONLY.test(name) ? Promise.resolve() : runScenario(name, ...a));
const id = (n, t) => `[P7-UI-${String(n).padStart(2, '0')}] ${t}`;
const UI = { p7: { AZM_ENGINE_UI: true } };
const TEST = { p7: { AZM_ENGINE_UI: true, AZM_TEST_CATALOG: true } };
const BANNER = 'Testbetrieb · simulierter Katalog · keine Freigabe';
const CATALOG_BLOCK = 'Übungen sind noch nicht fachlich geprüft – der Planer ist gesperrt.';

/** Server-Attrappe (init script): Planversion/Safety-Stand im Speicher der Seite; plan_commit prüft die Basisversion. */
const server = (o = {}) => ({ rpcMock: { content: `(() => {
  let version = ${o.version || 0}; let plan = null; window.__commits = [];
  const safety = ${JSON.stringify(o.safety || { revision: 3, warnings: [], overflow: false })};
  window.__rpcMock = {
    safety_my_state: () => ({ data: safety, error: null }),
    plan_get: () => ({ data: { version, plan, safetyRevision: safety.revision }, error: null }),
    plan_commit: (a) => {
      window.__commits.push(a);
      ${o.commit === 'conflict' ? "return { data: { ok: false, code: 'PLAN_VERSION_CONFLICT', current: 5 }, error: null };" : ''}
      if (a.p_base_version !== version) return { data: { ok: false, code: 'PLAN_VERSION_CONFLICT', current: version }, error: null };
      version += 1; plan = a.p_plan;
      return { data: { ok: true, version, safetyRevision: safety.revision }, error: null };
    },
  };
})();` } });
const SERVER = { p7: { AZM_ENGINE_UI: true, AZM_TEST_CATALOG: true, PLAN_SERVER_V1: true } };

const text = (loc) => loc.innerText();
const version = (page) => page.locator('[data-code="AZM_PLAN_VERSION"]').getAttribute('data-version');
const pad = (n) => String(n).padStart(2, '0');
const dayAgo = (n) => { const d = new Date(Date.now() - n * 864e5); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

/** Planer (Formular) steht seit Beta 15.12. im Profil; im Training gibt es nur noch den Fragen-Assistenten. */
async function planner(page) {
  await page.waitForSelector('#view .page');
  if (!(await page.locator('[data-code="AZM_PLANNER"]').count())) {
    await page.evaluate(() => { if (location.hash !== '#/settings') location.hash = '#/settings'; });
    await page.waitForSelector('[data-code="AZM_PROFILE_PLAN"]');
    if (await page.locator('[data-action="azm-profile-more"]').count()) await page.click('[data-action="azm-profile-more"]');
  }
  await page.waitForSelector('[data-code="AZM_PLANNER"]');
}
/** Plan erzeugen und bestätigen; wartet auf die erwartete Version, danach zurück zur vorherigen Seite. */
async function generate(page, sheet, expect = '1') {
  const back = await page.evaluate(() => location.hash);
  await planner(page);
  await page.click('[data-action="azm-generate"]');
  await page.waitForSelector('[data-dialog="azm-generate"]');
  await sheet.locator('[data-action="azm-generate-accept"]').click();
  if (expect) await page.waitForFunction((v) => document.querySelector('[data-code="AZM_PLAN_VERSION"]')?.dataset.version === v, expect);
  if (back !== '#/settings') { await page.evaluate((h) => { location.hash = h; }, back); await page.waitForTimeout(150); }
}
async function blockReason(page) {
  await page.waitForSelector('[data-code="AZM_BLOCK"]');
  return page.locator('[data-code="AZM_BLOCK"]').first().innerText();
}
/** Alternative für die 2. Übung der 1. Einheit öffnen. */
async function openSwap(page) {
  const row = page.locator('[data-azm-session="0"] [data-exercise-id]').nth(1);
  const before = await row.getAttribute('data-exercise-id');
  await row.locator('[data-action="azm-alt"]').click();
  await page.waitForSelector('[data-dialog="azm-swap"]');
  return before;
}
/** Exposition erfassen (alle Sätze: obere Wdh.-Grenze, Last, Ziel-RIR aus dem Plan, mittel, kein Schmerz, Technik ok). */
async function logExposure(page, sheet, exIdx, date, load, o = {}) {
  await page.locator('[data-azm-session="0"] [data-exercise-id]').nth(exIdx).locator('[data-action="azm-log"]').click();
  await page.waitForSelector('[data-dialog="azm-log"]');
  await sheet.locator('[data-f="date"]').fill(date);
  if (o.end) await sheet.locator('[data-f="endTime"]').fill(o.end);
  const n = await sheet.locator('[data-set]').count();
  for (let i = 0; i < n; i++) {
    const s = sheet.locator(`[data-set="${i}"]`);
    await s.locator('[data-f="load"]').fill(String(load));
    if (o.reps) await s.locator('[data-f="reps"]').fill(String(o.reps));
    await s.locator('[data-f="pain"]').selectOption('none_confirmed');
  }
  await sheet.locator('[data-action="azm-log-save"]').click();
  await page.waitForFunction(() => document.querySelector('#sheet')?.hidden !== false || !document.querySelector('[data-dialog="azm-log"]'));
}

await appScenario(id(1, 'Schalter aus (Standard): kein Engine-Abschnitt in Training/Fortschritt/Start, kein neues Modul geladen'), baseState(), '#/training', async ({ page, view, go }) => {
  assert.equal(await page.locator('[data-code^="AZM_"]').count(), 0);
  await go('#/progress'); assert.equal(await page.locator('[data-code^="AZM_"]').count(), 0);
  await go('#/'); assert.equal(await page.locator('[data-code^="AZM_"]').count(), 0);
  assert.ok(!(await text(view)).includes('Intelligenter Plan'));
  const loaded = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /azm-engine-ui|training-engine|azm-integration|sim-catalog/.test(n)));
  assert.deepEqual(loaded, [], 'kein Engine-/Integrationsmodul angefordert');
});

await appScenario(id(2, 'AZM_ENGINE_UI an, echter freigegebener Katalog: Planer offen, „nur lokal“, kein Testbanner'), baseState(), '#/training', async ({ page, view, go }) => {
  await planner(page);
  const t = await text(page.locator('[data-code="AZM_PLANNER"]'));
  assert.ok(t.includes('Intelligenter Plan'));
  // Seit Prüfliste B1 (15.12.) ist der echte Katalog freigegeben: keine Katalogsperre mehr.
  assert.equal(await page.locator('[data-action="azm-generate"]').isDisabled(), false);
  assert.equal(await page.locator('[data-code="AZM_PLANNER_BLOCKED"][data-reason="NO_VERIFIED_EXERCISES"]').count(), 0);
  assert.ok(t.includes('nur auf diesem Gerät gespeichert'));
  assert.doesNotMatch(t, /Serverautorität/);
  assert.ok(!(await text(view)).includes(BANNER));
  await go('#/training'); await page.waitForSelector('[data-code="AZM_WIZARD"]');
  assert.ok((await text(view)).includes('Training starten') || (await text(view)).includes('Heute'), 'bestehende Trainingsansicht bleibt');
  await go('#/progress');
  assert.equal(await page.locator('[data-code="AZM_PROGRESSION"]').count(), 0, 'Progression nicht mehr unter Fortschritt');
  const stored = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).azmEngine ?? null, KEY);
  assert.ok(!stored || !stored.plan, 'kein Plan gespeichert');
}, UI);

await appScenario(id(3, 'Testbetrieb: Plan erstellen → Bestätigung → Version 1, Banner + „nur lokal“, bleibt nach Neuladen'), baseState(), '#/training', async ({ page, sheet, reload, stored }) => {
  await planner(page);
  assert.equal(await page.locator('[data-code="AZM_TEST_BANNER"]').innerText(), BANNER);
  await page.click('[data-action="azm-generate"]');
  await page.waitForSelector('[data-dialog="azm-generate"]');
  assert.ok((await text(sheet)).includes('Planversion 0 → 1'));
  await sheet.locator('[data-action="azm-generate-reject"]').click();
  assert.equal(await page.locator('[data-code="AZM_PLAN_VERSION"]').count(), 0, 'Abbrechen: kein Plan');
  await generate(page, sheet, '1');
  await page.evaluate(() => { location.hash = '#/training'; }); await page.waitForSelector('[data-azm-session]');
  const res = await page.locator('[data-code="AZM_RESULT"]').innerText();
  assert.ok(res.includes('Planversion 1') && res.includes('nur auf diesem Gerät gespeichert'), res);
  assert.equal(await page.locator('[data-azm-session]').count(), 3);
  const t = await text(page.locator('[data-code="AZM_TRAINING"]'));
  assert.ok(/\d+ × \d+–\d+ Wdh\. · RIR \d+–\d+ · Pause \d+ s/.test(t)); assert.ok(t.includes('Last: kalibrieren')); assert.ok(/ca\. \d+ Min · lang bis \d+ Min/.test(t));
  const ids = await page.locator('[data-azm-session] [data-exercise-id]').evaluateAll((els) => els.map((e) => e.dataset.exerciseId));
  assert.ok(ids.length > 6 && ids.every((x) => x.startsWith('sim.')), 'nur simulierter Katalog');
  const st = (await stored()).azmEngine;
  assert.equal(st.planVersion, 1); assert.equal(st.history[0].kind, 'generate'); assert.equal(st.history[0].local, true);
  await reload();
  await page.waitForSelector('[data-code="AZM_PLAN_VERSION"]');
  assert.equal(await version(page), '1');
}, TEST);

await appScenario(id(4, 'Testbetrieb: Alternative → Dialog vorher/nachher (simulierter Coach) → Version 2; Ablehnen ändert nichts'), baseState(), '#/training', async ({ page, sheet, stored }) => {
  await generate(page, sheet, '1');
  const before = await openSwap(page);
  const d = await text(sheet);
  for (const k of ['Sätze', 'Wiederholungen', 'RIR', 'Pause', 'Minuten (typisch)', 'Planversion 1 → 2']) assert.ok(d.includes(k), k);
  assert.equal(await sheet.locator('[data-code="AZM_AI_SELECTED"]').count(), 1, 'simulierter Coach (Testbetrieb)');
  await sheet.locator('[data-action="azm-swap-reject"]').click();
  assert.equal(await version(page), '1');
  await openSwap(page);
  const to = await sheet.locator('[data-code="AZM_SWAP_TO"]').innerText();
  await sheet.locator('[data-action="azm-swap-accept"]').click();
  await page.waitForFunction(() => document.querySelector('[data-code="AZM_PLAN_VERSION"]')?.dataset.version === '2');
  const row = page.locator('[data-azm-session="0"] [data-exercise-id]').nth(1);
  assert.notEqual(await row.getAttribute('data-exercise-id'), before);
  assert.ok((await row.innerText()).includes(to)); assert.ok((await row.innerText()).includes('getauscht'));
  assert.deepEqual((await stored()).azmEngine.history.map((x) => x.kind), ['generate', 'swap']);
}, TEST);

await appScenario(id(5, 'Doppelte Bestätigung: kein Version 3 (Sperre während der Übernahme, danach „Bereits übernommen“)'), baseState(), '#/training', async ({ page, sheet, stored }) => {
  await generate(page, sheet, '1');
  await openSwap(page);
  await page.evaluate(() => { const b = document.querySelector('[data-action="azm-swap-accept"]'); window.__acc = b; b.click(); b.click(); });
  await page.waitForFunction(() => document.querySelector('[data-code="AZM_PLAN_VERSION"]')?.dataset.version === '2');
  await page.waitForTimeout(200);
  await page.evaluate(() => window.__acc.click()); // gleicher Dialog, gleiche Entscheidung
  await page.waitForTimeout(200);
  assert.equal(await version(page), '2');
  assert.equal(await blockReason(page), 'Bereits übernommen – es entsteht keine neue Planversion.');
  const st = (await stored()).azmEngine;
  assert.equal(st.planVersion, 2); assert.equal(st.history.length, 2); assert.equal(new Set(st.appliedDecisionIds).size, 2);
}, TEST);

await appScenario(id(6, 'Start: kein Fragebogen; Check-in beim Trainingsstart ohne Angaben → alle Felder „unbekannt“, Engine-Text, kein Score; gespeichert'), baseState(), '#/', async ({ page, sheet, stored, reload, go }) => {
  await page.waitForSelector('.hero');
  assert.equal(await page.locator('[data-code="AZM_CHECKIN"] [data-field]').count(), 0, 'kein Fragebogen auf Start');
  await page.locator('.hero .hero-btn').first().click();
  await page.waitForSelector('[data-dialog="azm-pre-steps"]');
  for (let i = 0; i < 6; i++) await sheet.locator('[data-field] [data-value=""]').click();
  await page.waitForFunction(() => !document.querySelector('[data-dialog="azm-pre-steps"]'));
  await patchState(page, 's.active = null;');
  await reload(); await go('#/');
  await page.waitForSelector('[data-code="AZM_READINESS"]');
  const r = page.locator('[data-code="AZM_READINESS"]');
  for (const f of ['sleepQuality', 'fatigue', 'stress', 'readiness', 'userIntent']) assert.ok((await r.locator(`[data-summary="${f}"]`).innerText()).includes('unbekannt'), f);
  assert.equal(await r.getAttribute('data-decision'), 'REGULAR');
  const t = await r.innerText();
  assert.ok(t.includes('keine Aussage über vollständige Erholung')); assert.ok(t.includes('Kein Score, keine Diagnose.'));
  assert.ok(!/\d+ ?%|Score:/.test(t), 'kein Score');
  const st = (await stored()).azmEngine;
  assert.equal(st.checkins.length, 1); assert.deepEqual(Object.keys(st.checkins[0]).sort(), ['checkinId', 'phase', 'recordedAt', 'sessionId']);
}, UI);

await appScenario(id(7, 'Fortschritt: nach zwei erfassten Einheiten Progression (Engine) mit verbindlichem Text; Übernahme → neue Version'), baseState(), '#/training', async ({ page, sheet, go, stored }) => {
  await generate(page, sheet, '1');
  const exId = await page.locator('[data-azm-session="0"] [data-exercise-id]').first().getAttribute('data-exercise-id');
  await logExposure(page, sheet, 0, dayAgo(4), 60);
  await logExposure(page, sheet, 0, dayAgo(1), 60);
  const st = (await stored()).azmEngine;
  assert.equal(st.exposures.length, 2);
  assert.ok(st.exposures.every((x) => x.protocol.exerciseId === exId && x.sessionId.startsWith('azm-s0-')));
  // Beta 15.12.: keine Liste mehr – beim Trainingsstart fragt die Engine die fällige Steigerung einzeln ab.
  await go('#/training');
  assert.equal(await page.locator('[data-code="AZM_PROGRESSION"]').count(), 0);
  await page.evaluate(async () => { const S = await import('/js/store.js'); const m = await import('/js/azm-engine-ui.js'); window.__started = 0; m.askProgressions(S.state.azmEngine.plan.sessions[0], () => { window.__started++; }); });
  await page.waitForSelector(`[data-dialog="azm-prog-ask"][data-azm-prog="${exId}"]`);
  assert.ok((await sheet.innerText()).includes('60 → 62,5 kg'), await sheet.innerText());
  await sheet.locator('[data-action="azm-prog-ask-accept"]').click();
  await page.waitForFunction(() => window.__started === 1);
  await page.waitForFunction(() => /Planversion 2/.test(document.querySelector('[data-code="AZM_TRAINING"] [data-code="AZM_RESULT"]')?.textContent || ''));
  // Nach der Übernahme fragt der nächste Start nicht erneut.
  await page.evaluate(async () => { const S = await import('/js/store.js'); const m = await import('/js/azm-engine-ui.js'); m.askProgressions(S.state.azmEngine.plan.sessions[0], () => { window.__started++; }); });
  await page.waitForFunction(() => window.__started === 2);
  assert.equal(await page.locator('[data-dialog="azm-prog-ask"]').count(), 0);
  const st2 = (await stored()).azmEngine;
  assert.equal(st2.history[1].kind, 'progression');
  assert.ok(st2.plan.sessions[0].exercises.some((e) => e.exerciseId === exId && e.load.mode === 'absolute' && e.load.value === 62.5));
}, TEST);

await appScenario(id(8, 'Offline mit PLAN_SERVER_V1: Übernahme verweigert („Offline – Änderungen werden nicht angewendet“), kein plan_commit'), baseState(), '#/training', async ({ page, sheet, ctx }) => {
  await planner(page);
  await ctx.setOffline(true);
  await generate(page, sheet, null);
  assert.equal(await blockReason(page), 'Offline – Änderungen werden nicht angewendet.');
  assert.equal(await page.locator('[data-code="AZM_PLAN_VERSION"]').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.__commits), []);
  await ctx.setOffline(false);
}, { ...SERVER, ...server() });

await appScenario(id(9, 'Servermodus: Gate über safety_my_state/plan_get, Commit mit Basisversion → Serverversion, Kennzeichnung „in deinem Konto gespeichert“'), baseState(), '#/training', async ({ page, sheet, stored, reload }) => {
  await planner(page);
  assert.equal(await text(page.locator('[data-code="AZM_MODE"]')), 'Dein Plan wird in deinem Konto gespeichert.');
  await generate(page, sheet, '1');
  const res = await page.locator('[data-code="AZM_RESULT"]').innerText();
  assert.ok(res.includes('Planversion 1') && !res.includes('nur lokal'), res);
  const commits = await page.evaluate(() => window.__commits);
  assert.equal(commits.length, 1);
  assert.equal(commits[0].p_kind, 'generate'); assert.equal(commits[0].p_base_version, 0); assert.equal(commits[0].p_safety_revision, 3);
  assert.ok(typeof commits[0].p_decision_id === 'string' && commits[0].p_plan.sessions.length === 3);
  const calls = await page.evaluate(() => window.__rpcCalls);
  assert.ok(calls.includes('safety_my_state') && calls.includes('plan_get') && calls.includes('plan_commit'));
  assert.equal((await stored()).azmEngine.planVersion, 1);
}, { ...SERVER, ...server() });

await appScenario(id(10, 'Servermodus: PLAN_VERSION_CONFLICT → „Plan wurde inzwischen geändert – bitte neu laden“, nichts übernommen'), baseState(), '#/training', async ({ page, sheet, stored }) => {
  await generate(page, sheet, null);
  assert.equal(await blockReason(page), 'Plan wurde inzwischen geändert – bitte neu laden.');
  assert.equal(await page.locator('[data-code="AZM_BLOCK"]').getAttribute('data-reason'), 'PLAN_VERSION_CONFLICT');
  assert.equal(await page.locator('[data-code="AZM_PLAN_VERSION"]').count(), 0);
  assert.ok(!((await stored()).azmEngine || {}).plan);
  assert.equal(await page.locator('[data-action="azm-reload"]').count(), 1, 'Neu laden angeboten');
}, { ...SERVER, ...server({ commit: 'conflict' }) });

await appScenario(id(11, 'Servermodus: offene Sicherheitsmeldung (SAFETY_BLOCK) → sichtbarer Grund, kein plan_commit'), baseState(), '#/training', async ({ page, sheet }) => {
  await generate(page, sheet, null);
  assert.equal(await blockReason(page), 'Offene Sicherheitsmeldung – Änderungen sind gesperrt. Bitte zuerst den Sicherheitsablauf nutzen.');
  assert.deepEqual(await page.evaluate(() => window.__commits), []);
}, { ...SERVER, ...server({ safety: { revision: 4, warnings: [{ id: 'w1', state: 'open' }], overflow: false } }) });

await appScenario(id(12, 'Servermodus: Safety-Stand unklar (RPC ohne Daten) → gesperrt; Planstand vom Server wird geladen'), baseState(), '#/training', async ({ page, sheet }) => {
  await page.evaluate(() => { window.__rpcMock.safety_my_state = () => ({ data: null, error: { message: 'x' } }); });
  await generate(page, sheet, null);
  assert.equal(await blockReason(page), 'Sicherheitsstand des Servers unklar – Änderungen werden nicht angewendet.');
  assert.deepEqual(await page.evaluate(() => window.__commits), []);
}, { ...SERVER, ...server() });

await appScenario(id(13, 'Lokal ohne Testbetrieb: Gate SERVER_AUTHORITY_UNAVAILABLE sperrt jede Übernahme (Check-in bleibt möglich)'), baseState({ azmEngine: undefined }), '#/', async ({ page }) => {
  // Ohne Testkatalog ist der Planer bereits durch den Katalog gesperrt; das Gate selbst wird direkt geprüft.
  await page.waitForSelector('.hero');
  const g = await page.evaluate(async () => {
    const I = await import('/js/azm-integration.js');
    const S = await import('/js/store.js');
    const C = await import('/js/cloud.js');
    return I.createIntegration({ rpc: async () => ({ data: null, error: null }), getEngineState: () => S.state.azmEngine, setEngineState: () => {}, accountId: () => C.user.id, online: () => true, serverEnabled: false, newId: () => 'x' }).gateState();
  });
  assert.equal(g.blocked, true); assert.equal(g.code, 'SERVER_AUTHORITY_UNAVAILABLE');
  const M = await page.evaluate(async () => (await import('/js/azm-engine-ui.js')).reasonText('SERVER_AUTHORITY_UNAVAILABLE'));
  assert.equal(M, 'Gerade keine Verbindung zu deinem Konto – Änderungen sind gesperrt.');
}, UI);

await appScenario(id(14, 'Ganzer Ablauf ohne Konsolenfehler (Training, Fortschritt, Start, Neuladen)'), baseState(), '#/training', async ({ page, sheet, go, reload }) => {
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await reload();
  await generate(page, sheet, '1');
  await openSwap(page);
  await sheet.locator('[data-action="azm-swap-accept"]').click();
  await page.waitForFunction(() => document.querySelector('[data-code="AZM_PLAN_VERSION"]')?.dataset.version === '2');
  await page.waitForSelector('[data-code="AZM_ADAPT"]');
  await go('#/settings'); await planner(page); await page.waitForSelector('[data-code="AZM_CARDIO"]');
  await go('#/training'); await page.waitForSelector('[data-code="AZM_TRAINING"]');
  await go('#/'); await page.waitForSelector('.hero');
  await reload();
  assert.deepEqual(errs, []);
}, TEST);

// ───────── C-163 / C-164 / R-07 / C-114 ─────────
/** Zustand im Seitenkontext ändern (gleiche Store-Instanz wie die App) und speichern. */
async function patchState(page, fn, arg) {
  await page.evaluate(async ([src, a]) => { const S = await import('/js/store.js'); (new Function('s', 'a', src))(S.state, a); S.save(); }, [fn, arg ?? null]);
}
const nowMinus = (ms) => { const d = new Date(Date.now() - ms); return { day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; };
const HACK = { id: 'hx', name: 'Hackenschmidt-Kniebeugen', type: 'weight', step: 2.5 };

await appScenario(id(15, 'C-163 Ausschlüsse: 👎 „Schmerzen“ geht als exclusionRefs an die Engine (Übung + Familie fehlen im Plan); unbekannter Name sperrt sichtbar'),
  baseState({ exercises: { ...baseState().exercises, hx: { ...HACK, feedback: { v: 'down', reason: 'pain', at: 1 } }, dl: { id: 'dl', name: 'Beinpresse', type: 'weight', step: 2.5, feedback: { v: 'down', reason: 'dislike', at: 1 } } } }),
  '#/training', async ({ page, sheet, stored, reload, go }) => {
    await planner(page);
    const ex = page.locator('[data-code="AZM_EXCLUSIONS"]');
    assert.equal(await ex.getAttribute('data-excluded'), 'sim.hack_squat_machine', 'nur verbindlicher Ausschluss, nicht gewöhnliches 👎');
    assert.equal(await ex.getAttribute('data-unresolved'), '0');
    await generate(page, sheet, '1');
    const ids = await page.locator('[data-azm-session] [data-exercise-id]').evaluateAll((els) => els.map((e) => e.dataset.exerciseId));
    assert.ok(!ids.includes('sim.hack_squat_machine'), ids.join(','));
    const fam = await page.evaluate(async (list) => { const { simulatedDb } = await import('/js/p6-preview/sim-catalog.js'); const db = simulatedDb(); return list.map((i) => db.byId(i).familyId); }, ids);
    assert.ok(!fam.includes('sim.squat'), 'Familie ausgeschlossen');
    assert.ok((await stored()).azmEngine.plan.sessions.length === 3);
    // Unbekannter (eigener) Name: Engine-Vertrag → Planer gesperrt mit Grund und Namen.
    await patchState(page, "s.exercises.own = { id: 'own', name: 'Meine Spezialübung', type: 'weight', step: 2.5, feedback: { v: 'down', reason: 'forbidden', at: 2 } };");
    await reload(); await go('#/settings'); await planner(page);
    const b = page.locator('[data-code="AZM_PLANNER_BLOCKED"]');
    assert.equal(await b.getAttribute('data-reason'), 'EXCLUSIONS_UNRESOLVED');
    assert.equal(await page.locator('[data-unresolved-name="Meine Spezialübung"]').count(), 1, 'Name sichtbar und auflösbar');
    assert.ok(await page.locator('[data-action="azm-generate"]').isDisabled());
    // C-174: Nutzer ordnet zu → Übung (+ Familie) ausgeschlossen, Planer wieder frei; kein stilles Ignorieren.
    await page.locator('[data-unresolved-name="Meine Spezialübung"] [data-action="azm-exclusion-resolve"]').click();
    await page.waitForSelector('[data-dialog="azm-exclusion"]');
    await sheet.locator('[data-f="search"]').fill('Bankdr');
    await sheet.locator('[data-exercise-id]').first().waitFor();
    const picked = await sheet.locator('[data-exercise-id]').first().getAttribute('data-exercise-id');
    await sheet.locator('[data-exercise-id]').first().click();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-code="AZM_PLANNER_BLOCKED"]').count(), 0);
    assert.equal(await ex.getAttribute('data-unresolved'), '0');
    assert.ok((await ex.getAttribute('data-excluded')).split(',').includes(`sim.${picked}`));
    assert.equal((await stored()).azmEngine.exclusionResolutions['meine spezialübung'].exerciseId, picked);
    // „ändern“ hebt die Zuordnung auf → wieder gesperrt; „Kommt im Katalog nicht vor“ (nur diese Katalogversion) gibt frei.
    await page.locator('[data-resolved-name="Meine Spezialübung"] [data-action="azm-exclusion-reset"]').click();
    await page.waitForSelector('[data-code="AZM_PLANNER_BLOCKED"]');
    await page.locator('[data-action="azm-exclusion-resolve"]').click();
    await sheet.locator('[data-action="azm-exclusion-none"]').click();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-code="AZM_PLANNER_BLOCKED"]').count(), 0);
    assert.equal((await stored()).azmEngine.exclusionResolutions['meine spezialübung'].notInCatalog, true);
  }, TEST);

await appScenario(id(16, 'C-163 Vorher-Check-in beim Trainingsstart: Fragen einzeln, „keine Angabe“ bleibt unbekannt, stark müde → keine Steigerung; danach ohne Fragen'), baseState(), '#/', async ({ page, sheet, stored, go, reload }) => {
  // Start › „Los geht's“ bzw. „Trainieren“ → erst die Fragen, eine nach der anderen
  await page.locator('.hero .hero-btn').first().click();
  await page.waitForSelector('[data-dialog="azm-pre-steps"]');
  const answers = { sleepQuality: '', fatigue: 'severe', stress: '', readiness: '', userIntent: '', symptomStatus: 'explicit_none' };
  let n = 0;
  for (const [k, v] of Object.entries(answers)) {
    await sheet.locator(`[data-field="${k}"]`).waitFor();
    assert.ok((await sheet.locator('[data-step]').innerText()).includes(`Frage ${++n} von 6`));
    await sheet.locator(`[data-field="${k}"] [data-value="${v}"]`).click();
  }
  await page.waitForFunction(() => !document.querySelector('[data-dialog="azm-pre-steps"]'));
  const s1 = await stored();
  assert.ok(s1.active, 'Training läuft nach dem letzten Schritt');
  const c = s1.azmEngine.checkins;
  assert.equal(c.length, 1); assert.equal(c[0].phase, 'pre'); assert.equal(c[0].fatigue, 'severe'); assert.equal(c[0].symptomStatus, 'explicit_none');
  assert.ok(!('sleepQuality' in c[0]), 'keine Angabe bleibt unbekannt');
  // Einschätzung im Training sichtbar, sobald keine Aufzeichnung läuft
  await patchState(page, 's.active = null;');
  await reload();
  await go('#/training');
  await page.waitForSelector('[data-code="AZM_PRE_READINESS"]');
  const r = page.locator('[data-code="AZM_PRE_READINESS"]');
  assert.equal(await r.getAttribute('data-decision'), 'RECOVERY_REVIEW');
  assert.ok((await r.innerText()).includes('Steigerung heute: nicht vorgesehen'));
  // Heute schon eingeschätzt → nächster Start ohne Fragen
  await go('#/');
  await page.locator('.hero .hero-btn').first().click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-dialog="azm-pre-steps"]').count(), 0);
  assert.ok((await stored()).active);
}, TEST);

await appScenario(id(16, 'C-163 Check-in beim Start überspringen: kein Check-in gespeichert, Training startet sofort'), baseState(), '#/', async ({ page, sheet, stored }) => {
  await page.locator('.hero .hero-btn').first().click();
  await page.waitForSelector('[data-dialog="azm-pre-steps"]');
  await sheet.locator('[data-action="azm-pre-steps-skip"]').click();
  await page.waitForTimeout(300);
  const s = await stored();
  assert.ok(s.active);
  assert.equal(((s.azmEngine || {}).checkins || []).length, 0);
}, TEST);

await appScenario(id(16, 'C-163 Beschwerden „ja“ im Start-Check-in: Hinweis vor dem Start, „Verstanden“ startet nichts'), baseState(), '#/', async ({ page, sheet, stored }) => {
  await page.locator('.hero .hero-btn').first().click();
  await page.waitForSelector('[data-dialog="azm-pre-steps"]');
  for (let i = 0; i < 5; i++) await sheet.locator('[data-field] [data-value=""]').click();
  await sheet.locator('[data-field="symptomStatus"] [data-value="reported"]').click();
  await page.waitForSelector('[data-code="AZM_PRE_STEPS_WARN"]');
  await sheet.locator('[data-action="azm-pre-steps-close"]').click();
  await page.waitForTimeout(300);
  const s = await stored();
  assert.ok(!s.active, 'kein Training gestartet');
  assert.equal(s.azmEngine.checkins[0].symptomStatus, 'reported');
}, TEST);

await appScenario(id(17, 'RIR Pflicht: Arbeitssatz abhaken fragt RIR ab (ohne Auswahl kein ✓), 5+ wird rir 5 + rirAtLeast; Aufwärmsatz ohne'), baseState(), '#/training', async ({ page, sheet, stored, reload }) => {
  await patchState(page, "s.active = { id: 'a9', dayId: null, dayName: 'Test', start: Date.now() - 600e3, supps: {}, mode: 'neutral', entries: [{ id: 'e1', exId: Object.keys(s.exercises).find((k) => s.exercises[k].type === 'weight'), targets: [10], optional: false, skipped: false, sets: [{ w: 40, r: 12, warm: true, done: false }, { w: 80, r: 10, warm: false, done: false }] }] };");
  await reload();
  // Neutrale Aufzeichnung: Gewicht und Wiederholungen werden abgefragt, danach (nur Arbeitssatz) RIR.
  // Geführtes Training (15.12.): eigene Vorwerte werden beim Abhaken übernommen; gefragt wird nur, wenn keine vorliegen.
  const answer = async (v) => { await page.waitForTimeout(200); if (!(await sheet.locator('input.big-input').count())) return; await sheet.locator('input.big-input').fill(v); await sheet.getByRole('button', { name: 'Übernehmen' }).click(); await page.waitForTimeout(150); };
  const checks = page.locator('.set .check');
  await checks.nth(0).click(); await answer('40'); await answer('12'); // Aufwärmsatz: keine RIR-Frage
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[data-dialog="set-rir"]').count(), 0);
  assert.equal((await stored()).active.entries[0].sets[0].done, true);
  // Wunsch Hussein 15.12.: kein RIR-Dialog mehr – RIR steht direkt im aktuellen Satz; ✓ ohne RIR bestätigt nicht.
  await checks.nth(1).click(); await answer('80'); await answer('10');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[data-dialog="set-rir"]').count(), 0, 'kein Dialog');
  assert.equal((await stored()).active.entries[0].sets[1].done, false, 'ohne RIR nicht bestätigt');
  await page.locator('.set.current [data-code="SET_RIR"] [data-rir="5+"]').click();
  await page.waitForTimeout(200);
  const set = (await stored()).active.entries[0].sets[1];
  assert.deepEqual([set.done, set.rir, set.rirAtLeast], [true, 5, true]);
  assert.equal((await stored()).active.entries[0].sets[0].rir, undefined);
}, TEST);

await appScenario(id(17, 'C-164 + C-163 App-Training beenden → Sätze als Expositionen (RIR unbekannt, nichts erfunden) → Post-Check-in (0–24 h) gespeichert'), baseState(), '#/training', async ({ page, view, sheet, stored, reload, go }) => {
  await generate(page, sheet, '1');
  await patchState(page, "s.exercises.hx = a.ex; s.active = { id: 'a7', dayId: null, dayName: 'Engine', start: Date.now() - 3600e3, supps: {}, mode: 'neutral', entries: [{ id: 'e1', exId: 'hx', targets: [10, 10], optional: false, skipped: false, sets: [{ w: 80, r: 10, warm: false, done: true }, { w: 80, r: 9, warm: false, done: true }] }] };", { ex: HACK });
  await reload();
  // RIR je bestätigtem Satz (Beta-Wunsch): erster Satz nachträglich 2; zweiter (alter Stand ohne RIR) bleibt unbekannt
  await page.locator('[data-code="SET_RIR"]').first().locator('[data-rir="2"]').click();
  assert.equal(await page.locator('[data-code="SET_RIR"] .rir-chip.on').count(), 1);
  await view.getByRole('button', { name: 'Beenden', exact: true }).click();
  await sheet.getByRole('button', { name: 'Speichern und beenden' }).click();
  await page.waitForTimeout(300);
  const st = (await stored()).azmEngine;
  assert.equal(st.exposures.length, 1);
  const x = st.exposures[0];
  assert.equal(x.sessionId, 'app-a7'); assert.equal(x.protocol.exerciseId, 'sim.hack_squat_machine'); assert.equal(x.source, 'app_session');
  // C-174: Muskelversagen erfasst die App nicht → null (unbekannt), nicht „nein“.
  assert.deepEqual(x.sets.map((t) => [t.load, t.reps, t.rir, 'rirConfidence' in t, t.technique, t.pain, t.failure]), [[80, 10, 2, true, 'unsure', 'unknown', null], [80, 9, null, false, 'unsure', 'unknown', null]]);
  assert.equal(x.sets[0].rirConfidence, 'medium');
  assert.ok(x.startedAt < x.endedAt);
  // Beta 15.12.: „Wie war die Einheit?“ ploppt direkt auf, eine Frage nach der anderen, danach die Zusammenfassung
  await page.waitForSelector('[data-dialog="azm-post-steps"]');
  for (const [f, v] of [['recoveryConcern', 'unusual_fatigue'], ['affectsTraining', 'true'], ['scope', 'general'], ['alternativeExplanation', 'none_reported'], ['symptomStatus', 'explicit_none'], ['sessionRpe', '8']]) {
    await sheet.locator(`[data-field="${f}"] [data-value="${v}"]`).click();
  }
  await page.waitForFunction(() => !document.querySelector('[data-dialog="azm-post-steps"]'));
  await page.waitForTimeout(200);
  await page.evaluate(async () => (await import('/js/ui.js')).closeSheet()); // Zusammenfassung schließen
  await go('#/training');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[data-post-session="app-a7"]').count(), 0, 'erledigt');
  const c = (await stored()).azmEngine.checkins.find((k) => k.phase === 'post');
  assert.deepEqual([c.sessionId, c.recoveryConcern, c.affectsTraining, c.scope, c.alternativeExplanation, c.symptomStatus, c.sessionRpe.value], ['app-a7', 'unusual_fatigue', true, 'general', 'none_reported', 'explicit_none', 8]);
  // Einheit zählt nicht als Leistungsvergleich (RIR unbekannt) → kein Entlastungsvorschlag daraus.
  assert.equal(await page.locator('[data-code="AZM_DELOAD_OFFER"]').count(), 0);
  await reload();
  assert.equal((await stored()).azmEngine.exposures.length, 1, 'idempotent');
}, TEST);

await appScenario(id(17, 'Check-in nach dem Training überspringen: nichts gespeichert, Zusammenfassung folgt, später noch über die Karte möglich'), baseState(), '#/training', async ({ page, view, sheet, stored, go }) => {
  await generate(page, sheet, '1');
  await patchState(page, "s.exercises.hx = a.ex; s.active = { id: 'a8', dayId: null, dayName: 'Engine', start: Date.now() - 3600e3, supps: {}, mode: 'neutral', entries: [{ id: 'e1', exId: 'hx', targets: [10], optional: false, skipped: false, sets: [{ w: 80, r: 10, warm: false, done: true, rir: 2 }] }] };", { ex: HACK });
  await page.reload(); await page.waitForSelector('#view .page');
  await view.getByRole('button', { name: 'Beenden', exact: true }).click();
  await sheet.getByRole('button', { name: 'Speichern und beenden' }).click();
  await page.waitForSelector('[data-dialog="azm-post-steps"]');
  assert.match(await sheet.locator('[data-step]').innerText(), /Frage 1 von 4/, 'Folgefragen nur bei ungewöhnlicher Müdigkeit');
  await sheet.locator('[data-action="azm-post-steps-skip"]').click();
  await page.waitForFunction(() => !document.querySelector('[data-dialog="azm-post-steps"]') && document.querySelector('#sheet .sheet-card'));
  assert.equal((await stored()).azmEngine.checkins.filter((k) => k.phase === 'post').length, 0);
  await page.evaluate(async () => (await import('/js/ui.js')).closeSheet());
  await go('#/training');
  await page.waitForSelector('[data-post-session="app-a8"] [data-action="azm-post-open"]');
}, TEST);

await appScenario(id(18, 'C-163 Deload erreichbar: Leistungsrückgang + Post-Check-ins an zwei Tagen → Vorschlag → Bestätigung → kind deload; „Entlastung beenden“ → kind phase_end (C-174), regulärer Plan'), baseState(), '#/training', async ({ page, sheet, stored, reload }) => {
  await generate(page, sheet, '1');
  const now = nowMinus(5 * 60e3);
  await logExposure(page, sheet, 0, dayAgo(4), 60, { reps: 12 });
  await logExposure(page, sheet, 0, dayAgo(2), 60, { reps: 11, end: '18:00' });
  await logExposure(page, sheet, 0, now.day, 60, { reps: 10, end: now.time });
  assert.equal(await page.locator('[data-code="AZM_DELOAD_OFFER"]').count(), 0, 'ohne Post-Check-ins kein Vorschlag');
  assert.equal(await page.locator('[data-code="AZM_DELOAD_NONE"]').getAttribute('data-reason'), 'RECOVERY_REVIEW');
  // Post-Check-in der Einheit vor zwei Tagen (innerhalb 24 h nach deren Ende erfasst) als Ausgangsdaten; das heutige über die Oberfläche.
  await patchState(page, "s.azmEngine.checkins.push({ checkinId: 'c-seed', sessionId: 'azm-s0-' + a.day, phase: 'post', recordedAt: new Date(new Date(a.day + 'T19:00:00').getTime()).toISOString(), recoveryConcern: 'unusual_fatigue', affectsTraining: true, scope: 'general', alternativeExplanation: 'none_reported', symptomStatus: 'explicit_none' });", { day: dayAgo(2) });
  await reload();
  await page.locator(`[data-post-session="azm-s0-${now.day}"] [data-action="azm-post-open"]`).click();
  await page.waitForSelector('[data-dialog="azm-post"]');
  for (const [f, v] of [['recoveryConcern', 'unusual_fatigue'], ['affectsTraining', 'true'], ['scope', 'general'], ['alternativeExplanation', 'none_reported'], ['symptomStatus', 'explicit_none']]) await sheet.locator(`[data-field="${f}"] [data-value="${v}"]`).click();
  await sheet.locator('[data-action="azm-post-save"]').click();
  await page.waitForSelector('[data-code="AZM_DELOAD_OFFER"]');
  assert.ok((await page.locator('[data-code="AZM_DELOAD_OFFER"]').innerText()).includes('7 Tage leichter'));
  await page.click('[data-action="azm-deload-open"]');
  await page.waitForSelector('[data-dialog="azm-deload"]');
  assert.ok((await sheet.innerText()).includes('Planversion 1 → 2'));
  await sheet.locator('[data-action="azm-deload-accept"]').click();
  await page.waitForFunction(() => document.querySelector('[data-code="AZM_PLAN_VERSION"]')?.dataset.version === '2');
  await page.waitForSelector('[data-code="AZM_DELOAD_ACTIVE"]');
  let st = (await stored()).azmEngine;
  assert.equal(st.history.at(-1).kind, 'deload'); assert.equal(st.plan.phase, 'deload'); assert.equal(st.plan.phaseRestore.sessions.length, 3);
  // C-174: kein vollständiger Regulärplan im Deload-Plan (nur überlagerte Ausgangswerte).
  assert.ok(!st.plan.basePlan); assert.ok(!('alternatives' in st.plan.phaseRestore.sessions[0].exercises[0]) && !('load' in st.plan.phaseRestore.sessions[0].exercises[0]));
  assert.deepEqual(st.plan.consumedSessionIds.slice().sort(), [`azm-s0-${dayAgo(2)}`, `azm-s0-${now.day}`].sort());
  const setsOf = (p) => p.sessions.reduce((n, s) => n + s.exercises.reduce((m, e) => m + e.sets, 0), 0);
  const regularSets = st.plan.phaseRestore.sessions.reduce((n, s) => n + s.exercises.reduce((m, e) => m + e.sets, 0), 0);
  assert.ok(setsOf(st.plan) < regularSets);
  await page.click('[data-action="azm-deload-end-open"]');
  await page.waitForSelector('[data-dialog="azm-deload-end"]');
  await sheet.locator('[data-action="azm-deload-end-accept"]').click();
  await page.waitForFunction(() => document.querySelector('[data-code="AZM_PLAN_VERSION"]')?.dataset.version === '3');
  st = (await stored()).azmEngine;
  // C-174: Phasenende als eigene Art (an den Server als „reentry“); Lasten bleiben „prüfen“ (keine automatische Rückkehr).
  assert.deepEqual(st.history.map((x) => x.kind), ['generate', 'deload', 'phase_end']);
  assert.ok(!st.plan.phase); assert.equal(st.plan.phaseEnded, 'deload'); assert.ok(!st.plan.basePlan); assert.ok(!st.plan.phaseRestore);
  assert.ok(st.plan.sessions.every((s) => s.exercises.every((e) => e.load.mode === 'review')));
  assert.equal(setsOf(st.plan), regularSets, 'regulärer Ausgangsplan wiederhergestellt');
  assert.equal(await page.locator('[data-code="AZM_DELOAD_OFFER"]').count(), 0, 'verbrauchte Einheiten lösen keinen neuen Vorschlag aus');
  assert.ok((await page.locator('[data-code="AZM_PLAN"]').innerText()).includes('Zurück zum regulären Plan'));
}, TEST);

const old = (d) => ({ id: `o${d}`, start: Date.now() - d * 864e5, end: Date.now() - d * 864e5 + 3600e3, dayId: 'd1', entries: [{ id: `oe${d}`, exId: 'bp', targets: [10], sets: [{ w: 60, r: 10, done: true }] }] });
await appScenario(id(19, 'C-163 Wiedereinstieg nach > 28 Tagen: erst nach Bereitschaft → kind reentry; „Wiedereinstieg abschließen“ → kind phase_end, regulärer Plan'), baseState({ sessions: [old(45), old(40)] }), '#/training', async ({ page, sheet, stored }) => {
  await generate(page, sheet, '1');
  assert.equal(await page.locator('[data-code="AZM_REENTRY_BLOCKED"]').count(), 1);
  await page.click('[data-action="azm-ready"]');
  await page.click('[data-action="azm-reentry-open"]');
  await page.waitForSelector('[data-dialog="azm-reentry"]');
  await sheet.locator('[data-action="azm-reentry-accept"]').click();
  await page.waitForSelector('[data-code="AZM_REENTRY_ACTIVE"]');
  let st = (await stored()).azmEngine;
  assert.equal(st.plan.phase, 'reentry'); assert.equal(st.history.at(-1).kind, 'reentry');
  assert.ok(st.plan.sessions.every((s) => s.exercises.every((e) => e.load.mode === 'calibrate')));
  await page.click('[data-action="azm-reentry-end-open"]');
  await page.waitForSelector('[data-dialog="azm-reentry-end"]');
  await sheet.locator('[data-action="azm-reentry-end-accept"]').click();
  await page.waitForFunction(() => document.querySelector('[data-code="AZM_PLAN_VERSION"]')?.dataset.version === '3');
  st = (await stored()).azmEngine;
  assert.deepEqual(st.history.map((x) => x.kind), ['generate', 'reentry', 'phase_end']);
  assert.ok(!st.plan.phase); assert.equal(st.plan.phaseEnded, 'reentry');
  assert.ok(st.plan.sessions.every((s) => s.exercises.every((e) => e.load.mode === 'calibrate')), 'keine automatische Rückkehr zur alten Last');
}, TEST);

/** Cardio-Einheit über die Oberfläche erfassen. */
async function logCardio(page, sheet, date, o = {}) {
  await page.locator('[data-action="azm-cardio-log"]').first().click();
  await page.waitForSelector('[data-dialog="azm-cardio-log"]');
  await sheet.locator('[data-f="date"]').fill(date);
  if (o.start !== null) await sheet.locator('[data-f="start"]').fill(o.start || '07:00');
  await sheet.locator('[data-f="talk"]').selectOption(o.talk || 'talk_not_sing');
  await sheet.locator('[data-f="symptom"]').selectOption('explicit_none');
  await sheet.locator('[data-f="tolerance"]').selectOption('as_planned');
  await sheet.locator('[data-f="fatigue"]').selectOption('false');
  await sheet.locator('[data-action="azm-cardio-log-save"]').click();
}
await appScenario(id(20, 'C-164 Cardio: Startzeit aus eigenen Trainings, Log validiert, zwei passende Einheiten → Steigerung 20 → 22 Min → Bestätigung → neue Planversion'), baseState(), '#/training', async ({ page, sheet, stored, go }) => {
  await generate(page, sheet, '1');
  await planner(page); await page.waitForSelector('[data-code="AZM_CARDIO"]');
  assert.equal(await page.locator('[data-code="AZM_SLOT_TIME"]').getAttribute('data-source'), 'history');
  assert.ok(!(await page.locator('[data-code="AZM_SLOT_TIME"]').innerText()).includes('Annahme'));
  await page.click('[data-cardio-optin]');
  await page.click('[data-action="azm-cardio-open"]');
  await page.waitForSelector('[data-dialog="azm-cardio"]');
  await sheet.locator('[data-action="azm-cardio-accept"]').click();
  await page.waitForFunction(() => document.querySelector('[data-code="AZM_PLAN_VERSION"]')?.dataset.version === '2');
  assert.equal(await page.locator('[data-code="AZM_CARDIO_CURRENT"]').getAttribute('data-main'), '20');
  await go('#/training'); await page.waitForSelector('[data-code="AZM_CARDIO_TRAIN"]');
  assert.equal(await page.locator('[data-code="AZM_CARDIO_PROG"]').getAttribute('data-decision'), 'REVIEW_BASELINE');
  // Ohne Uhrzeit: ungültig, nichts gespeichert.
  await logCardio(page, sheet, dayAgo(3), { start: null });
  assert.ok(await sheet.locator('[data-code="AZM_CARDIO_LOG_INVALID"]').isVisible());
  assert.ok((await sheet.locator('[data-code="AZM_CARDIO_LOG_INVALID"]').innerText()).includes('Beginn'));
  await sheet.getByRole('button', { name: 'Abbrechen' }).click();
  assert.equal((await stored()).azmEngine.cardioLogs.length, 0);
  await logCardio(page, sheet, dayAgo(3));
  await page.waitForSelector('[data-code="AZM_CARDIO_LOGS"]');
  assert.equal(await page.locator('[data-code="AZM_CARDIO_PROG"]').getAttribute('data-decision'), 'HOLD_INSUFFICIENT_DATA');
  await logCardio(page, sheet, dayAgo(1));
  await page.waitForSelector('[data-code="AZM_CARDIO_PROG"][data-decision="PROPOSE_DURATION_INCREASE"]');
  const logs = (await stored()).azmEngine.cardioLogs;
  assert.equal(logs.length, 2);
  assert.ok(logs.every((l) => l.status === 'completed' && l.confirmed === true && l.actualSegments.find((x) => x.plannedId === 's2').durationSec === 1200 && l.planRevision === 'plan-1'));
  assert.ok((await page.locator('[data-action="azm-cardio-prog-open"]').innerText()).includes('20 → 22 Min'));
  await page.click('[data-action="azm-cardio-prog-open"]');
  await page.waitForSelector('[data-dialog="azm-cardio-prog"]');
  await sheet.locator('[data-action="azm-cardio-prog-accept"]').click();
  await page.waitForFunction(() => document.querySelector('[data-code="AZM_PLAN_VERSION"]')?.dataset.version === '3');
  const st = (await stored()).azmEngine;
  assert.equal(st.plan.cardio.mainMinutes, 22); assert.equal(st.history.at(-1).kind, 'cardio');
  assert.ok(st.plan.cardio.blocks.every((b) => b.segments.find((x) => x.kind === 'work').durationSec === 1320));
  assert.equal(st.plan.cardio.appliedProposalIds.length, 1);
  assert.equal(await page.locator('[data-code="AZM_CARDIO_PROG"]').getAttribute('data-decision'), 'REVIEW_BASELINE', 'Zählung beginnt neu (neue Planrevision)');
}, TEST);

await appScenario(id(21, 'C-164 Cardio ohne eigene Trainingszeiten: Startzeit als „Annahme“ gekennzeichnet'), baseState({ sessions: [] }), '#/training', async ({ page, sheet }) => {
  await generate(page, sheet, '1');
  await planner(page);
  const t = page.locator('[data-code="AZM_SLOT_TIME"]');
  assert.equal(await t.getAttribute('data-source'), 'assumption');
  assert.ok((await t.innerText()).startsWith('Annahme: Start 18:00 Uhr'));
}, TEST);

await appScenario(id(22, 'R-07 Training beenden mit Supplement „nach dem Training“: kein „[object HTMLButtonElement]“, kein „null“, abhakbar (Schalter aus)'),
  baseState({ supps: [{ id: 'sp1', name: 'Kreatin', amount: '5 g', time: 'post', days: 'daily', start: '2026-01-01' }],
    active: { id: 'a22', dayId: 'd1', dayName: 'Brust', start: Date.now() - 1800e3, supps: {}, mode: 'neutral', entries: [{ id: 'e', exId: 'bp', targets: [10], optional: false, skipped: false, sets: [{ w: 60, r: 10, warm: false, done: true }] }] } }),
  '#/training', async ({ page, view, sheet }) => {
    await view.getByRole('button', { name: 'Beenden', exact: true }).click();
    await page.waitForSelector('[data-code="SUPP_POST"]');
    const t = await sheet.innerText();
    assert.ok(!t.includes('[object'), t); assert.ok(!/\bnull\b/.test(t), t);
    assert.ok(/nach dem training/i.test(t) && t.includes('Kreatin'), t);
    await sheet.locator('[data-code="SUPP_POST"] .check-row').click();
    assert.ok(await sheet.locator('[data-code="SUPP_POST"] .check-row.done').count() === 1, 'abgehakt, Dialog neu gezeichnet');
    const t2 = await sheet.innerText();
    assert.ok(!t2.includes('[object') && !/\bnull\b/.test(t2));
  });

await appScenario(id(23, 'C-114 Kontokarte: deletedElsewhere / safetyServerError aus C.status sichtbar, ohne Status nicht'), baseState(), '#/settings', async ({ page, go }) => {
  await page.waitForSelector('text=Konto');
  assert.equal(await page.locator('[data-test="deleted-elsewhere"]').count(), 0);
  assert.equal(await page.locator('[data-test="safety-server-error"]').count(), 0);
  await page.evaluate(async () => { const C = await import('/js/cloud.js'); C.status.deletedElsewhere = 7; C.status.safetyServerError = 'Warnungen vom Server konnten nicht gelesen werden.'; });
  await go('#/'); await go('#/settings');
  await page.waitForSelector('[data-test="deleted-elsewhere"]');
  assert.ok((await page.locator('[data-test="deleted-elsewhere"]').innerText()).includes('auf einem anderen Gerät gelöscht'));
  assert.equal(await page.locator('[data-test="deleted-elsewhere"] button').count(), 2);
  assert.ok((await page.locator('[data-test="safety-server-error"]').innerText()).includes('Warnungen vom Server konnten nicht gelesen werden.'));
  await page.evaluate(async () => { const C = await import('/js/cloud.js'); C.status.deletedElsewhere = null; C.status.safetyServerError = null; });
  await go('#/'); await go('#/settings');
  assert.equal(await page.locator('[data-test="deleted-elsewhere"]').count(), 0);
  assert.equal(await page.locator('[data-test="safety-server-error"]').count(), 0);
});

// ───────── Bildschirmfotos (optional) ─────────
const SHOTS = process.env.P7_SHOTS;
if (SHOTS) {
  mkdirSync(SHOTS, { recursive: true });
  const shotCtx = { ctxOptions: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 } };
  await appScenario(id(90, 'Bildschirmfotos'), baseState(), '#/training', async ({ page, sheet, go }) => {
    await generate(page, sheet, '1');
    await page.evaluate(() => document.querySelector('[data-code="AZM_PLAN"]').scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/p7-training-plan.png` });
    await openSwap(page);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/p7-swap-dialog.png` });
    await sheet.locator('[data-action="azm-swap-reject"]').click();
  }, { ...TEST, ...shotCtx });
}

const failed = await finish();
process.exit(failed ? 1 : 0);
