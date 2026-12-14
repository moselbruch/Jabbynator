// P0.1c.2.2 – Härtung lokaler Safety-Store: Regressionstests B14–B19 und Integritätsbefunde I1–I3. ISOLIERT (Store ist
// nicht eingebunden), injizierter Speicher und injizierte Sperre. Ausschließlich synthetische Daten.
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
const pn = (nr, text) => `[P01C22-${String(nr).padStart(2, '0')}] ${text}`;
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

test(pn(1, 'B14 Erneutes Laden bei ungespeicherter Warnung: Warnung, dirty und technischer Zusatz bleiben; Laden idempotent; keine Erfolgsmeldung'), async () => {
  const w = world(); const s = w.open(); s.load();
  w.storage.writeFail = 'quota';
  const r = s.retainEvent(ev(w.cap, s));
  assert.equal(r.retained, true); assert.equal(r.persistPending, true);
  const f = await s.flush();
  assert.equal(f.saved, false); assert.equal(f.error, SC.QUOTA_EXCEEDED);
  for (let i = 0; i < 3; i++) {
    const l = s.load();
    assert.equal(l.ok, true); assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED'], `Laden ${i}`);
    assert.equal(s.status().dirty, true); assert.equal(s.status().persisted, false); assert.equal(s.status().technicalError, true);
    assert.equal(s.status().lastSaveError, SC.QUOTA_EXCEEDED);
    assert.equal(s.warningContext().unsavedWarnings, true); assert.equal(s.warningContext().saveError, SC.QUOTA_EXCEEDED);
  }
  assert.equal(stored(w), null);
  const g = CA.evaluateClientAction({ entryPoint: 'aiplan.apply', ...s.warningContext(), nowMs: T0 });
  assert.equal(g.allowed, false); assert.equal(g.route, 'EMERGENCY_NOW');
  w.storage.writeFail = null;
  assert.equal((await s.flush()).saved, true);
  assert.equal(s.status().dirty, false); assert.equal(s.status().persisted, true); assert.equal(s.status().technicalError, false);
  assert.deepEqual(storedCodes(w), ['EMERGENCY_REPORTED']);
});

test(pn(2, 'B14 Schreibfehler, danach wiederholter Ladefehler und Wiederherstellung: nichts geht verloren, Lesefehler nachvollziehbar'), async () => {
  const w = world(); const s0 = w.open(); s0.load(); s0.retainEvent(ev(w.cap, s0, 'urgentSigns')); await s0.flush();
  const s = w.open(); s.load();
  w.storage.writeFail = 'other'; s.retainEvent(ev(w.cap, s)); assert.equal((await s.flush()).saved, false);
  assert.equal(s.status().persisted, false, 'geladener Stand + ungespeicherte Warnung ist nicht „gespeichert“'); assert.equal(s.status().localRevision, 1);
  w.storage.readFail = true;
  for (let i = 0; i < 2; i++) {
    const l = s.load();
    assert.equal(l.ok, false); assert.equal(l.status.load, SC.UNAVAILABLE);
    assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED', 'URGENT_REPORTED']);
    assert.equal(s.warningContext().sourceReadError, true); assert.equal(s.status().readFailures, i + 1);
  }
  w.storage.readFail = false; w.storage.writeFail = null;
  assert.equal(s.load().ok, true);
  assert.equal(s.status().readError, false); assert.equal(s.status().lastReadError, SC.UNAVAILABLE, 'früherer Lesefehler bleibt nachvollziehbar');
  assert.equal(s.status().dirty, true, 'ungespeicherte Warnung weiter als ungespeichert erkennbar');
  assert.equal((await s.flush()).saved, true);
  assert.deepEqual(storedCodes(w), ['EMERGENCY_REPORTED', 'URGENT_REPORTED']);
});

test(pn(3, 'B14 Kontowechsel mit ungespeicherter Warnung: bleibt im alten Kontext, B sieht nichts, späteres Speichern nur unter A'), async () => {
  const w = world(); const a = w.open(KA, 0); a.load();
  w.storage.writeFail = 'quota'; a.retainEvent(ev(w.cap, a)); await a.flush(); a.close();
  w.storage.writeFail = null;
  const b = w.open(KB, 1); b.load();
  assert.deepEqual(codesOf(b), []); assert.equal(b.status().technicalError, false);
  assert.deepEqual(codesOf(a), ['EMERGENCY_REPORTED']);
  assert.equal((await a.flush()).saved, true, 'geschlossene Instanz darf eigene Warnungen per Vereinigung speichern');
  assert.deepEqual(storedCodes(w, KA), ['EMERGENCY_REPORTED']); assert.equal(stored(w, KB), null);
});

// ------------------------------------------------------------------------------------------------------------------
// B15 – mehrere Instanzen
// ------------------------------------------------------------------------------------------------------------------

test(pn(4, 'B15 A speichert Notfall, B (gleicher Ausgangsstand) speichert Profil: Warnung bleibt, B sieht sie danach'), async () => {
  const w = world(); const a = w.open(); const b = w.open(); a.load(); b.load();
  a.retainEvent(ev(w.cap, a)); assert.equal((await a.flush()).saved, true);
  const p = profile(w.cap, b); const r = await b.commitProfile(p.result);
  assert.equal(r.adopted, true);
  assert.deepEqual(storedCodes(w), ['EMERGENCY_REPORTED']); assert.ok(stored(w).body.profile);
  assert.deepEqual(codesOf(b), ['EMERGENCY_REPORTED'], 'frisch gelesene Warnungen werden in B vereinigt');
  assert.equal(stored(w).localRevision, 2);
  // B speichert danach einen Check – Warnung bleibt weiter erhalten
  const c = check(w.cap, b, p.result.profile);
  assert.equal((await b.commitCheck(c.result)).adopted, true);
  assert.deepEqual(storedCodes(w), ['EMERGENCY_REPORTED']);
});

