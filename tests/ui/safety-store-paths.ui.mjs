// P0.1c.2.1 (P0.1c.2.2 an gehärteten Store-Vertrag angepasst: Web-Locks-Koordinator, Entwurfsregister, await) – Datenpfade des NICHT eingebundenen lokalen Safety-Stores in der echten App (Chromium, ohne Netz, ohne
// Supabase, ohne KI). Geprüft wird nur, dass die App die neuen Module nicht lädt und dass ein im Test (per dynamischem
// Import) befüllter Store weder in S.state noch in die Cloud-Zeile (user_data-Upsert), das Backup (= JSON von S.state),
// den Buddy-Snapshot (wird aus S.state gebildet) noch in einen KI-Aufruf gelangt. Das ist KEIN Integrationstest einer
// produktiven Einbindung (die es in dieser Phase nicht gibt). Ausschließlich synthetische Daten.
import assert from 'node:assert/strict';
import { appScenario, baseState, finish, USER, KEY } from './app-harness.mjs';

const settle = async (page) => { await page.waitForFunction(async () => { const C = await import('/js/cloud.js'); return !C.status.syncing && (C.status.lastSync || C.status.error); }); await page.waitForTimeout(150); };

await appScenario('P0.1c.2.1 Store nicht eingebunden; befüllter Store gelangt nicht in S.state, Cloud-Zeile, Backup, Buddy oder KI', baseState(), '', async ({ page, app, reload }) => {
  await settle(page);
  const loaded = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => new URL(r.name).pathname).filter((p) => /safety-capture|safety-local-store/.test(p)));
  assert.deepEqual(loaded, [], 'App lädt die neuen Module nicht');
  const stateBefore = await app();
  const marker = await page.evaluate(async (user) => {
    const core = await import('/js/azm-safety-core.browser.generated.js');
    const { createSafetyCapture } = await import('/js/safety-capture.js');
    const { createSafetyLocalStore, contextKeyFor, webLocksCoordinator } = await import('/js/safety-local-store.js');
    let n = 0; const T = Date.UTC(2026, 11, 12, 11);
    const cap = createSafetyCapture(core, { now: () => T, newId: () => `uipath${++n}` });
    const contextKey = contextKeyFor({ kind: 'user', userId: user.replace(/[^A-Za-z0-9-]/g, '-') });
    const store = createSafetyLocalStore(core, { storage: window.localStorage, now: () => T, contextKey, generation: 0, coordinator: webLocksCoordinator(navigator.locks) });
    store.load();
    const ctx = { accountKey: contextKey, generation: 0 };
    let pd = cap.createProfileDraft(ctx).draft; store.registerDraft(pd);
    for (const k of cap.REQUIRED_PROFILE_KEYS) pd = cap.selectProfileAnswer(pd, k, k === 'ageBand' ? 'adult_18_64' : 'no').draft;
    const pr = cap.confirmProfileDraft(pd, ctx);
    const a = await store.commitProfile(pr);
    let d = cap.createCheckDraft({ ...ctx, action: 'generate', profile: pr.profile }).draft; store.registerDraft(d);
    for (const f of core.CHECK_WARNING_FIELDS) d = cap.answerCheckField(d, f, f === 'emergencySigns' ? 'yes' : 'no', ctx).draft;
    const c = await store.commitCheck(cap.confirmCheckDraft(d, { ...ctx, currentProfile: pr.profile }));
    return { saved: a.saved && c.saved, key: store.storageKey, checkId: d.checkId, profileId: pr.profile.id };
  }, USER);
  assert.equal(marker.saved, true);
  // App speichert und synchronisiert normal weiter.
  // (cloud.push direkt aufrufen statt 1,5 s Entprellung abzuwarten – derselbe Upsert-Pfad mit S.state)
  await page.evaluate(async () => { window.__upserts = []; const S = await import('/js/store.js'); const C = await import('/js/cloud.js'); S.state.settings.defaultRest = 91; S.save(); await C.push(); });
  await settle(page);
  const out = await page.evaluate(async (k) => {
    const S = await import('/js/store.js');
    return { state: JSON.stringify(S.state), upserts: window.__upserts || [], appKey: localStorage.getItem(k), fn: window.__fnCalls || [], keys: Object.keys(localStorage).sort() };
  }, KEY);
  assert.ok(out.upserts.length >= 1, 'Cloud-Zeile wurde gesendet (Prüfung greift)');
  for (const [where, text] of [['S.state/Backup', out.state], ['Cloud-Zeile', out.upserts.join('\n')], ['App-Speicher', out.appKey]]) {
    for (const m of [marker.checkId, marker.profileId, 'azm.safety', 'azm_safety', 'safetyStore']) assert.equal(text.includes(m), false, `${where} enthält ${m}`);
  }
  const stateAfter = await app();
  assert.deepEqual(Object.keys(stateAfter).sort(), Object.keys(stateBefore).sort(), 'keine neuen Felder in S.state');
  assert.deepEqual(stateAfter.safetyWarnings ?? null, stateBefore.safetyWarnings ?? null, 'state.safetyWarnings unberührt');
  assert.deepEqual(out.fn, [], 'kein KI-/Function-Aufruf');
  assert.ok(out.keys.includes(marker.key), 'Store-Schlüssel getrennt vorhanden');
  // Nach Neuladen lädt die App den Store weiterhin nicht und übernimmt nichts daraus.
  await reload(); await settle(page);
  const after = await page.evaluate(async () => { const S = await import('/js/store.js'); return { st: JSON.stringify(S.state), res: performance.getEntriesByType('resource').map((r) => new URL(r.name).pathname).filter((p) => /safety-capture|safety-local-store/.test(p)) }; });
  assert.deepEqual(after.res, []); assert.equal(after.st.includes(marker.checkId), false);
});

process.exitCode = await finish();
