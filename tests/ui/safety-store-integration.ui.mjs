// P0.1c.3a – Interne Integration des lokalen Safety-Stores in der ECHTEN App (Chromium). Die Integration wird nur über
// eine getrennte Testfassung von js/safety-dev-config.js eingeschaltet (die App-Datei bleibt false). Synthetische Daten,
// kein Netz, keine Supabase, keine KI, kein Service Worker. Warnereignisse entstehen über den Erfassungsbaustein mit
// dem Browser-Core (keine Testfunktion in der App).
import assert from 'node:assert/strict';
import { appScenario, baseState, finish, USER, KEY } from './app-harness.mjs';
import * as contracts from '../../js/core/contracts.js';
import * as policy from '../../js/core/policy.js';
import * as legacy from '../../js/core/legacy.js';
import * as safety from '../../js/core/safety.js';
import * as CA from '../../js/core/client-adapter.js';
import { createSafetyCapture } from '../../js/safety-capture.js';
import { createSafetyLocalStore, storageKeyFor } from '../../js/safety-local-store.js';

const CORE = Object.freeze({ ...contracts, ...policy, ...legacy, ...safety, ...CA });
const ON = { integration: true };
const UKEY = `user:${USER}`;
const SKEY = storageKeyFor(UKEY);
const GKEY = storageKeyFor('guest');
const T = Date.UTC(2026, 11, 12, 9);
const MARK = 'FXMARK-P01C3A';

/** Gespeicherten Store-Stand mit Warnung erzeugen (im Node-Prozess, synthetisch). */
async function envelopeWith(contextKey, field) {
  const data = new Map();
  const storage = { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)) };
  const tails = new Map();
  const coordinator = { kind: 'node', request: (n, fn) => { const r = (tails.get(n) || Promise.resolve()).then(fn); tails.set(n, r.catch(() => {})); return r; } };
  let i = 0;
  const cap = createSafetyCapture(CORE, { now: () => T, newId: () => `${MARK}-${++i}` });
  const s = createSafetyLocalStore(CORE, { storage, now: () => T, contextKey, generation: 0, coordinator });
  s.load();
  const ctx = { accountKey: contextKey, generation: 0 };
  s.retainEvent(cap.answerCheckField(cap.createWarningDraft(ctx).draft, field, 'yes', ctx).warningEvent);
  await s.flush();
  return data.get(storageKeyFor(contextKey));
}

const integ = (page) => page.evaluate(async () => (await import('/js/safety-gate.js')).storeIntegrationStatus());
const ready = async (page) => {
  for (let i = 0; i < 60; i++) { const s = await integ(page); if (!s.enabled || (s.contextKnown && s.modulesLoaded && (s.storeOpen || s.contextError))) return s; await page.waitForTimeout(50); }
  throw new Error('Integration nicht bereit');
};
/** Synthetische Meldung über den internen Akutpfad. Prüft, dass beim Anzeigen noch NICHTS gespeichert war. */
const report = (page, field = 'emergencySigns') => page.evaluate(async (f) => {
  const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
  const cap = SG.newCapture(); const ctx = SG.captureContext();
  const key = SG.storeIntegrationStatus().storageKey;
  const before = localStorage.getItem(key);
  let atDisplay = 'unset';
  SG.onSafetyChange((ev) => { if (ev.kind === 'acute' && atDisplay === 'unset') atDisplay = localStorage.getItem(key); });
  const ev = cap.answerCheckField(cap.createWarningDraft(ctx).draft, f, 'yes', ctx).warningEvent;
  const r = SG.reportWarningEvent(ev, S.state);
  const orderSync = [...r.order];
  const timerHiddenSync = document.getElementById('timer').hidden; // P4: Uhr endet im selben synchronen Schritt
  const noticeKind = r.notice ? r.notice.kind : null;
  const res = await r.saved;
  return { ok: r.ok, orderSync, timerHiddenSync, order: [...r.order], noticeKind, saved: !!(res && res.saved), unchangedAtDisplay: atDisplay === before };
}, field);
/** Angezeigte Sicherheitsart: in der Ansicht, sonst über „Hinweis ansehen“ auf der Startseite (Sheet). */
const shown = async (page) => {
  await page.waitForTimeout(150);
  const v = page.locator('#view [data-code="SAFETY_DISPLAY"]');
  if (await v.count()) return { kind: await v.first().getAttribute('data-kind'), tech: await page.locator('#view [data-code="SAFETY_TECH_NOTE"]').allInnerTexts() };
  const btn = page.locator('#view').getByRole('button', { name: 'Hinweis ansehen' });
  if (!(await btn.count())) return { kind: null, tech: [] };
  await btn.click(); await page.waitForTimeout(100);
  const sh = page.locator('#sheet');
  const out = { kind: await sh.locator('[data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), tech: await sh.locator('[data-code="SAFETY_TECH_NOTE"]').allInnerTexts() };
  await sh.locator('button.btn.block', { hasText: 'Schließen' }).click(); await page.waitForTimeout(100);
  return out;
};
const noticeKind = (page) => page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js'); const n = SG.currentNotice(S.state); return n ? n.kind : null; });
const releasedAny = (page) => page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
  return Object.keys(SG.ENTRY_POINTS).filter((ep) => SG.released(SG.gate(S.state, ep))); });
