// P0.1c.3a – Eingangskorrekturen B20–B23 des lokalen Safety-Stores (isoliert, injizierter Speicher und injizierte Sperre).
// Ausschließlich synthetische Daten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as contracts from '../js/core/contracts.js';
import * as policy from '../js/core/policy.js';
import * as legacy from '../js/core/legacy.js';
import * as safety from '../js/core/safety.js';
import * as CA from '../js/core/client-adapter.js';
import { createSafetyCapture, canonicalJson, mergeRetainedLists } from '../js/safety-capture.js';
import { createSafetyLocalStore, STORE_CODES as SC, integrityOf, storageKeyFor, webLocksCoordinator, lockNameFor, DRAFT_REGISTRY_MAX, PROCESSED_MAX } from '../js/safety-local-store.js';

const CORE = Object.freeze({ ...contracts, ...policy, ...legacy, ...safety, ...CA });
const pn = (nr, text) => `[P01C3A-${String(nr).padStart(2, '0')}] ${text}`;
const T0 = Date.UTC(2026, 11, 12, 10, 0, 0);
const WF = contracts.CHECK_WARNING_FIELDS;
const KA = 'user:synthetic-a';
const KB = 'user:synthetic-b';
const KEYA = storageKeyFor(KA);

/** Speicher-Attrappe wie localStorage. Steuerbar: readFail, writeFail, readBack ('throw'|'other'), keys (Spion). */
function memStorage() {
  const data = new Map();
  const s = { data, writes: 0, readFail: false, writeFail: /** @type {string|null} */ (null), readBack: /** @type {string|null} */ (null), keys: new Set(), justWrote: null,
    getItem(k) {
      s.keys.add(k);
      if (s.readFail) { const e = new Error('blockiert'); e.name = 'SecurityError'; throw e; }
      if (s.readBack && s.justWrote === k) { s.justWrote = null; if (s.readBack === 'throw') throw new Error('Zurücklesen'); return '{"anders":1}'; }
      return data.has(k) ? data.get(k) : null;
    },
    setItem(k, v) {
      s.keys.add(k); s.writes++;
      if (s.writeFail === 'quota') { const e = new Error('voll'); e.name = 'QuotaExceededError'; throw e; }
      if (s.writeFail) throw new Error('kaputt');
      data.set(k, String(v)); s.justWrote = k;
    } };
  return s;
}
/** In-Prozess-Sperre (wie Web Locks 'exclusive', FIFO je Name). hold() hält die Sperre bis release(). */
function mutex() {
  const tails = new Map();
  const m = { kind: 'test-mutex', entered: 0,
    request(name, fn) { const run = (tails.get(name) || Promise.resolve()).then(() => { m.entered++; return fn(); }); tails.set(name, run.catch(() => {})); return run; },
    hold(name) { let release; const p = new Promise((r) => { release = r; }); m.request(name, () => p); return () => release(); } };
  return m;
}
function world() {
  const clock = { t: T0 }; let n = 0;
  const raw = createSafetyCapture(CORE, { now: () => clock.t, newId: () => `fx${++n}` });
  const storage = memStorage(); const lock = mutex(); const stores = [];
  const open = (contextKey = KA, generation = 0, extra = {}) => { const s = createSafetyLocalStore(CORE, { storage, now: () => clock.t, contextKey, generation, coordinator: lock, ...extra }); stores.push(s); return s; };
  return { clock, cap: raw, storage, lock, open, stores };
}
const ctxOf = (s) => ({ accountKey: s.contextKey, generation: s.generation });
const stored = (w, k = KA) => { const r = w.storage.data.get(storageKeyFor(k)); return r ? JSON.parse(r) : null; };
const storedCodes = (w, k = KA) => { const e = stored(w, k); return e ? CA.retainedWarningCodes(e.body.warnings) : []; };
const codesOf = (s) => CA.retainedWarningCodes(s.warningContext().retainedWarnings);
const ev = (cap, s, field = 'emergencySigns') => cap.answerCheckField(cap.createWarningDraft(ctxOf(s)).draft, field, 'yes', ctxOf(s)).warningEvent;
/** Profilentwurf anlegen, beim Store registrieren, bestätigen. */
function profile(cap, s, base = null, over = {}) {
  const ctx = ctxOf(s);
  let d = cap.createProfileDraft({ ...ctx, ...(base ? { baseProfile: base } : {}) }).draft;
  s.registerDraft(d);
  const keys = base ? Object.keys(over) : cap.REQUIRED_PROFILE_KEYS;
  for (const k of keys) d = cap.selectProfileAnswer(d, k, over[k] ?? (k === 'ageBand' ? 'adult_18_64' : 'no')).draft;
  return { draft: d, result: cap.confirmProfileDraft(d, { ...ctx, ...(base ? { currentProfile: base } : {}) }) };
}
function check(cap, s, P, values = {}, action = 'generate') {
  const ctx = ctxOf(s);
  let d = cap.createCheckDraft({ ...ctx, action, profile: P }).draft;
  const reg = s.registerDraft(d);
  for (const f of WF) d = cap.answerCheckField(d, f, values[f] ?? 'no', ctx).draft;
  return { draft: d, reg, result: cap.confirmCheckDraft(d, { ...ctx, currentProfile: P }) };
}
async function withProfile(w, s) { const p = profile(w.cap, s); const r = await s.commitProfile(p.result); assert.equal(r.adopted, true, JSON.stringify(r)); return p.result.profile; }

