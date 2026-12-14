// P0.1c.3b.3 – Safety UI Final Hardening & End-to-End Profile Integration (B37–B41, O20) in der ECHTEN App (Chromium).
// Testmatrix A–Z (Bericht §Testmatrix). Integration nur über die Testfassung von js/safety-dev-config.js (App-Datei bleibt false).
// Ausschließlich synthetische Daten, kein Netz, keine Supabase, keine KI, kein Service Worker.
import assert from 'node:assert/strict';
import { appScenario as runScenario, baseState, finish, USER } from './app-harness.mjs';
import { storageKeyFor } from '../../js/safety-local-store.js';

const ON = { integration: true };
const WR = { integration: true, wrapStores: true };
const SEEDB = { seed: { 'jabbynator.v1.fx-b': JSON.stringify(baseState({ profile: { name: 'B-FX', gender: 'male' } })) } };
const UKEY = `user:${USER}`;
const SKEY = storageKeyFor(UKEY);
const BKEY = storageKeyFor('user:fx-b');
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const appScenario = (name, ...a) => (ONLY && !ONLY.test(name) ? Promise.resolve() : runScenario(name, ...a));
const id = (n, t) => `[P01C3B3-${String(n).padStart(2, '0')}] ${t}`;
// Begriffe, die in Konsolenausgaben nie auftauchen dürfen (Gesundheitsangaben/Antwortwerte).
const HEALTH_RX = /pregnan|schwanger|bariatric|emergencySigns|urgentSigns|newPainOrAcuteIllness|newRestrictionOrHealthChange|cardiovascular|SAFETY_CHANGED|"yes"/i;

// ---------------------------------------------------------------- Hilfen ----------------------------------------------
const integ = (page) => page.evaluate(async () => (await import('/js/safety-gate.js')).storeIntegrationStatus());
const ready = async (page) => {
  for (let i = 0; i < 100; i++) { const s = await integ(page); if (!s.enabled || s.modulesLoadError || (s.contextKnown && s.modulesLoaded && (s.storeOpen || s.contextError))) return s; await page.waitForTimeout(50); }
  throw new Error('Integration nicht bereit');
};
const diag = (page) => page.evaluate(async () => (await import('/js/safety-gate.js')).dialogDiagnostics());
const use = (page, uid) => page.evaluate(async (u) => { const S = await import('/js/store.js'); S.useAccount(u); }, uid);
const sheetCode = (page) => page.evaluate(() => { const s = document.getElementById('sheet'); if (!s || s.hidden) return null; const c = s.querySelector('[data-code]'); return c ? c.getAttribute('data-code') : 'other'; });
const env = (page, key = SKEY) => page.evaluate((k) => { const r = localStorage.getItem(k); if (r === null) return null; try { return JSON.parse(r); } catch { return 'UNREADABLE'; } }, key);
const warningsOf = async (page, key = SKEY) => { const e = await env(page, key); return e && e !== 'UNREADABLE' ? e.body.warnings : []; };
const storedCodes = async (page, key = SKEY) => [...new Set((await warningsOf(page, key)).flatMap((w) => w.reasonCodes))].sort();
const gateOf = (page, ep) => page.evaluate(async (e) => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js'); const g = SG.gate(S.state, e);
  return { allowed: g.allowed, released: SG.released(g), route: g.route, codes: [...g.reasonCodes], details: [...(g.detailCodes || [])], provenance: g.provenance ? JSON.parse(JSON.stringify(g.provenance)) : null }; }, ep);
const releasedAny = (page) => page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
  return Object.keys(SG.ENTRY_POINTS).filter((ep) => { const g = SG.gate(S.state, ep); return SG.released(g) || g.allowed; }); });
const noticeKind = (page) => page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js'); const n = SG.currentNotice(S.state); return n ? n.kind : null; });
const clarCodes = (page) => page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const n = SG.clarificationNotice(); return n ? n.kind : null; });
const openReport = async (page) => { await page.locator('#view [data-code="SAFETY_REPORT_OPEN"]').first().click(); await page.locator('#sheet [data-code="SAFETY_CHECK"]').waitFor(); };
const click = (page, f, v) => page.evaluate(([f, v]) => { const b = document.querySelector(`#sheet [data-key="${f}:${v}"]`); if (!b) return 'missing'; b.click(); return b.disabled ? 'disabled' : 'ok'; }, [f, v]);
const persist = (page) => page.evaluate(() => { const e = document.querySelector('#sheet [data-code="SAFETY_PERSIST"]'); return e ? { text: e.textContent, state: e.getAttribute('data-state') } : null; });
const openView = async (page) => { await page.evaluate(() => { location.hash = '#/settings'; }); await page.waitForTimeout(250); await page.locator('#view [data-code="SAFETY_PROFILE_VIEW"]').click(); await page.locator('#sheet [data-code="SAFETY_PROFILE_SHOW"]').waitFor(); };
const openEdit = async (page) => { await page.evaluate(() => { location.hash = '#/settings'; }); await page.waitForTimeout(250); await page.locator('#view [data-code="SAFETY_PROFILE_EDIT"]').click(); await page.locator('#sheet [data-code="SAFETY_PROFILE"]').waitFor(); };
const showAttr = (page, a) => page.evaluate((x) => { const r = document.querySelector('#sheet [data-code="SAFETY_PROFILE_SHOW"]'); return r ? r.getAttribute(x) : null; }, a);
const shownValue = (page, k) => page.evaluate((key) => { const d = document.querySelector(`#sheet [data-code="SAFETY_PROFILE_SHOW"] [data-key="${key}"]`); return d ? d.getAttribute('data-value') : null; }, k);