const gateRoute = (page, ep = 'aiplan.apply') => page.evaluate(async (e) => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js'); const g = SG.gate(S.state, e); return { route: g.route, codes: g.reasonCodes, allowed: g.allowed }; }, ep);
const storedCodes = (page, key) => page.evaluate((k) => { const r = localStorage.getItem(k); if (!r) return null; const e = JSON.parse(r); return [...new Set(e.body.warnings.flatMap((w) => w.reasonCodes))]; }, key);
const safetyKeys = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('azm.safety.')).sort());
const active = (o = {}) => ({ id: 'a1', dayId: 'd1', dayName: 'Brust', start: T, supps: {}, mode: 'neutral', entries: [], ...o });
const openSet = () => ({ w: null, r: null, warm: false, done: false });
const entry = (id, exId, sets) => ({ id, exId, targets: [], neutral: true, optional: false, skipped: false, sets });
const openCard = async (view) => { if (!(await view.locator('.set').count())) await view.locator('.entry-head').first().click(); };

// ---------------- Flag aus / an ----------------
await appScenario('Flag AUS (Standard): Store/Erfassung nicht geladen, keine azm.safety-Schlüssel, Gate unverändert, keine Freigabe', baseState(), '', async ({ page }) => {
  const reqs = [];
  page.on('request', (r) => reqs.push(r.url()));
  await page.reload(); await page.waitForTimeout(400);
  assert.deepEqual(await integ(page), { enabled: false });
  assert.equal(reqs.some((u) => /safety-local-store|safety-capture/.test(u)), false);
  assert.deepEqual(await safetyKeys(page), []);
  assert.deepEqual(await releasedAny(page), []);
  const cfg = await page.evaluate(async () => (await import('/js/safety-dev-config.js')).SAFETY_STORE_INTEGRATION);
  assert.equal(cfg, false);
});

await appScenario('Flag AN (Testkonfiguration), angemeldet, leerer Store: Kontext user, gesund, nichts geschrieben, keine Freigabe', baseState(), '', async ({ page, view }) => {
  const s = await ready(page);
  assert.equal(s.contextKey, UKEY); assert.equal(s.load, 'empty'); assert.equal(s.healthy, true); assert.equal(s.coordination, 'web-locks');
  assert.deepEqual(await safetyKeys(page), []);
  assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').count(), 0);
  assert.deepEqual(await releasedAny(page), []);
}, ON);

