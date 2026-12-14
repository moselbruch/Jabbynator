// P0.1c.3b.2 – Sicherheitsprofil-Oberfläche, Profilbestätigung und gezielte Integrationshärtung (B31–B36, O20) in der
// ECHTEN App (Chromium). Integration nur über die Testfassung von js/safety-dev-config.js (die App-Datei bleibt false).
// Ausschließlich synthetische Daten, kein Netz, keine Supabase, keine KI, kein Service Worker.
import assert from 'node:assert/strict';
import { appScenario as runScenario, baseState, finish, USER, KEY } from './app-harness.mjs';
import { storageKeyFor } from '../../js/safety-local-store.js';
import { TRAINING_TOPICS } from '../../js/core/contracts.js';

const ON = { integration: true };
const SEEDB = { seed: { 'jabbynator.v1.fx-b': JSON.stringify(baseState({ profile: { name: 'B-FX', gender: 'male' } })) } };
const WR = { integration: true, wrapStores: true };
const UKEY = `user:${USER}`;
const SKEY = storageKeyFor(UKEY);
const BKEY = storageKeyFor('user:fx-b');
const GKEY = storageKeyFor('guest');
const LOCK = `azm.safety.v1.lock.${UKEY}`;
const PK = ['ageBand', ...TRAINING_TOPICS.map((t) => `answers.${t}`)];
const FIELDS = ['emergencySigns', 'urgentSigns', 'newPainOrAcuteIllness', 'newRestrictionOrHealthChange'];
// Nur zur Fehlersuche: ONLY=<Regex> führt nur passende Szenarien aus (Standard: alle).
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const appScenario = (name, ...a) => (ONLY && !ONLY.test(name) ? Promise.resolve() : runScenario(name, ...a));
const id = (n, t) => `[P01C3B2-${String(n).padStart(2, '0')}] ${t}`;

// ---------------------------------------------------------------- Hilfen ----------------------------------------------
const integ = (page) => page.evaluate(async () => (await import('/js/safety-gate.js')).storeIntegrationStatus());
const ready = async (page) => {
  for (let i = 0; i < 100; i++) { const s = await integ(page); if (!s.enabled || s.modulesLoadError || (s.contextKnown && s.modulesLoaded && (s.storeOpen || s.contextError))) return s; await page.waitForTimeout(50); }
  throw new Error('Integration nicht bereit');
};
const noticeKind = (page) => page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js'); const n = SG.currentNotice(S.state); return n ? n.kind : null; });
const releasedAny = (page) => page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
  return Object.keys(SG.ENTRY_POINTS).filter((ep) => SG.released(SG.gate(S.state, ep)) || SG.gate(S.state, ep).allowed); });
const env = (page, key = SKEY) => page.evaluate((k) => { const r = localStorage.getItem(k); if (r === null) return null; try { return JSON.parse(r); } catch { return 'UNREADABLE'; } }, key);
const raw = (page, key = SKEY) => page.evaluate((k) => localStorage.getItem(k), key);
const prof = async (page, key = SKEY) => { const e = await env(page, key); return e && e !== 'UNREADABLE' ? e.body.profile : null; };
const storedCodes = async (page, key = SKEY) => { const e = await env(page, key); return e && e !== 'UNREADABLE' ? [...new Set(e.body.warnings.flatMap((w) => w.reasonCodes))].sort() : []; };
const checksOf = async (page, key = SKEY) => { const e = await env(page, key); return e && e !== 'UNREADABLE' ? Object.values(e.body.checks) : []; };
const use = (page, uid) => page.evaluate(async (u) => { const S = await import('/js/store.js'); S.useAccount(u); }, uid);
const toasts = (page) => page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | '));
const holdLock = (page, name = LOCK) => page.evaluate((n) => new Promise((ok) => { navigator.locks.request(n, () => { ok(true); return new Promise((r) => { window.__releaseLock = r; }); }); }), name);
const releaseLock = (page) => page.evaluate(() => { if (window.__releaseLock) window.__releaseLock(); });

// Meldedialog (Akut/freiwillig, Check)
const openReport = async (page, sel = 'SAFETY_REPORT_OPEN') => { await page.locator(`#view [data-code="${sel}"]`).first().click(); await page.locator('#sheet [data-code="SAFETY_CHECK"]').waitFor(); };
const openAction = async (page) => { await page.locator('#view [data-code="SAFETY_ACTION_CHECK_OPEN"]').click(); await page.locator('#sheet [data-code="SAFETY_CHECK"][data-kind="action"]').waitFor(); };
const click = (page, f, v) => page.evaluate(([f, v]) => { const b = document.querySelector(`#sheet [data-key="${f}:${v}"]`); if (!b) return 'missing'; b.click(); return b.disabled ? 'disabled' : 'ok'; }, [f, v]);
const persist = (page) => page.evaluate(() => { const e = document.querySelector('#sheet [data-code="SAFETY_PERSIST"]'); return e ? { text: e.textContent, state: e.getAttribute('data-state') } : null; });
const closeReport = (page) => page.locator('#sheet [data-code="SAFETY_CHECK_CLOSE"]').click();
const SUCCESS = /^(?![\s\S]*nicht gespeichert)[\s\S]*gespeichert/;

// Profil-Dialog
const openProfileUI = async (page) => { await page.locator('#view [data-code="SAFETY_PROFILE_EDIT"]').click(); await page.locator('#sheet [data-code="SAFETY_PROFILE"]').waitFor(); };
const pick = (page, k, v) => page.locator(`#sheet [data-key="${k}:${v}"]`).click();
const fill = async (page, vals = {}, keys = PK) => { for (const k of keys) await pick(page, k, vals[k] ?? (k === 'ageBand' ? 'adult_18_64' : 'no')); };
const pstate = (page) => page.locator('#sheet [data-code="SAFETY_PROFILE"]').getAttribute('data-state');
const toSummary = async (page) => { await page.locator('#sheet [data-code="SAFETY_PROFILE_NEXT"]').click(); await page.locator('#sheet [data-code="SAFETY_PROFILE_SUMMARY"]').waitFor(); };
const confirmP = async (page) => {
  await page.locator('#sheet [data-code="SAFETY_PROFILE_CONFIRM"]').click();
  for (let i = 0; i < 120; i++) { const s = await pstate(page).catch(() => null); if (s !== 'CONFIRMING') return s; await page.waitForTimeout(50); }
  return 'TIMEOUT';
};
const captureViaUI = async (page, vals = {}) => { await openProfileUI(page); await fill(page, vals); await toSummary(page); return confirmP(page); };
const answersOf = (p) => Object.fromEntries(PK.map((k) => [k, k === 'ageBand' ? p.ageBand && p.ageBand.value : p.answers[k.slice(8)] && p.answers[k.slice(8)].value]));
/** Synthetisches Profil im Store des Kontos speichern (eigene Instanz, dann storage-Ereignis wie aus anderem Tab). */
const seedProfile = (page, over = {}, user = USER) => page.evaluate(async ([u, ov]) => {
  const core = await import('/js/azm-safety-core.browser.generated.js');
  const { createSafetyCapture } = await import('/js/safety-capture.js');
  const { createSafetyLocalStore, webLocksCoordinator, storageKeyFor: sk } = await import('/js/safety-local-store.js');
  let n = 0; const cap = createSafetyCapture(core, { now: Date.now, newId: () => `fxprof${Date.now()}-${++n}` });
  const contextKey = `user:${u}`;
  const store = createSafetyLocalStore(core, { storage: window.localStorage, now: Date.now, contextKey, generation: 0, coordinator: webLocksCoordinator(navigator.locks) });
  store.load();
  const ctx = { accountKey: contextKey, generation: 0 };
  const base = store.snapshot().profile;
  let pd = cap.createProfileDraft({ ...ctx, ...(base ? { baseProfile: base } : {}) }).draft; store.registerDraft(pd);
  const keys = base ? Object.keys(ov) : cap.REQUIRED_PROFILE_KEYS;
  for (const k of keys) pd = cap.selectProfileAnswer(pd, k, ov[k] ?? (k === 'ageBand' ? 'adult_18_64' : 'no')).draft;
  const r = await store.commitProfile(cap.confirmProfileDraft(pd, { ...ctx, ...(base ? { currentProfile: base } : {}) }));
  store.close();
  window.dispatchEvent(new StorageEvent('storage', { key: sk(contextKey), storageArea: localStorage }));
  await new Promise((x) => setTimeout(x, 150));
  return { adopted: r.adopted, errors: r.errors, revision: store.snapshot().profile && store.snapshot().profile.revision };
}, [user, over]);
/** Umschlag direkt ändern (wie ein anderer Tab, mit gültiger Integrität), danach storage-Ereignis. */
const mutateEnvelope = (page, fnSrc, key = SKEY, ctxKey = UKEY) => page.evaluate(async ([k, ck, src]) => {
  const { integrityOf } = await import('/js/safety-local-store.js');
  const e = JSON.parse(localStorage.getItem(k));
  // eslint-disable-next-line no-new-func
  new Function('body', src)(e.body);
  e.localRevision += 1; e.integrity = integrityOf(ck, e.localRevision, e.body);
  localStorage.setItem(k, JSON.stringify(e));
  window.dispatchEvent(new StorageEvent('storage', { key: k, storageArea: localStorage }));
  await new Promise((x) => setTimeout(x, 150));
}, [key, ctxKey, fnSrc]);