/** Synthetisches Profil (und optional einen an `action` gebundenen Check, alle Felder „Nein“) wie aus einem anderen Tab speichern. */
const seedProfile = (page, over = {}, user = USER, action = null) => page.evaluate(async ([u, ov, act]) => {
  const core = await import('/js/azm-safety-core.browser.generated.js'); const { createSafetyCapture } = await import('/js/safety-capture.js');
  const { createSafetyLocalStore, webLocksCoordinator, storageKeyFor: sk } = await import('/js/safety-local-store.js');
  let n = 0; const cap = createSafetyCapture(core, { now: Date.now, newId: () => `fxprof${Date.now()}-${++n}` }); const contextKey = `user:${u}`;
  const store = createSafetyLocalStore(core, { storage: window.localStorage, now: Date.now, contextKey, generation: 0, coordinator: webLocksCoordinator(navigator.locks) }); store.load();
  const ctx = { accountKey: contextKey, generation: 0 }; const base = store.snapshot().profile;
  let pd = cap.createProfileDraft({ ...ctx, ...(base ? { baseProfile: base } : {}) }).draft; store.registerDraft(pd);
  const keys = base ? Object.keys(ov) : cap.REQUIRED_PROFILE_KEYS;
  for (const k of keys) pd = cap.selectProfileAnswer(pd, k, ov[k] ?? (k === 'ageBand' ? 'adult_18_64' : 'no')).draft;
  const r = await store.commitProfile(cap.confirmProfileDraft(pd, { ...ctx, ...(base ? { currentProfile: base } : {}) }));
  let check = null;
  if (act) {
    const prof = store.snapshot().profile;
    let cd = cap.createCheckDraft({ ...ctx, action: act, profile: prof }).draft; store.registerDraft(cd);
    for (const f of core.CHECK_WARNING_FIELDS) cd = cap.answerCheckField(cd, f, 'no', ctx).draft;
    const cr = cap.confirmCheckDraft(cd, { ...ctx, currentProfile: prof, existingCheckIds: [] });
    if (cr.ok) { const c = await store.commitCheck(cr); check = c.adopted ? cr.check.checkId : null; }
  }
  const snap = store.snapshot(); store.close();
  window.dispatchEvent(new StorageEvent('storage', { key: sk(contextKey), storageArea: localStorage })); await new Promise((x) => setTimeout(x, 200));
  return { adopted: r.adopted, profileId: snap.profile && snap.profile.id, revision: snap.profile && snap.profile.revision, checkId: check };
}, [user, over, action]);
/** Akutmeldung wie aus einem anderen Tab (eigene Store-Instanz, danach storage-Ereignis). */
const otherTabWarn = (page, field, user = USER) => page.evaluate(async ([u, f]) => {
  const core = await import('/js/azm-safety-core.browser.generated.js'); const { createSafetyCapture } = await import('/js/safety-capture.js');
  const { createSafetyLocalStore, webLocksCoordinator, storageKeyFor: sk } = await import('/js/safety-local-store.js');
  let n = 0; const cap = createSafetyCapture(core, { now: Date.now, newId: () => `fxw${Date.now()}-${++n}` }); const contextKey = `user:${u}`;
  const store = createSafetyLocalStore(core, { storage: window.localStorage, now: Date.now, contextKey, generation: 0, coordinator: webLocksCoordinator(navigator.locks) }); store.load();
  const ctx = { accountKey: contextKey, generation: 0 }; const d = cap.createWarningDraft(ctx).draft; const r = cap.answerCheckField(d, f, 'yes', ctx);
  store.retainEvent(r.warningEvent); const fl = await store.flush(); store.close();
  window.dispatchEvent(new StorageEvent('storage', { key: sk(contextKey), storageArea: localStorage })); await new Promise((x) => setTimeout(x, 250)); return fl.saved;
}, [user, field]);
const assertClosed = async (page, base, msg) => {
  assert.equal(await sheetCode(page), null, `${msg}: Dialog geschlossen`);
  const d = await diag(page);
  assert.equal(d.dialogs, 0, `${msg}: keine offenen Safety-Dialoge`);
  if (base !== undefined) assert.equal(d.listeners, base, `${msg}: Listener zurück auf Ausgangswert`);
};

// ============================================== A–D: B37 Kontobindung aller Safety-Dialoge =============================
for (const [n, label, target] of [[1, 'A→B', 'fx-b'], [2, 'A→Gast', null]]) {
  await appScenario(id(n, `A B37 Profilansicht ${label}: Dialog schließt, Listener abgemeldet, keine Daten von A sichtbar`),
    baseState(), '#/settings', async ({ page }) => {
      await ready(page); await seedProfile(page, { 'answers.pregnancy': 'yes' });
      const base = (await diag(page)).listeners;
      await openView(page);
      assert.equal((await diag(page)).dialogs, 1); assert.equal((await diag(page)).listeners, base + 1);
      await use(page, target); await page.waitForTimeout(400);
      await assertClosed(page, base, label);
      assert.equal(await page.evaluate(() => document.body.textContent.includes('lokale Revision')), false);
    }, { ...ON, ...SEEDB });
}
await appScenario(id(3, 'A B37 Profilbearbeitung A→B: Dialog schließt, Entwurf aufgegeben, Bestätigung unmöglich'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); const base = (await diag(page)).listeners;
    await openEdit(page);
    await page.locator('#sheet [data-key="ageBand:adult_18_64"]').click();
    await use(page, 'fx-b'); await page.waitForTimeout(400);
    await assertClosed(page, base, 'Bearbeitung');
    assert.equal(await env(page, SKEY).then((e) => e && e.body && e.body.profile), null, 'kein Profil bei A gespeichert');
    assert.equal(await env(page, BKEY).then((e) => e && e.body && e.body.profile), null, 'kein Profil bei B gespeichert');
  }, { ...ON, ...SEEDB });
for (const [n, label, open] of [
  [4, 'freiwillige Meldung', async (page) => openReport(page)],
  [5, 'Warnanzeige (showSafety)', async (page) => page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); SG.showSafety(SG.display({ route: 'URGENT_MEDICAL_REVIEW', reasonCodes: ['URGENT_REPORTED'] })); })],
  [6, 'Notfall-Hilfe', async (page) => page.evaluate(async () => { const U = await import('/js/safety-check-ui.js'); U.showStaticInfo(); })],
]) {
  await appScenario(id(n, `A B37 ${label} A→B: schließt, Listener abgemeldet`), baseState(), '#/training', async ({ page }) => {
    await ready(page); const base = (await diag(page)).listeners;
    await open(page); await page.waitForTimeout(100);
    assert.notEqual(await sheetCode(page), null); assert.equal((await diag(page)).dialogs, 1);
    await use(page, 'fx-b'); await page.waitForTimeout(400);
    await assertClosed(page, base, label);
  }, { ...ON, ...SEEDB });
}
await appScenario(id(7, 'A B37 Aktionscheck A→B: schließt, Check-Entwurf aufgegeben, nichts gespeichert'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await seedProfile(page, {}); const base = (await diag(page)).listeners;
    await page.evaluate(() => { location.hash = '#/training'; }); await page.waitForTimeout(250);
    await page.evaluate(() => { location.hash = '#/settings'; }); await page.waitForTimeout(300);
    await page.locator('#view [data-code="SAFETY_ACTION_CHECK_OPEN"]').click(); await page.locator('#sheet [data-code="SAFETY_CHECK"][data-kind="action"]').waitFor();
    await click(page, 'emergencySigns', 'no');
    const open0 = (await integ(page)).draftRegistry.open;
    assert.ok(open0 >= 1, 'Entwurf registriert');
    await page.locator('#sheet [data-code="SAFETY_CHECK_CLOSE"]').click(); await page.waitForTimeout(200);
    assert.equal((await integ(page)).draftRegistry.open, open0 - 1, 'Schließen gibt den offenen Entwurf auf (B40)');
    await page.locator('#view [data-code="SAFETY_ACTION_CHECK_OPEN"]').click(); await page.locator('#sheet [data-code="SAFETY_CHECK"][data-kind="action"]').waitFor();
    await use(page, 'fx-b'); await page.waitForTimeout(400);
    await assertClosed(page, base, 'Aktionscheck');
    const e = await env(page); assert.deepEqual(Object.keys(e.body.checks), [], 'kein Check gespeichert');
  }, { ...ON, ...SEEDB });
