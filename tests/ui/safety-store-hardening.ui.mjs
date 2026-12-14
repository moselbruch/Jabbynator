// P0.1c.3a.1 – Gezielte Härtung in der ECHTEN App (Chromium): B25 (ungespeicherte Warnungen beim Kontextwechsel),
// B26 (Kontobindung des Rücksetzdialogs), §7 (Akutpfad-Rückmeldungen, technische Lage ohne Akutmeldung).
// Integration nur über die Testfassung von js/safety-dev-config.js (die App-Datei bleibt false). Synthetische Daten.
import assert from 'node:assert/strict';
import { appScenario, baseState, finish, USER, KEY } from './app-harness.mjs';
import { storageKeyFor } from '../../js/safety-local-store.js';

const ON = { integration: true };
const UKEY = `user:${USER}`;
const SKEY = storageKeyFor(UKEY);
const BKEY = storageKeyFor('user:fx-b');
const GKEY = storageKeyFor('guest');

const integ = (page) => page.evaluate(async () => (await import('/js/safety-gate.js')).storeIntegrationStatus());
const ready = async (page) => {
  for (let i = 0; i < 60; i++) { const s = await integ(page); if (!s.enabled || (s.contextKnown && s.modulesLoaded && (s.storeOpen || s.contextError))) return s; await page.waitForTimeout(50); }
  throw new Error('Integration nicht bereit');
};
const report = (page, field = 'emergencySigns') => page.evaluate(async (f) => {
  const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
  const cap = SG.newCapture(); const ctx = SG.captureContext();
  const r = SG.reportWarningEvent(cap.answerCheckField(cap.createWarningDraft(ctx).draft, f, 'yes', ctx).warningEvent, S.state);
  const res = await r.saved;
  return { ok: r.ok, order: [...r.order], saved: !!(res && res.saved) };
}, field);
const use = (page, uid) => page.evaluate(async (u) => { const S = await import('/js/store.js'); S.useAccount(u); }, uid);
const now = (page) => page.evaluate(async () => {
  const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js'); const n = SG.currentNotice(S.state); const s = SG.storeIntegrationStatus();
  return { ctx: s.contextKey, notice: n ? n.kind : null, dirty: s.dirty, parked: s.parkedContexts };
});
const storedCodes = (page, key) => page.evaluate((k) => { const r = localStorage.getItem(k); if (!r) return null; const e = JSON.parse(r); return [...new Set(e.body.warnings.flatMap((w) => w.reasonCodes))]; }, key);
const visible = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

// ---------------- B25 ----------------
await appScenario('B25 Speicherfehler, A → B → A: Warnung bleibt an A gebunden, B sieht nichts, Rückkehr zeigt sie, späteres Speichern gelingt',
  baseState(), '', async ({ page, view }) => {
    await ready(page);
    const r = await report(page, 'emergencySigns');
    assert.deepEqual(r.order, ['retained', 'evaluated', 'displayed', 'save_failed']);
    await use(page, 'fx-b'); await page.waitForTimeout(150);
    const b = await now(page);
    assert.deepEqual([b.ctx, b.notice, b.dirty], ['user:fx-b', null, false]);
    assert.equal(b.parked, 1, 'A ist geparkt (nur Anzahl)');
    assert.equal(await view.locator('[data-code="SAFETY_TECH_NOTE"]').count(), 0, 'kein alter Hinweis bei B');
    assert.equal(await storedCodes(page, BKEY), null);
    await use(page, USER); await page.waitForTimeout(150);
    const a = await now(page);
    assert.deepEqual([a.ctx, a.notice, a.dirty, a.parked], [UKEY, 'EMERGENCY_NOW', true, 0]);
    await page.evaluate(() => { window.__failSafety = false; }); await visible(page); await page.waitForTimeout(400);
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED']);
    assert.equal((await now(page)).dirty, false);
    const st = await page.evaluate(async () => { const S = await import('/js/store.js'); return JSON.stringify(S.state) + JSON.stringify(window.__upserts || []); });
    assert.equal(/EMERGENCY_REPORTED|azm\.safety/.test(st), false, 'nichts in S.state/Cloud');
  }, { ...ON, failSafetyWrites: true });

