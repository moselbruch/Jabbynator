// P0.1c.3a.1 – Gezielte Härtung B24 (Kontobindung in commitCheck), Sperrzeit ohne AbortSignal.timeout, carryOver (B25).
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
const pn = (nr, text) => `[P01C3A1-${String(nr).padStart(2, '0')}] ${text}`;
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

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const J = (x) => JSON.parse(JSON.stringify(x));
/** Zwei Konten mit gespeicherten Profilen; aktueller Store ist B. */
async function two() {
  const w = world(); const a = w.open(KA, 0); a.load(); const PA = await withProfile(w, a);
  const b = w.open(KB, 0); b.load(); const PB = await withProfile(w, b);
  return { w, a, b, PA, PB };
}
const untouched = (w, s, x, err) => {
  assert.deepEqual(x.errors, [err]); assert.equal(x.adopted, false);
  assert.deepEqual(codesOf(s), []); assert.equal(s.status().technicalError, false);
  assert.deepEqual(storedCodes(w, KB), []); assert.deepEqual(stored(w, KB).body.checks, {});
};

// ------------------------------------------------------------------------------------------------------------------
// B24 – widersprüchliche Kontobindung
// ------------------------------------------------------------------------------------------------------------------
test(pn(1, 'B24 Gesamtergebnis A mit Warnereignis B an Store B: keine Warnung, kein Check, kein technischer Fehler'), async () => {
  const { w, a, b, PA } = await two();
  const r = J(check(w.cap, a, PA).result); r.warningEvent = J(ev(w.cap, b));
  untouched(w, b, await b.commitCheck(r), SC.ACCOUNT_MISMATCH);
});
test(pn(2, 'B24 Gesamtergebnis B mit Warnereignis A an Store B (widersprüchlich): abgelehnt, nichts übernommen, kein technischer Fehler'), async () => {
  const { w, a, b, PB } = await two();
  const r = J(check(w.cap, b, PB).result); r.warningEvent = J(ev(w.cap, a));
  untouched(w, b, await b.commitCheck(r), SC.ACCOUNT_MISMATCH);
});
test(pn(3, 'B24 Fehlender bzw. unlesbarer accountKey: nichts übernommen (auch keine Akutangabe des Checks), kein technischer Fehler'), async () => {
  for (const mode of ['missing', 'null', 'throwing']) {
    const { w, b, PB } = await two();
    const r = J(check(w.cap, b, PB, { emergencySigns: 'yes' }).result);
    if (mode === 'missing') delete r.accountKey; else if (mode === 'null') r.accountKey = null; else Object.defineProperty(r, 'accountKey', { get() { throw new Error('x'); }, enumerable: true });
    untouched(w, b, await b.commitCheck(r), mode === 'throwing' ? SC.RESULT_INVALID : SC.ACCOUNT_MISMATCH);
  }
});
test(pn(4, 'B24 Eigenes Konto, andere Kontextgeneration: Warnungen bleiben (eindeutig eigen), Check nicht übernommen (CONTEXT_STALE)'), async () => {
  const { w, b, PB } = await two();
  const r = J(check(w.cap, b, PB, { urgentSigns: 'yes' }).result); r.contextGeneration = 9;
  const x = await b.commitCheck(r);
  assert.deepEqual(x.errors, [SC.CONTEXT_STALE]); assert.deepEqual(codesOf(b), ['URGENT_REPORTED']); assert.equal(b.status().technicalError, false);
  assert.deepEqual(stored(w, KB).body.checks, {});
});
test(pn(5, 'B24 A → B → A: altes Ergebnis von A an neue A-Instanz → CONTEXT_STALE, Warnung bleibt in A; alte Instanz STORE_CLOSED; B unberührt'), async () => {
  const { w, a, PA } = await two();
  const r = check(w.cap, a, PA, { emergencySigns: 'yes' }).result; a.close();
  const b2 = w.open(KB, 1); b2.load(); b2.close();
  const a2 = w.open(KA, 2); a2.load();
  const x = await a2.commitCheck(r);
  assert.deepEqual(x.errors, [SC.CONTEXT_STALE]); assert.deepEqual(codesOf(a2), ['EMERGENCY_REPORTED']);
  assert.deepEqual((await a.commitCheck(r)).errors, [SC.STORE_CLOSED]);
  assert.deepEqual(codesOf(b2), []); assert.deepEqual(storedCodes(w, KB), []);
});
test(pn(6, 'B24 Fremdes Ergebnis mit beschädigtem Warnereignis (falsche Art, werfend): kein technischer Fehler im aktuellen Konto'), async () => {
  for (const mode of ['wrongKind', 'throwing', 'string']) {
    const { w, a, b, PA } = await two();
    const r = J(check(w.cap, a, PA).result);
    if (mode === 'wrongKind') r.warningEvent = { kind: 'kaputt' }; else if (mode === 'string') r.warningEvent = 'kaputt'; else Object.defineProperty(r, 'warningEvent', { get() { throw new Error('x'); }, enumerable: true });
    untouched(w, b, await b.commitCheck(r), SC.ACCOUNT_MISMATCH);
  }
});
test(pn(7, 'B24 Eigenes Ergebnis: lesbare Akutmeldung + beschädigter anderer Bestandteil → Meldung bleibt, technischer Fehler, keine Übernahme'), async () => {
  { const { w, b, PB } = await two();
    const r = J(check(w.cap, b, PB).result); r.warningEvent = J(ev(w.cap, b)); Object.defineProperty(r, 'check', { get() { throw new Error('x'); }, enumerable: true });
    const x = await b.commitCheck(r);
    assert.deepEqual(x.errors, [SC.RESULT_INVALID]); assert.deepEqual(codesOf(b), ['EMERGENCY_REPORTED']); assert.equal(b.status().technicalError, true); }
  { const { w, b, PB } = await two();
    const r = J(check(w.cap, b, PB, { newPainOrAcuteIllness: 'yes' }).result); r.warningEvent = { kind: 'kaputt' };
    const x = await b.commitCheck(r);
    assert.deepEqual(x.errors, [SC.RESULT_INVALID]); assert.deepEqual(codesOf(b), ['ACUTE_STOP']); assert.equal(b.status().technicalError, true);
    assert.deepEqual(stored(w, KB).body.checks, {}); }
});
test(pn(8, 'B24 Positive Kontrollen: eigenständiges, korrekt gebundenes Warnereignis wirkt; eindeutig eigenes Ergebnis mit eigenem Ereignis wird übernommen'), async () => {
  const { w, b, PB } = await two();
  assert.equal(b.retainEvent(ev(w.cap, b, 'urgentSigns')).ok, true); assert.deepEqual(codesOf(b), ['URGENT_REPORTED']);
  const c = check(w.cap, b, PB, { emergencySigns: 'yes' });
  const x = await b.commitCheck(c.result);
  assert.equal(x.adopted, true); assert.deepEqual(new Set(storedCodes(w, KB)), new Set(['URGENT_REPORTED', 'EMERGENCY_REPORTED'])); assert.equal(b.status().technicalError, false);
});