await appScenario(id(8, 'B B37 A→B→A öffnet nichts neu; abgelöster Knopf wirkungslos; Abmelden bei offener Ansicht schließt'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page, {}); const base = (await diag(page)).listeners;
    await openView(page);
    // Knopf des alten Dialogs festhalten, dann A→B→A; ein später Klick darf nichts öffnen.
    await page.evaluate(async () => { window.__oldBtn = document.querySelector('#sheet [data-code="SAFETY_PROFILE_REPORT"]'); window.__g = (await import('/js/safety-gate.js')).contextGuard(); });
    assert.equal(await page.evaluate(() => window.__g.current()), true);
    await use(page, 'fx-b'); await page.waitForTimeout(250); await use(page, USER); await page.waitForTimeout(350); await ready(page);
    assert.equal(await sheetCode(page), null, 'A→B→A: alter Dialog bleibt geschlossen');
    assert.equal(await page.evaluate(() => window.__g.current()), false, 'Bindung nach A→B→A ungültig (neue Generation trotz gleichem Konto)');
    await page.evaluate(() => { window.__oldBtn.click(); }); await page.waitForTimeout(250);
    assert.equal(await sheetCode(page), null, 'abgelöster Knopf öffnet keinen Dialog');
    assert.equal((await diag(page)).dialogs, 0); assert.equal((await diag(page)).listeners, base);
    await openView(page);
    await page.evaluate(async () => { const C = await import('/js/cloud.js'); await C.signOut(); }); await page.waitForTimeout(400);
    assert.equal(await sheetCode(page), null, 'nach Abmelden geschlossen');
    assert.equal((await diag(page)).dialogs, 0);
  }, { ...ON, ...SEEDB });
await appScenario(id(9, 'C B37 Akutmeldung aus anderem Tab (echter zweiter Tab) erscheint in der offenen Profilansicht'),
  baseState(), '#/settings', async ({ page, newTab }) => {
    await ready(page); await seedProfile(page, {});
    await openView(page);
    assert.equal(await page.evaluate(() => !!document.querySelector('#sheet [data-code="SAFETY_DISPLAY"]')), false);
    const t2 = await newTab({}, '#/training'); await ready(t2);
    await openReport(t2); await click(t2, 'emergencySigns', 'yes'); await t2.waitForTimeout(500);
    for (let i = 0; i < 30 && !(await page.evaluate(() => !!document.querySelector('#sheet [data-code="SAFETY_DISPLAY"]'))); i++) await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => !!document.querySelector('#sheet [data-code="SAFETY_DISPLAY"]')), true, 'Warnung in der Ansicht');
    assert.equal(await sheetCode(page), 'SAFETY_PROFILE_SHOW');
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
  }, ON);
await appScenario(id(10, 'D B37 Profiländerung aus anderem Tab: Ansicht zeigt neuen Stand mit Hinweis, nie den alten als aktuell'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page, {});
    await openView(page);
    assert.equal(await showAttr(page, 'data-state'), 'current'); assert.equal(await shownValue(page, 'answers.pregnancy'), 'no');
    const r = await seedProfile(page, { 'answers.pregnancy': 'yes' });
    assert.equal(r.revision, 2);
    assert.equal(await showAttr(page, 'data-state'), 'changed'); assert.equal(await showAttr(page, 'data-revision'), '2');
    assert.equal(await shownValue(page, 'answers.pregnancy'), 'yes');
    assert.equal(await page.evaluate(() => !!document.querySelector('#sheet [data-code="SAFETY_PROFILE_SHOW_CHANGED"]')), true);
  }, ON);
await appScenario(id(11, 'D B37 Store wird während der Ansicht unlesbar: kein alter Stand, Hinweis „nicht verfügbar“'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page, {});
    await openView(page);
    await page.evaluate((k) => { localStorage.setItem(k, '{kaputt'); window.dispatchEvent(new StorageEvent('storage', { key: k, storageArea: localStorage })); }, SKEY);
    await page.waitForTimeout(400);
    assert.notEqual(await showAttr(page, 'data-state'), 'current');
    assert.equal(await page.evaluate(() => !!document.querySelector('#sheet [data-code="SAFETY_PROFILE_SHOW_UNAVAILABLE"]')), true);
    assert.equal(await page.evaluate(() => !!document.querySelector('#sheet [data-code="SAFETY_PROFILE_SHOW"] dl')), false, 'keine Antworten mehr angezeigt');
  }, ON);
await appScenario(id(12, 'A B37 Ersetzter Dialog (Ansicht → Meldung) meldet die Ansicht ab; Schließen → Ausgangswert'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page, {}); const base = (await diag(page)).listeners;
    await openView(page);
    await page.locator('#sheet [data-code="SAFETY_PROFILE_REPORT"]').click(); await page.locator('#sheet [data-code="SAFETY_CHECK"]').waitFor();
    assert.equal((await diag(page)).dialogs, 1, 'nur der Meldedialog ist offen');
    await page.locator('#sheet [data-code="SAFETY_CHECK_CLOSE"]').click(); await page.waitForTimeout(200);
    await assertClosed(page, base, 'nach Schließen');
  }, ON);

