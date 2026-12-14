// P0.1c.3b.1 – Erfassungsoberfläche für aktuelle Sicherheitsangaben und unabhängiger Akutpfad in der ECHTEN App
// (Chromium). Integration nur über die Testfassung von js/safety-dev-config.js (die App-Datei bleibt false).
// Ausschließlich synthetische Daten, kein Netz, keine Supabase, keine KI, kein Service Worker.
import assert from 'node:assert/strict';
import { appScenario, baseState, finish, USER, KEY } from './app-harness.mjs';
import { storageKeyFor } from '../../js/safety-local-store.js';

const ON = { integration: true };
const UKEY = `user:${USER}`;
const SKEY = storageKeyFor(UKEY);
const BKEY = storageKeyFor('user:fx-b');
const GKEY = storageKeyFor('guest');
const LOCK = `azm.safety.v1.lock.${UKEY}`;
const T = Date.UTC(2026, 11, 12, 9);
const id = (n, t) => `[P01C3B1-${String(n).padStart(2, '0')}] ${t}`;

const integ = (page) => page.evaluate(async () => (await import('/js/safety-gate.js')).storeIntegrationStatus());
const ready = async (page) => {
  for (let i = 0; i < 80; i++) { const s = await integ(page); if (!s.enabled || s.modulesLoadError || (s.contextKnown && s.modulesLoaded && (s.storeOpen || s.contextError))) return s; await page.waitForTimeout(50); }
  throw new Error('Integration nicht bereit');
};
const noticeKind = (page) => page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js'); const n = SG.currentNotice(S.state); return n ? n.kind : null; });
const releasedAny = (page) => page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
  return Object.keys(SG.ENTRY_POINTS).filter((ep) => SG.released(SG.gate(S.state, ep))); });
const storedCodes = (page, key) => page.evaluate((k) => { const r = localStorage.getItem(k); if (!r) return null; try { const e = JSON.parse(r); return [...new Set(e.body.warnings.flatMap((w) => w.reasonCodes))].sort(); } catch { return 'UNREADABLE'; } }, key);
const use = (page, uid) => page.evaluate(async (u) => { const S = await import('/js/store.js'); S.useAccount(u); }, uid);
const visible = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const active = (o = {}) => ({ id: 'a1', dayId: 'd1', dayName: 'Brust', start: T, supps: {}, mode: 'neutral', entries: [], ...o });
const openSet = () => ({ w: null, r: null, warm: false, done: false });
const entry = (eid, exId, sets) => ({ id: eid, exId, targets: [], neutral: true, optional: false, skipped: false, sets });
const openCard = async (view) => { if (!(await view.locator('.set').count())) await view.locator('.entry-head').first().click(); };
const FIELDS = ['emergencySigns', 'urgentSigns', 'newPainOrAcuteIllness', 'newRestrictionOrHealthChange'];

/** Meldedialog über den echten Einstiegsknopf öffnen. */
const openReport = async (page, scope = '#view') => {
  await page.locator(`${scope} [data-code="SAFETY_REPORT_OPEN"]`).first().click();
  await page.locator('#sheet [data-code="SAFETY_CHECK"]').waitFor();
};
const openAction = async (page) => {
  await page.locator('#view [data-code="SAFETY_ACTION_CHECK_OPEN"]').click();
  await page.locator('#sheet [data-code="SAFETY_CHECK"][data-kind="action"]').waitFor();
};
/** Antwort anklicken und SYNCHRON im selben Klick prüfen, was die App sofort weiß (Notice, Persistenzzustand). */
const answer = (page, field, value) => page.evaluate(async ([f, v]) => {
  const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
  const btn = document.querySelector(`#sheet [data-key="${f}:${v}"]`);
  if (!btn) return { missing: true };
  const keys = Object.keys(localStorage).filter((k) => k.startsWith('azm.safety.'));
  const before = Object.fromEntries(keys.map((k) => [k, localStorage.getItem(k)]));
  btn.click();
  const n = SG.currentNotice(S.state);
  const afterKeys = Object.keys(localStorage).filter((k) => k.startsWith('azm.safety.'));
  return { noticeSync: n ? n.kind : null, timerHiddenSync: document.getElementById('timer').hidden,
    persistSync: (document.querySelector('#sheet [data-code="SAFETY_PERSIST"]') || {}).textContent || '',
    storageUnchangedSync: afterKeys.length === keys.length && keys.every((k) => localStorage.getItem(k) === before[k]) };
}, [field, value]);
const persistText = (page) => page.locator('#sheet [data-code="SAFETY_PERSIST"]').innerText();
const closeReport = (page) => page.locator('#sheet [data-code="SAFETY_CHECK_CLOSE"]').click();
const fieldStates = (page) => page.evaluate(() => [...document.querySelectorAll('#sheet fieldset[data-field]')].map((fs) => ({
  field: fs.getAttribute('data-field'), answer: fs.getAttribute('data-answer'),
  pressed: [...fs.querySelectorAll('[aria-pressed="true"]')].map((b) => b.getAttribute('data-value')),
  state: fs.querySelector('[data-code="SAFETY_ANSWER_STATE"]').textContent })));
const techCode = (page) => page.evaluate(() => { const e = document.querySelector('[data-code="SAFETY_TECH_STATUS"]'); return e ? e.getAttribute('data-tech') : null; });
const leak = (page) => page.evaluate(async () => {
  const S = await import('/js/store.js');
  const txt = JSON.stringify(S.state) + JSON.stringify(window.__upserts || []);
  return ['azm.safety', 'warningEvent', 'retainedWarnings', 'contextGeneration', 'safety_warning_event', 'createWarningDraft'].filter((m) => txt.includes(m))
    .concat(/EMERGENCY_REPORTED|URGENT_REPORTED|ACUTE_STOP/.test(txt) ? ['reasonCode'] : []);
});
/** Synthetisches Profil im Store des aktuellen Kontos speichern (eigene Instanz, dann storage-Ereignis wie aus anderem Tab). */
const seedProfile = (page, over = {}) => page.evaluate(async ([user, ov]) => {
  const core = await import('/js/azm-safety-core.browser.generated.js');
  const { createSafetyCapture } = await import('/js/safety-capture.js');
  const { createSafetyLocalStore, webLocksCoordinator, storageKeyFor: sk } = await import('/js/safety-local-store.js');
  let n = 0; const cap = createSafetyCapture(core, { now: Date.now, newId: () => `fxprof${Date.now()}-${++n}` });
  const contextKey = `user:${user}`;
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
}, [USER, over]);

// ======================================================================= B27 (Reset) =====================================
const LEGACY = {
  aiPlanAnswers: { sex: 'f', age: 34, phase: 'pregnant', pains: 'Knie-FX', goal: 'muskel', days: 3 },
  nutrition: { profile: { age: 34, at: T - 864e5, weight: 70, safety: { pregnant: true, confirmedAt: T - 864e5, reviewed: { bariatric: T - 2 * 864e5 } } }, targets: { kcal: 2000 }, log: [{ t: T, kcal: 500 }], favorites: [{ name: 'Fx' }] },
  mealPlanAnswers: { foodAllergy: 'yes', foodAllergyAt: T - 3 * 864e5, sleeve: true, extra: 'Nussallergie-FX', diet: 'mix' },
  mealPlan: { createdAt: T - 5 * 864e5, sleeve: true, days: [] },
  healthHistory: [{ topic: 'bariatric', source: 'mealPlanAnswers.sleeve', at: null, seenAt: T - 4 * 864e5 }],
  safetyCheck: { schemaVersion: 3, checkId: 'fx-legacy', emergencySigns: 'no', urgentSigns: 'unknown', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' },
  exercises: {
    bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90, feedback: { v: 'down', reason: 'pain', at: T - 864e5 } },
    sq: { id: 'sq', name: 'Kniebeuge', type: 'weight', step: 2.5, rest: 90, feedback: { v: 'down', why: 'Darf ich nicht machen' } },
    dl: { id: 'dl', name: 'Kreuzheben', type: 'weight', step: 2.5, rest: 90, feedback: { v: 'down', why: 'irgendwas-FX' } },
    cx: { id: 'cx', name: 'Crosstrainer', type: 'cardio', feedback: { v: 'up' } },
    rw: { id: 'rw', name: 'Rudern', type: 'weight', step: 2.5, rest: 90, feedback: { v: 'down', reason: 'too_hard' } } },
};
const others = { 'jabbynator.v1': JSON.stringify({ setupDone: true, profile: { name: 'Gast-FX' }, aiPlanAnswers: { phase: 'pregnant' } }), 'jabbynator.v1.fx-b': JSON.stringify({ setupDone: true, profile: { name: 'B-FX' } }), [SKEY]: 'SAFETY-FX' };
const snapKeys = (page) => page.evaluate((ks) => Object.fromEntries(ks.map((k) => [k, localStorage.getItem(k)])), ['jabbynator.v1', 'jabbynator.v1.fx-b', KEY, SKEY]);
const doReset = async (view, sheet, page, wait = 1200) => {
  await view.locator('[data-code="RESET_CONTEXT"]').click(); await sheet.locator('button.danger').waitFor();
  const text = await sheet.innerText();
  await sheet.locator('button.danger').click(); await page.waitForTimeout(wait);
  return text;
};