await appScenario('B25 Ohne Koordination (keine Web Locks), A → B → A: Warnung bleibt flüchtig an A gebunden, nichts gespeichert, B sieht nichts',
  baseState(), '', async ({ page }) => {
    await ready(page);
    await report(page, 'urgentSigns');
    await use(page, 'fx-b'); await page.waitForTimeout(100);
    assert.equal((await now(page)).notice, null);
    await use(page, USER); await page.waitForTimeout(100);
    assert.equal((await now(page)).notice, 'URGENT_MEDICAL');
    assert.equal(await storedCodes(page, SKEY), null); assert.equal(await storedCodes(page, BKEY), null);
  }, { ...ON, noLocks: true });

await appScenario('B25 A → Gast → A und schnelle Folge A → B → A → B → A: nur A sieht seine Warnung, Gast und B nie',
  baseState(), '', async ({ page }) => {
    await ready(page);
    await report(page, 'emergencySigns');
    await use(page, null); await page.waitForTimeout(100);
    assert.deepEqual([(await now(page)).ctx, (await now(page)).notice], ['guest', null]);
    await use(page, USER); await page.waitForTimeout(100);
    assert.equal((await now(page)).notice, 'EMERGENCY_NOW');
    const seq = await page.evaluate(async (u) => {
      const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
      const seen = [];
      for (const x of ['fx-b', u, 'fx-b', u]) { S.useAccount(x); const n = SG.currentNotice(S.state); seen.push([SG.storeIntegrationStatus().contextKey, n ? n.kind : null]); }
      return seen;
    }, USER);
    assert.deepEqual(seq, [['user:fx-b', null], [UKEY, 'EMERGENCY_NOW'], ['user:fx-b', null], [UKEY, 'EMERGENCY_NOW']]);
    assert.equal(await storedCodes(page, GKEY), null); assert.equal(await storedCodes(page, BKEY), null);
  }, { ...ON, failSafetyWrites: true });

await appScenario('B25 A → B → A bei gehaltener Sperre, verspätetes Speicherergebnis: gespeichert nur in A, keine Rückmeldung an B',
  baseState(), '', async ({ page }) => {
    await ready(page);
    const out = await page.evaluate(async ([u, lockName]) => {
      const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
      let release; await new Promise((r) => { navigator.locks.request(lockName, () => new Promise((rr) => { release = rr; r(); })); });
      const cap = SG.newCapture(); const ctx = SG.captureContext();
      const rep = SG.reportWarningEvent(cap.answerCheckField(cap.createWarningDraft(ctx).draft, 'emergencySigns', 'yes', ctx).warningEvent, S.state);
      S.useAccount('fx-b');
      const kindsInB = []; SG.onSafetyChange((e) => kindsInB.push(e.kind));
      const bNotice = SG.currentNotice(S.state);
      S.useAccount(u); const aNotice = SG.currentNotice(S.state);
      S.useAccount('fx-b');
      release(); await rep.saved; await new Promise((x) => setTimeout(x, 300));
      return { bNotice, aNotice: aNotice && aNotice.kind, kindsInB, other: localStorage.getItem('azm.safety.v1.user:fx-b') };
    }, [USER, `azm.safety.v1.lock.${UKEY}`]);
    assert.equal(out.bNotice, null); assert.equal(out.aNotice, 'EMERGENCY_NOW'); assert.equal(out.other, null);
    assert.equal(out.kindsInB.filter((k) => k === 'saved' || k === 'save_failed' || k === 'acute').length, 0, JSON.stringify(out.kindsInB));
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED']);
  }, ON);

await appScenario('B25 Speicherfehler, A → B, Behebung während B: storage-Ereignis speichert A im eigenen Kontext, B ohne Rückmeldung',
  baseState(), '', async ({ page, view }) => {
    await ready(page);
    await report(page, 'emergencySigns');
    await use(page, 'fx-b'); await page.waitForTimeout(150);
    assert.equal((await now(page)).parked, 1);
    const kinds = await page.evaluate(async (bk) => {
      const SG = await import('/js/safety-gate.js'); const seen = []; SG.onSafetyChange((e) => seen.push(e.kind));
      window.__failSafety = false;
      window.dispatchEvent(new StorageEvent('storage', { key: bk, storageArea: localStorage }));
      await new Promise((x) => setTimeout(x, 400)); return seen;
    }, BKEY);
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED'], 'A in seinem Kontext gespeichert');
    assert.equal(await storedCodes(page, BKEY), null);
    const b = await now(page);
    assert.deepEqual([b.ctx, b.notice, b.parked], ['user:fx-b', null, 0]);
    assert.equal(kinds.filter((k) => k === 'saved' || k === 'save_failed' || k === 'acute').length, 0, JSON.stringify(kinds));
    assert.equal(await view.locator('[data-code="SAFETY_TECH_NOTE"]').count(), 0);
  }, { ...ON, failSafetyWrites: true });