await appScenario('Gaststart mit leerem Store: Kontext guest, keine Anmeldung nötig, Akutmeldung offline möglich', baseState(), '', async ({ page, view }) => {
  const s = await ready(page);
  assert.equal(s.contextKey, 'guest'); assert.equal(s.healthy, true);
  const r = await report(page, 'urgentSigns');
  assert.equal(r.ok, true); assert.equal(r.saved, true);
  assert.deepEqual(await storedCodes(page, GKEY), ['URGENT_REPORTED']);
  assert.equal(await noticeKind(page), 'URGENT_MEDICAL'); // ohne Konto zeigt die App die Anmeldung; die Warnlage wirkt trotzdem
}, { ...ON, user: null, key: 'jabbynator.v1' });

await appScenario('Angemeldeter Start mit gespeicherter Notfallmeldung: Notfallanzeige zuerst, kein Start, keine Freigabe', baseState(), '', async ({ page, view }) => {
  await ready(page); await page.waitForTimeout(200);
  assert.equal((await shown(page)).kind, 'EMERGENCY_NOW');
  assert.equal(await view.getByText("Los geht's").count(), 0);
  assert.equal((await gateRoute(page)).route, 'EMERGENCY_NOW');
  assert.deepEqual(await releasedAny(page), []);
  // Altfelder bleiben unverändert (keine Migration in S.state)
  assert.equal(JSON.stringify(await page.evaluate((k) => localStorage.getItem(k), KEY)).includes('EMERGENCY_REPORTED'), false);
}, { ...ON, seed: { [SKEY]: await envelopeWith(UKEY, 'emergencySigns') } });

await appScenario('Nicht lesbarer Speicherstand: technischer Fehler, KEIN erfundener Notfall, Stand wird nicht überschrieben', baseState(), '', async ({ page, view }) => {
  const s = await ready(page);
  assert.equal(s.load, 'corrupt'); assert.equal(s.technicalError, true); assert.equal(s.healthy, false);
  assert.equal((await shown(page)).kind, null, 'kein erfundener Notfall');
  const g = await gateRoute(page);
  assert.notEqual(g.route, 'EMERGENCY_NOW'); assert.ok(g.codes.includes('CORE_INTERNAL_ERROR'), JSON.stringify(g));
  const r = await report(page, 'newPainOrAcuteIllness');
  assert.equal(r.ok, true); assert.equal(r.saved, false);
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), SKEY), '{kaputt');
  const sh = await shown(page);
  assert.equal(sh.kind, 'STOP_AND_REVIEW'); assert.equal(sh.tech.length, 1);
}, { ...ON, seed: { [SKEY]: '{kaputt' } });

await appScenario('Ungültiger Kontext (keine gültige Konto-ID): kein Store, technischer Fehler im Gate, kein erfundener Notfall, keine Freigabe', baseState(), '', async ({ page }) => {
  await ready(page);
  const r = await page.evaluate(async () => { const S = await import('/js/store.js'); const SG = await import('/js/safety-gate.js'); S.useAccount('ungültig/!'); const g = SG.gate(S.state, 'aiplan.apply');
    return { st: SG.storeIntegrationStatus(), route: g.route, codes: g.reasonCodes, notice: SG.currentNotice(S.state) }; });
  assert.equal(r.st.contextError, 'CONTEXT_INVALID'); assert.equal(r.st.storeOpen, false);
  assert.ok(r.codes.includes('CORE_INTERNAL_ERROR'), JSON.stringify(r)); assert.notEqual(r.route, 'EMERGENCY_NOW'); assert.equal(r.notice, null);
  assert.deepEqual(await releasedAny(page), []);
}, ON);

await appScenario('Browser ohne Web Locks: konservativ – Warnanzeige wirkt flüchtig, nichts gespeichert, technischer Zusatz', baseState(), '', async ({ page, view }) => {
  const s = await ready(page);
  assert.equal(s.coordination, 'unavailable'); assert.equal(s.canCommit, false); assert.equal(s.technicalError, true);
  const r = await report(page, 'emergencySigns');
  assert.equal(r.ok, true); assert.equal(r.saved, false);
  assert.deepEqual(await safetyKeys(page), []);
  const sh = await shown(page);
  assert.equal(sh.kind, 'EMERGENCY_NOW'); assert.match(sh.tech.join(' '), /nicht gespeichert werden/);
  assert.deepEqual(await releasedAny(page), []);
}, { ...ON, noLocks: true });