// ============================================== E–K: B38 gespeichertes Profil + gebundener Check im Core =================
await appScenario(id(13, 'E/F B38 Herkunft: gespeichertes Profil + an „apply“ gebundener Check; andere Aktion nutzt ihn nicht'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    const before = await gateOf(page, 'aiplan.apply');
    assert.equal(before.provenance, null, 'ohne gespeichertes Profil: bisheriger Weg');
    const s = await seedProfile(page, { 'answers.pregnancy': 'yes' }, USER, 'apply');
    assert.ok(s.checkId);
    const g = await gateOf(page, 'aiplan.apply');
    assert.equal(g.allowed, false); assert.equal(g.released, false);
    assert.equal(g.provenance.profileSource, 'safety_store'); assert.equal(g.provenance.profileId, s.profileId); assert.equal(g.provenance.profileRevision, s.revision);
    assert.equal(g.provenance.checkSource, 'safety_store_bound'); assert.equal(g.provenance.checkId, s.checkId); assert.equal(g.provenance.checkAction, 'apply'); assert.equal(g.provenance.action, 'apply');
    assert.ok(g.codes.includes('PREGNANCY_SCOPE'), 'Antwort aus dem gespeicherten Profil wirkt');
    assert.equal(g.codes.includes('CHECK_MISSING'), false, 'gebundener Check wird genutzt');
    assert.equal(g.codes.includes('SAFETY_MISSING'), false);
    const other = await gateOf(page, 'aiplan.fitPlan');
    assert.equal(other.provenance.checkSource, 'none'); assert.equal(other.provenance.checkId, null); assert.equal(other.provenance.action, 'substitute');
    assert.ok(other.codes.includes('CHECK_MISSING'), 'Check einer anderen Aktion wird nicht wiederverwendet');
    const sess = await gateOf(page, 'store.startSession');
    assert.equal(sess.provenance.checkSource, 'none');
  }, ON);
await appScenario(id(14, 'F B38 Profilrevision ändert sich: gebundener Check gilt nicht mehr (kein Weiterverwenden)'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    const s = await seedProfile(page, {}, USER, 'apply');
    let g = await gateOf(page, 'aiplan.apply'); assert.equal(g.provenance.checkId, s.checkId);
    await seedProfile(page, { 'answers.pregnancy': 'unknown' });
    g = await gateOf(page, 'aiplan.apply');
    assert.equal(g.provenance.profileRevision, 2);
    assert.equal(g.provenance.checkSource, 'none', 'Check der alten Revision nicht genutzt');
    assert.ok(g.codes.includes('CHECK_MISSING'));
    assert.equal(g.allowed, false);
  }, ON);
await appScenario(id(15, 'G B38 „unbekannt“, „möchte ich nicht sagen“ und „ja“ bleiben im Core unterscheidbar'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    await seedProfile(page, { 'answers.pregnancy': 'unknown' });
    const u = await gateOf(page, 'aiplan.apply');
    assert.equal((await env(page)).body.profile.answers.pregnancy.value, 'unknown', 'Unterscheidung im Store erhalten');
    await seedProfile(page, { 'answers.pregnancy': 'declined' });
    const d = await gateOf(page, 'aiplan.apply');
    assert.equal((await env(page)).body.profile.answers.pregnancy.value, 'declined');
    await seedProfile(page, { 'answers.pregnancy': 'yes' });
    const y = await gateOf(page, 'aiplan.apply');
    // Core-Vertrag (P0.1a, unverändert): „unbekannt“ und „fehlend“ ergeben beide SAFETY_MISSING (konservativ gleich);
    // die Unterscheidung bleibt im gespeicherten Profil und in der Anzeige erhalten (dokumentierte Grenze, Bericht §B38).
    assert.ok(u.codes.includes('SAFETY_MISSING'), u.codes.join()); assert.equal(u.codes.includes('SAFETY_DECLINED'), false);
    assert.ok(d.codes.includes('SAFETY_DECLINED'), d.codes.join()); assert.equal(d.codes.includes('SAFETY_MISSING'), false);
    assert.ok(y.codes.includes('PREGNANCY_SCOPE')); assert.equal(y.codes.includes('SAFETY_DECLINED') || y.codes.includes('SAFETY_MISSING'), false);
    for (const g of [u, d, y]) { assert.equal(g.allowed, false); assert.equal(g.provenance.profileSource, 'safety_store'); }
  }, ON);
for (const [n, label, legacy, over, refs] of [
  [16, 'Alt-Fragebogen „schwanger“ vs. neues „Nein“', { aiPlanAnswers: { sex: 'f', phase: 'pregnant' } }, {}, 1],
  [17, 'früherer Schlauchmagen-Hinweis vs. neues „Nein“', { healthHistory: [{ topic: 'bariatric', at: 1765000000000, source: 'fx' }] }, {}, 1],
]) {
  await appScenario(id(n, `H B38 ${label}: SAFETY_CONFLICT nur durch Althinweis, gespeicherte Antworten unverändert`),
    baseState(legacy), '#/training', async ({ page }) => {
      await ready(page); await seedProfile(page, over);
      const before = JSON.stringify((await env(page)).body.profile);
      const g = await gateOf(page, 'aiplan.apply');
      assert.ok(g.codes.includes('SAFETY_CONFLICT'), g.codes.join());
      assert.ok(g.provenance.legacyOnlyCodes.includes('SAFETY_CONFLICT'), 'Herkunft: Althinweis');
      assert.ok(g.provenance.legacyHistoryRefs >= refs);
      assert.equal(g.allowed, false);
      assert.equal(JSON.stringify((await env(page)).body.profile), before, 'gespeichertes Profil unverändert (nichts übernommen)');
      const stP = await page.evaluate(async () => { const S = await import('/js/store.js'); return JSON.stringify({ a: S.state.aiPlanAnswers || null, h: S.state.healthHistory || null }); });
      assert.equal(stP, JSON.stringify({ a: legacy.aiPlanAnswers || null, h: legacy.healthHistory || null }), 'Altdaten unverändert');
    }, ON);
}
await appScenario(id(18, 'H B38 Alt-Ausschluss (👎 Schmerz) bleibt wirksam: Ausschlüsse gelten als unbestätigt'),
  baseState({ exercises: { fx1: { name: 'Bankdrücken', feedback: { v: 'down', why: 'pain' } } } }), '#/training', async ({ page }) => {
    await ready(page); await seedProfile(page, {});
    const g = await gateOf(page, 'aiplan.apply');
    assert.ok(g.provenance.legacyExclusions >= 1);
    assert.ok(g.codes.includes('SAFETY_UNCONFIRMED'), g.codes.join());
    assert.equal(g.allowed, false);
  }, ON);