// ======================================================================= A: B31 (falsche Speicherbestätigung) ============
for (const [n, fault] of [[1, 'ACCOUNT_MISMATCH'], [2, 'EVENT_INVALID'], [3, 'INTERNAL_ERROR'], [4, 'THROW']]) {
  await appScenario(id(n, `B31 Übernahme abgelehnt (${fault}), andere Meldung schon gespeichert: nie „gespeichert“, Warnung wirkt, technischer Fehler sichtbar`),
    baseState(), '#/training', async ({ page }) => {
      await ready(page); await openReport(page);
      await click(page, 'urgentSigns', 'yes'); await page.waitForTimeout(400);
      assert.match((await persist(page)).text, SUCCESS, 'Kontrolle: erste Meldung gespeichert');
      await page.evaluate((f) => { window.__retainFault = f; }, fault);
      await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(500);
      const p = await persist(page);
      assert.doesNotMatch(p.text, SUCCESS); assert.match(p.text, /1 von 2 .*nicht gespeichert/);
      assert.equal(p.state, 'failed');
      if (fault !== 'THROW') assert.ok(p.text.includes(`technisch: ${fault}`), p.text); else assert.match(p.text, /technisch: [A-Z_]+/);
      assert.equal(await noticeKind(page), 'EMERGENCY_NOW', 'flüchtige Warnung bleibt wirksam');
      assert.deepEqual(await storedCodes(page), ['URGENT_REPORTED']);
      assert.deepEqual(await releasedAny(page), []);
      // Nach Behebung: „gespeichert“ erst, wenn genau diese Meldung übernommen wurde (neue Antwort → neuer Versuch).
      await page.evaluate(() => { window.__retainFault = null; });
      await click(page, 'emergencySigns', 'no'); await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(500);
      assert.ok((await storedCodes(page)).includes('EMERGENCY_REPORTED'));
    }, WR);
}

await appScenario(id(5, 'B31 Positive Kontrollen: neue Meldung gespeichert; dieselbe Meldung erneut (unverändert) → gespeichert ohne Fehler'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    await click(page, 'urgentSigns', 'yes'); await page.waitForTimeout(400);
    let p = await persist(page); assert.match(p.text, SUCCESS); assert.equal(p.state, 'saved');
    await closeReport(page); await openReport(page);
    await click(page, 'urgentSigns', 'yes'); await page.waitForTimeout(400);
    p = await persist(page); assert.match(p.text, SUCCESS); assert.equal(p.state, 'saved'); assert.doesNotMatch(p.text, /technisch/);
    assert.deepEqual(await storedCodes(page), ['URGENT_REPORTED']);
  }, WR);

// ======================================================================= A: B32 (gleichzeitige Speicherungen) =============
await appScenario(id(6, 'B32 Älteres Speicherergebnis überdeckt keine neuere ungespeicherte Meldung; kein Pauschalerfolg bei Teilfehler'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    await page.evaluate(() => { window.__flushPlan = [{ after: 700 }, { fail: 'WRITE_FAILED' }]; });
    await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(120);
    await click(page, 'urgentSigns', 'yes'); await page.waitForTimeout(150);
    assert.doesNotMatch((await persist(page)).text, SUCCESS);
    await page.waitForTimeout(1000);
    const p = await persist(page);
    assert.doesNotMatch(p.text, SUCCESS); assert.match(p.text, /1 von 2 .*nicht gespeichert/); assert.equal(p.state, 'failed');
    assert.deepEqual(await storedCodes(page), ['EMERGENCY_REPORTED']);
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
  }, WR);

await appScenario(id(7, 'B32 Positive Kontrolle: zwei Meldungen, beide gespeichert → „gespeichert“ (auch bei verspätetem ersten Ergebnis)'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    await page.evaluate(() => { window.__flushPlan = [{ after: 500 }]; });
    await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(100);
    await click(page, 'urgentSigns', 'yes'); await page.waitForTimeout(900);
    const p = await persist(page); assert.match(p.text, SUCCESS); assert.equal(p.state, 'saved');
    assert.deepEqual(await storedCodes(page), ['EMERGENCY_REPORTED', 'URGENT_REPORTED']);
  }, WR);

await appScenario(id(8, 'B32 Verspätetes Ergebnis nach Kontowechsel: keine Rückmeldung im neuen Konto, nichts im neuen Konto gespeichert'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    await page.evaluate(() => { window.__flushPlan = [{ delay: 800 }]; });
    await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(100);
    await use(page, 'fx-b'); await page.waitForTimeout(1300);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_CHECK"]').count(), 0, 'alter Dialog geschlossen');
    assert.doesNotMatch(await toasts(page), /gespeichert/);
    assert.deepEqual(await storedCodes(page, BKEY), []);
    assert.equal(await noticeKind(page), null, 'Konto B sieht die Warnung von A nicht');
    await use(page, USER); await page.waitForTimeout(600);
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW', 'A behält seine Warnung');
  }, WR);

// ======================================================================= A: B33 (Status nach Ladephase) ===================
await appScenario(id(9, 'B33 Meldung während der Ladephase, danach gespeichert: offener Dialog zeigt danach „gespeichert“'),
  baseState(), '#/training', async ({ page }) => {
    await page.waitForTimeout(50); await openReport(page); await click(page, 'emergencySigns', 'yes');
    const early = await persist(page); assert.doesNotMatch(early.text, SUCCESS); assert.notEqual(early.state, 'saved');
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW', 'wirkt sofort');
    await ready(page); await page.waitForTimeout(700);
    const p = await persist(page); assert.match(p.text, SUCCESS); assert.equal(p.state, 'saved');
    assert.deepEqual(await storedCodes(page), ['EMERGENCY_REPORTED']);
  }, { ...ON, slowModules: 1500 });