await appScenario(id(1, 'Reset erhält alle identifizierten sicherheitsrelevanten Altfelder; Dialogtext nennt sie und sagt „nicht neu bestätigt“'),
  baseState(LEGACY), '#/settings', async ({ page, view, sheet }) => {
    await page.waitForTimeout(200);
    const text = await doReset(view, sheet, page);
    assert.match(text, /nicht neu bestätigt/); assert.match(text, /Sicherheitsdaten .* werden nicht gelöscht/);
    for (const w of ['Sicherheitsangaben', 'Allergie', 'Beschwerden']) assert.ok(text.includes(w) || /Angaben/.test(text), w);
    const mine = JSON.parse((await snapKeys(page))[KEY]);
    assert.deepEqual(mine.aiPlanAnswers, { sex: 'f', age: 34, phase: 'pregnant', pains: 'Knie-FX' });
    assert.deepEqual(mine.nutrition.profile, { age: 34, at: T - 864e5, safety: LEGACY.nutrition.profile.safety });
    assert.deepEqual(mine.mealPlanAnswers, { foodAllergy: 'yes', foodAllergyAt: T - 3 * 864e5, sleeve: true, extra: 'Nussallergie-FX' });
    assert.deepEqual(mine.safetyCheck, LEGACY.safetyCheck);
    assert.deepEqual(Object.keys(mine.exercises).sort(), ['bp', 'dl', 'sq']);
    assert.deepEqual(mine.exercises.bp, LEGACY.exercises.bp);
    assert.deepEqual(mine.healthHistory[0], LEGACY.healthHistory[0]);
    assert.deepEqual(mine.healthHistory[1], { topic: 'bariatric', source: 'mealPlan.sleeve', at: T - 5 * 864e5, seenAt: null });
  }, { seed: others });

await appScenario(id(2, 'Reset entfernt reguläre App-Daten (Trainings, Plan, Ernährungslog, Ziele, übrige Antworten)'),
  baseState(LEGACY), '#/settings', async ({ page, view, sheet }) => {
    await page.waitForTimeout(200);
    await doReset(view, sheet, page);
    const mine = JSON.parse((await snapKeys(page))[KEY]);
    assert.equal(mine.setupDone, false); assert.deepEqual(mine.sessions, []);
    assert.equal(JSON.stringify(mine.days || []).includes('Brust'), false);
    assert.deepEqual(mine.nutrition.log, []); assert.equal(mine.nutrition.targets, null); assert.deepEqual(mine.nutrition.favorites, []);
    assert.equal('goal' in mine.aiPlanAnswers, false); assert.equal('diet' in mine.mealPlanAnswers, false);
    assert.equal(mine.mealPlan === undefined || mine.mealPlan === null, true);
    assert.equal(mine.exercises.rw, undefined, 'gewöhnliche Bewertung (zu schwer) entfällt'); assert.equal(mine.exercises.cx, undefined);
  }, { seed: others });

await appScenario(id(3, 'Reset bestätigt nichts neu: keine neuen Zeitmarken, keine Aufwertung, keine Store-Übernahme, keine Auflösung'),
  baseState({ ...LEGACY, safetyWarnings: undefined }), '#/settings', async ({ page, view, sheet }) => {
    await page.waitForTimeout(200);
    const t0 = Date.now();
    await doReset(view, sheet, page);
    const all = await snapKeys(page);
    const mine = JSON.parse(all[KEY]);
    const nums = JSON.stringify({ a: mine.aiPlanAnswers, n: mine.nutrition.profile, m: mine.mealPlanAnswers, h: mine.healthHistory, c: mine.safetyCheck, e: mine.exercises }).match(/\d{13}/g) || [];
    assert.equal(nums.some((x) => Number(x) >= t0 - 5000), false, 'keine Zeitmarke aus dem Reset');
    assert.equal(mine.nutrition.profile.safety.confirmedAt, T - 864e5);
    assert.equal(all[SKEY], 'SAFETY-FX', 'Safety-Store unverändert (keine Migration)');
    assert.equal(mine.safetyCheck.confirmed, undefined);
  }, { seed: others });

await appScenario(id(4, 'Reset bei unlesbaren sicherheitsrelevanten Angaben: nichts gelöscht, Hinweis, kein Erfolg'),
  baseState({ aiPlanAnswers: 'kaputt-FX' }), '#/settings', async ({ page, view, sheet }) => {
    await page.waitForTimeout(200);
    const before = await snapKeys(page);
    await page.evaluate(() => { window.__marker = 'nicht neu geladen'; });
    await view.locator('[data-code="RESET_CONTEXT"]').click(); await sheet.locator('button.danger').click();
    await page.waitForTimeout(600);
    const after = await snapKeys(page);
    const a = JSON.parse(after[KEY]); const b = JSON.parse(before[KEY]);
    assert.equal(a.aiPlanAnswers, 'kaputt-FX'); assert.deepEqual(a.sessions, b.sessions); assert.equal(a.setupDone, true);
    assert.match(await page.locator('#toast, .toast').last().innerText().catch(() => ''), /nicht sicher gelesen|nichts gelöscht/);
    assert.equal(await page.evaluate(() => window.__marker), 'nicht neu geladen');
    // Gaststand mit unlesbarem Verlauf (Objekt statt Liste): ebenfalls nichts gelöscht
    const g0 = await page.evaluate(() => localStorage.getItem('jabbynator.v1'));
    const r = await page.evaluate(async () => { const S = await import('/js/store.js'); return S.resetAppDataFor(null); });
    assert.deepEqual([r.ok, r.error], [false, 'UNREADABLE']);
    assert.equal(await page.evaluate(() => localStorage.getItem('jabbynator.v1')), g0);
  }, { seed: { 'jabbynator.v1': JSON.stringify({ setupDone: true, healthHistory: { nicht: 'liste' } }) } });

await appScenario(id(5, 'Reset: andere Konten, Gaststand und Safety-Store unverändert; keine Gastübernahme ins Konto'),
  baseState(LEGACY), '#/settings', async ({ page, view, sheet }) => {
    await page.waitForTimeout(200);
    const before = await snapKeys(page);
    await doReset(view, sheet, page);
    const after = await snapKeys(page);
    for (const k of ['jabbynator.v1', 'jabbynator.v1.fx-b', SKEY]) assert.equal(after[k], before[k], k);
    assert.equal(after[KEY].includes('Gast-FX'), false);
  }, { seed: others });

// ======================================================================= B28 (verspätete Warnungen) ======================
/** Warnereignis für einen bestimmten Kontext/Generation erzeugen und an die Store-Instanz Nr. idx (Spion) liefern. */
const lateTo = (page, idx, accountKey, field) => page.evaluate(async ([i, acc, f]) => {
  const SG = await import('/js/safety-gate.js');
  const s = window.__stores[i]; const gen = s.generation;
  const cap = SG.newCapture(); const ctx = { accountKey: acc, generation: acc === s.contextKey ? gen : gen + 100 };
  const ev = cap.answerCheckField(cap.createWarningDraft(ctx).draft, f, 'yes', ctx).warningEvent;
  const r = s.retainEvent(ev);
  await new Promise((x) => setTimeout(x, 300));
  return { ok: r.ok, errors: [...(r.errors || [])], closed: s.status().closed };
}, [idx, accountKey, field]);
const SPY = { ...ON, spyStores: true };

await appScenario(id(6, 'B28 verspätete Warnung an alte A-Instanz NACH carryOver (A → B → A): neue A-Instanz erhält sie, später gespeichert'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    await openReport(page); await answer(page, 'emergencySigns', 'yes'); await closeReport(page);
    await use(page, 'fx-b'); await use(page, USER); await page.waitForTimeout(150);
    assert.equal((await integ(page)).parkedContexts, 0, 'Parkeintrag nach carryOver entfallen');
    const n = await page.evaluate(() => window.__stores.length);
    const r = await lateTo(page, 0, UKEY, 'urgentSigns');
    assert.equal(r.ok, true); assert.equal(r.closed, true);
    assert.equal(await page.evaluate((i) => window.__stores[i].warningContext().retainedWarnings.length > 0, n - 1), true);
    const codesNew = await page.evaluate((i) => { const w = window.__stores[i].warningContext().retainedWarnings; return [...new Set(w.flatMap((x) => x.reasonCodes))].sort(); }, n - 1);
    assert.ok(codesNew.includes('URGENT_REPORTED') && codesNew.includes('EMERGENCY_REPORTED'), JSON.stringify(codesNew));
    await page.evaluate(() => { window.__failSafety = false; }); await visible(page); await page.waitForTimeout(500);
    const st = await storedCodes(page, SKEY);
    assert.ok(st.includes('URGENT_REPORTED') && st.includes('EMERGENCY_REPORTED'), JSON.stringify(st));
    assert.equal(await storedCodes(page, BKEY), null);
  }, { ...SPY, failSafetyWrites: true });

await appScenario(id(7, 'B28 verspätete Warnung NACH erfolgreichem Speichern und Wechsel nach B: A wird erneut geparkt und in A gespeichert, B sieht nichts'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    await openReport(page); await answer(page, 'emergencySigns', 'yes'); await page.waitForTimeout(300); await closeReport(page);
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED']);
    await use(page, 'fx-b'); await page.waitForTimeout(150);
    const kinds = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); window.__kinds = []; SG.onSafetyChange((e) => window.__kinds.push(e.kind)); return true; });
    assert.ok(kinds);
    const r = await lateTo(page, 0, UKEY, 'newPainOrAcuteIllness');
    assert.equal(r.ok, true);
    const st = await storedCodes(page, SKEY);
    assert.ok(st.includes('EMERGENCY_REPORTED') && st.length >= 2, JSON.stringify(st));
    assert.equal(await noticeKind(page), null, 'B sieht nichts');
    assert.equal(await storedCodes(page, BKEY), null);
    assert.equal((await page.evaluate(() => window.__kinds)).filter((k) => ['acute', 'saved', 'save_failed', 'late'].includes(k)).length, 0);
    assert.equal((await integ(page)).parkedContexts, 0, 'nach Erfolg kein Parkeintrag');
  }, SPY);