await appScenario(id(19, 'I B38 Altwarnung (alter Check „dringend“) bleibt neben gespeichertem Profil wirksam'),
  baseState({ safetyCheck: { schemaVersion: 3, checkId: 'fx-legacy', emergencySigns: 'no', urgentSigns: 'yes', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' } }), '#/training', async ({ page }) => {
    await ready(page); await seedProfile(page, {}, USER, 'apply');
    const g = await gateOf(page, 'aiplan.apply');
    assert.equal(g.provenance.profileSource, 'safety_store');
    assert.ok(g.codes.includes('URGENT_REPORTED'), g.codes.join());
    assert.equal(g.route, 'URGENT_MEDICAL');
  }, ON);
await appScenario(id(20, 'J B38 Store unlesbar + Akutmeldung: konservativ (bisheriger Weg), Akut hat Vorrang'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await seedProfile(page, {}, USER, 'apply');
    await page.evaluate((k) => { localStorage.setItem(k, '{kaputt'); window.dispatchEvent(new StorageEvent('storage', { key: k, storageArea: localStorage })); }, SKEY);
    await page.waitForTimeout(300);
    await openReport(page); await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(300);
    const g = await gateOf(page, 'aiplan.apply');
    assert.equal(g.provenance, null, 'kein Profil aus unlesbarem Store');
    assert.ok(g.codes.includes('EMERGENCY_REPORTED')); assert.equal(g.route, 'EMERGENCY_NOW');
    assert.equal(g.allowed, false);
  }, ON);
await appScenario(id(21, 'K B38 Vollständiges „Nein“-Profil + gebundene Checks für alle Aktionen: nichts wird freigegeben'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    for (const a of ['apply', 'substitute', 'session_start', 'adapt', 'deload']) await seedProfile(page, {}, USER, a);
    assert.deepEqual(await releasedAny(page), []);
    const g = await gateOf(page, 'aiplan.apply'); assert.equal(g.provenance.checkSource, 'safety_store_bound');
  }, ON);

// ============================================== L–Q: B39 SAFETY_CHANGED minimal dauerhaft =================================
const clarYes = async (page) => { await openReport(page); await click(page, 'newRestrictionOrHealthChange', 'yes'); await page.waitForTimeout(450); };
await appScenario(id(22, 'L B39 Neue Einschränkung „Ja“: gespeichert (eigene Klärungsart), nach Neuladen wirksam, kein Notfall'),
  baseState(), '#/training', async ({ page, reload }) => {
    await ready(page); await clarYes(page);
    const p = await persist(page); assert.equal(p.state, 'saved'); assert.match(p.text, /^Angabe /);
    const w = await warningsOf(page);
    assert.ok(w.some((x) => x.kind === 'local_unverified_clarification' && x.reasonCodes.includes('SAFETY_CHANGED')));
    assert.equal(w.some((x) => x.kind !== 'local_unverified_clarification' && x.reasonCodes.includes('SAFETY_CHANGED')), false, 'nicht als Akutwarnung');
    await reload(); await ready(page);
    assert.equal(await clarCodes(page), 'NEEDS_CLARIFICATION');
    const g = await gateOf(page, 'aiplan.apply');
    assert.ok(g.codes.includes('SAFETY_CHANGED')); assert.ok(g.details.includes('RETAINED_CLARIFICATION'));
    assert.equal(g.route, 'NEEDS_CLARIFICATION'); assert.notEqual(await noticeKind(page), 'EMERGENCY_NOW');
    assert.equal(g.allowed, false);
  }, ON);
await appScenario(id(23, 'M B39 Anderer Tab sieht die gespeicherte Klärung'),
  baseState(), '#/training', async ({ page, newTab }) => {
    await ready(page); await clarYes(page);
    const t2 = await newTab({}, '#/training'); await ready(t2);
    assert.equal(await clarCodes(t2), 'NEEDS_CLARIFICATION');
    assert.ok((await gateOf(t2, 'store.startSession')).codes.includes('SAFETY_CHANGED'));
  }, ON);
await appScenario(id(24, 'N B39 Kontotrennung: B sieht A’s Klärung nicht; zurück bei A wieder wirksam'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await clarYes(page);
    await page.locator('#sheet [data-code="SAFETY_CHECK_CLOSE"]').click();
    await use(page, 'fx-b'); await page.waitForTimeout(300); await ready(page);
    assert.equal(await clarCodes(page), null);
    assert.equal((await gateOf(page, 'aiplan.apply')).codes.includes('SAFETY_CHANGED'), false);
    assert.deepEqual(await storedCodes(page, BKEY), []);
    await use(page, USER); await page.waitForTimeout(300); await ready(page);
    assert.equal(await clarCodes(page), 'NEEDS_CLARIFICATION');
  }, { ...ON, ...SEEDB });
await appScenario(id(25, 'O B39 Klärung + Akutmeldung: Akut hat Vorrang, beide gespeichert und getrennt'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await clarYes(page); await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(450);
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
    const g = await gateOf(page, 'aiplan.apply'); assert.equal(g.route, 'EMERGENCY_NOW'); assert.ok(g.codes.includes('SAFETY_CHANGED')); assert.ok(g.codes.includes('EMERGENCY_REPORTED'));
    const w = await warningsOf(page);
    assert.ok(w.some((x) => x.kind === 'local_unverified_clarification'));
    assert.ok(w.some((x) => x.reasonCodes.includes('EMERGENCY_REPORTED') && x.kind !== 'local_unverified_clarification'));
  }, ON);
await appScenario(id(26, 'P B39 Speicherfehler: nicht „gespeichert“, flüchtig wirksam, technischer Fehler sichtbar'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    await page.evaluate(() => { window.__flushPlan = [{ fail: 'WRITE_FAILED' }, { fail: 'WRITE_FAILED' }]; });
    await click(page, 'newRestrictionOrHealthChange', 'yes'); await page.waitForTimeout(450);
    const p = await persist(page); assert.equal(p.state, 'failed'); assert.match(p.text, /^Angabe wirkt\. Speichern ist fehlgeschlagen/); assert.doesNotMatch(p.text, /(?<!nicht )gespeichert\b(?! ist)/); assert.match(p.text, /technisch: WRITE_FAILED/);
    assert.equal(await clarCodes(page), 'NEEDS_CLARIFICATION', 'flüchtig wirksam');
    assert.ok((await gateOf(page, 'aiplan.apply')).codes.includes('SAFETY_CHANGED'));
    assert.deepEqual(await storedCodes(page), []);
  }, WR);
await appScenario(id(27, 'Q B39 Keine Auflösung: späteres „Nein“ und Profiländerung entfernen die Klärung nicht'),
  baseState(), '#/training', async ({ page, reload }) => {
    await ready(page); await clarYes(page);
    await click(page, 'newRestrictionOrHealthChange', 'no'); await page.waitForTimeout(300);
    await page.locator('#sheet [data-code="SAFETY_CHECK_CLOSE"]').click();
    await seedProfile(page, {});
    await seedProfile(page, { 'answers.pregnancy': 'unknown' });
    await reload(); await ready(page);
    assert.ok((await storedCodes(page)).includes('SAFETY_CHANGED'));
    assert.equal(await clarCodes(page), 'NEEDS_CLARIFICATION');
    assert.ok((await gateOf(page, 'aiplan.apply')).codes.includes('SAFETY_CHANGED'));
  }, ON);

// ============================================== R–U: B40/B41 Entwürfe, Bestätigung, Speicherstatus ======================
await appScenario(id(28, 'R B40 Register voll: ältere offene Entwürfe ausgemustert, neue (später angelegte) gehen, Akutpfad unberührt'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    const r = await page.evaluate(async () => {
      const SG = await import('/js/safety-gate.js'); const list = [];
      for (let i = 0; i < 500; i++) list.push(SG.beginProfileEdit());
      window.__first = list[0];
      return { errs: list.filter((p) => p.errors.length).length, reg: SG.storeIntegrationStatus().draftRegistry };
    });
    assert.equal(r.errs, 0); assert.equal(r.reg.size, 500);
    await page.waitForTimeout(1100);
    const after = await page.evaluate(async () => {
      const SG = await import('/js/safety-gate.js'); const pd = SG.beginProfileEdit();
      for (const k of SG.PROFILE_KEYS) SG.selectProfileField(pd, k, k === 'ageBand' ? 'adult_18_64' : 'no');
      const old = window.__first; for (const k of SG.PROFILE_KEYS) SG.selectProfileField(old, k, k === 'ageBand' ? 'adult_18_64' : 'no');
      const ro = await SG.confirmProfile(old);
      return { newErr: pd.errors, newState: pd.state, oldResult: ro.code || ro.outcome || (ro.ok ? 'OK' : 'FAIL'), oldOk: ro.ok === true, reg: SG.storeIntegrationStatus().draftRegistry };
    });
    assert.deepEqual(after.newErr, []); assert.equal(after.newState, 'open');
    assert.equal(after.oldOk, false, 'ausgemusterter Entwurf nicht bestätigbar');
    assert.equal(after.reg.size, 500); assert.ok(after.reg.retired >= 1);
    const e0 = await env(page); assert.equal(e0 && e0.body ? e0.body.profile : null, null, 'nichts bestätigt');
    await openReport(page); await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(450);
    assert.equal((await persist(page)).state, 'saved', 'Akutmeldung trotz vollem Register gespeichert');
    assert.ok((await storedCodes(page)).includes('EMERGENCY_REPORTED'));
  }, ON);
await appScenario(id(29, 'R/B41 Registrierung abgelehnt (gleiche Sekunde, Register voll): Fehler sofort sichtbar, keine bestätigbare Form'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page);
    // Deterministisch: Beginn einer neuen Sekunde abwarten, dann 501 Entwürfe und das Öffnen des Dialogs in derselben
    // Sekunde (Entstehungszeit hat Sekundengenauigkeit; die Untergrenze lehnt gleich alte Entwürfe ab).
    await page.evaluate(() => { location.hash = '#/settings'; }); await page.waitForTimeout(250);
    await page.evaluate(async () => {
      const SG = await import('/js/safety-gate.js'); const SPU = await import('/js/safety-profile-ui.js');
      while (Date.now() % 1000 > 200) await new Promise((r) => setTimeout(r, 10));
      for (let i = 0; i < 501; i++) SG.beginProfileEdit();
      SPU.openProfile();
    });
    await page.locator('#sheet [data-code="SAFETY_PROFILE"]').waitFor();
    const ui = await page.evaluate(() => { const r = document.querySelector('#sheet [data-code="SAFETY_PROFILE"]'); return { state: r.getAttribute('data-state'), enabled: [...r.querySelectorAll('.sc-a')].filter((b) => !b.disabled).length, text: r.textContent }; });
    assert.equal(ui.enabled, 0, 'keine Antwort wählbar');
    assert.match(ui.text, /DRAFT_RETIRED|DRAFT_LIMIT/);
    const act = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const hd = SG.beginSafetyReport({ kind: 'action' }); return { registered: hd.registered, errors: hd.registrationErrors || hd.errors }; });
    assert.equal(act.registered, false);
  }, ON);