await appScenario(id(10, 'B33 Meldung während der Ladephase, danach Speicherfehler: Fehler bleibt sichtbar, kein Erfolg nur wegen geladener Module'),
  baseState(), '#/training', async ({ page }) => {
    await page.waitForTimeout(50); await openReport(page); await click(page, 'emergencySigns', 'yes');
    await ready(page); await page.waitForTimeout(700);
    const p = await persist(page); assert.doesNotMatch(p.text, SUCCESS); assert.equal(p.state, 'failed'); assert.match(p.text, /technisch: /);
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
    assert.equal(await raw(page), null);
  }, { ...ON, slowModules: 1500, failSafetyWrites: true });

await appScenario(id(11, 'B33 Kontowechsel während der Ladephase: Meldung wird keinem Konto zugeordnet (weder A noch B)'),
  baseState(), '#/training', async ({ page }) => {
    await page.waitForTimeout(50); await openReport(page); await click(page, 'emergencySigns', 'yes');
    await use(page, 'fx-b'); await ready(page); await page.waitForTimeout(700);
    assert.deepEqual(await storedCodes(page, BKEY), []);
    assert.deepEqual(await storedCodes(page, SKEY), []);
    assert.equal(await noticeKind(page), null);
  }, { ...ON, slowModules: 1500 });

// ======================================================================= A: B34 (bestätigter Check) =======================
const confirmAction = async (page, vals = {}) => { for (const f of FIELDS) await click(page, f, vals[f] || 'no'); await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click(); };

await appScenario(id(12, 'B34 Nach Bestätigung: Antworten gesperrt, Momentaufnahme erkennbar, keine stille Änderung; neue Angaben nur über neue Meldung'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openAction(page); await confirmAction(page); await page.waitForTimeout(600);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_ACTION_SNAPSHOT"]').getAttribute('data-state'), 'confirmed');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('#sheet .sc-a')].filter((b) => !b.disabled).length), 0);
    assert.equal(await page.locator('#sheet fieldset[data-locked="true"]').count(), 4);
    assert.equal(await click(page, 'newPainOrAcuteIllness', 'yes'), 'disabled');
    assert.equal(await page.locator('#sheet fieldset[data-field="newPainOrAcuteIllness"]').getAttribute('data-answer'), 'no');
    const c = await checksOf(page); assert.equal(c.length, 1); assert.equal(c[0].newPainOrAcuteIllness, 'no');
    // Akutpfad bleibt erreichbar: neue Meldung aus dem gesperrten Dialog
    await page.locator('#sheet [data-code="SAFETY_ACTION_NEW_REPORT"]').click();
    await page.locator('#sheet [data-code="SAFETY_CHECK"][data-kind="voluntary"]').waitFor();
    await click(page, 'emergencySigns', 'yes');
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
    const c2 = await checksOf(page); assert.equal(c2[0].emergencySigns, 'no', 'bestätigter Check unverändert');
  }, ON);

await appScenario(id(13, 'B34 Doppelklick auf Bestätigen: genau ein Check; direkter zweiter Aufruf → CONFIRM_IN_PROGRESS bzw. ALREADY_CONFIRMED'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openAction(page); for (const f of FIELDS) await click(page, f, 'no');
    await page.evaluate(() => { const b = document.querySelector('#sheet [data-code="SAFETY_ACTION_CONFIRM"]'); b.click(); b.click(); });
    await page.waitForTimeout(700);
    assert.equal((await checksOf(page)).length, 1);
    const r = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const hd = SG.beginSafetyReport({ kind: 'action' }); for (const f of SG.CHECK_FIELDS) SG.answerSafetyField(hd, f, 'no', {});
      const [a, b] = await Promise.all([SG.confirmSafetyReport(hd), SG.confirmSafetyReport(hd)]); const c = await SG.confirmSafetyReport(hd); return [a.errors, b.errors, c.errors, a.released, b.released, c.released]; });
    assert.deepEqual(r.slice(0, 3), [[], ['CONFIRM_IN_PROGRESS'], ['ALREADY_CONFIRMED']]);
    assert.deepEqual(r.slice(3), [false, false, false]);
  }, ON);