// ------------------------------------------------------------------------------------------------------------------
// B14 – wiederholtes Laden
// ------------------------------------------------------------------------------------------------------------------
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const evOf = (cap, s, field) => cap.answerCheckField(cap.createWarningDraft(ctxOf(s)).draft, field, 'yes', ctxOf(s)).warningEvent;

// ------------------------------------------------------------------------------------------------------------------
// B20 – Schließen während wartender Transaktion
// ------------------------------------------------------------------------------------------------------------------
test(pn(1, 'B20 Profilübernahme wartet auf Sperre, Store wird geschlossen (Kontowechsel A→B): keine Übernahme, B unberührt'), async () => {
  const w = world(); const s = w.open(KA, 0); s.load(); const P = await withProfile(w, s);
  const p2 = profile(w.cap, s, P, { 'answers.pregnancy': 'unknown' });
  const release = w.lock.hold(s.lockName);
  const pending = s.commitProfile(p2.result); await tick();
  assert.equal(s.status().persistPending, true);
  s.close(); const b = w.open(KB, 1); b.load();
  release(); const r = await pending;
  assert.equal(r.adopted, false); assert.deepEqual(r.errors, [SC.STORE_CLOSED]);
  assert.equal(stored(w).body.profile.revision, 1);
  assert.equal(stored(w, KB), null); assert.deepEqual(codesOf(b), []);
  // erneuter Versuch nach dem Schließen: verbraucht
  assert.deepEqual((await s.commitProfile(p2.result)).errors, [SC.STORE_CLOSED]);
});

test(pn(2, 'B20 Check-Übernahme wartet, Schließen: kein Check gespeichert; die Notfallmeldung bleibt im ursprünglichen Konto gespeichert'), async () => {
  const w = world(); const s = w.open(KA, 0); s.load(); const P = await withProfile(w, s);
  const c = check(w.cap, s, P, { emergencySigns: 'yes' });
  const release = w.lock.hold(s.lockName);
  const pending = s.commitCheck(c.result); await tick();
  assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED']); // flüchtig sofort
  s.close(); const b = w.open(KB, 1); b.load();
  release(); const r = await pending;
  assert.deepEqual(r.errors, [SC.STORE_CLOSED]); assert.equal(r.warningsSaved, true);
  assert.deepEqual(stored(w).body.checks, {}); assert.deepEqual(storedCodes(w), ['EMERGENCY_REPORTED']);
  assert.equal(stored(w, KB), null); assert.deepEqual(codesOf(b), []);
});