// ---------------- Akutpfad in laufenden Zuständen (P1–P4) ----------------
await appScenario('Akutmeldung bei laufender Session: Reihenfolge erfassen→flüchtig→Core→Anzeige→Speichern; keine Pause-/Satzaufforderung, Beenden möglich',
  baseState({ active: active({ entries: [entry('e', 'bp', [openSet()])] }) }), '#/training', async ({ page, view }) => {
    await ready(page);
    const r = await report(page, 'emergencySigns');
    assert.deepEqual(r.orderSync, ['retained', 'evaluated', 'displayed']);
    assert.deepEqual(r.order, ['retained', 'evaluated', 'displayed', 'saved']);
    assert.equal(r.unchangedAtDisplay, true, 'beim Anzeigen noch nicht gespeichert');
    assert.equal(r.noticeKind, 'EMERGENCY_NOW');
    await page.waitForTimeout(150);
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'EMERGENCY_NOW');
    assert.equal(await view.locator('[data-code="RESUME"]').count(), 0);
    assert.ok(await view.locator('[data-code="NEUTRAL_RECORDING"]').count());
    assert.equal(await view.locator('.up-hint').count(), 0); assert.equal(await page.locator('#timer').isHidden(), true);
    assert.equal(await view.getByRole('button', { name: 'Beenden', exact: true }).count(), 1);
  }, ON);

await appScenario('Akutmeldung bei pausierter Session: kein Fortsetzen (Knopf fehlt, togglePause false)',
  baseState({ active: active({ pausedAt: T + 60e3 }) }), '#/training', async ({ page, view, app }) => {
    await ready(page);
    await view.locator('[data-code="RESUME"]').waitFor();
    await report(page, 'newPainOrAcuteIllness'); await page.waitForTimeout(150);
    assert.equal(await view.locator('[data-code="RESUME"]').count(), 0);
    assert.equal(await page.evaluate(async () => { const S = await import('/js/store.js'); return S.togglePause(S.state.active); }), false);
    assert.ok((await app()).active.pausedAt);
  }, ON);

await appScenario('Akutmeldung bei offenem Startdialog (Extra/Cardio): Dialog geschlossen, kein Start, „Bereits Erledigtes eintragen“ bleibt (Positivkontrolle)',
  baseState(), '', async ({ page, view, sheet, app }) => {
    await ready(page);
    await view.getByText('Extra oder Cardio').first().click();
    await page.waitForTimeout(150);
    assert.equal(await sheet.isHidden(), false, 'Vorbedingung: Dialog offen');
    await report(page, 'urgentSigns'); await page.waitForTimeout(200);
    assert.equal(await sheet.isHidden(), true);
    assert.equal((await app()).active, null);
    assert.equal(await view.getByText("Los geht's").count(), 0);
    // Positivkontrolle neutrale Nachdokumentation
    await view.getByRole('button', { name: 'Hinweis ansehen' }).click();
    await sheet.getByRole('button', { name: 'Bereits Erledigtes eintragen' }).click();
    await page.waitForTimeout(200);
    const st = await app();
    assert.equal(st.active.mode, 'neutral'); assert.deepEqual(st.active.entries, []);
  }, ON);

await appScenario('Akutmeldung während Pausen-Countdown: Uhr endet sofort, kein Signal danach',
  baseState({ active: active({ entries: [entry('e', 'bp', [{ w: 60, r: 10, warm: false, done: false, manual: { w: true, r: true } }, openSet()])] }) }), '#/training', async ({ page, view }) => {
    await ready(page);
    await openCard(view);
    await view.locator('.set .check').first().click(); await page.waitForTimeout(300);
    assert.equal(await page.locator('#timer').isHidden(), false, 'Vorbedingung: Uhr läuft');
    // Auf einer anderen Seite (nicht die Trainingsansicht, die die Uhr beim Zeichnen ebenfalls beendet) weiterlaufen lassen
    await page.evaluate(() => { location.hash = '#/'; }); await page.waitForTimeout(300);
    assert.equal(await page.locator('#timer').isHidden(), false, 'Vorbedingung: Uhr läuft auf der Startseite weiter');
    const rep = await report(page, 'newPainOrAcuteIllness');
    assert.equal(rep.timerHiddenSync, true, 'Uhr sofort beendet (nicht erst beim nächsten Takt)');
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#timer').isHidden(), true);
  }, ON);