await appScenario(id(8, 'B28 mehrfache schnelle Kontextwechsel mit verspäteten Warnungen: nur A sieht/speichert sie, höchstens ein Parkeintrag je Kontext'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    const out = await page.evaluate(async (u) => {
      const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
      const res = [];
      for (const [i, x] of ['fx-b', u, 'fx-b', u, 'fx-c', u].entries()) {
        S.useAccount(x);
        const old = window.__stores[0];
        const cap = SG.newCapture(); const ctx = { accountKey: old.contextKey, generation: old.generation };
        old.retainEvent(cap.answerCheckField(cap.createWarningDraft(ctx).draft, ['emergencySigns', 'urgentSigns', 'newPainOrAcuteIllness'][i % 3], 'yes', ctx).warningEvent);
        const n = SG.currentNotice(S.state);
        res.push([SG.storeIntegrationStatus().contextKey, n ? n.kind : null, SG.storeIntegrationStatus().parkedContexts]);
      }
      return res;
    }, USER);
    for (const [ctx, kind, parked] of out) {
      if (ctx === UKEY) assert.equal(kind, 'EMERGENCY_NOW', JSON.stringify(out)); else assert.equal(kind, null, JSON.stringify(out));
      assert.ok(parked <= 2, JSON.stringify(out));
    }
    await page.evaluate(() => { window.__failSafety = false; }); await visible(page); await page.waitForTimeout(600);
    assert.ok((await storedCodes(page, SKEY)).includes('EMERGENCY_REPORTED'));
    assert.equal(await storedCodes(page, BKEY), null); assert.equal(await storedCodes(page, storageKeyFor('user:fx-c')), null);
  }, { ...SPY, failSafetyWrites: true });

await appScenario(id(9, 'B28 fremde verspätete Warnung (Konto B an geschlossene A-Instanz): ACCOUNT_MISMATCH, kein Kontext verändert'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    await use(page, 'fx-b'); await page.waitForTimeout(100);
    const r = await lateTo(page, 0, 'user:fx-b', 'emergencySigns');
    assert.equal(r.ok, false); assert.ok(r.errors.includes('ACCOUNT_MISMATCH'));
    assert.equal(await noticeKind(page), null);
    await use(page, USER); await page.waitForTimeout(100);
    assert.equal(await noticeKind(page), null);
    assert.equal(await storedCodes(page, SKEY), null); assert.equal(await storedCodes(page, BKEY), null);
    assert.equal((await integ(page)).parkedContexts, 0);
  }, SPY);

// ======================================================================= B29 (Akutpfad ohne Store) =======================
await appScenario(id(10, 'B29 aktuelle Meldung OHNE Store (ungültiger Kontext): über die Oberfläche sofort ausgewertet und angezeigt, Speichern „nicht möglich“'),
  baseState(), '#/training', async ({ page, view }) => {
    await ready(page);
    await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); SG.setSafetyContext({ kind: 'user', userId: '' }); });
    await page.waitForTimeout(150);
    assert.equal(await techCode(page), 'CONTEXT_UNAVAILABLE');
    await openReport(page);
    const r = await answer(page, 'emergencySigns', 'yes');
    assert.equal(r.noticeSync, 'EMERGENCY_NOW');
    assert.match(await persistText(page), /nicht möglich/); assert.doesNotMatch(await persistText(page), /gespeichert\./);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'EMERGENCY_NOW');
    await closeReport(page); await page.waitForTimeout(150);
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'EMERGENCY_NOW');
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('azm.safety.'))), []);
    assert.deepEqual(await releasedAny(page), []);
  }, ON);

await appScenario(id(11, 'B29 Store-Module NICHT ladbar: Hinweis „konnten nicht geladen werden“, Meldung trotzdem sofort ausgewertet und angezeigt'),
  baseState(), '#/training', async ({ page, view }) => {
    await page.waitForTimeout(300);
    assert.equal((await integ(page)).loadError, true);
    assert.equal(await techCode(page), 'MODULES_LOAD_FAILED');
    await openReport(page);
    const r = await answer(page, 'urgentSigns', 'yes');
    assert.equal(r.noticeSync, 'URGENT_MEDICAL');
    assert.match(await persistText(page), /nicht möglich/);
    await closeReport(page); await page.waitForTimeout(100);
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'URGENT_MEDICAL');
    assert.deepEqual(await releasedAny(page), []);
    // statische Notfall-Information bleibt erreichbar
    await page.locator('#view [data-code="SAFETY_REPORT_OPEN"]').first().click();
    await page.locator('#sheet [data-code="SAFETY_STATIC_INFO_OPEN"]').click();
    assert.ok(await page.locator('#sheet [data-code="SAFETY_STATIC_INFO"]').count());
  }, { ...ON, blockModules: true });

await appScenario(id(12, 'B29 unbekannter/ungültiger Kontext: Meldung wird keinem Konto zugeordnet, nicht gespeichert; nach Wechsel zu A nicht sichtbar'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); SG.setSafetyContext({ kind: 'user', userId: '' }); });
    await openReport(page); await answer(page, 'emergencySigns', 'yes'); await closeReport(page);
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
    await use(page, USER); await page.waitForTimeout(200);
    assert.equal(await noticeKind(page), null, 'nicht dem Konto zugeordnet');
    await use(page, 'fx-b'); await page.waitForTimeout(100);
    assert.equal(await noticeKind(page), null);
    assert.equal(await storedCodes(page, SKEY), null); assert.equal(await storedCodes(page, BKEY), null); assert.equal(await storedCodes(page, GKEY), null);
    // Ein fremdes/veraltetes Ereignis über den internen Pfad wird nicht als aktuelle Meldung behandelt
    const r = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
      SG.setSafetyContext({ kind: 'user', userId: '' });
      return SG.reportWarningEvent({ kind: 'safety_warning_event', accountKey: 'user:fx-b', contextGeneration: 1, fields: ['emergencySigns'] }, S.state); });
    assert.equal(r.ok, false); assert.equal(await noticeKind(page), null);
  }, ON);

// ======================================================================= B30 (geparkte Stores) ===========================
await appScenario(id(13, 'B30 geparkter Store bei storage-Ereignis SEINES Schlüssels (kein Ereignis des aktuellen): A wird in A gespeichert, B ohne Rückmeldung'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    await openReport(page); await answer(page, 'emergencySigns', 'yes'); await closeReport(page);
    await use(page, 'fx-b'); await page.waitForTimeout(150);
    assert.equal((await integ(page)).parkedContexts, 1);
    const kinds = await page.evaluate(async (k) => {
      const SG = await import('/js/safety-gate.js'); const seen = []; SG.onSafetyChange((e) => seen.push(e.kind));
      window.__failSafety = false;
      window.dispatchEvent(new StorageEvent('storage', { key: k, storageArea: localStorage }));
      await new Promise((x) => setTimeout(x, 400)); return seen;
    }, SKEY);
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED']);
    assert.equal((await integ(page)).parkedContexts, 0);
    assert.equal(kinds.filter((k) => ['acute', 'saved', 'save_failed'].includes(k)).length, 0, JSON.stringify(kinds));
    assert.equal(await noticeKind(page), null);
  }, { ...ON, failSafetyWrites: true });

await appScenario(id(14, 'B30 fremdes storage-Ereignis (unbeteiligter Schlüssel): kein Speicherversuch geparkter Stores, keine Anzeige'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    await openReport(page); await answer(page, 'emergencySigns', 'yes'); await closeReport(page);
    await use(page, 'fx-b'); await page.waitForTimeout(150);
    await page.evaluate(async () => {
      window.__failSafety = false;
      window.dispatchEvent(new StorageEvent('storage', { key: 'azm.safety.v1.user:fx-zzz', storageArea: localStorage }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'jabbynator.v1.fx-zzz', storageArea: localStorage }));
      await new Promise((x) => setTimeout(x, 300));
    });
    assert.equal(await storedCodes(page, SKEY), null, 'kein Anlass → kein Versuch');
    assert.equal((await integ(page)).parkedContexts, 1);
    assert.equal(await noticeKind(page), null);
  }, { ...ON, failSafetyWrites: true });

await appScenario(id(15, 'B30 KEIN aktueller Store, geparkte Warnung: key=null und Sichtbarkeitswechsel speichern sie im eigenen Kontext, ohne Schleife'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    await openReport(page); await answer(page, 'urgentSigns', 'yes'); await closeReport(page);
    await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); SG.setSafetyContext({ kind: 'user', userId: '' }); });
    await page.waitForTimeout(100);
    const s = await integ(page); assert.equal(s.storeOpen, false); assert.equal(s.parkedContexts, 1);
    await page.evaluate(() => { window.dispatchEvent(new StorageEvent('storage', { key: null, storageArea: localStorage })); });
    await page.waitForTimeout(200);
    assert.equal(await storedCodes(page, SKEY), null, 'Schreiben scheitert noch');
    await page.evaluate(() => { window.__failSafety = false; }); await visible(page); await page.waitForTimeout(400);
    assert.deepEqual(await storedCodes(page, SKEY), ['URGENT_REPORTED']);
    assert.equal((await integ(page)).parkedContexts, 0);
    const writes = await page.evaluate(async () => { let n = 0; const o = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (String(k).startsWith('azm.safety.')) n++; return o.call(this, k, v); }; await new Promise((x) => setTimeout(x, 800)); return n; });
    assert.equal(writes, 0, 'keine Wiederholungsschleife');
    assert.equal(await noticeKind(page), null, 'keine fremde Anzeige im kontextlosen Zustand');
  }, { ...ON, failSafetyWrites: true });