await appScenario(id(14, 'B34 Während laufender Bestätigung (Sperre gehalten): Antworten gesperrt, Akutmeldung wirkt sofort'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openAction(page); for (const f of FIELDS) await click(page, f, 'no');
    await holdLock(page);
    await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click(); await page.waitForTimeout(150);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_ACTION_SNAPSHOT"]').getAttribute('data-state'), 'confirming');
    assert.equal(await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').isDisabled(), true);
    assert.equal(await click(page, 'emergencySigns', 'yes'), 'disabled');
    await page.locator('#sheet [data-code="SAFETY_ACTION_NEW_REPORT"]').click();
    await page.locator('#sheet [data-code="SAFETY_CHECK"][data-kind="voluntary"]').waitFor();
    await click(page, 'emergencySigns', 'yes');
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW', 'Akutmeldung wartet nicht auf die Bestätigung');
    await releaseLock(page); await page.waitForTimeout(800);
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
    assert.ok((await storedCodes(page)).includes('EMERGENCY_REPORTED'));
    assert.deepEqual(await releasedAny(page), []);
  }, ON);

await appScenario(id(15, 'B34 Dialog während des Speicherns geschlossen: kein Fehler, höchstens ein Check, neuer Dialog = neuer Entwurf'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openAction(page); for (const f of FIELDS) await click(page, f, 'no');
    await holdLock(page);
    await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click(); await page.waitForTimeout(100);
    await closeReport(page); await releaseLock(page); await page.waitForTimeout(800);
    assert.ok((await checksOf(page)).length <= 1);
    await openAction(page);
    assert.equal(await page.locator('#sheet fieldset[data-answer="none"]').count(), 4);
  }, ON);

await appScenario(id(16, 'B34 Profiländerung (anderer Tab) während laufender Bestätigung: Check wird nicht übernommen, Konflikthinweis'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openAction(page); for (const f of FIELDS) await click(page, f, 'no');
    await holdLock(page);
    await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click(); await page.waitForTimeout(100);
    // „Anderer Tab“ hält die Sperre und ändert das Profil (neue Revision) mit gültiger Integrität.
    await page.evaluate(async ([k, ck]) => { const { integrityOf } = await import('/js/safety-local-store.js'); const e = JSON.parse(localStorage.getItem(k));
      e.body.profile.revision += 1; e.body.profile.answers.pregnancy = { ...e.body.profile.answers.pregnancy, value: 'unknown', answerRevision: e.body.profile.revision };
      e.localRevision += 1; e.integrity = integrityOf(ck, e.localRevision, e.body); localStorage.setItem(k, JSON.stringify(e)); }, [SKEY, UKEY]);
    await releaseLock(page); await page.waitForTimeout(900);
    assert.equal((await checksOf(page)).length, 0, 'kein Check auf veralteter Revision');
    assert.match(await page.locator('#sheet [data-code="SAFETY_ACTION_RESULT"]').innerText(), /geändert|neu|Konflikt|nicht/i);
  }, ON);

await appScenario(id(17, 'B34 Kontowechsel während laufender Bestätigung: nichts in B, keine Bestätigung im neuen Konto sichtbar'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openAction(page); for (const f of FIELDS) await click(page, f, 'no');
    await holdLock(page);
    await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click(); await page.waitForTimeout(100);
    await use(page, 'fx-b'); await releaseLock(page); await page.waitForTimeout(900);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_CHECK"]').count(), 0);
    assert.equal(await raw(page, BKEY), null);
    assert.doesNotMatch(await toasts(page), /bestätigt/i);
    assert.deepEqual(await releasedAny(page), []);
  }, ON);

// ======================================================================= B35 / O20 =======================================
await appScenario(id(18, 'B35 „Neue Einschränkung = Ja“: klarer Hinweis zur Profilprüfung, kein Notfallweg, keine Freigabe; späteres „Nein“ löst nichts auf'),
  baseState(), '#/training', async ({ page, view }) => {
    await ready(page); await openReport(page);
    await click(page, 'newRestrictionOrHealthChange', 'yes'); await page.waitForTimeout(300);
    const box = page.locator('#sheet [data-code="SAFETY_CLARIFICATION"]');
    assert.equal(await box.count(), 1);
    const t = await box.innerText();
    assert.match(t, /überprüfe und aktualisiere deine Sicherheitsangaben/); assert.match(t, /kein Notfallhinweis/);
    assert.doesNotMatch(t, /112|Notruf/);
    assert.equal(await noticeKind(page), null, 'keine eigene Einstufung als Akutwarnung');
    await click(page, 'newRestrictionOrHealthChange', 'no'); await page.waitForTimeout(150);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_CLARIFICATION"]').count(), 1, 'späteres Nein löst nicht auf');
    await closeReport(page); await page.waitForTimeout(150);
    assert.equal(await view.locator('[data-code="SAFETY_CLARIFICATION"]').count() >= 1, true, 'Hinweis auch in der Trainingsansicht');
    assert.deepEqual(await releasedAny(page), []);
    await view.locator('[data-code="SAFETY_CLARIFICATION_PROFILE"]').first().click();
    await page.locator('#sheet [data-code="SAFETY_PROFILE"]').waitFor();
    assert.equal(await raw(page) === null || (await prof(page)) === null, true, 'Öffnen ändert kein Profil');
  }, ON);

await appScenario(id(19, 'B35 Im Aktionscheck: Hinweis bleibt nach Bestätigung, bestätigte Profilantworten unverändert'),
  baseState(), '#/settings', async ({ page, view }) => {
    await ready(page); await seedProfile(page); const before = await prof(page);
    await openAction(page); await confirmAction(page, { newRestrictionOrHealthChange: 'yes' }); await page.waitForTimeout(700);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_CLARIFICATION"]').count(), 1);
    await closeReport(page); await page.waitForTimeout(150);
    assert.ok(await view.locator('[data-code="SAFETY_CLARIFICATION"]').count() >= 1, 'Einstellungen zeigen den Hinweis');
    assert.deepEqual(await prof(page), before);
    assert.deepEqual(await releasedAny(page), []);
  }, ON);

await appScenario(id(20, 'O20 Identische Kontextanforderung während der Ladephase verwirft den flüchtigen Zustand nicht'),
  baseState(), '#/training', async ({ page }) => {
    await page.waitForTimeout(30);
    const r = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
      const hd = SG.beginSafetyReport({ kind: 'voluntary' }); SG.answerSafetyField(hd, 'emergencySigns', 'yes', S.state);
      const g0 = SG.storeIntegrationStatus().generation;
      SG.setSafetyContext(SG.storeIntegrationStatus().requested || { kind: 'user', userId: 'ui-app-user' });
      return { after: (SG.currentNotice(S.state) || {}).kind || null, g0, g1: SG.storeIntegrationStatus().generation }; });
    assert.equal(r.after, 'EMERGENCY_NOW'); assert.equal(r.g1, r.g0);
    await ready(page); await page.waitForTimeout(600);
    assert.deepEqual(await storedCodes(page), ['EMERGENCY_REPORTED']);
  }, { ...ON, slowModules: 1500 });

// ======================================================================= C–I: Profil-Erfassung ===========================
await appScenario(id(21, 'C Erstmalige Erfassung über die Oberfläche: ohne Vorauswahl, Zusammenfassung, ausdrücklich bestätigen, „bestätigt“ erst nach Speichern'),
  baseState(), '#/settings', async ({ page, view }) => {
    await ready(page);
    assert.equal(await view.locator('[data-code="SAFETY_PROFILE_STATUS"]').getAttribute('data-state'), 'none');
    await openProfileUI(page);
    assert.equal(await page.locator('#sheet [aria-pressed="true"]').count(), 0, 'keine Vorauswahl');
    assert.equal(await page.locator('#sheet fieldset[data-answer="none"]').count(), PK.length);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE_NEXT"]').isDisabled(), true);
    assert.equal(await pstate(page), 'INCOMPLETE');
    await fill(page);
    assert.equal(await raw(page), null, 'Auswahl allein speichert nichts');
    await toSummary(page);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE_SUMMARY"] dd').count(), PK.length);
    assert.equal(await raw(page), null, 'Zusammenfassung speichert nichts');
    assert.equal(await confirmP(page), 'SAVED');
    const p = await prof(page);
    assert.equal(p.revision, 1); assert.equal(p.ageBand.value, 'adult_18_64');
    for (const t of TRAINING_TOPICS) assert.equal(p.answers[t].value, 'no');
    assert.deepEqual([p.historyRefs, p.stopLatches, p.exclusions], [[], [], []]);
    assert.match(await page.locator('#sheet [data-code="SAFETY_PROFILE_LIVE"]').innerText(), /keine Freigabe/);
    await page.locator('#sheet [data-code="SAFETY_PROFILE_CLOSE"]').click(); await page.waitForTimeout(150);
    assert.equal(await view.locator('[data-code="SAFETY_PROFILE_STATUS"]').getAttribute('data-state'), 'present');
    assert.deepEqual(await releasedAny(page), []);
  }, ON);

await appScenario(id(22, 'D Jedes der 10 Pflichtfelder fehlend → nicht bestätigbar, als fehlend angezeigt, nichts gespeichert'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await openProfileUI(page);
    for (const [i, k] of PK.entries()) {
      const missing = await page.locator('#sheet [data-key-missing]').evaluateAll((els) => els.map((e) => e.getAttribute('data-key-missing')));
      assert.deepEqual(missing, PK.slice(i));
      await pick(page, k, k === 'ageBand' ? 'adult_18_64' : 'no');
    }
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE_MISSING"]').count(), 0);
    const r = await page.evaluate(async (keys) => { const SG = await import('/js/safety-gate.js'); const out = [];
      for (const miss of keys) { const pd = SG.beginProfileEdit(); for (const k of keys) if (k !== miss) SG.selectProfileField(pd, k, k === 'ageBand' ? 'adult_18_64' : 'no');
        const res = await SG.confirmProfile(pd); out.push([miss, res.outcome, res.released, (res.missing || []).join()]); }
      return out; }, PK);
    for (const [k, o, rel, m] of r) { assert.equal(o, 'INCOMPLETE', k); assert.equal(rel, false); assert.equal(m, k); }
    assert.equal(await raw(page), null);
  }, ON);