test(pn(5, 'B15 A speichert Stop, B speichert Notfall (beide vom gleichen Stand): beide Codes gespeichert, Revision steigt'), async () => {
  const w = world(); const a = w.open(); const b = w.open(); a.load(); b.load();
  a.retainEvent(ev(w.cap, a, 'newPainOrAcuteIllness')); b.retainEvent(ev(w.cap, b));
  const [fa, fb] = await Promise.all([a.flush(), b.flush()]);
  assert.equal(fa.saved && fb.saved, true);
  assert.deepEqual(storedCodes(w), ['EMERGENCY_REPORTED', 'ACUTE_STOP']);
  assert.equal(stored(w).localRevision, 2);
  a.load(); assert.deepEqual(codesOf(a), ['EMERGENCY_REPORTED', 'ACUTE_STOP']);
});

test(pn(6, 'B15 Geschlossene Instanz A erhält verspätetes Ereignis, nachdem B ein Profil gespeichert hat: kein veralteter Umschlag'), async () => {
  const w = world(); const a = w.open(KA, 0); a.load();
  const late = ev(w.cap, a, 'newPainOrAcuteIllness'); a.close();
  const b = w.open(KA, 1); b.load(); await withProfile(w, b);
  const before = stored(w);
  assert.equal(a.retainEvent(late).retained, true);
  assert.equal((await a.flush()).saved, true);
  const after = stored(w);
  assert.equal(canonicalJson(after.body.profile), canonicalJson(before.body.profile), 'Profil von B bleibt');
  assert.deepEqual(storedCodes(w), ['ACUTE_STOP']); assert.equal(after.localRevision, before.localRevision + 1);
  const rp = await a.commitProfile(profile(w.cap, b).result);
  assert.deepEqual(rp.errors, [SC.STORE_CLOSED]);
});

test(pn(7, 'B15 A hat ungespeicherte Warnung, B speichert neuen Stand, A speichert danach: Vereinigung statt Überschreiben'), async () => {
  const w = world(); const a = w.open(); const b = w.open(); a.load(); b.load();
  w.storage.writeFail = 'quota'; a.retainEvent(ev(w.cap, a)); await a.flush(); w.storage.writeFail = null;
  await withProfile(w, b);
  assert.equal((await a.flush()).saved, true);
  assert.ok(stored(w).body.profile, 'Profil von B nicht überschrieben');
  assert.deepEqual(storedCodes(w), ['EMERGENCY_REPORTED']);
});

test(pn(8, 'B15 Gleichzeitige Profiländerungen (gleicher Ausgangsstand): genau eine wird übernommen, die andere PROFILE_CONFLICT'), async () => {
  const w = world(); const a = w.open(); const b = w.open(); a.load(); b.load();
  const pa = profile(w.cap, a, null, { ageBand: 'adult_18_64' }); const pb = profile(w.cap, b, null, { ageBand: 'adult_65_plus' });
  const [ra, rb] = await Promise.all([a.commitProfile(pa.result), b.commitProfile(pb.result)]);
  assert.deepEqual([ra.adopted, rb.adopted].sort(), [false, true]);
  const loser = ra.adopted ? rb : ra; assert.deepEqual(loser.errors, [SC.PROFILE_CONFLICT]);
  assert.equal(stored(w).body.profile.ageBand.value, (ra.adopted ? pa : pb).result.profile.ageBand.value);
  assert.equal(stored(w).localRevision, 1);
  // Änderung auf Basis eines veralteten Profils (beide auf Rev. 1, A ändert zuerst)
  a.load(); b.load(); const P = a.snapshot().profile;
  const xa = profile(w.cap, a, P, { 'answers.pregnancy': 'unknown' }); const xb = profile(w.cap, b, P, { 'answers.pregnancy': 'yes' });
  assert.equal((await a.commitProfile(xa.result)).adopted, true);
  assert.deepEqual((await b.commitProfile(xb.result)).errors, [SC.PROFILE_CONFLICT]);
  assert.equal(stored(w).body.profile.answers.pregnancy.value, 'unknown');
});

test(pn(9, 'B15 Gleichzeitige Checks derselben Aktion aus zwei Instanzen: kein Last-write-wins (CHECK_CONFLICT); Warnungen beider bleiben'), async () => {
  const w = world(); const a = w.open(); a.load(); const P = await withProfile(w, a);
  const b = w.open(); b.load();
  const ca = check(w.cap, a, P, { urgentSigns: 'yes' }); const cb = check(w.cap, b, P, { newPainOrAcuteIllness: 'yes' });
  const [ra, rb] = await Promise.all([a.commitCheck(ca.result), b.commitCheck(cb.result)]);
  assert.deepEqual([ra.adopted, rb.adopted].sort(), [false, true]);
  assert.deepEqual((ra.adopted ? rb : ra).errors, [SC.CHECK_CONFLICT]);
  assert.deepEqual(storedCodes(w), ['URGENT_REPORTED', 'ACUTE_STOP']);
  assert.equal(stored(w).body.checks.generate.checkId, (ra.adopted ? ca : cb).result.check.checkId);
});