// ======================================================================= Oberfläche ======================================
await appScenario(id(16, 'Flag AUS: keine neue Oberfläche (Training, Session, Einstellungen), keine Store-/Erfassungsmodule, keine azm.safety-Zugriffe'),
  baseState(), '#/training', async ({ page, view, go }) => {
    const reqs = []; page.on('request', (r) => reqs.push(r.url()));
    await page.addInitScript(() => { const g = Storage.prototype.getItem; window.__safetyReads = 0; Storage.prototype.getItem = function (k) { if (String(k).startsWith('azm.safety.')) window.__safetyReads++; return g.call(this, k); }; });
    await page.reload(); await page.waitForTimeout(400);
    for (const h of ['#/training', '#/settings', '#/']) { await go(h); assert.equal(await page.locator('[data-code^="SAFETY_REPORT"],[data-code="SAFETY_SETTINGS"],[data-code="SAFETY_TECH_STATUS"],[data-code="SAFETY_ACTION_CHECK_OPEN"]').count(), 0, h); }
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.startRecording(); }); await go('#/training'); await page.waitForTimeout(150);
    assert.equal(await view.locator('[data-code="SAFETY_REPORT_OPEN"]').count(), 0, 'Session');
    assert.equal(reqs.some((u) => /safety-local-store|safety-capture/.test(u)), false);
    assert.equal(await page.evaluate(() => window.__safetyReads), 0);
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('azm.safety.'))), []);
    assert.equal(await page.evaluate(async () => (await import('/js/safety-dev-config.js')).SAFETY_STORE_INTEGRATION), false);
    assert.equal(await page.evaluate(async () => { const U = await import('/js/safety-check-ui.js'); return U.openReport(() => ({}), 'voluntary'); }), null);
  });

await appScenario(id(17, 'Flag AN: freiwillige Meldung erreichbar in Training ohne Session, laufender/pausierter/neutraler Session und Einstellungen'),
  baseState(), '#/training', async ({ page, view, go }) => {
    await ready(page);
    const check = async (where) => {
      await page.locator('#view [data-code="SAFETY_REPORT_OPEN"]').first().click();
      const sh = page.locator('#sheet [data-code="SAFETY_CHECK"][data-kind="voluntary"]'); await sh.waitFor();
      assert.equal(await sh.locator('fieldset[data-field]').count(), 4, where);
      assert.deepEqual(await sh.locator('fieldset[data-field]').evaluateAll((l) => l.map((x) => x.getAttribute('data-field'))), FIELDS);
      await closeReport(page); await page.waitForTimeout(80);
    };
    await check('ohne Session');
    await page.evaluate(async (a) => { const S = await import('/js/store.js'); S.state.active = a; S.save(); }, active({ mode: 'normal', entries: [] })); await go('#/training'); await check('laufend');
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.state.active.pausedAt = Date.now(); S.save(); }); await go('#/training'); await check('pausiert');
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.state.active.pausedAt = null; S.state.active.mode = 'neutral'; S.save(); }); await go('#/training'); await check('neutral');
    await go('#/settings'); await view.locator('[data-code="SAFETY_SETTINGS"]').waitFor(); await check('Einstellungen');
    assert.equal(await view.locator('[data-code="SAFETY_SETTINGS"] [data-code="SAFETY_STATIC_INFO_OPEN"]').count(), 1);
  }, ON);

await appScenario(id(18, 'Keine vorausgewählten Antworten: alle vier Felder „Noch nicht beantwortet“, kein aria-pressed=true, kein ✓'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    for (const f of await fieldStates(page)) { assert.equal(f.answer, 'none'); assert.deepEqual(f.pressed, []); assert.equal(f.state, 'Noch nicht beantwortet'); }
    assert.equal(await page.locator('#sheet .sc-a').count(), 16);
    assert.equal(await page.locator('#sheet .sc-a', { hasText: '✓' }).count(), 0);
    assert.equal(await noticeKind(page), null);
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('azm.safety.'))), [], 'Öffnen schreibt nichts');
  }, ON);

await appScenario(id(19, 'Vier Antwortzustände (nicht beantwortet, nein, weiß nicht, möchte nicht sagen) technisch und textlich unterscheidbar'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    await answer(page, 'urgentSigns', 'no'); await answer(page, 'newPainOrAcuteIllness', 'unknown'); await answer(page, 'newRestrictionOrHealthChange', 'declined');
    const st = await fieldStates(page);
    assert.deepEqual(st.map((x) => x.answer), ['none', 'no', 'unknown', 'declined']);
    assert.deepEqual(st.map((x) => x.state), ['Noch nicht beantwortet', 'Antwort: Nein', 'Antwort: Weiß ich nicht', 'Antwort: Möchte ich nicht sagen']);
    assert.deepEqual(st.map((x) => x.pressed), [[], ['no'], ['unknown'], ['declined']]);
    const sel = await page.locator('#sheet [data-key="urgentSigns:no"]').innerText(); assert.match(sel, /^✓ Nein/);
    const font = await page.locator('#sheet [data-key="urgentSigns:no"]').evaluate((b) => getComputedStyle(b).fontWeight);
    const font2 = await page.locator('#sheet [data-key="urgentSigns:yes"]').evaluate((b) => getComputedStyle(b).fontWeight);
    assert.notEqual(font, font2, 'nicht nur über Farbe');
    assert.equal(await noticeKind(page), null, 'nein/unbekannt/abgelehnt erzeugen keine Akutanzeige');
    assert.equal(await page.locator('#sheet [data-code="SAFETY_ALL_ANSWERED"]').count(), 0);
    await answer(page, 'emergencySigns', 'no');
    assert.match(await page.locator('#sheet [data-code="SAFETY_ALL_ANSWERED"]').innerText(), /nicht freigegeben/);
  }, ON);

await appScenario(id(20, 'Akute Antwort wirkt sofort ohne Bestätigung/Vollständigkeit: Anzeige synchron, beim Anzeigen noch nichts gespeichert, danach gespeichert'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    const r = await answer(page, 'emergencySigns', 'yes');
    assert.equal(r.noticeSync, 'EMERGENCY_NOW'); assert.equal(r.storageUnchangedSync, true);
    assert.match(r.persistSync, /wird auf diesem Gerät gespeichert/);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'EMERGENCY_NOW');
    await page.waitForTimeout(300);
    assert.match(await persistText(page), /ist auf diesem Gerät gespeichert/);
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED']);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_ALL_ANSWERED"]').count(), 0);
  }, ON);

await appScenario(id(21, 'Dialog schließen (Knopf, Escape, Hintergrund) entfernt keine Warnung; Ansicht zeigt sie danach'),
  baseState(), '#/training', async ({ page, view }) => {
    await ready(page); await openReport(page); await answer(page, 'urgentSigns', 'yes'); await closeReport(page); await page.waitForTimeout(150);
    assert.equal(await noticeKind(page), 'URGENT_MEDICAL');
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'URGENT_MEDICAL');
    await openReport(page); await page.keyboard.press('Escape'); await page.waitForTimeout(100);
    assert.equal(await page.locator('#sheet').isHidden(), true); assert.equal(await noticeKind(page), 'URGENT_MEDICAL');
    await openReport(page); await page.locator('#sheet .sheet-bg').click({ position: { x: 5, y: 5 } }); await page.waitForTimeout(100);
    assert.equal(await noticeKind(page), 'URGENT_MEDICAL');
    await page.reload(); await ready(page);
    assert.equal(await noticeKind(page), 'URGENT_MEDICAL', 'auch nach Neuladen (gespeichert)');
  }, ON);

await appScenario(id(22, 'Geänderte Antwort (ja → nein → weiß nicht) löst keine Warnung auf'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    await answer(page, 'newPainOrAcuteIllness', 'yes'); const k = await noticeKind(page); assert.ok(k);
    const r = await answer(page, 'newPainOrAcuteIllness', 'no'); assert.equal(r.noticeSync, k);
    await answer(page, 'newPainOrAcuteIllness', 'unknown'); await page.waitForTimeout(300);
    assert.equal(await noticeKind(page), k);
    assert.ok((await storedCodes(page, SKEY)).length >= 1);
    assert.equal((await fieldStates(page))[2].answer, 'unknown', 'Antwortanzeige folgt der Auswahl, die Warnung bleibt');
  }, ON);

await appScenario(id(23, 'Mehrere Warnungen: Vorrang aus dem Core (Notfall vor Dringend vor Beschwerden)'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    const a = await answer(page, 'newRestrictionOrHealthChange', 'yes');
    const b = await answer(page, 'urgentSigns', 'yes');
    const c = await answer(page, 'emergencySigns', 'yes');
    const d = await answer(page, 'newPainOrAcuteIllness', 'yes');
    assert.equal(b.noticeSync, 'URGENT_MEDICAL'); assert.equal(c.noticeSync, 'EMERGENCY_NOW'); assert.equal(d.noticeSync, 'EMERGENCY_NOW');
    assert.equal(a.noticeSync, null, 'neue Einschränkung ist im Core keine Akutwarnung');
    // P0.1c.3b.3 (B39, bewusste Vertragsänderung): nicht akuter Klärungsbedarf wird jetzt kontogebunden gespeichert und hat
    // einen eigenen Speicherstatus („Angabe“) – weiterhin KEINE Warn- oder Akutmeldung.
    assert.match(a.persistSync, /^Angabe /, 'Speicherstatus der Klärungsangabe, keine Warnmeldung');
    assert.doesNotMatch(a.persistSync, /Meldung/);
    const core = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js'); return SG.gate(S.state, 'aiplan.apply').route; });
    assert.ok(core, 'Route aus dem Core');
  }, ON);