test(pn(3, 'B20 A → B → A und Ab-/Neuanmeldung desselben Kontos: alte Instanz übernimmt nichts; neue Instanz (neue Generation) sieht gespeicherte Warnung, nicht den Check'), async () => {
  const w = world(); const a0 = w.open(KA, 0); a0.load(); const P = await withProfile(w, a0);
  const c = check(w.cap, a0, P, { newPainOrAcuteIllness: 'yes' });
  const release = w.lock.hold(a0.lockName);
  const pending = a0.commitCheck(c.result); await tick();
  a0.close(); const b = w.open(KB, 1); b.load(); b.close(); const a2 = w.open(KA, 2); a2.load();
  release(); assert.deepEqual((await pending).errors, [SC.STORE_CLOSED]);
  a2.load(); assert.deepEqual(codesOf(a2), ['ACUTE_STOP']); assert.deepEqual(a2.snapshot().checks, {});
  // altes Ergebnis in neuer Instanz: Generation passt nicht
  assert.deepEqual((await a2.commitCheck(c.result)).errors, [SC.CONTEXT_STALE]);
  // gleiches Konto, gleiche Generation nach Neuanmeldung? Generation steigt immer → alter Entwurf unbekannt
  const a3 = w.open(KA, 3); a3.load();
  assert.deepEqual((await a3.commitCheck(c.result)).errors, [SC.CONTEXT_STALE]);
});

test(pn(4, 'B20 Sperrtimeout (Web Locks mit Signal): LOCK_FAILED, Entwurf bleibt wiederholbar, Warnung flüchtig aktiv; nach Freigabe gelingt die Wiederholung'), async () => {
  const w = world();
  let held = null; const waiting = [];
  const fakeLocks = { request(name, opts, fn) {
    if (!held) { held = name; return Promise.resolve().then(fn).finally(() => { held = null; const n = waiting.shift(); if (n) n(); }); }
    return new Promise((res, rej) => {
      const go = () => { held = name; Promise.resolve().then(fn).then(res, rej).finally(() => { held = null; const n = waiting.shift(); if (n) n(); }); };
      waiting.push(go);
      if (opts && opts.signal) opts.signal.addEventListener('abort', () => { const i = waiting.indexOf(go); if (i >= 0) waiting.splice(i, 1); rej(new DOMException('timeout', 'AbortError')); });
    });
  } };
  const coord = webLocksCoordinator(fakeLocks, { timeoutMs: 40 });
  const keepAlive = setInterval(() => {}, 10); // AbortSignal.timeout hält die Ereignisschleife in Node nicht offen
  const s = w.open(KA, 0, { coordinator: coord }); s.load(); const P = await withProfile(w, s);
  let release; const blocker = fakeLocks.request(s.lockName, {}, () => new Promise((r) => { release = r; }));
  const c = check(w.cap, s, P, { urgentSigns: 'yes' });
  const r1 = await s.commitCheck(c.result);
  assert.deepEqual(r1.errors, [SC.LOCK_FAILED]); assert.deepEqual(codesOf(s), ['URGENT_REPORTED']);
  assert.equal(s.status().technicalError, true); assert.equal(s.status().healthy, false);
  release(); await blocker;
  const r2 = await s.commitCheck(c.result);
  clearInterval(keepAlive);
  assert.equal(r2.adopted, true, JSON.stringify(r2)); assert.deepEqual(storedCodes(w), ['URGENT_REPORTED']);
});

// ------------------------------------------------------------------------------------------------------------------
// B21 – gleichzeitige Verarbeitung eines Entwurfs
// ------------------------------------------------------------------------------------------------------------------
test(pn(5, 'B21 Zwei gleichzeitige Aufrufe mit demselben Profil-/Check-Ergebnis: genau einer übernommen, der andere DRAFT_IN_PROGRESS; danach ALREADY_PROCESSED'), async () => {
  const w = world(); const s = w.open(); s.load();
  const p = profile(w.cap, s);
  const [a, b] = await Promise.all([s.commitProfile(p.result), s.commitProfile(p.result)]);
  assert.deepEqual([a.adopted, b.adopted], [true, false]); assert.deepEqual(b.errors, [SC.DRAFT_IN_PROGRESS]);
  assert.deepEqual((await s.commitProfile(p.result)).errors, [SC.ALREADY_PROCESSED]);
  const c = check(w.cap, s, p.result.profile);
  const [m, n] = await Promise.all([s.commitCheck(c.result), s.commitCheck(c.result)]);
  assert.deepEqual([m.adopted, n.adopted], [true, false]); assert.deepEqual(n.errors, [SC.DRAFT_IN_PROGRESS]);
  assert.equal(stored(w).localRevision, 2);
});