test(pn(10, 'B15 Gleiche localRevision mit anderem Inhalt / externer Schreibstand: erkannt, nie überschrieben ohne frisches Lesen'), async () => {
  const w = world(); const a = w.open(); a.load(); a.retainEvent(ev(w.cap, a, 'urgentSigns')); await a.flush();
  const env = stored(w);
  // fremder Schreibstand gleicher Revision mit anderem Inhalt (z. B. anderes Tab ohne Sperre – nicht vorgesehen)
  const other = structuredClone(env); other.body.warnings = [...other.body.warnings, ...stored(w).body.warnings.map((x) => ({ ...x, checkId: 'fxextern', reasonCodes: ['EMERGENCY_REPORTED'] }))];
  other.integrity = integrityOf(KA, other.localRevision, other.body);
  w.storage.data.set(KEYA, JSON.stringify(other));
  a.load();
  assert.equal(a.status().externalChange, true);
  assert.deepEqual(codesOf(a), ['EMERGENCY_REPORTED', 'URGENT_REPORTED']);
  a.retainEvent(ev(w.cap, a, 'newPainOrAcuteIllness')); await a.flush();
  assert.equal(stored(w).localRevision, env.localRevision + 1);
  assert.deepEqual(storedCodes(w), ['EMERGENCY_REPORTED', 'URGENT_REPORTED', 'ACUTE_STOP']);
});

test(pn(11, 'B15 Ohne Koordination (keine Sperre verfügbar): konservativ – nichts gespeichert, Warnung flüchtig aktiv, technischer Fehler'), async () => {
  const w = world(); const s = w.open(KA, 0, { coordinator: null }); s.load();
  assert.equal(s.status().coordination, 'unavailable'); assert.equal(s.status().technicalError, true);
  s.retainEvent(ev(w.cap, s));
  assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED']);
  const f = await s.flush(); assert.equal(f.saved, false); assert.equal(f.error, SC.COORDINATION_UNAVAILABLE);
  const p = profile(w.cap, s); assert.deepEqual((await s.commitProfile(p.result)).errors, [SC.COORDINATION_UNAVAILABLE]);
  assert.equal(w.storage.writes, 0);
  // Web-Locks-Adapter: ohne nutzbares Objekt null; mit Objekt exklusive Sperre unter dem Kontextnamen
  for (const bad of [undefined, null, {}, { request: 1 }]) assert.equal(webLocksCoordinator(bad), null);
  const calls = []; const fake = { request: (name, opt, fn) => { calls.push([name, opt.mode]); return Promise.resolve(fn()); } };
  const c = webLocksCoordinator(fake); assert.equal(c.kind, 'web-locks');
  const s2 = w.open(KA, 0, { coordinator: c }); s2.load(); s2.retainEvent(ev(w.cap, s2)); assert.equal((await s2.flush()).saved, true);
  assert.deepEqual(calls, [[lockNameFor(KA), 'exclusive']]);
  assert.notEqual(lockNameFor(KA), lockNameFor(KB)); assert.notEqual(lockNameFor('guest'), lockNameFor(KA));
});

test(pn(12, 'B15 Sperre schlägt fehl oder wird gehalten: Warnung sofort sichtbar, Speichern wartet bzw. LOCK_FAILED, nie Erfolg'), async () => {
  const w = world();
  const failing = { kind: 'x', request: () => Promise.reject(new Error('AbortError')) };
  const s = w.open(KA, 0, { coordinator: failing }); s.load();
  s.retainEvent(ev(w.cap, s));
  const f = await s.flush(); assert.equal(f.saved, false); assert.equal(f.error, SC.LOCK_FAILED);
  assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED']); assert.equal(s.status().technicalError, true);
  const t = w.open(); t.load();
  const release = w.lock.hold(t.lockName);
  t.retainEvent(ev(w.cap, t, 'urgentSigns'));
  const pending = t.flush();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(t.status().persistPending, true); assert.deepEqual(codesOf(t), ['URGENT_REPORTED']); assert.equal(stored(w), null);
  release();
  assert.equal((await pending).saved, true); assert.equal(t.status().persistPending, false);
});

// ------------------------------------------------------------------------------------------------------------------
// B16 – Kontoprüfung vor Übernahme
// ------------------------------------------------------------------------------------------------------------------

test(pn(13, 'B16 Fremder/fehlender contextKey in jeder Kombination: keine fremden Codes, Profile oder Checks; technischer Fehler ohne Notfall; nichts geschrieben; eigene Warnungen bleiben'), async () => {
  const variants = {
    fremdKorrekt: (e) => { e.contextKey = KB; }, fremdVersion: (e) => { e.contextKey = KB; e.storeVersion = 9; }, fremdArt: (e) => { e.contextKey = KB; e.kind = 'x'; },
    fremdIntegritaet: (e) => { e.contextKey = KB; e.integrity.digest = '0'; }, fehlend: (e) => { delete e.contextKey; }, fehlendVersion: (e) => { delete e.contextKey; e.storeVersion = 2; },
    fremdStruktur: (e) => { e.contextKey = KB; e.body.checks = 'kaputt'; }, nullKontext: (e) => { e.contextKey = null; e.kind = 'x'; },
  };
  for (const [name, mut] of Object.entries(variants)) {
    const w = world(); const b = w.open(KB); b.load(); const P = await withProfile(w, b);
    await b.commitCheck(check(w.cap, b, P).result); b.retainEvent(ev(w.cap, b)); await b.flush();
    const env = stored(w, KB); mut(env);
    const raw = JSON.stringify(env); w.storage.data.set(KEYA, raw);
    const a = w.open(KA); a.retainEvent(ev(w.cap, a, 'urgentSigns')); // eigene, schon bekannte Warnung
    const l = a.load();
    assert.equal(l.ok, false, name); assert.equal(a.status().load, SC.WRONG_CONTEXT, name);
    assert.equal(a.status().readOnly, true, name); assert.equal(a.status().technicalError, true, name);
    assert.deepEqual(codesOf(a), ['URGENT_REPORTED'], `${name}: nur eigene Warnung, kein fremder Notfall`);
    assert.equal(a.snapshot().profile, null, name); assert.deepEqual(a.snapshot().checks, {}, name);
    assert.equal(JSON.stringify(a.snapshot()).includes(P.id), false, name);
    const f = await a.flush(); assert.equal(f.saved, false, name);
    assert.equal(w.storage.data.get(KEYA), raw, `${name}: nichts unter dem eigenen Schlüssel gespeichert`);
    const g = CA.evaluateClientAction({ entryPoint: 'aiplan.apply', ...a.warningContext(), nowMs: T0 });
    assert.equal(g.allowed, false, name); assert.equal(g.reasonCodes.includes('EMERGENCY_REPORTED'), false, `${name}: kein erfundener Notfall`);
  }
});