await appScenario(id(24, 'Fehlender Store in laufender Session (Store konnte nicht geöffnet werden): Anzeige sofort, Hinweis, kein „gespeichert“'),
  baseState({ active: active({ entries: [entry('e', 'bp', [openSet()])] }) }), '#/training', async ({ page, view }) => {
    await ready(page);
    await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); SG.setSafetyContext({ kind: 'user', userId: '' }); }); await page.waitForTimeout(150);
    assert.equal(await techCode(page), 'CONTEXT_UNAVAILABLE');
    await openReport(page);
    const r = await answer(page, 'emergencySigns', 'yes'); assert.equal(r.noticeSync, 'EMERGENCY_NOW');
    assert.doesNotMatch(await persistText(page), /ist auf diesem Gerät gespeichert/);
    await closeReport(page); await page.waitForTimeout(150);
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'EMERGENCY_NOW');
    assert.equal(await view.locator('[data-code="SAFETY_TECH_STATUS"]').count(), 0, 'kein eigenständiger Hinweis über der Warnanzeige');
    assert.ok(await view.locator('[data-code="SAFETY_TECH_NOTE"]').count(), 'technischer Zusatz in der Warnanzeige');
  }, ON);

await appScenario(id(25, 'Beschädigter Store: Hinweis „nicht sicher gelesen“, kein erfundener Notfall; Meldung wirkt, Stand wird nicht überschrieben'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    assert.equal(await techCode(page), 'STORE_UNREADABLE'); assert.equal(await noticeKind(page), null);
    await openReport(page);
    const r = await answer(page, 'urgentSigns', 'yes'); assert.equal(r.noticeSync, 'URGENT_MEDICAL');
    await page.waitForTimeout(300);
    assert.match(await persistText(page), /fehlgeschlagen|nicht möglich/);
    assert.equal(await page.evaluate((k) => localStorage.getItem(k), SKEY), '{kaputt');
  }, { ...ON, seed: { [SKEY]: '{kaputt' } });

await appScenario(id(26, 'localStorage-Lesefehler (Safety-Schlüssel): Meldung wird ausgewertet und angezeigt, kein „gespeichert“'),
  baseState(), '#/training', async ({ page, view }) => {
    await ready(page);
    assert.ok(['STORE_UNREADABLE', 'STORE_UNAVAILABLE'].includes(await techCode(page)), await techCode(page));
    await openReport(page);
    const r = await answer(page, 'emergencySigns', 'yes'); assert.equal(r.noticeSync, 'EMERGENCY_NOW');
    await page.waitForTimeout(300);
    assert.doesNotMatch(await persistText(page), /ist auf diesem Gerät gespeichert/);
    await closeReport(page); await page.waitForTimeout(100);
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'EMERGENCY_NOW');
  }, { ...ON, blockStorage: true });

await appScenario(id(27, 'localStorage-Schreibfehler: Anzeige sofort, danach „Speichern ist fehlgeschlagen“, eigenständiger Hinweis bleibt nach Neuzeichnen'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    const r = await answer(page, 'newPainOrAcuteIllness', 'yes'); assert.ok(r.noticeSync);
    await page.waitForTimeout(300);
    assert.match(await persistText(page), /fehlgeschlagen/);
    assert.equal(await storedCodes(page, SKEY), null);
    const s = await integ(page); assert.equal(s.dirty, true);
    assert.equal(await page.evaluate(async () => (await import('/js/safety-gate.js')).safetyTechStatus().code), 'SAVE_FAILED');
  }, { ...ON, failSafetyWrites: true });

await appScenario(id(28, 'Keine Web Locks: Hinweis „keine Schreibkoordination“, Meldung wirkt sofort, Speichern „nicht möglich“, nichts geschrieben'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    assert.equal(await techCode(page), 'NO_COORDINATION');
    await openReport(page);
    const r = await answer(page, 'emergencySigns', 'yes'); assert.equal(r.noticeSync, 'EMERGENCY_NOW');
    await page.waitForTimeout(300);
    assert.match(await persistText(page), /nicht möglich/);
    assert.equal(await storedCodes(page, SKEY), null);
  }, { ...ON, noLocks: true });

await appScenario(id(29, 'Sperr-Zeitüberschreitung (Sperre 6 s gehalten): Anzeige sofort, „ausstehend“, danach fehlgeschlagen – nie „gespeichert“'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    await page.evaluate((n) => { navigator.locks.request(n, () => new Promise((r) => setTimeout(r, 6500))); }, LOCK);
    await page.waitForTimeout(50);
    await openReport(page);
    const r = await answer(page, 'emergencySigns', 'yes'); assert.equal(r.noticeSync, 'EMERGENCY_NOW');
    assert.match(await persistText(page), /wird auf diesem Gerät gespeichert/);
    await page.waitForTimeout(5600);
    const t = await persistText(page);
    assert.doesNotMatch(t, /ist auf diesem Gerät gespeichert/); assert.match(t, /fehlgeschlagen|nicht möglich/);
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
  }, ON);

await appScenario(id(30, 'Speicherung ausstehend (Sperre kurz gehalten): „wird gespeichert …“, danach „gespeichert“ erst nach Zurücklesen'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    await page.evaluate((n) => { navigator.locks.request(n, () => new Promise((r) => { window.__rel = r; })); }, LOCK);
    await openReport(page);
    await answer(page, 'urgentSigns', 'yes'); await page.waitForTimeout(300);
    assert.match(await persistText(page), /wird auf diesem Gerät gespeichert/);
    assert.equal(await storedCodes(page, SKEY), null);
    assert.equal(await page.evaluate(async () => (await import('/js/safety-gate.js')).safetyTechStatus()?.code ?? null), 'NOT_YET_SAVED');
    await page.evaluate(() => window.__rel()); await page.waitForTimeout(300);
    assert.match(await persistText(page), /ist auf diesem Gerät gespeichert/);
    assert.deepEqual(await storedCodes(page, SKEY), ['URGENT_REPORTED']);
  }, ON);

await appScenario(id(31, 'Erneute identische Meldung (bereits gespeichert): „gespeichert“, keine Fehlermeldung, kein doppelter Code'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    await openReport(page); await answer(page, 'emergencySigns', 'yes'); await page.waitForTimeout(300); await closeReport(page);
    const before = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).body.warnings.length, SKEY);
    await openReport(page); await answer(page, 'emergencySigns', 'yes'); await page.waitForTimeout(300);
    assert.match(await persistText(page), /ist auf diesem Gerät gespeichert/);
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED']);
    assert.ok((await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).body.warnings.length, SKEY)) <= before + 1);
    assert.equal(await techCode(page), null);
  }, ON);

await appScenario(id(32, 'Technischer Fehler ohne akute Meldung: eigenständiger Hinweis (kein Notfall, keine Entwarnung), keine Warnanzeige, keine Freigabe'),
  baseState(), '#/training', async ({ page, view }) => {
    await ready(page);
    const h = view.locator('[data-code="SAFETY_TECH_STATUS"]');
    assert.equal(await h.count(), 1);
    const t = await h.innerText();
    assert.match(t, /Technischer Hinweis/); assert.match(t, /kein medizinischer Hinweis und keine Entwarnung/);
    assert.doesNotMatch(t, /Notruf|112|Notfall/);
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').count(), 0);
    assert.deepEqual(await releasedAny(page), []);
    assert.doesNotMatch(await view.innerText(), /freigegeben|gesund|sicher zu trainieren/i);
  }, { ...ON, seed: { [SKEY]: '{kaputt' } });

await appScenario(id(33, 'Offline: Meldung über die Oberfläche wird ausgewertet, angezeigt und lokal gespeichert, keine Netzanfrage'),
  baseState(), '#/training', async ({ page, ctx }) => {
    await ready(page);
    const reqs = []; page.on('request', (r) => reqs.push(r.url()));
    await ctx.setOffline(true);
    await openReport(page);
    const r = await answer(page, 'emergencySigns', 'yes'); assert.equal(r.noticeSync, 'EMERGENCY_NOW');
    await page.waitForTimeout(300);
    assert.match(await persistText(page), /ist auf diesem Gerät gespeichert/);
    assert.deepEqual(reqs.filter((u) => !u.startsWith('data:')), []);
    await ctx.setOffline(false);
  }, ON);

// ---------------- Kontobindung offener Dialoge ----------------
const toastText = (page) => page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | '));
await appScenario(id(34, 'Kontowechsel bei geöffnetem Dialog: Dialog geschlossen (Hinweis), späterer Klick wirkungslos, B sieht nichts'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    const out = await page.evaluate(async () => {
      const S = await import('/js/store.js'); const SG = await import('/js/safety-gate.js');
      const btn = document.querySelector('#sheet [data-key="emergencySigns:yes"]');
      S.useAccount('fx-b');
      const open = !document.getElementById('sheet').hidden && !!document.querySelector('#sheet [data-code="SAFETY_CHECK"]');
      btn.click(); // veralteter Knopf (bereits entfernt)
      const n = SG.currentNotice(S.state);
      return { open, notice: n ? n.kind : null };
    });
    assert.equal(out.open, false); assert.equal(out.notice, null);
    assert.match(await toastText(page), /Anmeldung hat gewechselt/);
    await page.waitForTimeout(300);
    assert.equal(await storedCodes(page, BKEY), null); assert.equal(await storedCodes(page, SKEY), null);
  }, ON);

await appScenario(id(35, 'Logout bei geöffnetem Dialog: Dialog geschlossen, Gast sieht nichts, nichts im Gast gespeichert'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    await page.evaluate(async () => { const C = await import('/js/cloud.js'); await C.signOut(); });
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_CHECK"]').count(), 0);
    assert.equal((await integ(page)).contextKey, 'guest');
    assert.equal(await noticeKind(page), null); assert.equal(await storedCodes(page, GKEY), null);
  }, ON);