await appScenario(id(23, 'E „Weiß ich nicht“/„Möchte ich nicht sagen“ werden so gespeichert und angezeigt, nie als „Nein“'),
  baseState(), '#/settings', async ({ page, view }) => {
    await ready(page);
    const vals = { ageBand: 'declined', 'answers.pregnancy': 'unknown', 'answers.bariatricSurgeryEver': 'declined', 'answers.exerciseRelevantMedication': 'unknown' };
    assert.equal(await captureViaUI(page, vals), 'SAVED');
    const a = answersOf(await prof(page));
    for (const [k, v] of Object.entries(vals)) assert.equal(a[k], v, k);
    await page.locator('#sheet [data-code="SAFETY_PROFILE_CLOSE"]').click(); await page.waitForTimeout(150);
    await view.locator('[data-code="SAFETY_PROFILE_VIEW"]').click();
    const dd = (k) => page.locator(`#sheet [data-code="SAFETY_PROFILE_SHOW"] dd[data-key="${k}"]`);
    assert.equal(await dd('answers.pregnancy').innerText(), 'Weiß ich nicht');
    assert.equal(await dd('answers.bariatricSurgeryEver').innerText(), 'Möchte ich nicht sagen');
    assert.equal(await dd('ageBand').innerText(), 'Möchte ich nicht sagen');
  }, ON);

await appScenario(id(24, 'F Öffnen ohne Änderung schreibt nichts; Bestätigen ohne Änderung → keine neue Bestätigung, Umschlag bytegleich'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page); await page.waitForTimeout(100);
    const r0 = await raw(page);
    await openProfileUI(page); await page.waitForTimeout(200);
    assert.equal(await raw(page), r0, 'Öffnen schreibt nichts');
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE_PREV"]').count(), PK.length, 'bestehende Antworten sichtbar');
    assert.equal(await pstate(page), 'UNCHANGED_DRAFT');
    await toSummary(page); assert.equal(await confirmP(page), 'NO_CHANGE');
    assert.equal(await raw(page), r0, 'kein neuer Stand, keine neue Zeitmarke');
    // gleiche Antworten ausdrücklich gewählt → ebenfalls keine Änderung
    await page.locator('#sheet [data-code="SAFETY_PROFILE_CLOSE"]').click(); await page.waitForTimeout(100);
    await openProfileUI(page); await fill(page); await toSummary(page);
    assert.equal(await page.locator('#sheet dd[data-changed="true"]').count(), 0);
    assert.equal(await confirmP(page), 'NO_CHANGE');
    assert.equal(await raw(page), r0);
  }, ON);

await appScenario(id(25, 'G Echte Änderung → neue Revision; unveränderte Antworten behalten Zeitmarke; Zusammenfassung markiert Änderung'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page); const p1 = await prof(page);
    await page.waitForTimeout(30);
    await openProfileUI(page);
    await pick(page, 'answers.exerciseRelevantCondition', 'unknown');
    assert.equal(await pstate(page), 'UNCONFIRMED_CHANGES');
    await toSummary(page);
    assert.deepEqual(await page.locator('#sheet dd[data-changed="true"]').evaluateAll((e) => e.map((x) => x.getAttribute('data-key'))), ['answers.exerciseRelevantCondition']);
    assert.equal(await confirmP(page), 'SAVED');
    const p2 = await prof(page);
    assert.equal(p2.revision, 2); assert.equal(p2.id, p1.id);
    assert.equal(p2.answers.exerciseRelevantCondition.value, 'unknown');
    for (const t of TRAINING_TOPICS.filter((x) => x !== 'exerciseRelevantCondition')) assert.deepEqual(p2.answers[t], p1.answers[t], t);
    assert.deepEqual(p2.ageBand, p1.ageBand);
  }, ON);

await appScenario(id(26, 'H Verlauf, Unterbrechungen und Ausschlüsse bleiben bei Änderung erhalten; „Ja→Nein“ bleibt als ungeklärter Verlauf'),
  baseState(), '#/settings', async ({ page, view }) => {
    await ready(page); await seedProfile(page, { 'answers.pregnancy': 'yes' });
    const iso = new Date(Date.UTC(2026, 11, 1)).toISOString();
    await mutateEnvelope(page, `body.profile.stopLatches.push({ latchId: 'fxlatch1', reasonCode: 'URGENT_REPORTED', createdAt: '${iso}', sourceCheckId: null, state: 'active', resolvedAt: null, resolutionRef: null });
      body.profile.exclusions.push({ id: 'fxexcl1', target: { kind: 'exercise', exerciseId: 'fxex1' }, kind: 'pain', source: 'synthetic', revision: body.profile.revision, state: 'active' });`);
    const p0 = await prof(page); assert.equal(p0.stopLatches.length, 1);
    await openProfileUI(page); await pick(page, 'answers.pregnancy', 'no'); await toSummary(page);
    assert.equal(await confirmP(page), 'SAVED');
    const p1 = await prof(page);
    assert.equal(p1.historyRefs.length, 1); assert.deepEqual([p1.historyRefs[0].topic, p1.historyRefs[0].reportedValue, p1.historyRefs[0].state], ['pregnancy', 'yes', 'unresolved']);
    assert.deepEqual(p1.stopLatches, p0.stopLatches); assert.deepEqual(p1.exclusions, p0.exclusions);
    await page.locator('#sheet [data-code="SAFETY_PROFILE_CLOSE"]').click(); await page.waitForTimeout(100);
    await openProfileUI(page); await pick(page, 'answers.exerciseRelevantMedication', 'unknown'); await toSummary(page);
    assert.equal(await confirmP(page), 'SAVED');
    const p2 = await prof(page);
    assert.deepEqual(p2.historyRefs, p1.historyRefs); assert.deepEqual(p2.stopLatches, p0.stopLatches); assert.deepEqual(p2.exclusions, p0.exclusions);
    assert.equal(p2.stopLatches[0].state, 'active'); assert.equal(p2.exclusions[0].state, 'active');
    await page.locator('#sheet [data-code="SAFETY_PROFILE_CLOSE"]').click(); await page.waitForTimeout(100);
    await view.locator('[data-code="SAFETY_PROFILE_VIEW"]').click();
    assert.match(await page.locator('#sheet [data-code="SAFETY_PROFILE_HISTORY"]').innerText(), /Frühere Hinweise: 1 · Unterbrechungen: 1 · Ausschlüsse: 1/);
  }, ON);

await appScenario(id(27, 'I Neue Profilrevision entwertet gebundene Checks; Akutwarnungen aus dem Check bleiben wirksam und gespeichert'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openAction(page); await confirmAction(page, { urgentSigns: 'yes' }); await page.waitForTimeout(700);
    const c0 = await checksOf(page); assert.equal(c0.length, 1); assert.equal(c0[0].safetyRevision, 1);
    const k0 = await noticeKind(page); assert.ok(k0, 'Akutwarnung aktiv');
    await closeReport(page); await page.waitForTimeout(100);
    await openProfileUI(page); await pick(page, 'answers.pregnancy', 'unknown'); await toSummary(page);
    assert.equal(await confirmP(page), 'SAVED');
    assert.equal((await checksOf(page)).filter((c) => c.safetyRevision === 1).length, 0, 'alter Check nicht mehr gültig');
    assert.ok((await storedCodes(page)).includes('URGENT_REPORTED'), 'Warnung bleibt gespeichert');
    assert.equal(await noticeKind(page), k0);
    assert.deepEqual(await releasedAny(page), []);
  }, ON);

// ======================================================================= J: Kontotrennung =================================
await appScenario(id(28, 'J A → B: Profil von A in B nicht sichtbar, B erfasst eigenes, A unverändert'),
  baseState(), '#/settings', async ({ page, view }) => {
    await ready(page); await seedProfile(page); const a0 = await raw(page);
    await use(page, 'fx-b'); await ready(page); await page.waitForTimeout(200);
    assert.equal(await view.locator('[data-code="SAFETY_PROFILE_STATUS"]').getAttribute('data-state'), 'none');
    assert.equal(await captureViaUI(page, { 'answers.pregnancy': 'unknown' }), 'SAVED');
    assert.equal((await prof(page, BKEY)).answers.pregnancy.value, 'unknown');
    assert.equal(await raw(page), a0);
  }, { ...ON, ...SEEDB });