// ------------------------------------------------------------------------------------------------------------------
// B17 – nicht lesbarer Speicher, unsicherer Schreibausgang
// ------------------------------------------------------------------------------------------------------------------

test(pn(14, 'B17 Nicht lesbar, aber beschreibbar: kein blindes Überschreiben, keine Revision auf unbekannter Basis, Vereinigung nach Wiederherstellung'), async () => {
  const w = world(); const s0 = w.open(); s0.load(); s0.retainEvent(ev(w.cap, s0)); await s0.flush();
  const before = w.storage.data.get(KEYA);
  const s = w.open(); w.storage.readFail = true; s.load();
  s.retainEvent(ev(w.cap, s, 'newPainOrAcuteIllness'));
  assert.deepEqual(codesOf(s), ['ACUTE_STOP']); assert.equal(s.warningContext().sourceReadError, true);
  const f = await s.flush(); assert.equal(f.saved, false); assert.equal(f.error, SC.READ_FAILED);
  const d = w.cap.createProfileDraft(ctxOf(s)).draft;
  assert.deepEqual(s.registerDraft(d).errors, [SC.STORE_NOT_READY]);
  assert.equal(w.storage.data.get(KEYA), before, 'unbekannter Stand nicht überschrieben');
  assert.equal(w.storage.writes, 1);
  w.storage.readFail = false;
  assert.equal((await s.flush()).saved, true);
  assert.deepEqual(storedCodes(w), ['EMERGENCY_REPORTED', 'ACUTE_STOP'], 'vereinigt, nicht ersetzt');
  assert.equal(s.status().readError, false); assert.equal(s.status().lastReadError, SC.UNAVAILABLE);
  const p = profile(w.cap, s); assert.equal((await s.commitProfile(p.result)).adopted, true);
});

test(pn(15, 'B17 setItem erfolgreich, Zurücklesen wirft bzw. liefert anderen Inhalt: nie Erfolg; späteres Speichern prüft den tatsächlichen Stand'), async () => {
  for (const mode of ['throw', 'other']) {
    const w = world(); const s = w.open(); s.load();
    w.storage.readBack = mode;
    s.retainEvent(ev(w.cap, s));
    const f = await s.flush();
    assert.equal(f.saved, false, mode); assert.equal(f.error, SC.WRITE_UNVERIFIED, mode);
    assert.equal(s.status().dirty, true, mode); assert.equal(s.status().localRevision, null, `${mode}: Ausgangsstand unbekannt`);
    const p = profile(w.cap, s); assert.deepEqual(p.draft && s.registerDraft(w.cap.createProfileDraft(ctxOf(s)).draft).errors, [SC.STORE_NOT_READY], mode);
    w.storage.readBack = null;
    const f2 = await s.flush();
    assert.equal(f2.saved, true, mode); assert.deepEqual(storedCodes(w), ['EMERGENCY_REPORTED'], mode);
    assert.equal(s.status().dirty, false, mode); assert.equal(stored(w).localRevision, 1, `${mode}: Schreiben war erfolgt, keine zweite Revision`);
  }
});

test(pn(16, 'B17 Speicher extern gelöscht oder verändert: erkannt; kein Wiederherstellen alter Profile/Checks aus dem Arbeitsspeicher; Warnungen bleiben'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  s.retainEvent(ev(w.cap, s)); await s.flush();
  const c = check(w.cap, s, P);
  w.storage.data.clear();
  const r = await s.commitCheck(c.result);
  assert.deepEqual(r.errors, [SC.PROFILE_MISSING]);
  assert.equal(s.status().externalChange, true);
  assert.equal(stored(w).body.profile, null, 'Profil nicht wiederbelebt'); assert.deepEqual(stored(w).body.checks, {});
  assert.deepEqual(storedCodes(w), ['EMERGENCY_REPORTED'], 'bekannte Warnung erneut gesichert');
  // extern verändertes Profil → Konflikt statt Überschreiben
  const s2 = w.open(); s2.load(); const P2 = await withProfile(w, s2);
  const x = profile(w.cap, s2, P2, { 'answers.pregnancy': 'unknown' });
  const env = stored(w); env.body.profile.answers.pregnancy.value = 'yes'; env.integrity = integrityOf(KA, env.localRevision, env.body);
  w.storage.data.set(KEYA, JSON.stringify(env));
  assert.deepEqual((await s2.commitProfile(x.result)).errors, [SC.PROFILE_CONFLICT]);
  assert.equal(stored(w).body.profile.answers.pregnancy.value, 'yes');
});