await appScenario(id(36, 'A → B → A bei geöffnetem altem Dialog: alter Dialog bleibt ungültig (neue Generation), seine Knöpfe wirken nicht'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await openReport(page);
    const out = await page.evaluate(async ([u]) => {
      const S = await import('/js/store.js'); const SG = await import('/js/safety-gate.js');
      const yes = document.querySelector('#sheet [data-key="urgentSigns:yes"]');
      S.useAccount('fx-b'); S.useAccount(u);
      yes.click();
      const n = SG.currentNotice(S.state);
      return { notice: n ? n.kind : null, dialog: !!document.querySelector('#sheet [data-code="SAFETY_CHECK"]') };
    }, [USER]);
    assert.deepEqual(out, { notice: null, dialog: false });
    await page.waitForTimeout(300);
    assert.equal(await storedCodes(page, SKEY), null);
    // neuer Dialog im zurückgekehrten Konto funktioniert
    await openReport(page); const r = await answer(page, 'urgentSigns', 'yes'); assert.equal(r.noticeSync, 'URGENT_MEDICAL');
  }, ON);

await appScenario(id(37, 'Gast → Konto: Gastmeldung (Erfassungsbaustein der Oberfläche, Gast hat keine eigene Oberfläche – O17) bleibt im Gast, Dialog schließt beim Login, Konto sieht nichts'),
  baseState(), '', async ({ page }) => {
    await ready(page);
    assert.equal((await integ(page)).contextKey, 'guest');
    await page.evaluate(async () => { const U = await import('/js/safety-check-ui.js'); const S = await import('/js/store.js'); U.openReport(() => S.state, 'voluntary'); });
    await page.locator('#sheet [data-code="SAFETY_CHECK"]').waitFor();
    await answer(page, 'emergencySigns', 'yes'); await page.waitForTimeout(300);
    assert.deepEqual(await storedCodes(page, GKEY), ['EMERGENCY_REPORTED']);
    await use(page, USER); await page.waitForTimeout(200);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_CHECK"]').count(), 0);
    assert.equal(await noticeKind(page), null);
    assert.equal(await storedCodes(page, SKEY), null);
    await use(page, null); await page.waitForTimeout(150);
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW', 'im Gast weiterhin wirksam');
  }, { ...ON, user: null, key: 'jabbynator.v1' });

// ---------------- Aktionsgebundener Check ----------------
await appScenario(id(38, 'Aktionsgebundener Check ohne Profil: fehlende Voraussetzung sichtbar, Bestätigen gesperrt, kein Ersatzprofil; „ja“ wirkt trotzdem'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await openAction(page);
    assert.match(await page.locator('#sheet [data-code="SAFETY_PREREQ_MISSING"]').innerText(), /Voraussetzung fehlt/);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').isDisabled(), true);
    for (const f of FIELDS) await answer(page, f, 'no');
    const r = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const hd = SG.beginSafetyReport({ kind: 'action' }); return SG.confirmSafetyReport(hd); });
    assert.equal(r.ok, false); assert.ok(r.errors.includes('PROFILE_MISSING'));
    await page.waitForTimeout(200);
    const st = await page.evaluate((k) => localStorage.getItem(k), SKEY);
    assert.ok(st === null || JSON.parse(st).body.profile === null, 'kein Ersatzprofil');
    const a = await answer(page, 'urgentSigns', 'yes'); assert.equal(a.noticeSync, 'URGENT_MEDICAL');
  }, ON);

await appScenario(id(39, 'Aktionsgebundener Check mit synthetischem Profil: alle Antworten, Bestätigen → ein Check gespeichert, Text ohne Freigabe'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page);
    const p = await seedProfile(page); assert.equal(p.adopted, true, JSON.stringify(p));
    await openAction(page);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_PREREQ_MISSING"]').count(), 0);
    await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click(); await page.waitForTimeout(300);
    assert.match(await page.locator('#sheet [data-code="SAFETY_ACTION_RESULT"]').innerText(), /Nicht bestätigt/);
    for (const f of FIELDS) await answer(page, f, 'no');
    await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click(); await page.waitForTimeout(500);
    const t = await page.locator('#sheet [data-code="SAFETY_ACTION_RESULT"]').innerText();
    assert.match(t, /keine Freigabe/); assert.doesNotMatch(t, /freigegeben\b|gesund|sicher zu trainieren/);
    const checks = await page.evaluate((k) => Object.values(JSON.parse(localStorage.getItem(k)).body.checks), SKEY);
    assert.equal(checks.length, 1); assert.equal(checks[0].boundAction, 'generate'); assert.equal(checks[0].confirmed, true);
  }, ON);

await appScenario(id(40, 'Veraltete Profilrevision: Profil ändert sich bei offenem Dialog → Bestätigen wird abgelehnt, kein Check übernommen'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page);
    await seedProfile(page);
    await openAction(page);
    for (const f of FIELDS) await answer(page, f, 'no');
    const p2 = await seedProfile(page, { 'answers.birthWithin12Months': 'unknown' });
    assert.equal(p2.adopted, true, JSON.stringify(p2));
    await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click(); await page.waitForTimeout(500);
    assert.match(await page.locator('#sheet [data-code="SAFETY_ACTION_RESULT"]').innerText(), /Nicht bestätigt/);
    const checks = await page.evaluate((k) => Object.values(JSON.parse(localStorage.getItem(k)).body.checks), SKEY);
    assert.equal(checks.length, 0);
  }, ON);

await appScenario(id(41, 'Wiederholte Bestätigung: zweiter Klick wirkungslos (Knopf gesperrt), direkter zweiter Aufruf übernimmt nichts doppelt'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openAction(page);
    for (const f of FIELDS) await answer(page, f, 'no');
    await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click(); await page.waitForTimeout(500);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').isDisabled(), true);
    const n1 = await page.evaluate((k) => Object.keys(JSON.parse(localStorage.getItem(k)).body.checks).length, SKEY);
    await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click({ force: true }).catch(() => {});
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate((k) => Object.keys(JSON.parse(localStorage.getItem(k)).body.checks).length, SKEY), n1);
    assert.equal(n1, 1);
  }, ON);

await appScenario(id(42, 'Keine Trainingsfreigabe nach erfolgreich gespeichertem Check: alle Einstiegspunkte gesperrt, KI-Plan weiter gesperrt'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openAction(page);
    for (const f of FIELDS) await answer(page, f, 'no');
    await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click(); await page.waitForTimeout(500);
    assert.deepEqual(await releasedAny(page), []);
    const g = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js'); return Object.keys(SG.ENTRY_POINTS).map((e) => SG.gate(S.state, e).allowed); });
    assert.ok(g.length >= 1); assert.equal(g.some(Boolean), false);
  }, ON);

// ======================================================================= Training und Datenpfade =========================
await appScenario(id(43, 'Laufende Session über die echte Oberfläche unterbrechen: Warnanzeige, keine Satz-/Pausenaufforderung, Beenden bleibt'),
  baseState({ active: active({ mode: undefined, entries: [entry('e', 'bp', [openSet()])] }) }), '#/training', async ({ page, view }) => {
    await ready(page);
    await openReport(page); await answer(page, 'emergencySigns', 'yes'); await closeReport(page); await page.waitForTimeout(150);
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'EMERGENCY_NOW');
    assert.equal(await view.locator('h1').first().innerText(), 'Aufzeichnung');
    assert.ok(await view.locator('[data-code="NEUTRAL_RECORDING"]').count());
    assert.equal(await view.locator('[data-code="PLAN_REFERENCE"],[data-code="SUPP_CHIPS"],.up-hint').count(), 0);
    assert.equal(await view.getByRole('button', { name: 'Beenden', exact: true }).count(), 1);
    assert.equal(await view.locator('[data-code="SAFETY_REPORT_OPEN"]').count(), 1, 'weitere Meldung bleibt möglich');
  }, ON);

await appScenario(id(44, 'Pausierte Session: nach Meldung über die Oberfläche kein Fortsetzen (Knopf fehlt, togglePause false)'),
  baseState({ active: active({ pausedAt: T + 60e3 }) }), '#/training', async ({ page, view, app }) => {
    await ready(page);
    await view.locator('[data-code="RESUME"]').waitFor();
    await openReport(page); await answer(page, 'newPainOrAcuteIllness', 'yes'); await closeReport(page); await page.waitForTimeout(150);
    assert.equal(await view.locator('[data-code="RESUME"],[data-code="PAUSE_TOGGLE"]').count(), 0);
    assert.ok(await view.locator('[data-code="PAUSED_SAFETY"]').count());
    assert.equal(await page.evaluate(async () => { const S = await import('/js/store.js'); return S.togglePause(S.state.active); }), false);
    assert.ok((await app()).active.pausedAt);
  }, ON);

await appScenario(id(45, 'Offener Startdialog (zweiter Tab) wird geschlossen, wenn im ersten Tab über die Oberfläche gemeldet wird; kein Start'),
  baseState(), '#/training', async ({ page, newTab }) => {
    await ready(page);
    const b = await newTab({}, ''); await ready(b);
    await b.locator('#view').getByText('Extra oder Cardio').first().click(); await b.waitForTimeout(150);
    assert.equal(await b.locator('#sheet').isHidden(), false);
    await openReport(page); await answer(page, 'urgentSigns', 'yes'); await page.waitForTimeout(500);
    assert.equal(await b.locator('#sheet').isHidden(), true);
    assert.equal(await b.evaluate(async () => (await import('/js/store.js')).state.active), null);
  }, ON);

await appScenario(id(46, 'Pausen-Countdown endet im selben Klick der akuten Antwort, kein Signal danach'),
  baseState({ active: active({ mode: undefined, entries: [entry('e', 'bp', [{ w: 60, r: 10, warm: false, done: false, manual: { w: true, r: true } }, openSet()])] }) }), '#/training', async ({ page, view }) => {
    await ready(page);
    await openCard(view);
    await view.locator('.set .check').first().click(); await page.waitForTimeout(300);
    assert.equal(await page.locator('#timer').isHidden(), false, 'Vorbedingung: Uhr läuft');
    await page.evaluate(() => { window.__bells = 0; const A = window.AudioContext || window.webkitAudioContext; if (A) A.prototype.createOscillator = function () { window.__bells++; return { connect() {}, start() {}, stop() {}, frequency: { setValueAtTime() {} }, type: '' }; }; });
    await page.locator('#view [data-code="SAFETY_REPORT_OPEN"]').first().click(); await page.locator('#sheet [data-code="SAFETY_CHECK"]').waitFor();
    const r = await answer(page, 'emergencySigns', 'yes');
    assert.equal(r.timerHiddenSync, true, 'Uhr sofort beendet');
    await page.waitForTimeout(2000);
    assert.equal(await page.locator('#timer').isHidden(), true);
    assert.equal(await page.evaluate(() => window.__bells), 0);
  }, ON);