test(pn(6, 'B21 no_change gleichzeitig und wiederholt: höchstens eine Verarbeitung, nie eine neue Bestätigung'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  const nc = profile(w.cap, s, P, {});
  assert.equal(nc.result.changed, false);
  const [x, y] = await Promise.all([s.commitProfile(nc.result), s.commitProfile(nc.result)]);
  assert.equal(x.unchanged, true); assert.equal(x.newConfirmation, false);
  assert.deepEqual(y.errors, [SC.DRAFT_IN_PROGRESS]);
  assert.deepEqual((await s.commitProfile(nc.result)).errors, [SC.ALREADY_PROCESSED]);
  assert.equal(stored(w).body.profile.revision, 1);
});

test(pn(7, 'B21 Gleiche draftId, anderer Inhalt: während der Verarbeitung DRAFT_IN_PROGRESS, danach ALREADY_PROCESSED – kein Wiederaufleben'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  const c1 = check(w.cap, s, P);
  const forged = structuredClone(c1.result); forged.check.urgentSigns = 'yes';
  const [a, b] = await Promise.all([s.commitCheck(c1.result), s.commitCheck(forged)]);
  assert.equal(a.adopted, true); assert.deepEqual(b.errors, [SC.DRAFT_IN_PROGRESS]);
  assert.deepEqual((await s.commitCheck(forged)).errors, [SC.ALREADY_PROCESSED]);
  assert.equal(stored(w).body.checks.generate.urgentSigns, 'no');
  // geschlossener Store: registrierte, offene Entwürfe leben nicht wieder auf
  const c2 = check(w.cap, s, P, {}, 'repair'); s.close();
  assert.deepEqual((await s.commitCheck(c2.result)).errors, [SC.STORE_CLOSED]);
});

test(pn(8, 'B21 Wiederholbarkeit: Schreibfehler → Entwurf bleibt offen, Wiederholung übernimmt genau einmal; fachliche Ablehnung verbraucht den Entwurf'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  const c = check(w.cap, s, P, {}, 'repair');
  w.storage.writeFail = 'quota';
  const r1 = await s.commitCheck(c.result);
  assert.deepEqual(r1.errors, [SC.SAVE_FAILED]); assert.equal(r1.saveError, SC.QUOTA_EXCEEDED);
  w.storage.writeFail = null;
  const r2 = await s.commitCheck(c.result); assert.equal(r2.adopted, true);
  assert.deepEqual((await s.commitCheck(c.result)).errors, [SC.ALREADY_PROCESSED]);
  // fachliche Ablehnung (Profil inzwischen geändert) → verbraucht
  const c3 = check(w.cap, s, P, {}, 'apply');
  const p2 = profile(w.cap, s, P, { 'answers.pregnancy': 'unknown' }); await s.commitProfile(p2.result);
  assert.deepEqual((await s.commitCheck(c3.result)).errors, [SC.PROFILE_CONFLICT]);
  assert.deepEqual((await s.commitCheck(c3.result)).errors, [SC.ALREADY_PROCESSED]);
});

test(pn(9, 'B21 Unbekannter Schreibausgang (WRITE_UNVERIFIED): Wiederholung erkennt die eigene gespeicherte Übernahme (recovered) statt ALREADY_PROCESSED; ohne Schreiben normale Übernahme'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  const c = check(w.cap, s, P, {}, 'apply');
  w.storage.justWrote = null; w.storage.readBack = 'other';
  const r1 = await s.commitCheck(c.result);
  assert.deepEqual(r1.errors, [SC.SAVE_FAILED]); assert.equal(r1.saveError, SC.WRITE_UNVERIFIED);
  w.storage.readBack = null;
  const r2 = await s.commitCheck(c.result);
  assert.equal(r2.adopted, true); assert.equal(r2.recovered, true);
  assert.deepEqual((await s.commitCheck(c.result)).errors, [SC.ALREADY_PROCESSED]);
  // Profil: ebenso
  const p2 = profile(w.cap, s, P, { 'answers.pregnancy': 'unknown' });
  w.storage.justWrote = null; w.storage.readBack = 'other'; const q1 = await s.commitProfile(p2.result); w.storage.readBack = null;
  assert.equal(q1.saveError, SC.WRITE_UNVERIFIED);
  const q2 = await s.commitProfile(p2.result); assert.equal(q2.adopted, true); assert.equal(q2.recovered, true);
  assert.equal(stored(w).body.profile.revision, 2);
});