await appScenario(id(30, 'S B40 Aufgegebene Entwürfe (Profil, Aktionscheck) sind nicht bestätigbar; laufende Bestätigung unberührt'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await seedProfile(page, {});
    const r = await page.evaluate(async () => {
      const SG = await import('/js/safety-gate.js');
      const pd = SG.beginProfileEdit(); SG.selectProfileField(pd, 'answers.pregnancy', 'unknown');
      SG.abandonProfileEdit(pd); const rp = await SG.confirmProfile(pd);
      const hd = SG.beginSafetyReport({ kind: 'action' }); for (const f of SG.CHECK_FIELDS) SG.answerSafetyField(hd, f, 'no', {});
      SG.abandonSafetyReport(hd); const rc = await SG.confirmSafetyReport(hd);
      // laufende Bestätigung: abandon während confirming ändert nichts
      const pd2 = SG.beginProfileEdit(); SG.selectProfileField(pd2, 'answers.pregnancy', 'unknown');
      const pr = SG.confirmProfile(pd2); const ab = SG.abandonProfileEdit(pd2); const r2 = await pr;
      return { profileOk: rp.ok === true, checkSaved: !!rc && rc.adopted === true, abandonDuring: ab, runningOk: r2.ok === true, rev: SG.profileState().profile.revision };
    });
    assert.equal(r.profileOk, false); assert.equal(r.checkSaved, false);
    assert.equal(r.abandonDuring, false, 'laufende Bestätigung wird nicht aufgegeben'); assert.equal(r.runningOk, true); assert.equal(r.rev, 2);
    assert.deepEqual(Object.keys((await env(page)).body.checks), []);
  }, ON);