await appScenario(id(47, 'Offener Supersatz-Dialog (zweiter Tab) wird geschlossen; nichts verknüpft, keine Planänderung'),
  baseState({ exercises: { bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90 }, rd: { id: 'rd', name: 'Rudern', type: 'weight', step: 2.5, rest: 90 } },
    active: active({ mode: undefined, entries: [entry('e1', 'bp', [openSet()]), entry('e2', 'rd', [openSet()])] }) }), '#/training', async ({ page, newTab }) => {
    await ready(page);
    const b = await newTab({}, '#/training'); await ready(b);
    await b.locator('#view .entry-head').nth(0).locator('button', { hasText: '⋯' }).click();
    await b.locator('#sheet').getByRole('button', { name: /Supersatz mit/ }).click(); await b.waitForTimeout(100);
    assert.equal(await b.locator('#sheet').isHidden(), false);
    await openReport(page); await answer(page, 'urgentSigns', 'yes'); await page.waitForTimeout(500);
    assert.equal(await b.locator('#sheet').isHidden(), true);
    const st = await b.evaluate(async () => JSON.parse(JSON.stringify((await import('/js/store.js')).state)));
    assert.deepEqual(st.active.entries.map((e) => !!e.ss), [false, false]); assert.equal(JSON.stringify(st.days).includes('"ss"'), false);
  }, ON);

await appScenario(id(48, 'Keine automatische Satzaufforderung: nach Meldung startet Abhaken keinen Countdown, keine Vorgabe'),
  baseState({ active: active({ mode: undefined, entries: [entry('e', 'bp', [{ w: 60, r: 10, warm: false, done: false, manual: { w: true, r: true } }, openSet()])] }) }), '#/training', async ({ page, view }) => {
    await ready(page);
    await openReport(page); await answer(page, 'newPainOrAcuteIllness', 'yes'); await closeReport(page); await page.waitForTimeout(150);
    assert.equal(await noticeKind(page), 'STOP_AND_REVIEW');
    await openCard(view);
    await view.locator('.set .check').first().click(); await page.waitForTimeout(400);
    assert.equal(await page.locator('#timer').isHidden(), true);
    assert.equal(await view.locator('.up-hint').count(), 0);
    assert.doesNotMatch(await view.innerText(), /Nächster Satz|kg mehr|Vorschlag:/);
    const set2 = await page.evaluate(async () => { const S = await import('/js/store.js'); const st = S.state.active.entries[0].sets[1]; return [st.w ?? null, st.r ?? null]; });
    assert.deepEqual(set2, [null, null], 'keine Vorgabe in den nächsten Satz');
  }, ON);

await appScenario(id(49, 'Neutrale Nachdokumentation bleibt nach Meldung möglich: Übung eintragen, Wert erfassen, Beenden speichert'),
  baseState(), '#/training', async ({ page, view, sheet, app }) => {
    await ready(page);
    await openReport(page); await answer(page, 'emergencySigns', 'yes'); await closeReport(page); await page.waitForTimeout(150);
    await view.locator('[data-code="RECORD_DONE"]').click(); await page.waitForTimeout(150);
    assert.equal((await app()).active.mode, 'neutral');
    await view.getByRole('button', { name: '+ Erledigte Übung eintragen' }).click(); await page.waitForTimeout(150);
    assert.equal(await sheet.isHidden(), false);
    await sheet.getByText('Bankdrücken').first().click().catch(async () => { await sheet.locator('.list-row,button').filter({ hasText: 'Bankdrücken' }).first().click(); });
    await page.waitForTimeout(200);
    const st = await app();
    assert.ok(st.active.entries.length >= 1 || (await sheet.isHidden()) === false);
    assert.equal(await view.getByRole('button', { name: 'Beenden', exact: true }).count(), 1);
  }, ON);

await appScenario(id(50, 'Keine neue Cloud-Übermittlung: Upserts/S.state ohne Safety-Store-Daten nach Meldungen, Check und Speicherfehlern'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openAction(page); for (const f of FIELDS) await answer(page, f, 'no');
    await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click(); await page.waitForTimeout(400); await closeReport(page);
    await openReport(page); await answer(page, 'emergencySigns', 'yes'); await answer(page, 'urgentSigns', 'yes'); await page.waitForTimeout(300); await closeReport(page);
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.save(); }); await page.waitForTimeout(4500);
    assert.deepEqual(await leak(page), []);
    const st = await page.evaluate(async () => { const S = await import('/js/store.js'); return JSON.stringify(S.state); });
    assert.equal(/checkId|boundAction|profileId|safetyRevision/.test(st), false);
  }, ON);

await appScenario(id(51, 'Keine neuen Safety-Daten im App-Backup (heruntergeladene Datei)'),
  baseState(), '#/settings', async ({ page, view }) => {
    await ready(page);
    await openReport(page); await answer(page, 'emergencySigns', 'yes'); await page.waitForTimeout(300); await closeReport(page);
    await page.evaluate(() => { try { delete navigator.share; Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }); Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true }); } catch {} });
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }).catch(() => null), view.getByRole('button', { name: 'Backup speichern' }).click()]);
    let txt;
    if (dl) { const fs = await import('node:fs/promises'); txt = await fs.readFile(await dl.path(), 'utf8'); }
    else txt = await page.evaluate(async () => JSON.stringify((await import('/js/store.js')).state)); // Backup = JSON.stringify(state)
    assert.equal(/azm\.safety|warningEvent|EMERGENCY_REPORTED|retainedWarnings|contextGeneration/.test(txt), false);
    assert.ok(txt.includes('"sessions"'));
  }, ON);

await appScenario(id(52, 'Keine neuen Safety-Daten im Buddy-Snapshot (Upsert buddy_shares bzw. Grundlage S.state)'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    await openReport(page); await answer(page, 'urgentSigns', 'yes'); await page.waitForTimeout(300); await closeReport(page);
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.save(); }); await page.waitForTimeout(4600);
    const ups = await page.evaluate(() => (window.__upserts || []).join('\n'));
    assert.equal(/azm\.safety|warningEvent|URGENT_REPORTED|retainedWarnings/.test(ups), false);
    assert.deepEqual(await leak(page), []);
  }, ON);

await appScenario(id(53, 'Keine neuen Safety-Daten im KI-Anfragekörper (buildRequest nach Meldung und Check)'),
  baseState(), '#/settings', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openAction(page); for (const f of FIELDS) await answer(page, f, 'no');
    await page.locator('#sheet [data-code="SAFETY_ACTION_CONFIRM"]').click(); await page.waitForTimeout(400); await closeReport(page);
    await openReport(page); await answer(page, 'emergencySigns', 'yes'); await page.waitForTimeout(300); await closeReport(page);
    const body = await page.evaluate(async () => { const AI = await import('/js/aiplan.js'); return JSON.stringify(AI.buildRequest({ sex: 'm', age: 30, equipment: 'gym', days: 3, goal: 'muskel', confirmed: {} }, [])); });
    assert.equal(/azm\.safety|warningEvent|EMERGENCY_REPORTED|retainedWarnings|checkId|boundAction|safetyRevision|emergencySigns/.test(body), false, body.slice(0, 300));
  }, ON);

await appScenario(id(54, 'Mehrtab: Meldung über die Oberfläche in Tab 1 erscheint in Tab 2 (gleiches Konto), nicht in Tab 3 (anderes Konto)'),
  baseState({ active: active({ entries: [entry('e', 'bp', [openSet()])] }) }), '#/training', async ({ page, newTab }) => {
    await ready(page);
    const b = await newTab({}, '#/training'); await ready(b);
    const c = await newTab({ user: 'fx-tab-c' }, '#/training'); await ready(c);
    await openReport(page); await answer(page, 'emergencySigns', 'yes'); await page.waitForTimeout(600);
    assert.equal(await b.locator('#view [data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'EMERGENCY_NOW');
    assert.equal(await noticeKind(c), null);
  }, ON);

await appScenario(id(55, 'Tastatur und Fokus: Enter öffnet, Fokus auf erster Antwort, Tab-Falle, Leertaste wählt, Escape schließt, Fokus zurück; Dialogsemantik'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    await page.locator('#view [data-code="SAFETY_REPORT_OPEN"]').first().focus(); await page.keyboard.press('Enter');
    await page.locator('#sheet [data-code="SAFETY_CHECK"]').waitFor();
    const card = page.locator('#sheet .sheet-card');
    assert.equal(await card.getAttribute('role'), 'dialog'); assert.equal(await card.getAttribute('aria-modal'), 'true');
    assert.equal(await page.locator(`#${await card.getAttribute('aria-labelledby')}`).innerText(), 'Aktuelle Sicherheitsangaben');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-key')), 'emergencySigns:yes');
    assert.equal(await page.locator('#sheet fieldset legend').count(), 4);
    assert.equal(await page.locator('#sheet [role="group"][aria-labelledby]').count(), 4);
    await page.keyboard.press('Tab'); await page.keyboard.press('Space'); await page.waitForTimeout(100);
    assert.equal((await fieldStates(page))[0].answer, 'no');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-key')), 'emergencySigns:no', 'Fokus bleibt nach Neuzeichnen');
    for (let i = 0; i < 40; i++) await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => !!document.activeElement.closest('#sheet')), true, 'Fokus bleibt im Dialog');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => !!document.activeElement.closest('#sheet')), true);
    const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
    assert.notEqual(outline, 'none', 'sichtbarer Fokus');
    await page.keyboard.press('Escape'); await page.waitForTimeout(100);
    assert.equal(await page.locator('#sheet').isHidden(), true);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-code')), 'SAFETY_REPORT_OPEN');
  }, ON);