await appScenario('B25 Mehrtab: Tab 1 (Speicherfehler) wechselt A → B → A und speichert später; Tab 2 (A) sieht die Warnung danach',
  baseState(), '', async ({ page, newTab }) => {
    await ready(page);
    const t2 = await newTab({ failSafetyWrites: false }); await ready(t2);
    await report(page, 'emergencySigns');
    assert.equal(await storedCodes(page, SKEY), null);
    await use(page, 'fx-b'); await use(page, USER); await page.waitForTimeout(100);
    await page.evaluate(() => { window.__failSafety = false; }); await visible(page); await page.waitForTimeout(500);
    assert.deepEqual(await storedCodes(page, SKEY), ['EMERGENCY_REPORTED']);
    assert.equal((await now(t2)).notice, 'EMERGENCY_NOW');
  }, { ...ON, failSafetyWrites: true });

// ---------------- §7 ----------------
await appScenario('§7 Gleiche, bereits gespeicherte Meldung erneut: „saved“, keine Fehlermeldung; gleiche Art erneut: kein doppelter Code',
  baseState(), '', async ({ page }) => {
    await ready(page);
    const out = await page.evaluate(async () => {
      const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
      const kinds = []; SG.onSafetyChange((e) => kinds.push(e.kind));
      const cap = SG.newCapture(); const ctx = SG.captureContext();
      const ev = cap.answerCheckField(cap.createWarningDraft(ctx).draft, 'urgentSigns', 'yes', ctx).warningEvent;
      const r1 = SG.reportWarningEvent(ev, S.state); await r1.saved;
      const r2 = SG.reportWarningEvent(ev, S.state); await r2.saved;
      return { first: [...r1.order], second: [...r2.order], kinds };
    });
    assert.deepEqual(out.second, ['retained', 'evaluated', 'displayed', 'saved']);
    assert.equal(out.kinds.includes('save_failed'), false);
    await report(page, 'urgentSigns');
    assert.deepEqual(await storedCodes(page, SKEY), ['URGENT_REPORTED']);
  }, ON);

await appScenario('§7 Akutpfad ohne Store: konkrete fehlende Voraussetzung, Hinweis „nicht verfügbar“, keine erfundene Entwarnung',
  baseState(), '', async ({ page }) => {
    await ready(page);
    const out = await page.evaluate(async () => {
      const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
      SG.setSafetyContext({ kind: 'user', userId: '' });
      const st = SG.storeIntegrationStatus(); const r = SG.reportWarningEvent({ kind: 'x' }, S.state);
      return { reason: st.unavailableReason, tech: st.techNote, errors: r.errors, ok: r.ok, technicalError: st.technicalError, released: Object.keys(SG.ENTRY_POINTS).filter((e) => SG.released(SG.gate(S.state, e))) };
    });
    assert.equal(out.reason, 'CONTEXT_INVALID'); assert.deepEqual(out.errors, ['CONTEXT_INVALID']); assert.equal(out.ok, false);
    assert.match(out.tech, /nicht verfügbar/); assert.equal(out.technicalError, true); assert.deepEqual(out.released, []);
  }, ON);

await appScenario('§7 Technischer Fehler ohne Akutmeldung: für die künftige Oberfläche abrufbar (Status, Hinweis), keine Warnanzeige, keine Freigabe',
  baseState(), '', async ({ page }) => {
    await ready(page);
    const out = await page.evaluate(async () => {
      const SG = await import('/js/safety-gate.js'); const S = await import('/js/store.js');
      const st = SG.storeIntegrationStatus(); const g = SG.gate(S.state, 'aiplan.apply');
      return { tech: st.technicalError, note: st.techNote, notice: SG.currentNotice(S.state), codes: g.reasonCodes, allowed: g.allowed };
    });
    assert.equal(out.tech, true); assert.match(out.note, /nicht sicher gelesen/); assert.equal(out.notice, null);
    assert.ok(out.codes.includes('CORE_INTERNAL_ERROR')); assert.equal(out.allowed, false);
  }, { ...ON, seed: { [SKEY]: '{kaputt' } });