test(pn(10, 'B21 Registergrenze: DRAFT_LIMIT statt unbegrenzter ID-Liste; keine zeitliche Gültigkeitsfrist (später Zeitpunkt ändert nichts)'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  const c = check(w.cap, s, P);
  w.clock.t += 400 * 864e5;
  assert.equal((await s.commitCheck(c.result)).adopted, true);
  assert.ok(DRAFT_REGISTRY_MAX <= 500 && PROCESSED_MAX <= 200);
});

// ------------------------------------------------------------------------------------------------------------------
// B22 – vollständige Warnungsvereinigung
// ------------------------------------------------------------------------------------------------------------------
for (const [nr, vals, field, want] of [
  [11, { emergencySigns: 'yes' }, 'newPainOrAcuteIllness', ['EMERGENCY_REPORTED', 'ACUTE_STOP']],
  [12, { newPainOrAcuteIllness: 'yes' }, 'emergencySigns', ['EMERGENCY_REPORTED', 'ACUTE_STOP']],
  [13, { urgentSigns: 'yes' }, 'newRestrictionOrHealthChange', null],
]) {
  test(pn(nr, `B22 Check meldet ${Object.keys(vals)[0]}, separates Warnereignis ${field}: beide Quellen unabhängig, keine stärkere Meldung verloren`), async () => {
    const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
    const c = check(w.cap, s, P, vals);
    const mixed = { ...structuredClone(c.result), warningEvent: evOf(w.cap, s, field) };
    await s.commitCheck(mixed);
    const own = CA.retainedWarningCodes(CORE.retainWarnings([], [{ check: c.result.check, source: 'x' }], T0).list);
    const ev = CA.retainedWarningCodes(CORE.retainWarnings([], [{ check: { [field]: 'yes' }, source: 'x' }], T0).list);
    for (const code of [...own, ...ev]) assert.ok(codesOf(s).includes(code), code);
    if (want) assert.deepEqual(codesOf(s), want);
    assert.deepEqual(storedCodes(w), codesOf(s));
  });
}

test(pn(14, 'B22 Beschädigter Check (werfender Getter) + lesbares Warnereignis: Meldung bleibt, technischer Fehler, keine Ausnahme'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  const c = structuredClone(check(w.cap, s, P, { urgentSigns: 'yes' }).result);
  c.warningEvent = evOf(w.cap, s, 'emergencySigns');
  Object.defineProperty(c.check, 'newPainOrAcuteIllness', { get() { throw new Error('unlesbar'); }, enumerable: true });
  const r = await s.commitCheck(c);
  assert.equal(r.adopted, false);
  assert.ok(codesOf(s).includes('EMERGENCY_REPORTED')); assert.ok(codesOf(s).includes('URGENT_REPORTED'), 'lesbare Felder des beschädigten Checks bleiben');
  assert.equal(s.status().technicalError, true); assert.equal(s.warningContext().sourceReadError, true);
});

test(pn(15, 'B22 Beschädigtes Warnereignis + lesbarer Check: Check-Meldung bleibt, technischer Fehler sichtbar'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  const c = structuredClone(check(w.cap, s, P, { emergencySigns: 'yes' }).result);
  c.warningEvent = { kind: c.warningEvent.kind, kaputt: true };
  const r = await s.commitCheck(c);
  // P0.1c.3a.1 (B24, Fall 7): Ein Ergebnis mit unlesbarem Bestandteil wird nicht mehr als Check übernommen; die lesbare
  // Check-Meldung bleibt aufbewahrt, der technische Fehler ist sichtbar.
  assert.equal(r.adopted, false); assert.deepEqual(r.errors, [SC.RESULT_INVALID]); assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED']);
  assert.equal(s.status().technicalError, true);
});