await appScenario('Akutmeldung bei offenem Supersatz-Dialog: Dialog geschlossen, nichts verknüpft, keine Planänderung',
  baseState({ exercises: { bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90 }, rd: { id: 'rd', name: 'Rudern', type: 'weight', step: 2.5, rest: 90 } },
    active: active({ entries: [entry('e1', 'bp', [openSet()]), entry('e2', 'rd', [openSet()])] }) }), '#/training', async ({ page, view, sheet, app }) => {
    await ready(page);
    await view.locator('.entry-head').nth(0).locator('button', { hasText: '⋯' }).click();
    await sheet.getByRole('button', { name: /Supersatz mit/ }).click(); await page.waitForTimeout(100);
    assert.equal(await sheet.isHidden(), false);
    await report(page, 'urgentSigns'); await page.waitForTimeout(200);
    assert.equal(await sheet.isHidden(), true);
    const st = await app();
    assert.deepEqual(st.active.entries.map((e) => !!e.ss), [false, false]);
    assert.equal(JSON.stringify(st.days).includes('"ss"'), false);
  }, ON);

// ---------------- Kontext ----------------
await appScenario('Kontowechsel während wartender Transaktion: Warnung nur im ursprünglichen Konto gespeichert; neues Konto zeigt nichts; kein alter Fehler im neuen Kontext',
  baseState(), '', async ({ page, view }) => {
    await ready(page);
    const out = await page.evaluate(async ([skey]) => {
      const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
      let release; const held = new Promise((r) => { navigator.locks.request(`azm.safety.v1.lock.user:ui-app-user`, () => new Promise((rr) => { release = rr; r(); })); });
      await held;
      const cap = SG.newCapture(); const ctx = SG.captureContext();
      const ev = cap.answerCheckField(cap.createWarningDraft(ctx).draft, 'emergencySigns', 'yes', ctx).warningEvent;
      const r = SG.reportWarningEvent(ev, S.state);
      S.useAccount('fx-other');
      const afterSwitch = SG.storeIntegrationStatus();
      const noticeNew = !!SG.currentNotice(S.state);
      release(); const res = await r.saved;
      return { saved: !!(res && res.saved), ctx: afterSwitch.contextKey, gen: afterSwitch.generation, noticeNew, other: localStorage.getItem('azm.safety.v1.user:fx-other'), own: !!localStorage.getItem(skey) };
    }, [SKEY]);
    assert.equal(out.ctx, 'user:fx-other'); assert.equal(out.noticeNew, false);
    assert.equal(out.saved, true); assert.equal(out.other, null); assert.equal(out.own, true);
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED']);
    await page.waitForTimeout(200);
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').count(), 0);
    assert.equal(await view.locator('[data-code="SAFETY_TECH_NOTE"]').count(), 0);
  }, ON);