// ---------------- B26 ----------------
const others = { 'jabbynator.v1': JSON.stringify({ setupDone: true, profile: { name: 'Gast-FX' } }), 'jabbynator.v1.fx-b': JSON.stringify({ setupDone: true, profile: { name: 'B-FX' } }), [SKEY]: 'SAFETY-FX' };
const snap = (page) => page.evaluate((ks) => Object.fromEntries(ks.map((k) => [k, localStorage.getItem(k)])), ['jabbynator.v1', 'jabbynator.v1.fx-b', KEY, SKEY]);
const openDialog = async (view, sheet) => {
  const btn = view.locator('[data-code="RESET_CONTEXT"]');
  assert.equal((await btn.innerText()).trim(), 'Lokale App-Daten zurücksetzen');
  await btn.click(); await sheet.locator('button.danger').waitFor();
  const text = await sheet.innerText();
  assert.match(text, /Server wird nicht gelöscht/); assert.match(text, /Sicherheitsdaten .* werden nicht gelöscht/);
};
const signedIn = (page) => page.evaluate(async () => { const C = await import('/js/cloud.js'); return C.user ? C.user.id : null; });

await appScenario('B26 Dialog in A, Wechsel zu B, alter Dialog bestätigt: keine Abmeldung, nichts gelöscht',
  baseState(), '#/settings', async ({ page, view, sheet }) => {
    await page.waitForTimeout(200);
    await openDialog(view, sheet);
    await use(page, 'fx-b'); await page.waitForTimeout(400); // Laden von B normalisiert dessen Stand wie üblich; verglichen wird ab hier
    const before = await snap(page);
    await sheet.locator('button.danger').click(); await page.waitForTimeout(500);
    const after = await snap(page);
    // B wird beim Anzeigen wie üblich normalisiert gespeichert; geprüft wird, dass sein Inhalt bleibt.
    const pb = JSON.parse(after['jabbynator.v1.fx-b']); assert.deepEqual([pb.setupDone, pb.profile.name], [true, 'B-FX']);
    for (const k of ['jabbynator.v1', KEY, SKEY]) assert.equal(after[k], before[k], k);
    assert.equal(await signedIn(page), USER, 'keine Abmeldung');
  }, { seed: others });

await appScenario('B26 Dialog in A, Abmeldung, alter Dialog bestätigt: nichts gelöscht (auch kein Gast)',
  baseState(), '#/settings', async ({ page, view, sheet }) => {
    await page.waitForTimeout(200);
    await openDialog(view, sheet);
    await page.evaluate(async () => { const C = await import('/js/cloud.js'); await C.signOut(); });
    const before = await snap(page);
    await sheet.locator('button.danger').click(); await page.waitForTimeout(500);
    assert.deepEqual(await snap(page), before);
  }, { seed: others });

await appScenario('B26 Dialog in A, A → Gast → A, alter Dialog bestätigt: veraltet trotz gleichem Konto, nichts gelöscht',
  baseState(), '#/settings', async ({ page, view, sheet }) => {
    await page.waitForTimeout(200);
    await openDialog(view, sheet);
    await use(page, null); await use(page, USER); await page.waitForTimeout(400);
    const before = await snap(page);
    await sheet.locator('button.danger').click(); await page.waitForTimeout(500);
    assert.deepEqual(await snap(page), before);
    assert.equal(await signedIn(page), USER, 'keine Abmeldung');
  }, { seed: others });

await appScenario('B26 Gastbindung danach Anmeldung: Bindung ist veraltet (Funktionsebene; Gastoberfläche existiert nicht, O17)',
  baseState(), '', async ({ page }) => {
    const out = await page.evaluate(async (u) => {
      const S = await import('/js/store.js');
      S.useAccount(null); const t = S.contextToken(); const cur = S.contextIsCurrent(t);
      S.useAccount(u); return { guest: t.userId, cur, after: S.contextIsCurrent(t) };
    }, USER);
    assert.deepEqual(out, { guest: null, cur: true, after: false });
  }, {});