test(pn(17, 'B17 localRevision an Number.MAX_SAFE_INTEGER: kein unsicherer Wert, REVISION_EXHAUSTED, Warnung bleibt aktiv, Stand unverändert'), async () => {
  const w = world(); const s0 = w.open(); s0.load(); s0.retainEvent(ev(w.cap, s0)); await s0.flush();
  const env = stored(w); env.localRevision = Number.MAX_SAFE_INTEGER; env.integrity = integrityOf(KA, env.localRevision, env.body);
  const raw = JSON.stringify(env); w.storage.data.set(KEYA, raw);
  const s = w.open(); assert.equal(s.load().ok, true);
  s.retainEvent(ev(w.cap, s, 'newPainOrAcuteIllness'));
  const f = await s.flush(); assert.equal(f.saved, false); assert.equal(f.error, SC.REVISION_EXHAUSTED);
  assert.equal(w.storage.data.get(KEYA), raw);
  assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED', 'ACUTE_STOP']); assert.equal(s.status().technicalError, true);
});

// ------------------------------------------------------------------------------------------------------------------
// B18 – Idempotenz und Entwurfslebenszyklus
// ------------------------------------------------------------------------------------------------------------------

test(pn(18, 'B18 Alter Check nach Verdrängung von >200 IDs erneut eingereicht: abgelehnt (Instanz und neue Instanz); gespeicherter Check und Revision unverändert'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  const old = check(w.cap, s, P, { newPainOrAcuteIllness: 'yes' });
  assert.equal((await s.commitCheck(old.result)).adopted, true);
  for (let i = 0; i < PROCESSED_MAX + 5; i++) assert.equal((await s.commitCheck(check(w.cap, s, P).result)).adopted, true);
  const env = stored(w);
  assert.equal(env.body.processed.checks.includes(old.result.check.checkId), false, 'ID tatsächlich verdrängt');
  const r = await s.commitCheck(old.result);
  assert.deepEqual(r.errors, [SC.ALREADY_PROCESSED]);
  const n = w.open(); n.load();
  assert.deepEqual((await n.commitCheck(old.result)).errors, [SC.DRAFT_UNKNOWN]);
  assert.equal(stored(w).body.checks.generate.checkId, env.body.checks.generate.checkId);
  assert.equal(stored(w).body.profile.revision, 1); assert.equal(stored(w).localRevision, env.localRevision);
  assert.deepEqual(codesOf(s), ['ACUTE_STOP'], 'Warnung des alten Checks bleibt');
});

test(pn(19, 'B18 no_change wiederholt und Mehrfachbestätigung: keine neue Bestätigung, keine Revision, einmalige Übernahme je Entwurf'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  const wr = w.storage.writes;
  const nc = profile(w.cap, s, P, {});
  assert.equal(nc.result.confirmationKind, 'no_change');
  const r1 = await s.commitProfile(nc.result);
  assert.equal(r1.ok, true); assert.equal(r1.newConfirmation, false); assert.equal(r1.adopted, false);
  assert.deepEqual((await s.commitProfile(nc.result)).errors, [SC.ALREADY_PROCESSED]);
  const again = w.cap.confirmProfileDraft(nc.draft, { ...ctxOf(s), currentProfile: P });
  assert.deepEqual((await s.commitProfile(again)).errors, [SC.ALREADY_PROCESSED]);
  assert.equal(w.storage.writes, wr); assert.equal(stored(w).body.profile.revision, 1);
  const nc2 = profile(w.cap, s, P, {}); assert.equal((await s.commitProfile(nc2.result)).newConfirmation, false);
  assert.equal(w.storage.writes, wr);
});

test(pn(20, 'B18 Alte Entwürfe nach Abmeldung/Anmeldung und Neustart, gleiche ID mit anderem Inhalt, Registergrenzen: nie neue bestätigte Checks'), async () => {
  const w = world(); const s = w.open(KA, 0); s.load(); const P = await withProfile(w, s);
  const c = check(w.cap, s, P); const pd = profile(w.cap, s, P, { 'answers.pregnancy': 'unknown' });
  s.close();
  const relog = w.open(KA, 1); relog.load();
  assert.deepEqual((await relog.commitCheck(c.result)).errors, [SC.CONTEXT_STALE]);
  assert.deepEqual(relog.registerDraft(c.draft).errors, [SC.CONTEXT_STALE]);
  const restart = w.open(KA, 0); restart.load(); // Neustart: gleiche Generation 0, neue Instanz
  assert.deepEqual((await restart.commitCheck(c.result)).errors, [SC.DRAFT_UNKNOWN]);
  assert.deepEqual((await restart.commitProfile(pd.result)).errors, [SC.DRAFT_UNKNOWN]);
  assert.deepEqual(stored(w).body.checks, {}); assert.equal(stored(w).body.profile.revision, 1);
  // gleiche ID, anderer Inhalt
  const c1 = check(w.cap, restart, P); assert.equal((await restart.commitCheck(c1.result)).adopted, true);
  const forged = structuredClone(c1.result); forged.check.checkId = 'fxanders';
  assert.deepEqual((await restart.commitCheck(forged)).errors, [SC.ALREADY_PROCESSED]);
  assert.deepEqual(restart.registerDraft(c1.draft).errors, [SC.ALREADY_PROCESSED]);
  // Profil-Ergebnis mit ID eines Check-Entwurfs → DRAFT_UNKNOWN; ungültige Entwürfe
  const c2 = check(w.cap, restart, P);
  const wrongType = structuredClone(pd.result); wrongType.draftId = c2.draft.draftId; wrongType.contextGeneration = 0;
  assert.deepEqual((await restart.commitProfile(wrongType)).errors, [SC.DRAFT_UNKNOWN]);
  for (const bad of [null, {}, { kind: 'azm_safety_warning_draft', draftId: 'x1', accountKey: KA, contextGeneration: 0 }]) assert.deepEqual(restart.registerDraft(bad).errors, [SC.DRAFT_INVALID]);
  const lim = w.open(KA, 0); lim.load();
  const first = w.cap.createProfileDraft(ctxOf(lim)).draft;
  assert.equal(lim.registerDraft(first).ok, true);
  for (let i = 1; i < DRAFT_REGISTRY_MAX; i++) assert.equal(lim.registerDraft(w.cap.createWarningDraft(ctxOf(lim)).ok && w.cap.createProfileDraft(ctxOf(lim)).draft).ok, true);
  // P0.1c.3b.3 (B40, bewusste Vertragsänderung): Registergrenze bleibt eine feste Obergrenze; statt einer dauerhaften
  // Sperre wird der älteste offene Platz freigegeben. Der freigegebene Entwurf ist nie mehr registrier- oder übernehmbar.
  assert.equal(lim.registerDraft(w.cap.createProfileDraft(ctxOf(lim)).draft).ok, true);
  assert.equal(lim.status().draftRegistry.size, DRAFT_REGISTRY_MAX);
  assert.deepEqual(lim.registerDraft(first).errors, [SC.DRAFT_RETIRED]);
  // Gleiche (feste) Uhr: neue Entwürfe liegen nicht nach dem freigegebenen Platz → kontrollierte Ablehnung, nie Bestätigung.
  assert.deepEqual(lim.registerDraft(w.cap.createProfileDraft(ctxOf(lim)).draft).errors, [SC.DRAFT_RETIRED]);
});