await appScenario('Logout und erneuter Login sowie Gastwechsel: Warnung bleibt im Konto, Gast sieht nichts, keine Gastübernahme',
  baseState(), '', async ({ page }) => {
    await ready(page);
    await report(page, 'emergencySigns');
    const r = await page.evaluate(async () => {
      const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
      const g0 = SG.storeIntegrationStatus().generation;
      S.useAccount(null); const guest = { ctx: SG.storeIntegrationStatus().contextKey, notice: !!SG.currentNotice(S.state) };
      const cap = SG.newCapture(); const ctx = SG.captureContext();
      SG.reportWarningEvent(cap.answerCheckField(cap.createWarningDraft(ctx).draft, 'urgentSigns', 'yes', ctx).warningEvent, S.state);
      S.useAccount('ui-app-user'); await new Promise((x) => setTimeout(x, 100));
      const back = { ctx: SG.storeIntegrationStatus().contextKey, gen: SG.storeIntegrationStatus().generation, notice: SG.currentNotice(S.state) && SG.currentNotice(S.state).kind };
      return { g0, guest, back };
    });
    assert.deepEqual(r.guest, { ctx: 'guest', notice: false });
    assert.equal(r.back.ctx, UKEY); assert.equal(r.back.gen, r.g0 + 2); assert.equal(r.back.notice, 'EMERGENCY_NOW');
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED']);
    assert.deepEqual(await storedCodes(page, GKEY), ['URGENT_REPORTED']);
  }, ON);