await appScenario(id(29, 'J A → Gast: kein Profil von A sichtbar, nichts in den Gastschlüssel übernommen'),
  baseState(), '#/settings', async ({ page, view }) => {
    await ready(page); await seedProfile(page);
    await use(page, null); await ready(page); await page.waitForTimeout(200);
    const st = await view.locator('[data-code="SAFETY_PROFILE_STATUS"]').getAttribute('data-state').catch(() => null);
    assert.notEqual(st, 'present');
    const g = await env(page, GKEY); assert.equal(g === null || g.body.profile === null, true);
  }, ON);

await appScenario(id(30, 'J A → B → A mit offenem Profildialog: Dialog schließt, alter Vorgang bleibt veraltet, nichts übernommen'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page); const a0 = await raw(page);
    await openProfileUI(page); await pick(page, 'answers.pregnancy', 'unknown');
    await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const pd = SG.beginProfileEdit(); SG.selectProfileField(pd, 'answers.pregnancy', 'unknown'); window.__pd = pd; });
    await use(page, 'fx-b'); await page.waitForTimeout(300);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE"]').count(), 0);
    assert.match(await toasts(page), /Anmeldung hat gewechselt/);
    await use(page, USER); await ready(page); await page.waitForTimeout(200);
    const r = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const res = await SG.confirmProfile(window.__pd); return [res.outcome, res.released, SG.profileEditCurrent(window.__pd)]; });
    assert.deepEqual(r, ['CONTEXT_STALE', false, false]);
    assert.equal(await raw(page), a0); assert.equal(await raw(page, BKEY), null);
    await openProfileUI(page); assert.equal(await page.locator('#sheet [aria-pressed="true"]').count(), 0, 'keine Übernahme alter Auswahl');
  }, ON);

await appScenario(id(31, 'J Kontowechsel während der Profilbestätigung (Sperre gehalten): keine Rückmeldung in B, nichts in B, kein „bestätigt“'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await openProfileUI(page); await fill(page); await toSummary(page);
    await holdLock(page);
    await page.locator('#sheet [data-code="SAFETY_PROFILE_CONFIRM"]').click(); await page.waitForTimeout(100);
    assert.equal(await pstate(page), 'CONFIRMING');
    await use(page, 'fx-b'); await page.waitForTimeout(100); await releaseLock(page); await page.waitForTimeout(900);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE"]').count(), 0);
    assert.equal(await raw(page, BKEY), null);
    assert.doesNotMatch(await toasts(page), /Bestätigt|gespeichert/);
    assert.equal(await prof(page), null, 'A: geschlossener Store übernimmt nichts nach dem Wechsel');
  }, ON);

await appScenario(id(32, 'J Zwei Tabs desselben Kontos: Tab 2 sieht das in Tab 1 bestätigte Profil; zwei Tabs verschiedener Konten: nicht'),
  baseState(), '#/settings', async ({ page, newTab }) => {
    await ready(page);
    const t2 = await newTab({}, '#/settings'); await ready(t2);
    const t3 = await newTab({ user: 'fx-b' }, '#/settings'); await ready(t3);
    assert.equal(await captureViaUI(page), 'SAVED');
    await t2.waitForTimeout(500); await t3.waitForTimeout(100);
    await t2.evaluate(() => { location.hash = '#/home'; }); await t2.waitForTimeout(100); await t2.evaluate(() => { location.hash = '#/settings'; }); await t2.waitForTimeout(200);
    assert.equal(await t2.locator('#view [data-code="SAFETY_PROFILE_STATUS"]').getAttribute('data-state'), 'present');
    await t3.evaluate(() => { location.hash = '#/home'; }); await t3.waitForTimeout(100); await t3.evaluate(() => { location.hash = '#/settings'; }); await t3.waitForTimeout(200);
    assert.equal(await t3.locator('#view [data-code="SAFETY_PROFILE_STATUS"]').getAttribute('data-state'), 'none');
  }, { ...ON, ...SEEDB });

await appScenario(id(33, 'J Ungültige Konto-ID: Profil nicht verfügbar, kein Dialog, nichts gespeichert'),
  baseState(), '#/settings', async ({ page, view }) => {
    await page.waitForTimeout(400);
    assert.equal(await view.locator('[data-code="SAFETY_PROFILE_EDIT"]').count(), 0);
    assert.equal(await view.locator('[data-code="SAFETY_PROFILE_STATUS"]').getAttribute('data-state'), 'unavailable');
    const r = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const pd = SG.beginProfileEdit(); return [pd.state, pd.errors]; });
    assert.equal(r[0], 'error');
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('azm.safety.')).length), 0);
  }, { ...ON, user: 'bad_id', key: 'jabbynator.v1.bad_id' });

// ======================================================================= K–N: Fehler und Konflikte ========================
await appScenario(id(34, 'K Speicherfehler: „nicht bestätigt“, kein „bestätigt“, nichts gespeichert; nach Behebung erneut bestätigbar'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page);
    assert.equal(await captureViaUI(page), 'SAVE_FAILED');
    assert.match(await page.locator('#sheet [data-code="SAFETY_PROFILE_LIVE"]').innerText(), /Nicht bestätigt/);
    assert.equal(await raw(page), null);
    await page.evaluate(() => { window.__failSafety = false; });
    assert.equal(await confirmP(page), 'SAVED');
    assert.equal((await prof(page)).revision, 1);
  }, { ...ON, failSafetyWrites: true });

await appScenario(id(35, 'K Schreiben ohne Wirkung (nicht verifizierbar): WRITE_UNVERIFIED, kein „bestätigt“, „Profil neu öffnen“ angeboten'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page);
    await page.evaluate(() => { const orig = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (window.__dropSafety && String(k).startsWith('azm.safety.v1.user')) return undefined; return orig.call(this, k, v); }; window.__dropSafety = true; });
    const o = await captureViaUI(page);
    assert.equal(o, 'WRITE_UNVERIFIED');
    assert.doesNotMatch(await page.locator('#sheet [data-code="SAFETY_PROFILE_LIVE"]').innerText(), /^Bestätigt/);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE_REOPEN"]').count(), 1);
    assert.equal(await raw(page), null);
  }, ON);

await appScenario(id(36, 'L Ohne Koordination (keine Web Locks): Profil nicht bestätigbar, Akutmeldung wirkt trotzdem sofort'),
  baseState(), '#/settings', async ({ page, view }) => {
    await ready(page);
    const ed = await view.locator('[data-code="SAFETY_PROFILE_EDIT"]').count();
    assert.equal(ed, 1);
    assert.equal(await captureViaUI(page), 'COORDINATION_UNAVAILABLE'); await page.locator('#sheet [data-code="SAFETY_PROFILE_CLOSE"]').click();
    assert.equal(await raw(page) === null || (await prof(page)) === null, true);
    await openReport(page); await click(page, 'emergencySigns', 'yes');
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
  }, { ...ON, noLocks: true });