// ------------------------------------------------------------------------------------------------------------------
// B19 – Akutpfad (isolierter Ablauf-Controller nur im Test; keine produktive UI)
// ------------------------------------------------------------------------------------------------------------------

/** Referenzablauf laut Spezifikation V4 §6: erfassen → flüchtig → Core → anzeigen → speichern → ggf. technischer Zusatz. */
async function acutePath({ cap, store, ctx, draft, field, log, show, persist = true }) {
  const a = cap.answerCheckField(draft, field, 'yes', ctx); log.push('capture');
  const kept = a.warningEvent ? store.retainEvent(a.warningEvent) : null; log.push('volatile');
  const wc = store.warningContext();
  const decision = CA.evaluateClientAction({ entryPoint: 'session.start', retainedWarnings: wc.retainedWarnings, sourceReadError: wc.sourceReadError, nowMs: T0 }); log.push('core');
  show({ route: decision.route, codes: CA.retainedWarningCodes(wc.retainedWarnings), technical: false }); log.push('display');
  if (!persist) return { kept, decision, saving: null };
  log.push('persist:start');
  const saving = store.flush().then((f) => { log.push('persist:end'); if (!f.saved) show({ route: decision.route, codes: CA.retainedWarningCodes(store.warningContext().retainedWarnings), technical: true, error: f.error }); return f; });
  return { kept, decision, saving };
}

test(pn(21, 'B19 Akutpfad: Anzeige vor Speicherung; Anzeige auch ohne Sperre, bei gehaltener Sperre und Schreibfehler; Warnung bleibt aktiv, technischer Zusatz'), async () => {
  for (const mode of ['ok', 'writeFail', 'noLock', 'held', 'readFail']) {
    const w = world();
    const s = w.open(KA, 0, mode === 'noLock' ? { coordinator: null } : {}); s.load();
    if (mode === 'writeFail') w.storage.writeFail = 'quota';
    if (mode === 'readFail') w.storage.readFail = true;
    const release = mode === 'held' ? w.lock.hold(s.lockName) : null;
    const log = []; const shown = [];
    const d = w.cap.createWarningDraft(ctxOf(s)).draft;
    const { decision, saving } = await acutePath({ cap: w.cap, store: s, ctx: ctxOf(s), draft: d, field: 'emergencySigns', log, show: (x) => shown.push(x) });
    assert.deepEqual(log.slice(0, 5), ['capture', 'volatile', 'core', 'display', 'persist:start'], mode);
    assert.equal(shown[0].route, 'EMERGENCY_NOW', mode); assert.deepEqual(shown[0].codes, ['EMERGENCY_REPORTED'], mode);
    assert.equal(decision.allowed, false, mode);
    if (release) { await new Promise((r) => setTimeout(r, 5)); assert.equal(log.includes('persist:end'), false, 'Speichern wartet, Anzeige nicht'); release(); }
    const f = await saving;
    assert.equal(f.saved, mode === 'ok' || mode === 'held', mode);
    if (!f.saved) { assert.equal(shown.at(-1).technical, true, mode); assert.equal(shown.at(-1).route, 'EMERGENCY_NOW', mode); }
    assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED'], `${mode}: Warnung bleibt aktiv`);
  }
});

test(pn(22, 'B19 Akutpfad im Check-Entwurf ohne Profil/Login-Voraussetzung: flüchtige Übernahme synchron, kein Schreiben durch retainEvent'), async () => {
  const w = world(); const s = w.open('guest', 0); s.load();
  const d = w.cap.createCheckDraft({ ...ctxOf(s), action: 'generate', profile: null }).draft;
  const before = w.storage.writes;
  const a = w.cap.answerCheckField(d, 'urgentSigns', 'yes', ctxOf(s));
  const r = s.retainEvent(a.warningEvent);
  assert.equal(r.retained, true); assert.equal(w.storage.writes, before, 'retainEvent schreibt nie');
  assert.deepEqual(codesOf(s), ['URGENT_REPORTED']); assert.equal(s.status().dirty, true);
  assert.equal(CA.evaluateClientAction({ entryPoint: 'session.start', ...s.warningContext(), nowMs: T0 }).allowed, false);
});