// ------------------------------------------------------------------------------------------------------------------
// §7 – Sperrzeit unabhängig von AbortSignal.timeout
// ------------------------------------------------------------------------------------------------------------------
test(pn(9, 'Sperrzeit ohne AbortSignal.timeout und ohne AbortController: Abbruch nach der Wartezeit; später gewährte Sperre führt nichts mehr aus'), async () => {
  const saved = { t: AbortSignal.timeout, c: globalThis.AbortController };
  for (const variant of ['noTimeout', 'noController']) {
    AbortSignal.timeout = undefined; if (variant === 'noController') globalThis.AbortController = undefined;
    let grant; const ran = [];
    const locks = { request(name, opts, fn) { return new Promise((res, rej) => { grant = () => Promise.resolve(fn()).then(res, rej); if (opts && opts.signal) opts.signal.addEventListener('abort', () => { const e = new Error('abort'); e.name = 'AbortError'; rej(e); }); }); } };
    const c = webLocksCoordinator(locks, { timeoutMs: 120 });
    const keep = setInterval(() => {}, 20);
    const t0 = Date.now();
    const r = await c.request('x', () => { ran.push(1); return 'lief'; }).then(() => 'ok', (e) => e.name);
    const ms = Date.now() - t0;
    grant(); await tick(20); clearInterval(keep);
    AbortSignal.timeout = saved.t; globalThis.AbortController = saved.c;
    assert.equal(r, 'TimeoutError', variant); assert.ok(ms >= 100 && ms < 1000, `${variant} ${ms}`); assert.deepEqual(ran, [], variant);
  }
});
test(pn(10, 'Sperrzeit im Store: LOCK_FAILED nach Ablauf (ohne AbortSignal.timeout), Warnung flüchtig aktiv, nichts geschrieben; positive Kontrolle gewährt sofort'), async () => {
  const saved = AbortSignal.timeout; AbortSignal.timeout = undefined;
  const never = { request() { return new Promise(() => {}); } };
  const storage = memStorage();
  const keep = setInterval(() => {}, 20);
  const cap = createSafetyCapture(CORE, { now: () => T0, newId: (() => { let i = 0; return () => `fy${++i}`; })() });
  const s = createSafetyLocalStore(CORE, { storage, now: () => T0, contextKey: KA, generation: 0, coordinator: webLocksCoordinator(never, { timeoutMs: 100 }) });
  s.load(); s.retainEvent(ev(cap, s));
  const f = await s.flush(); clearInterval(keep); AbortSignal.timeout = saved;
  assert.equal(f.saved, false); assert.equal(f.error, SC.LOCK_FAILED); assert.equal(storage.writes, 0); assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED']);
  const now = { request(name, opts, fn) { return Promise.resolve(fn()); } };
  const s2 = createSafetyLocalStore(CORE, { storage, now: () => T0, contextKey: KA, generation: 1, coordinator: webLocksCoordinator(now, { timeoutMs: 100 }) });
  s2.load(); s2.retainEvent(ev(cap, s2)); assert.equal((await s2.flush()).saved, true);
});