await appScenario(id(37, 'M Zwei Tabs: Profil in Tab 2 geändert, während Tab 1 bearbeitet → PROFILE_CONFLICT, nichts überschrieben; neu öffnen zeigt neuen Stand'),
  baseState(), '#/settings', async ({ page, newTab }) => {
    await ready(page); await seedProfile(page);
    await openProfileUI(page); await pick(page, 'answers.pregnancy', 'unknown'); await toSummary(page);
    const t2 = await newTab({}, '#/settings'); await ready(t2);
    assert.equal(await captureViaUI(t2, {}), 'NO_CHANGE');
    await t2.locator('#sheet [data-code="SAFETY_PROFILE_CLOSE"]').click();
    await openProfileUI(t2); await pick(t2, 'answers.bariatricSurgeryEver', 'declined'); await toSummary(t2);
    assert.equal(await confirmP(t2), 'SAVED');
    const p2 = await prof(page);
    await page.waitForTimeout(300);
    assert.equal(await confirmP(page), 'PROFILE_CONFLICT');
    assert.deepEqual(await prof(page), p2, 'nichts überschrieben');
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE_CONFIRM"]').count(), 0, 'veralteter Entwurf nicht erneut bestätigbar (C-75)');
    assert.equal(await page.locator('#sheet .sc-a:not([disabled])').count(), 0);
    await page.locator('#sheet [data-code="SAFETY_PROFILE_REOPEN"]').click(); await page.locator('#sheet [data-code="SAFETY_PROFILE"]').waitFor();
    assert.equal(await page.locator('#sheet fieldset[data-field="answers.bariatricSurgeryEver"]').getAttribute('data-prev'), 'declined');
  }, ON);

await appScenario(id(38, 'N Akutmeldung während der Profilbearbeitung: Meldeknopf erreichbar, Warnung wirkt sofort; Meldung aus anderem Tab erscheint oben im Dialog'),
  baseState(), '#/settings', async ({ page, newTab }) => {
    await ready(page); await openProfileUI(page); await pick(page, 'ageBand', 'adult_18_64');
    const t2 = await newTab({}, '#/training'); await ready(t2);
    await openReport(t2); await click(t2, 'urgentSigns', 'yes'); await t2.waitForTimeout(500);
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE"]').count(), 1, 'Dialog bleibt offen');
    const first = await page.evaluate(() => { const r = document.querySelector('#sheet [data-code="SAFETY_PROFILE"]'); return r.firstElementChild && r.firstElementChild.getAttribute('data-code'); });
    assert.equal(first, 'SAFETY_DISPLAY', 'Warnung steht oben');
    await page.locator('#sheet [data-code="SAFETY_PROFILE_REPORT"]').click();
    await page.locator('#sheet [data-code="SAFETY_CHECK"][data-kind="voluntary"]').waitFor();
    await click(page, 'emergencySigns', 'yes');
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
    assert.equal(await prof(page), null, 'Akutpfad wartet nicht auf Profilbestätigung');
  }, ON);

await appScenario(id(39, 'O Keine Übernahme aus Altdaten: Altfragebogen (schwanger, Alter, Geschlecht, Schlauchmagen) setzt nichts vor, erzeugt keinen Verlauf'),
  baseState({ profile: { name: 'Test', gender: 'female' }, aiPlanAnswers: { sex: 'f', age: 15, phase: 'pregnant', pains: 'Knie-FX' },
    nutrition: { profile: { age: 15, safety: { pregnant: true } } }, mealPlanAnswers: { sleeve: true, foodAllergy: 'yes' },
    healthHistory: [{ topic: 'bariatric', source: 'mealPlanAnswers.sleeve', at: null, seenAt: 1 }] }), '#/settings', async ({ page }) => {
    await ready(page); await openProfileUI(page);
    assert.equal(await page.locator('#sheet [aria-pressed="true"]').count(), 0);
    assert.equal(await page.locator('#sheet fieldset[data-answer="none"]').count(), PK.length);
    assert.equal(await pstate(page), 'INCOMPLETE');
    await fill(page); await toSummary(page); assert.equal(await confirmP(page), 'SAVED');
    const p = await prof(page);
    assert.deepEqual(p.historyRefs, []); assert.deepEqual(p.exclusions, []); assert.equal(p.ageBand.value, 'adult_18_64');
  }, ON);

// ======================================================================= P–S: Datenschutz, Flag, Darstellung ==============
await appScenario(id(40, 'P Profildaten nur im lokalen Safety-Store: nicht in S.state, App-Speicher, Cloud-Upserts, Funktionsaufrufen, Konsole'),
  baseState(), '#/settings', async ({ page, app, consoleLines }) => {
    await ready(page);
    assert.equal(await captureViaUI(page, { 'answers.pregnancy': 'declined' }), 'SAVED');
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.save && S.save(); });
    await page.waitForTimeout(400);
    const txt = JSON.stringify(await app()) + (await page.evaluate((k) => localStorage.getItem(k), KEY)) + JSON.stringify(await page.evaluate(() => [window.__upserts || [], window.__fnBodies || []])) + consoleLines.join('\n');
    for (const m of ['azm.safety', 'ageBand', 'adult_18_64', 'safetyRevision', 'historyRefs', 'exerciseRelevantCondition', 'profileId', 'local_unverified_revision', 'fxprof'])
      assert.equal(txt.includes(m), false, m);
    assert.deepEqual(await page.evaluate(() => window.__fnCalls), []);
  }, ON);

await appScenario(id(41, 'Q Flag aus: kein Profilteil, kein Dialog, nichts im Safety-Store'),
  baseState(), '#/settings', async ({ page, view }) => {
    await page.waitForTimeout(400);
    assert.equal(await view.locator('[data-code="SAFETY_PROFILE_PART"]').count(), 0);
    assert.equal(await view.locator('[data-code="SAFETY_SETTINGS"]').count(), 0);
    const r = await page.evaluate(async () => { const SPU = await import('/js/safety-profile-ui.js'); const SG = await import('/js/safety-gate.js'); return [SPU.openProfile(null), SG.beginProfileEdit().errors, SG.profileState().state]; });
    assert.deepEqual(r, [null, ['INTEGRATION_OFF'], 'off']);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE"]').count(), 0);
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('azm.safety.')).length), 0);
  }, {});

for (const [n, w, label] of [[42, 320, '320 px'], [43, 1280, 'Desktop']]) {
  await appScenario(id(n, `R ${label}: kein horizontaler Überlauf (Formular, Zusammenfassung), große Antwortflächen`),
    baseState(), '#/settings', async ({ page }) => {
      await ready(page); await openProfileUI(page);
      const over = () => page.evaluate(() => { const c = document.querySelector('#sheet .sheet-card'); return [document.documentElement.scrollWidth > document.documentElement.clientWidth, c ? c.scrollWidth > c.clientWidth + 1 : true]; });
      assert.deepEqual(await over(), [false, false]);
      const minH = await page.evaluate(() => Math.min(...[...document.querySelectorAll('#sheet .sc-a')].map((b) => b.getBoundingClientRect().height)));
      assert.ok(minH >= 40, `Höhe ${minH}`);
      await fill(page); await toSummary(page);
      assert.deepEqual(await over(), [false, false]);
    }, { ...ON, ctxOptions: { viewport: { width: w, height: 800 } } });
}