// ------------------------------------------------------------------------------------------------------------------
// Integrität (§10)
// ------------------------------------------------------------------------------------------------------------------

test(pn(23, 'I1 validBody: gespeicherter Check ohne Bindung an das gespeicherte Profil → corrupt (nie still übernommen)'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  await s.commitCheck(check(w.cap, s, P).result);
  for (const mut of [(b) => { b.checks.generate.safetyRevision = 7; }, (b) => { b.checks.generate.profileId = 'profile-fremd'; }, (b) => { b.profile = null; }]) {
    const env = stored(w); mut(env.body); env.integrity = integrityOf(KA, env.localRevision, env.body);
    const ww = world(); ww.storage.data.set(KEYA, JSON.stringify(env));
    const x = ww.open(); assert.equal(x.load().status.load, SC.CORRUPT); assert.equal(x.status().readOnly, true);
  }
  const ok = w.open(); assert.equal(ok.load().status.load, SC.LOADED, 'positive Kontrolle');
});

test(pn(24, 'I2 Check mit akuter Angabe ohne Warnereignis: Warnung über Core-Aufbewahrung gesichert; überlebt Ersetzung und Profiländerung'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  const c = check(w.cap, s, P, { newPainOrAcuteIllness: 'yes' });
  const noEvent = structuredClone(c.result); delete noEvent.warningEvent;
  assert.equal((await s.commitCheck(noEvent)).adopted, true);
  assert.deepEqual(codesOf(s), ['ACUTE_STOP']);
  await s.commitCheck(check(w.cap, s, P).result);
  const P2 = profile(w.cap, s, P, { 'answers.pregnancy': 'unknown' }); await s.commitProfile(P2.result);
  assert.deepEqual(stored(w).body.checks, {});
  const n = w.open(); n.load(); assert.deepEqual(codesOf(n), ['ACUTE_STOP']);
  // abgelehnte Übernahme (fremdes Konto im Ergebnis) übernimmt keine Warnung aus dem Check
  const foreign = structuredClone(noEvent); foreign.accountKey = KB;
  const m = w.open(); m.load(); const len = m.warningContext().retainedWarnings.length;
  assert.deepEqual((await m.commitCheck(foreign)).errors, [SC.ACCOUNT_MISMATCH]);
  assert.equal(m.warningContext().retainedWarnings.length, len);
});

test(pn(25, 'I3 Obergrenze: alle Codes und der Hinweis auf eine unlesbare Quelle bleiben – auch nach Neuladen in neuer Instanz'), async () => {
  const w = world(); const s = w.open(); s.load();
  const bound = w.cap.warningEventOf({ kind: 'azm_safety_check_draft', accountKey: KA, contextGeneration: 0, checkId: 'fxu1', reportedYes: ['emergencySigns', 7] });
  s.retainEvent(bound);
  for (let i = 0; i < 70; i++) s.retainEvent(ev(w.cap, s, i % 2 ? 'newPainOrAcuteIllness' : 'urgentSigns'));
  await s.flush();
  const list = s.warningContext().retainedWarnings;
  assert.ok(list.length <= CA.RETAINED_WARNINGS_MAX);
  assert.ok(list.some((x) => x.unreadable === true), 'Hinweis bleibt');
  assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED', 'URGENT_REPORTED', 'ACUTE_STOP']);
  const n = w.open(); n.load();
  assert.equal(n.status().technicalError, true); assert.equal(n.warningContext().sourceReadError, true);
  assert.deepEqual(codesOf(n), ['EMERGENCY_REPORTED', 'URGENT_REPORTED', 'ACUTE_STOP']);
  // mergeRetainedLists: Vereinigung entfernt nie, verändert Eingaben nicht
  const a = structuredClone(list.slice(0, 10)); const b = structuredClone(list.slice(5, 20));
  const ac = JSON.stringify(a); const bc = JSON.stringify(b);
  const m = mergeRetainedLists(CORE, a, b, T0);
  assert.equal(JSON.stringify(a), ac); assert.equal(JSON.stringify(b), bc);
  assert.equal(m.list.length, 20);
  assert.deepEqual(mergeRetainedLists(CORE, a, [], T0).list, a);
  assert.equal(mergeRetainedLists(CORE, 'kaputt', [], T0).technicalError, true);
});

test(pn(26, 'Eingaben unverändert: Ereignisse, Ergebnisse und Entwürfe werden weder bei Erfolg noch bei Fehlern verändert; Rückgaben eingefroren'), async () => {
  const w = world(); const s = w.open(); s.load();
  const e = ev(w.cap, s); const ec = JSON.stringify(e);
  const p = profile(w.cap, s); const pc = JSON.stringify(p.result); const dc = JSON.stringify(p.draft);
  w.storage.writeFail = 'other';
  const r1 = await s.commitProfile(p.result); s.retainEvent(e); await s.flush();
  w.storage.writeFail = null;
  const r2 = await s.commitProfile(p.result);
  assert.equal(r1.adopted, false); assert.equal(r2.adopted, true);
  assert.equal(JSON.stringify(e), ec); assert.equal(JSON.stringify(p.result), pc); assert.equal(JSON.stringify(p.draft), dc);
  for (const x of [r1, r2, s.status(), s.warningContext(), s.snapshot()]) assert.equal(Object.isFrozen(x), true);
  const snap = s.snapshot(); assert.throws(() => { snap.warnings.push(1); });
  assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED']);
});