await appScenario('B26 Kontextwechsel während des asynchronen Abmeldens: abgemeldet, aber nichts gelöscht',
  baseState(), '#/settings', async ({ page, view, sheet }) => {
    await page.waitForTimeout(200);
    const before = await snap(page);
    await openDialog(view, sheet);
    await page.evaluate(() => { window.__duringSignOut = async () => { const S = await import('/js/store.js'); S.useAccount('fx-b'); }; });
    await sheet.locator('button.danger').click(); await page.waitForTimeout(600);
    const after = await snap(page);
    assert.equal(after[KEY], before[KEY]); assert.equal(after['jabbynator.v1'], before['jabbynator.v1']); assert.equal(after['jabbynator.v1.fx-b'], before['jabbynator.v1.fx-b']);
  }, { seed: others });

await appScenario('B26 Positive Kontrolle: nur dieses Konto zurückgesetzt, Altwarnung bleibt, Gast/B/Safety-Store unverändert, keine Gastübernahme danach',
  baseState({ safetyCheck: { schemaVersion: 3, checkId: 'fx-legacy', emergencySigns: 'no', urgentSigns: 'yes', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' } }), '#/settings', async ({ page, view, sheet }) => {
    await page.waitForTimeout(200);
    const before = await snap(page);
    await openDialog(view, sheet);
    await sheet.locator('button.danger').click(); await page.waitForTimeout(1200);
    const after = await snap(page);
    assert.equal(after['jabbynator.v1'], before['jabbynator.v1'], 'Gast unverändert (keine Übernahme ins Konto)');
    assert.equal(after['jabbynator.v1.fx-b'], before['jabbynator.v1.fx-b']); assert.equal(after[SKEY], before[SKEY]);
    const mine = JSON.parse(after[KEY]);
    assert.equal(mine.setupDone, false); assert.equal(JSON.stringify(mine).includes('Gast-FX'), false);
    assert.deepEqual([...new Set(mine.safetyWarnings.flatMap((w) => w.reasonCodes))], ['URGENT_REPORTED']);
  }, { seed: others });

await appScenario('B26 Speicherfehler beim Zurücksetzen: keine Erfolgsmeldung, kein Neuladen; beschädigte, gültige JSON-Stände: nichts gelöscht',
  baseState(), '#/settings', async ({ page, view, sheet }) => {
    await page.waitForTimeout(200);
    await page.evaluate((k) => { const o = Storage.prototype.setItem; Storage.prototype.setItem = function (key, v) { if (window.__failReset && key === k) throw new Error('voll'); return o.call(this, key, v); }; }, KEY);
    await openDialog(view, sheet);
    await page.evaluate(() => { window.__failReset = true; window.__marker = 'nicht neu geladen'; });
    await sheet.locator('button.danger').click(); await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => window.__marker), 'nicht neu geladen');
    assert.match(await page.locator('.toast').last().innerText(), /nicht gespeichert/);
    // Schreiben ohne Fehler, aber ohne Wirkung (Speicher verwirft still): nur Zurücklesen erkennt das.
    await page.evaluate((k) => { const o = Storage.prototype.setItem; Storage.prototype.setItem = function (key, v) { if (window.__dropReset && key === k) return undefined; return o.call(this, key, v); }; }, KEY);
    const silent = await page.evaluate(async (k) => {
      window.__failReset = false; window.__dropReset = true;
      const S = await import('/js/store.js'); const before = localStorage.getItem(k);
      const res = S.resetAppDataFor(k.split('.').pop());
      window.__dropReset = false;
      return { ok: res.ok, error: res.error, unchanged: localStorage.getItem(k) === before };
    }, KEY);
    assert.deepEqual(silent, { ok: false, error: 'WRITE_UNVERIFIED', unchanged: true });
    const r = await page.evaluate(async () => {
      window.__failReset = false;
      const S = await import('/js/store.js'); const out = {};
      for (const [n, v] of Object.entries({ checkString: { setupDone: true, safetyCheck: 'kaputt' }, checkBadAnswer: { setupDone: true, active: { safetyCheck: { emergencySigns: 'vielleicht' } } }, warningsObject: { setupDone: true, safetyWarnings: { a: 1 } } })) {
        localStorage.setItem('jabbynator.v1.fx-damaged', JSON.stringify(v));
        const res = S.resetAppDataFor('fx-damaged');
        out[n] = { ok: res.ok, error: res.error, unchanged: localStorage.getItem('jabbynator.v1.fx-damaged') === JSON.stringify(v) };
      }
      return out;
    });
    for (const [n, x] of Object.entries(r)) assert.deepEqual(x, { ok: false, error: 'UNREADABLE', unchanged: true }, n);
  }, { seed: others });

process.exitCode = (await finish()) ? 1 : 0;