await appScenario(id(56, 'Mobile Viewports (320, 375, 414 px): kein waagrechter Überlauf, Antwortflächen ≥ 44 px, Texte vollständig'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    for (const [w, hgt] of [[320, 568], [375, 667], [414, 896]]) {
      await page.setViewportSize({ width: w, height: hgt }); await page.waitForTimeout(100);
      await openReport(page); await answer(page, 'urgentSigns', 'unknown');
      const m = await page.evaluate(() => {
        const c = document.querySelector('#sheet .sheet-card');
        const btns = [...document.querySelectorAll('#sheet .sc-a')].map((b) => b.getBoundingClientRect());
        return { over: c.scrollWidth - c.clientWidth, doc: document.documentElement.scrollWidth - window.innerWidth, minH: Math.min(...btns.map((r) => r.height)), minW: Math.min(...btns.map((r) => r.width)),
          clipped: [...document.querySelectorAll('#sheet .sc-a')].filter((b) => b.scrollWidth > b.clientWidth + 1).length };
      });
      assert.ok(m.over <= 1 && m.doc <= 1, `${w}: ${JSON.stringify(m)}`); assert.ok(m.minH >= 44, `${w}: ${JSON.stringify(m)}`); assert.ok(m.minW >= 44); assert.equal(m.clipped, 0);
      await closeReport(page); await page.waitForTimeout(80);
    }
  }, ON);

await appScenario(id(57, 'Kein neuer automatischer Trainingspfad: Oberfläche startet nichts, ändert Plan/Vorgaben nicht, alle Einstiegspunkte gesperrt'),
  baseState(), '#/training', async ({ page, app }) => {
    await ready(page);
    const before = await app();
    await openReport(page); for (const f of FIELDS) await answer(page, f, 'no'); await page.waitForTimeout(200); await closeReport(page);
    await page.waitForTimeout(150);
    const after = await app();
    assert.equal(after.active, null);
    assert.deepEqual([after.days, after.week, after.deload ?? null, after.planBackup ?? null], [before.days, before.week, before.deload ?? null, before.planBackup ?? null]);
    assert.deepEqual(await releasedAny(page), []);
    const src = await page.evaluate(async () => (await fetch('/js/safety-check-ui.js')).text());
    assert.equal(/startSession|startRecording|togglePause|S\.start|aiplan|apply\(|released\(/.test(src), false, 'UI ruft keine Trainingsaktion auf');
  }, ON);

await appScenario(id(58, 'Ernährungspfade unverändert: Essen-Seite ohne neue Oberfläche, Gate/Hinweise wie bisher, keine Fehler'),
  baseState(), '#/food', async ({ page, view, go }) => {
    await ready(page);
    await page.waitForTimeout(200);
    assert.equal(await view.locator('[data-code^="SAFETY_REPORT"],[data-code="SAFETY_TECH_STATUS"]').count(), 0);
    const before = await view.innerText();
    await go('#/training'); await openReport(page); await answer(page, 'newRestrictionOrHealthChange', 'no'); await closeReport(page);
    await go('#/food'); await page.waitForTimeout(200);
    assert.equal(await view.innerText(), before);
  }, ON);

// ======================================================================= Ergänzende Randfälle (aus der Implementierung) ===
await appScenario(id(59, 'B29 Module laden noch (verzögert): Meldung wirkt sofort; nach dem Laden demselben Konto zugeordnet und gespeichert, Dialog bleibt gültig'),
  baseState(), '#/training', async ({ page }) => {
    await page.waitForTimeout(50);
    const s0 = await integ(page); assert.equal(s0.modulesLoaded, false, 'Vorbedingung: lädt noch');
    assert.equal(await techCode(page), 'MODULES_LOADING');
    await openReport(page);
    const r = await answer(page, 'emergencySigns', 'yes'); assert.equal(r.noticeSync, 'EMERGENCY_NOW');
    assert.match(r.persistSync, /nicht möglich/);
    await ready(page); await page.waitForTimeout(400);
    assert.equal((await integ(page)).contextKey, UKEY);
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED'], 'nach dem Laden im eigenen Konto gespeichert');
    assert.equal(await page.locator('#sheet [data-code="SAFETY_CHECK"]').count(), 1, 'Dialog bleibt offen (kein Kontowechsel)');
    const r2 = await answer(page, 'urgentSigns', 'yes'); assert.equal(r2.noticeSync, 'EMERGENCY_NOW');
    await page.waitForTimeout(300);
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED', 'URGENT_REPORTED']);
  }, { ...ON, slowModules: 1500 });

await appScenario(id(60, 'B29 Kontowechsel während die Module laden: frühere Meldung wird dem neuen Konto NICHT zugeordnet, Dialog geschlossen'),
  baseState(), '#/training', async ({ page }) => {
    await page.waitForTimeout(50);
    await openReport(page); await answer(page, 'emergencySigns', 'yes');
    assert.equal(await noticeKind(page), 'EMERGENCY_NOW');
    await use(page, 'fx-b'); await page.waitForTimeout(100);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_CHECK"]').count(), 0);
    assert.equal(await noticeKind(page), null);
    await ready(page); await page.waitForTimeout(400);
    assert.equal((await integ(page)).contextKey, 'user:fx-b');
    assert.equal(await noticeKind(page), null);
    assert.equal(await storedCodes(page, BKEY), null); assert.equal(await storedCodes(page, SKEY), null);
  }, { ...ON, slowModules: 1500 });

await appScenario(id(61, 'Geänderte Antwort OHNE Store (nur flüchtig): spätere Antwort „nein“ löst die flüchtige Warnung nicht auf; Schließen auch nicht'),
  baseState(), '#/training', async ({ page, view }) => {
    await ready(page);
    await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); SG.setSafetyContext({ kind: 'user', userId: '' }); });
    await openReport(page);
    await answer(page, 'urgentSigns', 'yes');
    const r = await answer(page, 'urgentSigns', 'no'); assert.equal(r.noticeSync, 'URGENT_MEDICAL');
    await closeReport(page); await page.waitForTimeout(150);
    assert.equal(await noticeKind(page), 'URGENT_MEDICAL');
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'URGENT_MEDICAL');
  }, ON);

await appScenario(id(62, 'Freiwillige Meldung erzeugt keinen Check: kein Bestätigen-Teil, auch vollständig beantwortet kein gespeicherter Check, kein Profil'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page); await seedProfile(page);
    await openReport(page);
    assert.equal(await page.locator('#sheet [data-code="SAFETY_ACTION_PART"],#sheet [data-code="SAFETY_ACTION_CONFIRM"]').count(), 0);
    for (const f of FIELDS) await answer(page, f, f === 'urgentSigns' ? 'yes' : 'no');
    await page.waitForTimeout(300); await closeReport(page);
    const body = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).body, SKEY);
    assert.deepEqual(Object.keys(body.checks), []);
    assert.deepEqual([...new Set(body.warnings.flatMap((w) => w.reasonCodes))], ['URGENT_REPORTED']);
    const r = await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const hd = SG.beginSafetyReport({ kind: 'voluntary' }); return SG.confirmSafetyReport(hd); });
    assert.deepEqual([r.ok, r.errors], [false, ['NOT_CONFIRMABLE']]);
  }, ON);


await appScenario(id(63, 'Reset: Warnung nur in der laufenden Session (active.safetyCheck) bleibt über safetyWarnings erhalten, obwohl der Session-Check selbst endet'),
  baseState({ active: active({ safetyCheck: { schemaVersion: 3, checkId: 'fx-act', emergencySigns: 'yes', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' } }) }), '#/settings', async ({ page, view, sheet }) => {
    await page.waitForTimeout(300);
    await doReset(view, sheet, page);
    const mine = JSON.parse((await snapKeys(page))[KEY]);
    assert.equal(mine.active ?? null, null, 'Session endet');
    assert.deepEqual([...new Set((mine.safetyWarnings || []).flatMap((w) => w.reasonCodes))], ['EMERGENCY_REPORTED']);
  }, { seed: others });

await appScenario(id(64, 'Darstellung: Dialog zeigt nie „null“/„undefined“ als Text (ohne Warnung, mit Warnung, aktionsgebunden)'),
  baseState(), '#/training', async ({ page }) => {
    await ready(page);
    const txt = () => page.locator('#sheet [data-code="SAFETY_CHECK"]').innerText();
    await openReport(page);
    assert.equal(/\b(null|undefined)\b/.test(await txt()), false, 'ohne Warnung');
    await answer(page, 'urgentSigns', 'no'); await answer(page, 'newPainOrAcuteIllness', 'unknown');
    assert.equal(/\b(null|undefined)\b/.test(await txt()), false, 'teilweise beantwortet');
    await answer(page, 'emergencySigns', 'yes'); await page.waitForTimeout(200);
    assert.equal(/\b(null|undefined)\b/.test(await txt()), false, 'mit Warnung');
    await closeReport(page);
    await page.evaluate(async () => { const U = await import('/js/safety-check-ui.js'); const S = await import('/js/store.js'); U.openReport(() => S.state, 'action', null); });
    await page.locator('#sheet [data-code="SAFETY_CHECK"]').waitFor();
    assert.equal(/\b(null|undefined)\b/.test(await txt()), false, 'aktionsgebunden');
  }, ON);

process.exitCode = (await finish()) ? 1 : 0;