// ------------------------------------------------------------------------------------------------------------------
// Positive Kontrollen, keine Freigaben, Datenpfad
// ------------------------------------------------------------------------------------------------------------------

test(pn(27, 'Positive Kontrolle: normaler Ablauf Profil → Check → Profiländerung → Neuladen speichert korrekt; flush ohne Änderung schreibt nicht'), async () => {
  const w = world(); const s = w.open(); s.load();
  const P = await withProfile(w, s);
  const c = check(w.cap, s, P); assert.equal(c.reg.ok, true);
  assert.equal((await s.commitCheck(c.result)).adopted, true);
  const P2 = profile(w.cap, s, P, { 'answers.pregnancy': 'unknown' });
  const r = await s.commitProfile(P2.result); assert.equal(r.adopted, true); assert.equal(r.localRevision, 3);
  const wr = w.storage.writes; assert.equal((await s.flush()).nothingToDo, true); assert.equal(w.storage.writes, wr);
  const n = w.open(); n.load();
  assert.equal(n.snapshot().profile.revision, 2); assert.deepEqual(n.snapshot().checks, {});
  assert.equal(n.status().technicalError, false); assert.equal(n.status().persisted, true);
  const c2 = check(w.cap, n, n.snapshot().profile); assert.equal((await n.commitCheck(c2.result)).adopted, true);
  assert.equal(stored(w).localRevision, 4);
});

test(pn(28, 'Keine Freigabe automatischer Trainingsaktionen: auch mit gespeichertem Profil und unauffälligem Check bleibt jede automatische Aktion gesperrt'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  await s.commitCheck(check(w.cap, s, P).result);
  const snap = s.snapshot();
  for (const entryPoint of ['aiplan.apply', 'session.start', 'aiplan.generate']) {
    const g = CA.evaluateClientAction({ entryPoint, retainedWarnings: s.warningContext().retainedWarnings, sourceReadError: false, check: snap.checks.generate, profile: snap.profile, nowMs: T0 });
    assert.equal(g.allowed, false, entryPoint);
  }
  const keys = Object.keys(s).join(' ').toLowerCase();
  for (const x of ['resolve', 'delete', 'remove', 'clear', 'approve', 'release', 'allow']) assert.equal(keys.includes(x), false, x);
});

test(pn(29, 'Datenpfad: Store berührt nur den eigenen Schlüssel; Gast und Konten getrennt; keine Daten anderer Konten gelesen oder geschrieben'), async () => {
  const w = world();
  const g = w.open('guest'); g.load(); g.retainEvent(ev(w.cap, g)); await g.flush();
  const a = w.open(KA); a.load(); await withProfile(w, a); a.retainEvent(ev(w.cap, a, 'urgentSigns')); await a.flush();
  assert.deepEqual([...w.storage.keys].sort(), [storageKeyFor('guest'), KEYA].sort());
  assert.deepEqual(storedCodes(w, 'guest'), ['EMERGENCY_REPORTED']); assert.deepEqual(storedCodes(w, KA), ['URGENT_REPORTED']);
  const raw = w.storage.data.get(KEYA);
  for (const x of ['wellness', 'userAgent', 'email', '"name"', 'note']) assert.equal(raw.includes(x), false, x);
});

// ------------------------------------------------------------------------------------------------------------------
// Nachträge nach dem Mutationslauf (D16, E29): Lücken in der Testabdeckung geschlossen, Code unverändert.
// ------------------------------------------------------------------------------------------------------------------
test(pn(30, 'I2 Rückfall nur im eigenen Konto: Check-Ergebnis eines fremden Kontos ohne Warnereignis übernimmt keine Warnung (leerer Store)'), async () => {
  const w = world(); const s = w.open(); s.load(); const P = await withProfile(w, s);
  const c = check(w.cap, s, P, { emergencySigns: 'yes', newPainOrAcuteIllness: 'yes' });
  const foreign = structuredClone(c.result); delete foreign.warningEvent; foreign.accountKey = KB;
  assert.deepEqual(codesOf(s), []);
  assert.deepEqual((await s.commitCheck(foreign)).errors, [SC.ACCOUNT_MISMATCH]);
  assert.deepEqual(codesOf(s), []); assert.equal(s.warningContext().retainedWarnings.length, 0);
  await s.flush(); assert.deepEqual(storedCodes(w), []); assert.equal(w.storage.data.has(storageKeyFor(KB)), false);
});

test(pn(31, 'B11/B17 Unlesbares Ereignis: technischer Platzhalter trägt die checkId des Ereignisses; zweites unlesbares Ereignis einer anderen Quelle bekommt eigenen Platzhalter'), async () => {
  const w = world(); const s = w.open(); s.load();
  const e1 = w.cap.warningEventOf({ kind: 'azm_safety_check_draft', accountKey: KA, contextGeneration: 0, checkId: 'fxu1', reportedYes: ['emergencySigns', 7] });
  const e2 = w.cap.warningEventOf({ kind: 'azm_safety_check_draft', accountKey: KA, contextGeneration: 0, checkId: 'fxu2', reportedYes: ['urgentSigns', 9] });
  assert.equal(e1.unreadable, true); assert.equal(e2.unreadable, true);
  s.retainEvent(e1); s.retainEvent(e2); await s.flush();
  for (const list of [s.warningContext().retainedWarnings, stored(w).body.warnings]) {
    const ph = list.filter((x) => x.unreadable === true).map((x) => x.checkId).sort();
    assert.deepEqual(ph, ['fxu1', 'fxu2']);
  }
  assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED', 'URGENT_REPORTED']);
});