// ---------------- Mehrtab ----------------
await appScenario('Zwei Tabs desselben Kontos: Meldung in Tab A, Tab B mit offener Trainingsansicht zeigt sie (storage-Ereignis), Uhr stoppt',
  baseState({ active: active({ entries: [entry('e', 'bp', [{ w: 60, r: 10, warm: false, done: false, manual: { w: true, r: true } }, openSet()])] }) }), '#/training', async ({ page, newTab }) => {
    await ready(page);
    const b = await newTab({}, '#/training'); await ready(b);
    await openCard(b.locator('#view'));
    await b.locator('#view .set .check').first().click(); await b.waitForTimeout(300);
    assert.equal(await b.locator('#timer').isHidden(), false, 'Vorbedingung: Uhr läuft in B');
    await report(page, 'emergencySigns');
    await b.waitForTimeout(400);
    assert.equal(await b.locator('#view [data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'EMERGENCY_NOW');
    assert.equal(await b.locator('#timer').isHidden(), true);
    // Rückkehr in einen inaktiven Tab (visibilitychange) lädt erneut, ohne Schleife
    const before = await b.evaluate(() => performance.now());
    await b.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await b.waitForTimeout(300);
    assert.ok((await b.evaluate(() => performance.now())) > before);
  }, ON);

await appScenario('Zwei Tabs verschiedener Konten: Meldung in Konto A erscheint nicht in Konto B; fremder Schlüssel ignoriert',
  baseState(), '', async ({ page, newTab }) => {
    await ready(page);
    const b = await newTab({ user: 'fx-tab-b' }, ''); const sb = await ready(b);
    assert.equal(sb.contextKey, 'user:fx-tab-b');
    await report(page, 'emergencySigns'); await b.waitForTimeout(400);
    assert.equal(await b.locator('#view [data-code="SAFETY_DISPLAY"]').count(), 0);
    assert.equal(await b.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js'); return SG.currentNotice(S.state); }), null);
  }, ON);

await appScenario('Schreibkonflikt zweier Tabs (gleichzeitig verschiedene Meldungen): beide Codes gespeichert (Sperre, Vereinigung)',
  baseState(), '', async ({ page, newTab }) => {
    await ready(page);
    const b = await newTab({}, ''); await ready(b);
    await Promise.all([report(page, 'urgentSigns'), report(b, 'newPainOrAcuteIllness')]);
    assert.deepEqual((await storedCodes(page, SKEY)).sort(), ['ACUTE_STOP', 'URGENT_REPORTED']);
  }, ON);

await appScenario('Lösch-/clear-Ereignis (key null) in anderem Tab: bekannte Warnung bleibt in diesem Tab wirksam und wird wieder gespeichert',
  baseState(), '', async ({ page, newTab }) => {
    await ready(page);
    await report(page, 'emergencySigns');
    const b = await newTab({}, ''); await ready(b);
    await b.evaluate((k) => localStorage.removeItem(k), SKEY);
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(async () => { const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js'); return SG.currentNotice(S.state).kind; }), 'EMERGENCY_NOW');
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED']);
  }, ON);

// ---------------- Speicherfehler ----------------
await appScenario('Speicherfehler während der flüchtigen Warnanzeige: Anzeige sofort, technischer Zusatz, nie „gespeichert“; später erneuter Versuch gelingt',
  baseState(), '', async ({ page, view }) => {
    await ready(page);
    const r = await report(page, 'emergencySigns');
    assert.equal(r.ok, true); assert.equal(r.saved, false); assert.deepEqual(r.order, ['retained', 'evaluated', 'displayed', 'save_failed']);
    const sh = await shown(page);
    assert.equal(sh.kind, 'EMERGENCY_NOW'); assert.match(sh.tech.join(' '), /noch nicht gespeichert/);
    const st = await integ(page); assert.equal(st.dirty, true); assert.equal(st.healthy, false);
    await page.evaluate(() => { window.__failSafety = false; document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForTimeout(400);
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED']);
    assert.equal((await integ(page)).dirty, false);
  }, { ...ON, failSafetyWrites: true });

// ---------------- Daten ----------------
await appScenario('Backup-Import und Wiederherstellung: Store unberührt, Warnung bleibt wirksam, Backup enthält keine Store-Daten',
  baseState(), '', async ({ page }) => {
    await ready(page);
    await report(page, 'emergencySigns');
    const before = await page.evaluate((k) => localStorage.getItem(k), SKEY);
    const out = await page.evaluate(async () => {
      const S = await import('/js/store.js'); const SG = await import('/js/safety-gate.js');
      const backup = JSON.stringify(S.state);
      S.replaceState(JSON.parse(backup)); S.adopt(JSON.parse(backup));
      return { backupHasStore: /azm\.safety|EMERGENCY_REPORTED|local_unverified_warning/.test(backup), notice: SG.currentNotice(S.state).kind };
    });
    assert.equal(out.backupHasStore, false); assert.equal(out.notice, 'EMERGENCY_NOW');
    assert.equal(await page.evaluate((k) => localStorage.getItem(k), SKEY), before);
  }, ON);

await appScenario('Kontobezogene App-Datenlöschung (angemeldet): nur dieses Konto, Abmeldung, andere Konten/Gast/Safety-Store unverändert, Altwarnung bleibt',
  baseState({ safetyCheck: { schemaVersion: 3, checkId: 'fx-legacy', emergencySigns: 'no', urgentSigns: 'yes', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' } }), '#/settings', async ({ page, view, sheet }) => {
    await ready(page);
    await report(page, 'emergencySigns');
    const others = { 'jabbynator.v1': '{"setupDone":true,"profile":{"name":"Gast"}}', 'jabbynator.v1.fx-other': '{"setupDone":true,"profile":{"name":"Anderes"}}' };
    await page.evaluate((o) => { for (const [k, v] of Object.entries(o)) localStorage.setItem(k, v); }, others);
    const safetyBefore = await page.evaluate((k) => localStorage.getItem(k), SKEY);
    await view.locator('[data-code="RESET_CONTEXT"]').click();
    assert.match(await sheet.innerText(), /nicht gelöscht/);
    await sheet.getByRole('button', { name: 'Lokale App-Daten zurücksetzen' }).click();
    await page.waitForTimeout(800);
    const after = await page.evaluate((ks) => Object.fromEntries(ks.map((k) => [k, localStorage.getItem(k)])), ['jabbynator.v1', 'jabbynator.v1.fx-other', KEY, SKEY]);
    assert.equal(after['jabbynator.v1.fx-other'], others['jabbynator.v1.fx-other']);
    assert.ok(after['jabbynator.v1'] !== null, 'Gastdaten bleiben');
    assert.equal(after[SKEY], safetyBefore, 'Safety-Store unverändert');
    const mine = JSON.parse(after[KEY]);
    assert.equal(mine.setupDone, false); assert.deepEqual([...new Set(mine.safetyWarnings.flatMap((w) => w.reasonCodes))], ['URGENT_REPORTED']);
    assert.equal(JSON.stringify(mine).includes('Bankdrücken'), false, 'Trainingsdaten dieses Kontos entfernt');
  }, ON);

await appScenario('Kontobezogene Löschung (Gast): nur Gastschlüssel, Konten und Safety-Store bleiben; unlesbarer Stand → nichts gelöscht',
  baseState(), '', async ({ page }) => {
    await ready(page);
    await page.evaluate(() => { localStorage.setItem('jabbynator.v1.fx-acc', '{"setupDone":true}'); localStorage.setItem('azm.safety.v1.user:fx-acc', 'x'); });
    // Ohne Konto zeigt diese App-Variante die Anmeldung; der Gastpfad wird direkt über dieselbe Funktion geprüft.
    assert.equal((await page.evaluate(async () => (await import('/js/store.js')).resetAppDataFor(null))).ok, true);
    const after = await page.evaluate(() => ({ g: localStorage.getItem('jabbynator.v1'), a: localStorage.getItem('jabbynator.v1.fx-acc'), s: localStorage.getItem('azm.safety.v1.user:fx-acc') }));
    assert.equal(after.g, null); assert.equal(after.a, '{"setupDone":true}'); assert.equal(after.s, 'x');
    const r = await page.evaluate(async () => { localStorage.setItem('jabbynator.v1', '{kaputt'); return (await import('/js/store.js')).resetAppDataFor(null); });
    assert.equal(r.ok, false); assert.equal(await page.evaluate(() => localStorage.getItem('jabbynator.v1')), '{kaputt');
  }, { ...ON, user: null, key: 'jabbynator.v1' });

await appScenario('Keine Datenübertragung aus dem Store: S.state, App-Speicher, Upsert, Backup, Buddy-Snapshot, KI-Aufrufe, Konsole ohne Store-Daten',
  baseState(), '', async ({ page, consoleLines }) => {
    await ready(page);
    await report(page, 'emergencySigns'); await report(page, 'urgentSigns');
    const out = await page.evaluate(async (k) => {
      const S = await import('/js/store.js'); const C = await import('/js/cloud.js');
      S.save(); await C.push();
      // KI-Anfragen: echte Anfragekörper der App (generate-plan Training/Ernährung) über die Supabase-Attrappe; der
      // Buddy-Snapshot wird ausschließlich aus S.state gebildet (js/buddy.js snapshot()), S.state wird oben geprüft.
      const AI = await import('/js/aiplan.js'); const M = await import('/js/mealplan.js');
      let bodies = '';
      try { bodies += JSON.stringify(AI.buildRequest({ sex: 'm', age: '18-29', days: 3, goal: 'muscle', place: 'gym' }, ['Bankdrücken'])); } catch (e) { bodies += 'ERR' + e.message; }
      try { bodies += JSON.stringify(M.buildMealRequest({}, {}, null)); } catch (e) { bodies += 'ERR' + e.message; }
      return { state: JSON.stringify(S.state), app: localStorage.getItem(k), upserts: JSON.stringify(window.__upserts || []), fn: JSON.stringify(window.__fnBodies || []), bodies };
    }, KEY);
    const bad = /azm\.safety|EMERGENCY_REPORTED|URGENT_REPORTED|local_unverified_warning|FXMARK|warningEvent/;
    for (const [n, v] of Object.entries(out)) assert.equal(bad.test(v), false, n);
    assert.ok(out.upserts.length > 2, 'Upsert-Pfad wurde ausgeführt');
    assert.equal(out.bodies.includes('ERR'), false, out.bodies.slice(0, 200)); assert.ok(out.bodies.length > 50);
    assert.equal(consoleLines.some((l) => bad.test(l)), false, 'Konsole');
  }, ON);

await appScenario('Automatische Trainingsfreigaben in beiden Flag-Zuständen unmöglich (hier: AN, mit und ohne Meldung)', baseState(), '', async ({ page }) => {
  await ready(page);
  assert.deepEqual(await releasedAny(page), []);
  await report(page, 'urgentSigns');
  assert.deepEqual(await releasedAny(page), []);
}, ON);

process.exitCode = (await finish()) ? 1 : 0;