await appScenario(id(31, 'T B41 Check-Übernahme gemeldet, aber nicht gespeichert (WRITE_UNVERIFIED): nie „gespeichert“; Wiederholung klappt'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await seedProfile(page, {});
    const r = await page.evaluate(async () => {
      const SG = await import('/js/safety-gate.js'); window.__commitCheckPlan = [{ fakeAdopted: true }];
      const hd = SG.beginSafetyReport({ kind: 'action' }); for (const f of SG.CHECK_FIELDS) SG.answerSafetyField(hd, f, 'no', {});
      const a = await SG.confirmSafetyReport(hd);
      const hd2 = SG.beginSafetyReport({ kind: 'action' }); for (const f of SG.CHECK_FIELDS) SG.answerSafetyField(hd2, f, 'no', {});
      const b = await SG.confirmSafetyReport(hd2);
      return { a: { adopted: a.adopted === true, err: a.saveError || null }, b: { adopted: b.adopted === true, err: b.saveError || null } };
    });
    assert.equal(r.a.adopted, false); assert.equal(r.a.err, 'WRITE_UNVERIFIED');
    assert.equal(r.b.adopted, true, 'neuer Versuch speichert nachweisbar'); assert.equal(r.b.err, null);
    assert.equal(Object.keys((await env(page)).body.checks).length, 1);
  }, WR);
await appScenario(id(32, 'U B41 Gemischte Zustände: genaue Zahlen, kein Pauschalerfolg; Verlust nach „gespeichert“ wird angezeigt'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(400);
    await page.evaluate(() => { window.__flushPlan = [{ fail: 'WRITE_FAILED' }]; }); await click(page, 'urgentSigns', 'yes'); await page.waitForTimeout(400);
    await page.evaluate(() => { window.__flushPlan = [{ fail: 'WRITE_UNVERIFIED' }]; }); await click(page, 'newPainOrAcuteIllness', 'yes'); await page.waitForTimeout(400);
    let p = await persist(page);
    // Zählung: „nicht gespeichert“ = nachweislich gescheitert; unklarer Ausgang wird getrennt genannt (nie als „nicht gespeichert“).
    assert.match(p.text, /^Meldungen wirken\. 1 von 3 nicht gespeichert: 1 gespeichert, 1 fehlgeschlagen, 1 mit unklarem Speicherausgang\./);
    assert.equal(p.state, 'failed');
    await page.evaluate((k) => { window.__flushPlan = [{ fail: 'WRITE_FAILED' }, { fail: 'WRITE_FAILED' }, { fail: 'WRITE_FAILED' }]; localStorage.removeItem(k); window.dispatchEvent(new StorageEvent('storage', { key: k, storageArea: localStorage })); }, SKEY);
    await page.waitForTimeout(500);
    p = await persist(page);
    assert.doesNotMatch(p.text, /Alle \d+ gespeichert/); assert.match(p.text, /nicht mehr nachweisbar|nicht gespeichert/);
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW', 'Warnung bleibt flüchtig wirksam');
  }, WR);
await appScenario(id(33, 'U B41 Profil gespeichert, danach anderer Tab ändert es: Ergebnis als nicht mehr aktuell gekennzeichnet'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page);
    const r = await page.evaluate(async () => {
      const SG = await import('/js/safety-gate.js'); const pd = SG.beginProfileEdit();
      for (const k of SG.PROFILE_KEYS) SG.selectProfileField(pd, k, k === 'ageBand' ? 'adult_18_64' : 'no');
      const res = await SG.confirmProfile(pd); window.__pd = pd; return { ok: res.ok, now: SG.profileOutcomeCurrent(pd) };
    });
    assert.equal(r.ok, true); assert.equal(r.now, 'current');
    await seedProfile(page, { 'answers.pregnancy': 'unknown' });
    assert.equal(await page.evaluate(async () => (await import('/js/safety-gate.js')).profileOutcomeCurrent(window.__pd)), 'changed');
    await page.evaluate((k) => { localStorage.removeItem(k); window.dispatchEvent(new StorageEvent('storage', { key: k, storageArea: localStorage })); }, SKEY);
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(async () => (await import('/js/safety-gate.js')).profileOutcomeCurrent(window.__pd)), 'missing');
  }, ON);

// ============================================== V–Z: Datenpfade, Flag aus, Akutpfad, S3, neutrale Doku ===================
await appScenario(id(34, 'V Datenpfad: Profil/Klärung/Warnung nie in S.state, Cloud-Upserts oder Konsole'),
  baseState(), '#/training', async ({ page, consoleLines }) => {
    await ready(page); await seedProfile(page, { 'answers.pregnancy': 'yes' }, USER, 'apply'); await clarYes(page); await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(400);
    await page.locator('#sheet [data-code="SAFETY_CHECK_CLOSE"]').click();
    await openView(page); await page.waitForTimeout(200);
    const leaks = await page.evaluate(() => {
      const appKeys = Object.keys(localStorage).filter((k) => k.startsWith('jabbynator.'));
      const appRaw = appKeys.map((k) => localStorage.getItem(k)).join('\n');
      const ups = (window.__upserts || []).join('\n');
      const rx = /SAFETY_CHANGED|local_unverified_clarification|safety_store|fxprof|azm\.safety/;
      return { app: rx.test(appRaw), upserts: rx.test(ups) };
    });
    assert.deepEqual(leaks, { app: false, upserts: false });
    const mem = await page.evaluate(async () => { const S = await import('/js/store.js'); return /SAFETY_CHANGED|local_unverified|safety_store|fxprof|azm\.safety/.test(JSON.stringify(S.state)); });
    assert.equal(mem, false, 'auch nicht im Arbeitsspeicher-Zustand S.state');
    assert.equal(consoleLines.filter((l) => HEALTH_RX.test(l)).length, 0, consoleLines.filter((l) => HEALTH_RX.test(l)).join('\n'));
  }, ON);
await appScenario(id(35, 'W Flag aus: kein Store, keine Herkunft, keine Klärung, keine Dialogbindung, nichts geschrieben'),
  baseState(), '#/training', async ({ page }) => {
    const s = await integ(page); assert.equal(s.enabled, false);
    const g = await gateOf(page, 'aiplan.apply'); assert.equal(g.provenance, null); assert.equal(g.codes.includes('SAFETY_CHANGED'), false);
    assert.equal(await clarCodes(page), null);
    await page.evaluate(async () => { const U = await import('/js/safety-check-ui.js'); U.showStaticInfo(); });
    assert.equal((await diag(page)).dialogs, 0);
    assert.equal(await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('azm.safety'))), false);
    assert.equal(await page.evaluate(async () => (await import('/js/safety-profile-ui.js')).showProfile()), null);
  });