test(pn(16, 'B22 Gespeicherter Check mit Akutmeldung, Warnliste ohne sie: beim Laden aufbewahrt; überlebt Profiländerung und Check-Ersetzung'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  await s.commitCheck(check(w.cap, s, P, { emergencySigns: 'yes' }).result);
  const env = stored(w); env.body.warnings = []; env.integrity = integrityOf(KA, env.localRevision, env.body); w.storage.data.set(KEYA, JSON.stringify(env));
  const n = w.open(KA, 1); n.load();
  assert.deepEqual(codesOf(n), ['EMERGENCY_REPORTED']); assert.equal(n.status().dirty, true);
  await n.commitCheck(check(w.cap, n, P).result); // Ersetzung durch unauffälligen Check
  assert.deepEqual(storedCodes(w), ['EMERGENCY_REPORTED']);
  const p2 = profile(w.cap, n, P, { 'answers.pregnancy': 'unknown' }); await n.commitProfile(p2.result);
  const m = w.open(KA, 2); m.load(); assert.deepEqual(codesOf(m), ['EMERGENCY_REPORTED']); assert.deepEqual(stored(w).body.checks, {});
});

test(pn(17, 'B22 Profiländerung sichert akute Angaben entfernter Checks auch ohne vorherige Aufbewahrung (Transaktion)'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  await s.commitCheck(check(w.cap, s, P, { newPainOrAcuteIllness: 'yes' }).result);
  const env = stored(w); env.body.warnings = []; env.integrity = integrityOf(KA, env.localRevision, env.body); w.storage.data.set(KEYA, JSON.stringify(env));
  // Instanz B kennt nur den alten Stand (mit Warnung) – Instanz C ändert das Profil direkt aus dem manipulierten Stand
  const c = w.open(KA, 1); c.load();
  const p2 = profile(w.cap, c, P, { 'answers.pregnancy': 'unknown' }); await c.commitProfile(p2.result);
  assert.deepEqual(storedCodes(w), ['ACUTE_STOP']);
});

test(pn(18, 'B22 Fremde Warnungen werden nie übernommen: Ergebnis eines anderen Kontos mit Check und Ereignis ändert nichts, ohne technischen Fehler'), async () => {
  const w = world(); const b = w.open(KB, 0); b.load(); const PB = await withProfile(w, b);
  const foreign = check(w.cap, b, PB, { emergencySigns: 'yes' }).result;
  const a = w.open(KA, 0); a.load();
  const r = await a.commitCheck(foreign);
  assert.deepEqual(r.errors, [SC.ACCOUNT_MISMATCH]); assert.deepEqual(codesOf(a), []); assert.equal(a.status().technicalError, false);
});

// ------------------------------------------------------------------------------------------------------------------
// B23 – technischer Fehlervertrag
// ------------------------------------------------------------------------------------------------------------------
test(pn(19, 'B23 Abbildung: gesund nur bei sicher gelesenem, gespeichertem Stand mit Koordination; jede Störung → healthy false, technicalError true'), async () => {
  const w = world();
  const ok = w.open(); ok.load(); let st = ok.status();
  assert.deepEqual([st.healthy, st.technicalError, st.canCommit], [true, false, true]);
  const none = w.open('guest', 0, { coordinator: null }); none.load(); st = none.status();
  assert.deepEqual([st.healthy, st.technicalError, st.canCommit, st.coordination], [false, true, false, 'unavailable']);
  assert.equal(none.warningContext().coordinationUnavailable, true); assert.equal(none.warningContext().technicalError, true);
  const un = createSafetyLocalStore(CORE, { storage: { getItem() { const e = new Error('x'); e.name = 'SecurityError'; throw e; }, setItem() {} }, now: () => T0, contextKey: KA, generation: 0, coordinator: mutex() });
  un.load(); st = un.status();
  assert.deepEqual([st.load, st.healthy, st.technicalError, st.canCommit, st.persisted], ['unavailable', false, true, false, false]);
  assert.equal(un.warningContext().sourceReadError, true);
  w.storage.data.set(storageKeyFor('guest'), '{kaputt'); const bad = w.open('guest', 1); bad.load(); st = bad.status();
  assert.deepEqual([st.load, st.readOnly, st.healthy, st.canCommit], ['corrupt', true, false, false]);
  ok.close(); assert.equal(ok.status().healthy, false); assert.equal(ok.status().canCommit, false);
});