// ------------------------------------------------------------------------------------------------------------------
// B25 – carryOver (Baustein für den Kontextwechsel in der Integration)
// ------------------------------------------------------------------------------------------------------------------
test(pn(11, 'B25 carryOver: ungespeicherte Warnungen einer geschlossenen Instanz desselben Kontexts werden übernommen (nur vereinigt, nicht geschrieben)'), async () => {
  const w = world(); const a = w.open(KA, 0); a.load();
  a.retainEvent(ev(w.cap, a, 'emergencySigns'));
  w.storage.writeFail = 'other'; await a.flush(); a.close();
  const a2 = w.open(KA, 2); a2.load(); a2.retainEvent(ev(w.cap, a2, 'urgentSigns'));
  const writes = w.storage.writes;
  const r = a2.carryOver(a);
  assert.equal(r.ok, true); assert.equal(w.storage.writes, writes, 'carryOver schreibt nicht');
  assert.deepEqual(new Set(codesOf(a2)), new Set(['EMERGENCY_REPORTED', 'URGENT_REPORTED'])); assert.equal(a2.status().dirty, true);
  assert.equal(a2.carryOver(a).ok, true); assert.equal(a2.warningContext().retainedWarnings.length, 2, 'wiederholt: keine Dubletten');
  w.storage.writeFail = null; assert.equal((await a2.flush()).saved, true); assert.deepEqual(new Set(storedCodes(w, KA)), new Set(['EMERGENCY_REPORTED', 'URGENT_REPORTED']));
});
test(pn(12, 'B25 carryOver lehnt fremde Kontexte und ungültige Quellen ab (keine Warnung, kein technischer Fehler bei fremdem Kontext)'), async () => {
  const w = world(); const a = w.open(KA, 0); a.load(); a.retainEvent(ev(w.cap, a)); a.close();
  const b = w.open(KB, 1); b.load();
  assert.deepEqual(b.carryOver(a).errors, [SC.ACCOUNT_MISMATCH]); assert.deepEqual(codesOf(b), []); assert.equal(b.status().technicalError, false);
  assert.equal(b.carryOver(null).ok, false); assert.equal(b.carryOver({ status: () => ({ contextKey: KB }) }).ok, false);
  assert.deepEqual(codesOf(b), []);
});