for (const [n, label, opt] of [[36, 'Module nicht ladbar', { blockModules: true }], [37, 'ohne Web Locks', { noLocks: true }], [38, 'Speicher gesperrt', { blockStorage: true }]]) {
  await appScenario(id(n, `X Akutpfad unabhängig (${label}): Notfall-Meldung wirkt sofort`), baseState(), '#/training', async ({ page }) => {
    if (!opt.blockModules) await ready(page); else await page.waitForTimeout(400);
    await openReport(page);
    await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(300);
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
    assert.deepEqual(await releasedAny(page), []);
  }, { ...ON, ...opt });
}
await appScenario(id(39, 'Y Ab Akutmeldung: kein Start, kein Fortsetzen, keine Freigabe; Klärung allein startet auch nichts'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await clarYes(page);
    assert.equal(await page.evaluate(async () => { const S = await import('/js/store.js'); return S.state.active ? 'active' : null; }), null);
    await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(300);
    assert.deepEqual(await releasedAny(page), []);
    const g = await gateOf(page, 'store.startSession'); assert.equal(g.allowed, false); assert.equal(g.route, 'EMERGENCY_NOW');
    assert.equal(await page.evaluate(async () => { const S = await import('/js/store.js'); return S.state.active ? 'active' : null; }), null, 'keine Session gestartet');
  }, ON);
await appScenario(id(40, 'Z Neutrale Dokumentation bleibt möglich: leere Aufzeichnung starten und beenden trotz Warnung/Klärung'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await clarYes(page); await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(300);
    await page.locator('#sheet [data-code="SAFETY_CHECK_CLOSE"]').click();
    const r = await page.evaluate(async () => {
      const S = await import('/js/store.js'); const s = S.startRecording(); const a = S.state.active;
      const info = { started: !!a, entries: a ? a.entries.length : -1, planRef: a ? (a.dayId || null) : 'x' };
      const done = S.finishSession(a); return { ...info, finished: !!done && !S.state.active };
    });
    assert.equal(r.started, true); assert.equal(r.entries, 0); assert.equal(r.finished, true);
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW', 'Warnung bleibt nach Doku bestehen');
  }, ON);

await appScenario(id(41, 'U B41 Bestätigung während Kontowechsel: Ergebnis gilt nur für A (gespeichert dort), nie als aktueller Stand von B'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page);
    const r = await page.evaluate(async () => {
      const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
      const pd = SG.beginProfileEdit(); for (const k of SG.PROFILE_KEYS) SG.selectProfileField(pd, k, k === 'ageBand' ? 'adult_18_64' : 'no');
      window.__commitProfilePlan = [{ after: 600 }];
      const pr = SG.confirmProfile(pd); setTimeout(() => S.useAccount('fx-b'), 100);
      const res = await pr; return { outcome: res.outcome, now: SG.profileOutcomeCurrent(pd), bState: SG.profileState().state };
    });
    assert.equal(r.outcome, 'SAVED', 'Speicherung gehört zu A (vor dem Wechsel begonnen, dort nachgewiesen)');
    assert.equal(r.now, 'stale', 'nicht als aktueller Stand des neuen Kontos');
    assert.equal(r.bState, 'none');
    assert.equal((await env(page)).body.profile.revision, 1);
    const eb = await env(page, BKEY); assert.equal(eb && eb.body ? eb.body.profile : null, null, 'B bekommt nichts');
  }, { ...WR, ...SEEDB });
await appScenario(id(42, 'U B41 Unveränderter Entwurf, während ein anderer Vorgang die Revision ändert: kein NO_CHANGE, sondern Konflikt'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page);
    const r = await page.evaluate(async () => {
      const SG = await import('/js/safety-gate.js');
      const pd = SG.beginProfileEdit(); for (const k of SG.PROFILE_KEYS) SG.selectProfileField(pd, k, k === 'ageBand' ? 'adult_18_64' : 'no'); await SG.confirmProfile(pd);
      const pd2 = SG.beginProfileEdit();
      const pd3 = SG.beginProfileEdit(); SG.selectProfileField(pd3, 'answers.pregnancy', 'unknown'); const r3 = await SG.confirmProfile(pd3);
      const r2 = await SG.confirmProfile(pd2);
      return { r3: r3.outcome, r2: r2.outcome, r2ok: r2.ok, now2: SG.profileOutcomeCurrent(pd2), rev: SG.profileState().profile.revision };
    });
    assert.equal(r.r3, 'SAVED'); assert.equal(r.rev, 2);
    assert.notEqual(r.r2, 'NO_CHANGE'); assert.equal(r.r2, 'PROFILE_CONFLICT'); assert.equal(r.r2ok, false);
    assert.notEqual(r.now2, 'current');
  }, WR);

await appScenario(id(43, 'A B37 Dialog wird ohne Schließen ersetzt (anderes Sheet): Ansicht meldet Abonnement sofort ab'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page, {}); const base = (await diag(page)).listeners;
    await openView(page);
    assert.equal((await diag(page)).listeners, base + 1);
    await page.evaluate(async () => { const U = await import('/js/safety-check-ui.js'); U.showStaticInfo(); }); await page.waitForTimeout(150);
    assert.equal(await sheetCode(page), 'SAFETY_STATIC_INFO');
    const d = await diag(page);
    assert.equal(d.dialogs, 1, 'nur die Notfall-Hilfe ist registriert'); assert.equal(d.listeners, base + 1, 'Abonnement der Ansicht abgemeldet');
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.useAccount('fx-b'); }); await page.waitForTimeout(400);
    await assertClosed(page, base, 'nach Wechsel');
  }, { ...ON, ...SEEDB });
await appScenario(id(44, 'U B41 Einzelne Meldung gespeichert, danach extern entfernt: „nicht mehr nachweisbar“, nie weiter „gespeichert“'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    await click(page, 'urgentSigns', 'yes'); await page.waitForTimeout(400);
    assert.equal((await persist(page)).state, 'saved');
    await page.evaluate((k) => { window.__flushPlan = [{ fail: 'WRITE_FAILED' }, { fail: 'WRITE_FAILED' }]; localStorage.removeItem(k); window.dispatchEvent(new StorageEvent('storage', { key: k, storageArea: localStorage })); }, SKEY);
    await page.waitForTimeout(500);
    const p = await persist(page);
    assert.equal(p.state, 'failed'); assert.match(p.text, /nicht mehr nachweisbar gespeichert/); assert.match(p.text, /NO_LONGER_STORED/);
    assert.equal(await noticeKind(page), 'URGENT_MEDICAL', 'Warnung wirkt weiter');
  }, WR);

await finish();