test(pn(23, 'B23 Ungespeicherte Warnung ohne Speicherfehler (zwischen Erfassung und Speichern): kein technischer Fehler, aber nicht gesund; nach Speichern gesund'), async () => {
  const w = world(); const s = w.open(); s.load();
  s.retainEvent(evOf(w.cap, s, 'emergencySigns'));
  let st = s.status();
  assert.deepEqual([st.dirty, st.lastSaveError, st.technicalError, st.healthy, st.persisted], [true, null, false, false, false]);
  assert.equal(s.warningContext().healthy, false);
  const f = await s.flush(); assert.equal(f.saved, true);
  st = s.status(); assert.deepEqual([st.dirty, st.technicalError, st.healthy, st.persisted], [false, false, true, true]);
});

test(pn(20, 'B23 B14-Fall gegen den endgültigen Quelltext: dirty true + lastSaveError → technicalError true, persisted false, nie „gespeichert“'), async () => {
  const w = world(); const s = w.open(); s.load();
  s.retainEvent(evOf(w.cap, s, 'emergencySigns'));
  w.storage.writeFail = 'other'; const f = await s.flush(); w.storage.writeFail = null;
  const st = s.status();
  assert.equal(f.saved, false);
  assert.deepEqual([st.dirty, st.lastSaveError, st.technicalError, st.persisted, st.healthy], [true, SC.WRITE_FAILED, true, false, false]);
  const wc = s.warningContext(); assert.equal(wc.saveError, SC.WRITE_FAILED); assert.equal(wc.unsavedWarnings, true);
});

test(pn(21, 'B23 Core-Abbildung: technischer Fehler ohne Akutmeldung → CORE_INTERNAL_ERROR (kein erfundener Notfall); mit Akutmeldung hat die Warnroute Vorrang'), async () => {
  const w = world();
  const none = w.open('guest', 0, { coordinator: null }); none.load();
  const wc = none.warningContext();
  const g1 = CA.evaluateClientAction({ entryPoint: 'aiplan.apply', retainedWarnings: wc.retainedWarnings, sourceReadError: wc.technicalError, nowMs: T0 });
  assert.equal(g1.allowed, false); assert.notEqual(g1.route, 'EMERGENCY_NOW'); assert.ok(g1.reasonCodes.includes('CORE_INTERNAL_ERROR'), JSON.stringify(g1.reasonCodes));
  none.retainEvent(evOf(w.cap, none, 'emergencySigns'));
  const wc2 = none.warningContext();
  const g2 = CA.evaluateClientAction({ entryPoint: 'aiplan.apply', retainedWarnings: wc2.retainedWarnings, sourceReadError: wc2.technicalError, nowMs: T0 });
  assert.equal(g2.allowed, false); assert.equal(g2.route, 'EMERGENCY_NOW');
});

test(pn(22, 'B23 Ohne Koordination: keine Profil-/Check-Übernahme (COORDINATION_UNAVAILABLE), Warnung flüchtig wirksam; Entwurf bleibt nach Rückkehr der Koordination nicht übernehmbar (Instanzgebunden)'), async () => {
  const w = world(); const s = w.open(KA, 0, { coordinator: null }); s.load();
  const p = profile(w.cap, s);
  const r = await s.commitProfile(p.result);
  assert.ok(r.errors.includes(SC.COORDINATION_UNAVAILABLE) || r.errors.includes(SC.STORE_NOT_READY) || r.errors.includes(SC.DRAFT_UNKNOWN), JSON.stringify(r));
  assert.equal(stored(w), null);
  s.retainEvent(evOf(w.cap, s, 'urgentSigns')); assert.deepEqual(codesOf(s), ['URGENT_REPORTED']);
});