await appScenario(id(44, 'S Tastatur, Fokus, Escape, Bildschirmleser: Dialogrolle, Auswahl nicht nur über Farbe, Live-Region, Fokus zurück'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page);
    await page.locator('#view [data-code="SAFETY_PROFILE_EDIT"]').focus(); await page.keyboard.press('Enter');
    await page.locator('#sheet [data-code="SAFETY_PROFILE"]').waitFor();
    const a = await page.evaluate(() => { const c = document.querySelector('#sheet .sheet-card'); const l = document.querySelector('#sheet [data-code="SAFETY_PROFILE_LIVE"]');
      return { role: c.getAttribute('role'), modal: c.getAttribute('aria-modal'), lab: !!document.getElementById(c.getAttribute('aria-labelledby')), live: [l.getAttribute('role'), l.getAttribute('aria-live')],
        inDialog: c.contains(document.activeElement), groups: document.querySelectorAll('#sheet [role="group"][aria-labelledby]').length }; });
    assert.deepEqual(a, { role: 'dialog', modal: 'true', lab: true, live: ['status', 'polite'], inDialog: true, groups: PK.length + 3 }); // GEÄNDERT in P0.1d: + 3 Ernährungsfragen (C-72)
    await page.keyboard.press('Enter'); // erste Antwort per Tastatur
    const sel = await page.evaluate(() => { const b = document.querySelector('#sheet [aria-pressed="true"]'); return b ? [b.textContent.startsWith('✓'), b.closest('fieldset').querySelector('[data-code="SAFETY_PROFILE_ANSWER_STATE"]').textContent] : null; });
    assert.ok(sel && sel[0], 'Auswahl mit Häkchen, nicht nur Farbe'); assert.match(sel[1], /Neu gewählt/);
    for (let i = 0; i < 80; i++) await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.querySelector('#sheet .sheet-card').contains(document.activeElement)), true, 'Fokus bleibt im Dialog');
    await page.keyboard.press('Escape'); await page.waitForTimeout(200);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PROFILE"]').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-code')), 'SAFETY_PROFILE_EDIT');
    assert.equal(await raw(page), null, 'kein Absenden per Tastatur ohne Bestätigung');
  }, ON);

// ======================================================================= T–V ===============================================
await appScenario(id(45, 'T Doppelte Profilbestätigung: genau eine Revision; zweiter direkter Aufruf → CONFIRM_IN_PROGRESS'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await openProfileUI(page); await fill(page); await toSummary(page);
    await page.evaluate(() => { const b = document.querySelector('#sheet [data-code="SAFETY_PROFILE_CONFIRM"]'); b.click(); b.click(); });
    await page.waitForTimeout(800);
    assert.equal(await pstate(page), 'SAVED'); assert.equal((await prof(page)).revision, 1);
    const r = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const pd = SG.beginProfileEdit(); SG.selectProfileField(pd, 'answers.pregnancy', 'unknown');
      const [a, b] = await Promise.all([SG.confirmProfile(pd), SG.confirmProfile(pd)]); const c = await SG.confirmProfile(pd); return [a.outcome, b.outcome, c.outcome, a.released || b.released || c.released]; });
    assert.deepEqual(r, ['SAVED', 'CONFIRM_IN_PROGRESS', 'DRAFT_NOT_OPEN', false]);
    assert.equal((await prof(page)).revision, 2);
  }, ON);

await appScenario(id(46, 'U Profil → Check bindet an die gespeicherte Revision (nach Änderung Revision 2)'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openProfileUI(page); await pick(page, 'answers.pregnancy', 'unknown'); await toSummary(page);
    assert.equal(await confirmP(page), 'SAVED');
    await page.locator('#sheet [data-code="SAFETY_PROFILE_TO_CHECK"]').click();
    await page.locator('#sheet [data-code="SAFETY_CHECK"][data-kind="action"]').waitFor();
    await confirmAction(page); await page.waitForTimeout(700);
    const p = await prof(page); const c = await checksOf(page);
    assert.equal(c.length, 1); assert.equal(c[0].profileId, p.id); assert.equal(c[0].safetyRevision, 2);
    assert.deepEqual(await releasedAny(page), []);
  }, ON);

await appScenario(id(47, 'U Unverändertes Profil (Bestätigung ohne Änderung) lässt bestehenden Check gültig'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openAction(page); await confirmAction(page); await page.waitForTimeout(700); await closeReport(page);
    const c0 = await checksOf(page); assert.equal(c0.length, 1);
    await openProfileUI(page); await toSummary(page); assert.equal(await confirmP(page), 'NO_CHANGE');
    assert.deepEqual(await checksOf(page), c0);
  }, ON);

await appScenario(id(48, 'U Ohne Profil: Check verweist auf Profilerfassung, Bestätigen gesperrt, nichts gespeichert'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await openAction(page);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PREREQ_MISSING"]').count(), 1);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').isDisabled(), true);
    await page.locator('#sheet [data-code="SAFETY_PREREQ_PROFILE"]').click();
    await page.locator('#sheet [data-code="SAFETY_PROFILE"]').waitFor();
    assert.equal(await raw(page), null);
  }, ON);

await appScenario(id(49, 'U Veralteter Check: Profil in anderem Tab geändert, während Check offen → nicht übernommen, Hinweis'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openAction(page); for (const f of FIELDS) await click(page, f, 'no');
    await seedProfile(page, { 'answers.pregnancy': 'unknown' });
    assert.equal(await page.locator('#sheet [data-code="SAFETY_CHECK"][data-kind="action"]').count(), 1, 'Dialog bleibt offen');
    await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click(); await page.waitForTimeout(700);
    assert.ok((await page.locator('#sheet [data-code="SAFETY_ACTION_RESULT"]').innerText()).length > 0);
    assert.equal((await checksOf(page)).length, 0);
    assert.deepEqual(await releasedAny(page), []);
  }, ON);

await appScenario(id(50, 'Unlesbarer Store: Profilstatus „unlesbar“, kein Bearbeiten, nichts überschrieben; Akutmeldung wirkt'),
  baseState(), '#/settings', async ({ page, view }) => {
    await ready(page);
    assert.equal(await view.locator('[data-code="SAFETY_PROFILE_STATUS"]').getAttribute('data-state'), 'unreadable');
    assert.equal(await view.locator('[data-code="SAFETY_PROFILE_EDIT"]').count(), 0);
    const r = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); return SG.beginProfileEdit().errors; });
    assert.deepEqual(r, ['STORE_UNREADABLE']);
    assert.equal(await raw(page), 'kaputt-FX');
    await openReport(page); await click(page, 'emergencySigns', 'yes');
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
    assert.equal(await raw(page), 'kaputt-FX');
  }, { ...ON, seed: { [SKEY]: 'kaputt-FX' } });

await appScenario(id(51, 'V Nach Profil und Check: alle automatischen Trainingsaktionen gesperrt, kein KI-Aufruf, kein automatischer Planstart'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page);
    assert.equal(await captureViaUI(page), 'SAVED');
    await page.locator('#sheet [data-code="SAFETY_PROFILE_TO_CHECK"]').click();
    await page.locator('#sheet [data-code="SAFETY_CHECK"][data-kind="action"]').waitFor();
    await confirmAction(page); await page.waitForTimeout(700);
    assert.deepEqual(await releasedAny(page), []);
    assert.deepEqual(await page.evaluate(() => window.__fnCalls), []);
    assert.equal(await page.evaluate(() => location.hash), '#/settings');
    const r = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const pd = SG.beginProfileEdit(); return (await SG.confirmProfile(pd)).released; });
    assert.equal(r, false);
  }, ON);

await appScenario(id(52, 'B31 Speichern meldet Erfolg, die Meldung ist aber nicht im gespeicherten Stand: nie „gespeichert“ (Nachweis fehlt, NOT_RETAINED)'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    await page.evaluate(() => { window.__flushPlan = [{ fakeSaved: true }]; });
    await click(page, 'emergencySigns', 'yes'); await page.waitForTimeout(500);
    const p = await persist(page);
    assert.doesNotMatch(p.text, SUCCESS); assert.equal(p.state, 'failed'); assert.match(p.text, /technisch: NOT_RETAINED/);
    assert.deepEqual(await storedCodes(page), []);
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
  }, WR);

process.exitCode = (await finish()) ? 1 : 0;
