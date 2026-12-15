// P0.1c.2.1 – lokaler Safety-Store (js/safety-local-store.js). ISOLIERTE Vertragstests mit injiziertem Speicher-Adapter;
// P0.1c.2.2: an den gehärteten Vertrag angepasst (flüchtige Übernahme + flush unter Sperre, asynchrone Übernahmen,
// Entwurfsregister). Absicht und Erwartungen der Tests bleiben unverändert, sofern nicht im Bericht anders begründet.
// KEIN Test der echten App-Einbindung (der Store ist in dieser Phase nicht eingebunden). Ausschließlich synthetische Daten.
import { test } from 'node:test';
import { repoFlag } from './setup/release-profile.mjs';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import * as contracts from '../js/core/contracts.js';
import * as policy from '../js/core/policy.js';
import * as legacy from '../js/core/legacy.js';
import * as safety from '../js/core/safety.js';
import * as CA from '../js/core/client-adapter.js';
import * as BUNDLE from '../js/azm-safety-core.browser.generated.js';
import { createSafetyCapture, canonicalJson } from '../js/safety-capture.js';
import { createSafetyLocalStore, contextKeyFor, storageKeyFor, isContextKey, STORE_CODES as SC, STORE_KEY_PREFIX, PROCESSED_MAX, integrityOf, STORE_KIND } from '../js/safety-local-store.js';

const CORE = Object.freeze({ ...contracts, ...policy, ...legacy, ...safety, ...CA });
const pn = (nr, text) => `[P01C21-S${String(nr).padStart(2, '0')}] ${text}`;
const T0 = Date.UTC(2026, 11, 12, 10, 0, 0);
const WF = contracts.CHECK_WARNING_FIELDS;
const KA = 'user:synthetic-a';
const KB = 'user:synthetic-b';

/** Speicher-Attrappe (wie localStorage: getItem/setItem). fail: null | 'quota' | 'security' | 'other' | 'silent' | 'readthrow'. */
function memStorage(init = {}) {
  const data = new Map(Object.entries(init));
  const s = { data, writes: 0, fail: /** @type {string|null} */ (null),
    getItem(k) { if (s.fail === 'readthrow') { const e = new Error('blocked'); e.name = 'SecurityError'; throw e; } return data.has(k) ? data.get(k) : null; },
    setItem(k, v) {
      s.writes++;
      if (s.fail === 'quota') { const e = new Error('voll'); e.name = 'QuotaExceededError'; throw e; }
      if (s.fail === 'security') { const e = new Error('verboten'); e.name = 'SecurityError'; throw e; }
      if (s.fail === 'other') throw new Error('kaputt');
      if (s.fail === 'silent') return;
      data.set(k, String(v));
    } };
  return s;
}
/** In-Prozess-Sperre (nur Test, wie Web Locks 'exclusive': FIFO je Name). */
export function mutexCoordinator() {
  const tails = new Map();
  return { kind: 'test-mutex', request(name, fn) {
    const run = (tails.get(name) || Promise.resolve()).then(() => fn());
    tails.set(name, run.catch(() => {}));
    return run;
  } };
}
function world(start = T0) {
  const clock = { t: start };
  let n = 0;
  const raw = createSafetyCapture(CORE, { now: () => clock.t, newId: () => `fx${++n}` });
  const storage = memStorage();
  const coordinator = mutexCoordinator();
  const stores = [];
  const open = (contextKey, generation = 0, st = storage, core = CORE) => { const s = createSafetyLocalStore(core, { storage: st, now: () => clock.t, contextKey, generation, coordinator }); stores.push(s); return s; };
  // P0.1c.2.2: Wie im Integrationsvertrag registriert die „App“ jeden neuen Profil-/Check-Entwurf bei der offenen Instanz.
  const reg = (r) => { if (r && r.ok) for (const s of stores) if (s.contextKey === r.draft.accountKey && s.generation === r.draft.contextGeneration && !s.status().closed) s.registerDraft(r.draft); return r; };
  const cap = { ...raw, createProfileDraft: (p) => reg(raw.createProfileDraft(p)), createCheckDraft: (p) => reg(raw.createCheckDraft(p)) };
  return { clock, cap, storage, open, coordinator };
}
/** Warnereignis flüchtig übernehmen und danach speichern (Reihenfolge laut Akutpfad). */
async function keep(s, ev) { const r = s.retainEvent(ev); const f = await s.flush(); return { ...r, saved: f.saved, saveError: f.error ?? null }; }
const ctxOf = (store) => ({ accountKey: store.contextKey, generation: store.generation });
function newProfile(cap, ctx, base = null, over = {}) {
  let d = cap.createProfileDraft({ ...ctx, ...(base ? { baseProfile: base } : {}) }).draft;
  const keys = base ? Object.keys(over) : cap.REQUIRED_PROFILE_KEYS;
  for (const k of keys) d = cap.selectProfileAnswer(d, k, over[k] ?? (k === 'ageBand' ? 'adult_18_64' : 'no')).draft;
  for (const [k, v] of Object.entries(over)) if (!keys.includes(k)) d = cap.selectProfileAnswer(d, k, v).draft;
  return { draft: d, result: cap.confirmProfileDraft(d, { ...ctx, ...(base ? { currentProfile: base } : {}) }) };
}
function confirmedCheck(cap, ctx, P, values = {}, action = 'generate') {
  let d = cap.createCheckDraft({ ...ctx, action, profile: P }).draft;
  for (const f of WF) d = cap.answerCheckField(d, f, values[f] ?? 'no', ctx).draft;
  d = cap.setCheckWellness(d, 'sleep', 'poor').draft ?? d;
  return cap.confirmCheckDraft(d, { ...ctx, currentProfile: P });
}
const emergencyEvent = (cap, ctx, field = 'emergencySigns') => cap.answerCheckField(cap.createWarningDraft(ctx).draft, field, 'yes', ctx).warningEvent;
const codesOf = (store) => CA.retainedWarningCodes(store.warningContext().retainedWarnings);

// ------------------------------------------------------------------------------------------------------------------
// Kontext und Schlüssel
// ------------------------------------------------------------------------------------------------------------------

test(pn(1, 'Kontextschlüssel: Gast/Konto strikt getrennt, eigener versionierter Präfix (nicht jabbynator.*), Ungültiges abgelehnt'), async () => {
  assert.equal(contextKeyFor({ kind: 'guest' }), 'guest');
  assert.equal(contextKeyFor({ kind: 'user', userId: 'a1b2-c3' }), 'user:a1b2-c3');
  for (const bad of [null, {}, { kind: 'user' }, { kind: 'user', userId: '' }, { kind: 'user', userId: 'x'.repeat(65) }, { kind: 'user', userId: 'a/b' }, { kind: 'admin' }, { kind: 'guest', userId: 'x' }.kind === 'guest' ? { kind: 'Guest' } : null])
    assert.equal(contextKeyFor(bad), null);
  assert.equal(storageKeyFor('guest'), `${STORE_KEY_PREFIX}guest`);
  assert.equal(storageKeyFor('user:abc'), 'azm.safety.v1.user:abc');
  assert.equal(storageKeyFor('user:'), null); assert.equal(storageKeyFor('jabbynator.v1'), null);
  assert.equal(STORE_KEY_PREFIX.startsWith('jabbynator'), false);
  assert.notEqual(storageKeyFor('guest'), storageKeyFor('user:guest'));
  assert.equal(isContextKey('guest'), true); assert.equal(isContextKey('user:x y'), false);
  const { open } = world();
  assert.throws(() => open('jemand'), /Benutzerkontext/); assert.throws(() => open(KA, -1), /generation/i);
  assert.throws(() => createSafetyLocalStore({}, { storage: memStorage(), now: () => T0, contextKey: KA, generation: 0 }), /unvollständig/);
  assert.throws(() => createSafetyLocalStore(CORE, { storage: {}, now: () => T0, contextKey: KA, generation: 0 }), /storage/);
});

// ------------------------------------------------------------------------------------------------------------------
// Laden, Speichern, Fehler
// ------------------------------------------------------------------------------------------------------------------

test(pn(2, 'Erstes Laden (leer), Speichern und erneutes Laden: Warnung, Revision, Status „gespeichert“ nur nach Schreiben'), async () => {
  const { cap, open, storage } = world();
  const s = open(KA);
  assert.equal(s.load().status.load, SC.EMPTY);
  assert.equal(s.status().persisted, false); assert.equal(s.status().technicalError, false);
  assert.equal(storage.writes, 0, 'Laden schreibt nie');
  const r = await keep(s, emergencyEvent(cap, ctxOf(s)));
  assert.equal(r.ok, true); assert.equal(r.retained, true); assert.equal(r.saved, true);
  assert.equal(s.status().persisted, true); assert.equal(s.status().localRevision, 1);
  const env = JSON.parse(storage.data.get('azm.safety.v1.user:synthetic-a'));
  assert.equal(env.kind, STORE_KIND); assert.equal(env.storeVersion, 1); assert.equal(env.contextKey, KA); assert.equal(env.localRevision, 1);
  assert.deepEqual(env.integrity, integrityOf(KA, 1, env.body));
  const s2 = open(KA, 0);
  assert.equal(s2.load().status.load, SC.LOADED);
  assert.deepEqual(codesOf(s2), ['EMERGENCY_REPORTED']); assert.equal(s2.status().localRevision, 1);
  assert.equal(CA.localWarningState([], s2.warningContext().retainedWarnings).route, 'EMERGENCY_NOW');
});

test(pn(3, 'Profil + Check übernehmen und neu laden; gespeicherter Check ohne wellness (Datensparsamkeit); Revisionen stimmen'), async () => {
  const { cap, open, storage } = world();
  const s = open(KA); s.load();
  const p1 = newProfile(cap, ctxOf(s)).result;
  const cp = await s.commitProfile(p1);
  assert.equal(cp.ok, true); assert.equal(cp.adopted, true); assert.equal(cp.saved, true); assert.equal(cp.newConfirmation, true); assert.equal(cp.authoritative, false);
  const c = confirmedCheck(cap, ctxOf(s), p1.profile);
  assert.equal(c.ok, true); assert.ok(c.check.wellness);
  const cc = await s.commitCheck(c);
  assert.equal(cc.ok, true, JSON.stringify(cc.errors)); assert.equal(cc.saved, true);
  const raw = storage.data.get(s.storageKey);
  assert.equal(raw.includes('wellness'), false); assert.equal(raw.includes('poor'), false);
  const s2 = open(KA); s2.load();
  const snap = s2.snapshot();
  assert.equal(canonicalJson(snap.profile), canonicalJson(p1.profile));
  assert.equal(snap.checks.generate.checkId, c.check.checkId); assert.equal(snap.checks.generate.wellness, undefined);
  assert.equal(contracts.validateSafetyCheck(snap.checks.generate).ok, true);
  assert.equal(s2.status().localRevision, 2);
});

test(pn(4, 'Beschädigtes JSON: corrupt + readOnly + technischer Fehler; nie überschrieben; neue Warnung nur im Speicher, nie „gespeichert“'), async () => {
  const { cap, open, storage } = world();
  storage.data.set('azm.safety.v1.user:synthetic-a', '{kaputt');
  const s = open(KA);
  const l = s.load();
  assert.equal(l.ok, false); assert.equal(l.status.load, SC.CORRUPT); assert.equal(l.status.readOnly, true); assert.equal(l.status.technicalError, true);
  assert.equal(s.warningContext().sourceReadError, true);
  const r = await keep(s, emergencyEvent(cap, ctxOf(s)));
  assert.equal(r.retained, true); assert.equal(r.saved, false); assert.equal(r.saveError, SC.READ_ONLY);
  assert.equal(storage.data.get('azm.safety.v1.user:synthetic-a'), '{kaputt'); assert.equal(storage.writes, 0);
  assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED']); assert.equal(s.status().dirty, true); assert.equal(s.status().persisted, false);
  const g = CA.evaluateClientAction({ entryPoint: 'aiplan.apply', retainedWarnings: s.warningContext().retainedWarnings, sourceReadError: s.warningContext().sourceReadError, nowMs: T0 });
  assert.equal(g.allowed, false); assert.equal(g.route, 'EMERGENCY_NOW');
  const P = newProfile(cap, ctxOf(s)).result;
  assert.deepEqual((await s.commitProfile(P)).errors, [SC.READ_ONLY]);
});

test(pn(5, 'Falsche Schema-Version (z. B. neuere App): wrong_version, readOnly, lesbare Warnungen übernommen, nichts überschrieben'), async () => {
  const { cap, open, storage } = world();
  const a = open(KA); a.load(); await keep(a, emergencyEvent(cap, ctxOf(a), 'urgentSigns'));
  const env = JSON.parse(storage.data.get(a.storageKey)); env.storeVersion = 2;
  const raw = JSON.stringify(env); storage.data.set(a.storageKey, raw);
  const s = open(KA); const l = s.load();
  assert.equal(l.status.load, SC.WRONG_VERSION); assert.equal(l.status.readOnly, true); assert.equal(l.status.technicalError, true);
  assert.deepEqual(codesOf(s), ['URGENT_REPORTED']);
  assert.equal(s.warningContext().retainedWarnings.at(-1).unreadable, true);
  await keep(s, emergencyEvent(cap, ctxOf(s)));
  assert.equal(storage.data.get(a.storageKey), raw);
});

test(pn(6, 'Falscher Benutzerkontext im Speicherstand (Stand von A unter dem Schlüssel von B): wrong_context, KEINE fremden Warnungen sichtbar'), async () => {
  const { cap, open, storage } = world();
  const a = open(KA); a.load(); await keep(a, emergencyEvent(cap, ctxOf(a)));
  storage.data.set(storageKeyFor(KB), storage.data.get(a.storageKey));
  const b = open(KB, 1); const l = b.load();
  assert.equal(l.status.load, SC.WRONG_CONTEXT); assert.equal(l.status.readOnly, true);
  assert.deepEqual(codesOf(b), [], 'keine Warnung von A in B');
  assert.equal(b.warningContext().retainedWarnings.length, 1); assert.equal(b.warningContext().retainedWarnings[0].unreadable, true);
  assert.equal(b.warningContext().sourceReadError, true);
  assert.equal(JSON.stringify(b.snapshot()).includes(a.snapshot().warnings[0].checkId), false);
});

test(pn(7, 'Integrität/Struktur verletzt (Inhalt nachträglich geändert, ungültiges Profil): corrupt, lesbare Warnungen bleiben, Löschversuch über Inhalt wirkt nicht'), async () => {
  const { cap, open, storage } = world();
  const a = open(KA); a.load(); await keep(a, emergencyEvent(cap, ctxOf(a)));
  // „Auflösung“ per Bearbeitung: Warnung entfernen, Integrität nicht angepasst
  const env = JSON.parse(storage.data.get(a.storageKey));
  const tampered = structuredClone(env); tampered.body.warnings = [];
  storage.data.set(a.storageKey, JSON.stringify(tampered));
  const s = open(KA); assert.equal(s.load().status.load, SC.CORRUPT);
  assert.equal(s.warningContext().sourceReadError, true);
  // Ungültiges Profil bei passender Integrität (absichtlich neu berechnet): Struktur → corrupt, Warnungen bleiben
  const bad = structuredClone(env); bad.body.profile = { id: 'x' }; bad.integrity = integrityOf(KA, bad.localRevision, bad.body);
  storage.data.set(a.storageKey, JSON.stringify(bad));
  const s2 = open(KA); assert.equal(s2.load().status.load, SC.CORRUPT);
  assert.deepEqual(codesOf(s2), ['EMERGENCY_REPORTED']);
  // Hinweis: die Integritätsangabe ist nicht kryptografisch – wer sie neu berechnet, kann den Stand ändern (dokumentiert).
});

test(pn(8, 'Speicher nicht verfügbar (getItem wirft SecurityError): unavailable, technischer Fehler, nie „gesund“'), async () => {
  const { open, storage } = world();
  storage.fail = 'readthrow';
  const s = open(KA); const l = s.load();
  assert.equal(l.status.load, SC.UNAVAILABLE); assert.equal(l.status.technicalError, true);
  assert.equal(s.warningContext().sourceReadError, true);
  const g = CA.evaluateClientAction({ entryPoint: 'aiplan.apply', ...s.warningContext(), nowMs: T0 });
  assert.equal(g.allowed, false); assert.ok(g.reasonCodes.includes('CORE_INTERNAL_ERROR'));
});

test(pn(9, 'QuotaExceededError beim Schreiben: Warnung bleibt im Speicher, saved:false, dirty; späteres flush() speichert'), async () => {
  const { cap, open, storage } = world();
  const s = open(KA); s.load();
  storage.fail = 'quota';
  const r = await keep(s, emergencyEvent(cap, ctxOf(s)));
  assert.equal(r.retained, true); assert.equal(r.saved, false); assert.equal(r.saveError, SC.QUOTA_EXCEEDED);
  assert.equal(s.status().dirty, true); assert.equal(s.status().persisted, false); assert.equal(s.status().lastSaveError, SC.QUOTA_EXCEEDED);
  assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED']);
  assert.equal(storage.data.size, 0);
  storage.fail = null;
  const f = (await s.flush());
  assert.equal(f.saved, true); assert.equal(s.status().dirty, false);
  const s2 = open(KA); s2.load(); assert.deepEqual(codesOf(s2), ['EMERGENCY_REPORTED']);
  assert.equal((await s.flush()).nothingToDo, true);
});

test(pn(10, 'SecurityError / sonstiger Schreibfehler / stilles Nicht-Schreiben: nie saved:true (WRITE_UNVERIFIED per Zurücklesen)'), async () => {
  for (const [mode, code] of [['security', SC.SECURITY_ERROR], ['other', SC.WRITE_FAILED], ['silent', SC.WRITE_UNVERIFIED]]) {
    const { cap, open, storage } = world();
    const s = open(KA); s.load();
    storage.fail = mode;
    const r = await keep(s, emergencyEvent(cap, ctxOf(s)));
    assert.equal(r.saved, false, mode); assert.equal(r.saveError, code, mode);
    assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED'], mode);
    assert.equal(s.status().localRevision, mode === 'silent' ? null : 0, mode); // unverifiziert → Ausgangsstand unbekannt
  }
});

test(pn(11, 'Atomare Übernahme: Profil/Check bei Schreibfehler NICHT übernommen (Zustand und Speicher unverändert); erneuter Versuch klappt'), async () => {
  const { cap, open, storage } = world();
  const s = open(KA); s.load();
  const p1 = newProfile(cap, ctxOf(s)).result;
  storage.fail = 'quota';
  const r = await s.commitProfile(p1);
  assert.equal(r.ok, false); assert.deepEqual(r.errors, [SC.SAVE_FAILED]); assert.equal(r.adopted, false); assert.equal(r.saveError, SC.QUOTA_EXCEEDED);
  assert.equal(s.snapshot().profile, null); assert.equal(storage.data.size, 0);
  storage.fail = null;
  assert.equal((await s.commitProfile(p1)).adopted, true);
  const c = confirmedCheck(cap, ctxOf(s), p1.profile, { urgentSigns: 'yes' });
  storage.fail = 'other';
  const rc = await s.commitCheck(c);
  assert.equal(rc.adopted, false); assert.deepEqual(s.snapshot().checks, {});
  assert.deepEqual(codesOf(s), ['URGENT_REPORTED'], 'Warnung des Checks bleibt im Speicher, auch wenn der Check nicht übernommen wurde');
  storage.fail = null;
  assert.equal((await s.commitCheck(c)).adopted, true);
});

// ------------------------------------------------------------------------------------------------------------------
// Kontotrennung
// ------------------------------------------------------------------------------------------------------------------

test(pn(12, 'Konto A/B auf demselben Gerät: B sieht nichts von A, fremdes Ereignis abgelehnt, A-Schlüssel unberührt'), async () => {
  const { cap, open, storage } = world();
  const a = open(KA, 0); a.load();
  const evA = emergencyEvent(cap, ctxOf(a));
  await keep(a, evA);
  const rawA = storage.data.get(a.storageKey);
  a.close();
  const b = open(KB, 1); b.load();
  assert.deepEqual(codesOf(b), []); assert.equal(b.status().technicalError, false);
  const r = await keep(b, evA);
  assert.equal(r.ok, false); assert.deepEqual(r.errors, ['ACCOUNT_MISMATCH']);
  assert.equal(storage.data.has(b.storageKey), false); assert.equal(storage.data.get(a.storageKey), rawA);
  const pA = newProfile(cap, { accountKey: KA, generation: 0 }).result;
  assert.deepEqual((await b.commitProfile(pA)).errors, [SC.ACCOUNT_MISMATCH]);
});

test(pn(13, 'Gast → Login: keine automatische Übernahme von Gast-Sicherheitsdaten; Gastschlüssel bleibt; Login → Gast ebenso getrennt'), async () => {
  const { cap, open, storage } = world();
  const g = open('guest', 0); g.load();
  await keep(g, emergencyEvent(cap, ctxOf(g)));
  const rawG = storage.data.get(g.storageKey);
  g.close();
  const u = open(KA, 1); u.load();
  assert.deepEqual(codesOf(u), []); assert.equal(storage.data.get(g.storageKey), rawG);
  await keep(u, emergencyEvent(cap, ctxOf(u), 'urgentSigns')); u.close();
  const g2 = open('guest', 2); g2.load();
  assert.deepEqual(codesOf(g2), ['EMERGENCY_REPORTED']);
  assert.deepEqual([...storage.data.keys()].sort(), ['azm.safety.v1.guest', 'azm.safety.v1.user:synthetic-a']);
});

test(pn(14, 'Alter Callback nach Wechsel: geschlossener Store übernimmt keine Bestätigungen mehr, bewahrt aber das VOR dem Wechsel erfasste Ereignis in SEINEM Kontext'), async () => {
  const { cap, open, storage } = world();
  const a = open(KA, 0); a.load();
  const P = newProfile(cap, ctxOf(a)).result; await a.commitProfile(P);
  // Vor dem Wechsel erfasst, Speichern noch ausstehend:
  const d = cap.createCheckDraft({ ...ctxOf(a), action: 'generate', profile: P.profile }).draft;
  const pending = cap.answerCheckField(d, 'emergencySigns', 'yes', ctxOf(a));
  let full = pending.draft; for (const f of WF) full = cap.answerCheckField(full, f, f === 'emergencySigns' ? 'yes' : 'no', ctxOf(a)).draft;
  const confirmedBefore = cap.confirmCheckDraft(full, { ...ctxOf(a), currentProfile: P.profile });
  a.close();
  const b = open(KB, 1); b.load();
  // veraltete Eingabe nach dem Wechsel (aktueller Kontext B) → kein Ereignis
  assert.equal(cap.answerCheckField(pending.draft, 'urgentSigns', 'yes', ctxOf(b)).warningEvent, null);
  // ausstehende Übernahme einer Bestätigung im alten Store → abgelehnt; die Warnung bleibt trotzdem in A
  const late = await a.commitCheck(confirmedBefore);
  assert.deepEqual(late.errors, [SC.STORE_CLOSED]); assert.equal(late.warning.retained, true);
  assert.equal((await keep(a, pending.warningEvent)).ok, true);
  const a2 = open(KA, 2); a2.load();
  assert.deepEqual(codesOf(a2), ['EMERGENCY_REPORTED']); assert.deepEqual(a2.snapshot().checks, {});
  assert.deepEqual(codesOf(b), []); assert.equal(storage.data.has(b.storageKey), false);
});

test(pn(15, 'Ab- und erneute Anmeldung: neue Generation lädt eigene Warnungen; Ergebnisse der alten Generation → CONTEXT_STALE'), async () => {
  const { cap, open } = world();
  const a = open(KA, 0); a.load();
  await keep(a, emergencyEvent(cap, ctxOf(a), 'urgentSigns'));
  const old = newProfile(cap, ctxOf(a)).result;
  a.close();
  const a2 = open(KA, 3); a2.load();
  assert.deepEqual(codesOf(a2), ['URGENT_REPORTED']);
  assert.deepEqual((await a2.commitProfile(old)).errors, [SC.CONTEXT_STALE]);
  // keine automatische Löschung beim Abmelden: close() entfernt nichts
  assert.equal(a.close().closed, true); assert.deepEqual(codesOf(a), ['URGENT_REPORTED']);
});

// ------------------------------------------------------------------------------------------------------------------
// Revision und Idempotenz
// ------------------------------------------------------------------------------------------------------------------

test(pn(16, 'Idempotenz Profil: wiederholte Übernahme, derselbe offene Entwurf erneut bestätigt, changed:false → keine zweite Speicherung/Revision'), async () => {
  const { cap, open, storage } = world();
  const s = open(KA); s.load();
  const { draft, result } = newProfile(cap, ctxOf(s));
  assert.equal((await s.commitProfile(result)).adopted, true);
  const w = storage.writes; const rev = s.status().localRevision;
  assert.deepEqual((await s.commitProfile(result)).errors, [SC.ALREADY_PROCESSED]);
  const again = cap.confirmProfileDraft(draft, ctxOf(s)); // derselbe offene Entwurf, zweites Ergebnis
  assert.equal(again.ok, true);
  assert.deepEqual((await s.commitProfile(again)).errors, [SC.ALREADY_PROCESSED]);
  const P = s.snapshot().profile;
  const nochange = newProfile(cap, ctxOf(s), P, { 'answers.pregnancy': 'no' }).result;
  assert.equal(nochange.changed, false);
  const nc = await s.commitProfile(nochange);
  assert.equal(nc.ok, true); assert.equal(nc.adopted, false); assert.equal(nc.newConfirmation, false); assert.equal(nc.saved, false);
  assert.equal(storage.writes, w); assert.equal(s.status().localRevision, rev);
  assert.equal(s.snapshot().profile.revision, 1);
});

test(pn(17, 'Revisionen: alter Entwurf / gleiche Revision mit anderem Inhalt → PROFILE_CONFLICT; andere Schlüsselreihenfolge → angenommen'), async () => {
  const { cap, open } = world();
  const s = open(KA); s.load();
  const P1 = newProfile(cap, ctxOf(s)).result; await s.commitProfile(P1);
  const oldDraft = newProfile(cap, ctxOf(s), P1.profile, { 'answers.pregnancy': 'unknown' }).result; // Basis Rev. 1
  const next = newProfile(cap, ctxOf(s), P1.profile, { 'answers.pregnancy': 'yes' }).result;
  assert.equal((await s.commitProfile(next)).adopted, true); // jetzt Rev. 2
  assert.deepEqual((await s.commitProfile(oldDraft)).errors, [SC.PROFILE_CONFLICT]);
  assert.equal(s.snapshot().profile.answers.pregnancy.value, 'yes');
  // gleiche Revision, anderer Inhalt im Ergebnis (manipuliert)
  const forged = structuredClone(newProfile(cap, ctxOf(s), s.snapshot().profile, { 'answers.pregnancy': 'unknown' }).result);
  forged.baseSnapshot = canonicalJson({ ...s.snapshot().profile, exclusionsConfirmed: true });
  assert.deepEqual((await s.commitProfile(forged)).errors, [SC.PROFILE_CONFLICT]);
  // gleiche Inhalte, andere Schlüsselreihenfolge der Basis
  const reorder = (o) => (Array.isArray(o) ? o.map(reorder) : o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).reverse().map((k) => [k, reorder(o[k])])) : o);
  const ok = newProfile(cap, ctxOf(s), reorder(s.snapshot().profile), { 'answers.pregnancy': 'unknown' }).result;
  assert.equal((await s.commitProfile(ok)).adopted, true); assert.equal(s.snapshot().profile.revision, 3);
});

test(pn(18, 'Idempotenz Check: doppelte checkId, wiederholte Übernahme; Profilwechsel macht ältere Checks ungebunden; Sessionwechsel'), async () => {
  const { cap, open, storage } = world();
  const s = open(KA); s.load();
  const P1 = newProfile(cap, ctxOf(s)).result; await s.commitProfile(P1);
  const c = confirmedCheck(cap, ctxOf(s), P1.profile);
  assert.equal((await s.commitCheck(c)).adopted, true);
  const w = storage.writes;
  assert.deepEqual((await s.commitCheck(c)).errors, [SC.ALREADY_PROCESSED]); assert.equal(storage.writes, w);
  const dup = structuredClone(confirmedCheck(cap, ctxOf(s), P1.profile)); dup.check.checkId = c.check.checkId;
  assert.deepEqual((await s.commitCheck(dup)).errors, [SC.ALREADY_PROCESSED]);
  // Profil ändert sich → Check zur alten Revision wird entfernt (Warnungen bleiben getrennt)
  const P2 = newProfile(cap, ctxOf(s), P1.profile, { 'answers.pregnancy': 'unknown' }).result;
  await s.commitProfile(P2);
  assert.deepEqual(s.snapshot().checks, {});
  assert.deepEqual((await s.commitCheck(confirmedCheck(cap, ctxOf(s), P1.profile))).errors, [SC.PROFILE_CONFLICT]);
  // Session-gebundener Check: Store prüft die Bindung an das aktuelle Profil; die Session-Bindung prüft confirmCheckDraft.
  const ref = cap.reserveSessionRef();
  let d = cap.createCheckDraft({ ...ctxOf(s), action: 'session_start', profile: P2.profile, sessionRef: ref.sessionRef }).draft;
  for (const f of WF) d = cap.answerCheckField(d, f, 'no', ctxOf(s)).draft;
  assert.ok(cap.confirmCheckDraft(d, { ...ctxOf(s), currentProfile: P2.profile, sessionRef: 'session-andere' }).errors.includes('SESSION_MISMATCH'));
  const okS = cap.confirmCheckDraft(d, { ...ctxOf(s), currentProfile: P2.profile, sessionRef: ref.sessionRef });
  assert.equal((await s.commitCheck(okS)).adopted, true); assert.equal(s.snapshot().checks.session_start.sessionId, ref.sessionRef);
});

test(pn(19, 'Gleiche und verschiedene Warnereignisse: identisches Ereignis → keine zweite Speicherung; verschiedene → beide; Obergrenze über Core'), async () => {
  const { cap, open, storage } = world();
  const s = open(KA); s.load();
  const e = emergencyEvent(cap, ctxOf(s));
  await keep(s, e); const w = storage.writes;
  const again = await keep(s, e);
  assert.equal(again.unchanged, true); assert.equal(again.saved, false); assert.equal(storage.writes, w);
  await keep(s, emergencyEvent(cap, ctxOf(s), 'urgentSigns'));
  assert.equal(s.snapshot().warnings.length, 2);
  for (let i = 0; i < 60; i++) await keep(s, emergencyEvent(cap, ctxOf(s), 'newPainOrAcuteIllness'));
  const list = s.snapshot().warnings;
  assert.ok(list.length <= CA.RETAINED_WARNINGS_MAX);
  assert.deepEqual(codesOf(s), ['EMERGENCY_REPORTED', 'URGENT_REPORTED', 'ACUTE_STOP'].filter((c) => CA.retainedWarningCodes(list).includes(c)));
  assert.ok(codesOf(s).includes('EMERGENCY_REPORTED'), 'Sammeleintrag behält den Notfall');
  // gemerkte IDs begrenzt
  const P = newProfile(cap, ctxOf(s)).result; await s.commitProfile(P);
  for (let i = 0; i < PROCESSED_MAX + 5; i++) await s.commitCheck(confirmedCheck(cap, ctxOf(s), P.profile));
  const env = JSON.parse(storage.data.get(s.storageKey));
  assert.ok(env.body.processed.checks.length <= PROCESSED_MAX); assert.ok(env.body.processed.drafts.length <= PROCESSED_MAX);
});

test(pn(20, 'Keine Auflösung: API ohne resolve/delete/clear; keine Folge von Aufrufen verringert die aufbewahrten Warncodes'), async () => {
  const { cap, open } = world();
  const s = open(KA); s.load();
  const keys = Object.keys(s).join(' ').toLowerCase();
  for (const w of ['resolve', 'delete', 'remove', 'clear', 'reset', 'release', 'approve']) assert.equal(keys.includes(w), false, w);
  await keep(s, emergencyEvent(cap, ctxOf(s)));
  const P = newProfile(cap, ctxOf(s)).result; await s.commitProfile(P);
  await s.commitCheck(confirmedCheck(cap, ctxOf(s), P.profile)); // alles 'no'
  await s.commitProfile(newProfile(cap, ctxOf(s), s.snapshot().profile, { 'answers.pregnancy': 'unknown' }).result);
  await keep(s, { kind: 'azm_safety_warning_event', accountKey: KA, source: { source: 'x', check: { emergencySigns: 'no' } } });
  (await s.flush()); s.close();
  const s2 = open(KA, 1); s2.load();
  assert.deepEqual(codesOf(s2), ['EMERGENCY_REPORTED']);
  // ein Ergebnis mit 'resolved'-Feld hat keine Wirkung
  assert.equal((await keep(s2, { ...emergencyEvent(cap, ctxOf(s2)), resolved: true })).ok, true);
  assert.deepEqual(codesOf(s2), ['EMERGENCY_REPORTED']);
});

test(pn(21, 'Ungebundenes/unlesbares Ereignis: technischer Fehler nur für diese Sitzung (nicht gespeichert, keine fremde Zuordnung); gebundenes unlesbares → Platzhalter gespeichert'), async () => {
  const { cap, open, storage } = world();
  const s = open(KA); s.load();
  const r = await keep(s, new Proxy({}, { get() { throw new Error('p'); } }));
  assert.equal(r.ok, false); assert.equal(s.status().technicalError, true); assert.equal(s.warningContext().sourceReadError, true);
  assert.equal(storage.data.size, 0);
  const bound = cap.warningEventOf({ kind: 'azm_safety_check_draft', accountKey: KA, contextGeneration: 0, reportedYes: ['emergencySigns', 7] });
  const r2 = await keep(s, bound);
  assert.equal(r2.saved, true);
  const s2 = open(KA, 1); s2.load();
  assert.equal(s2.status().technicalError, true); assert.deepEqual(codesOf(s2), ['EMERGENCY_REPORTED']);
});

test(pn(22, 'Ergebnisse unverfälschbar übernommen: Felder authoritative/confirmationKind geprüft; Ergebnis ohne ok/fremde Art → RESULT_INVALID'), async () => {
  const { cap, open } = world();
  const s = open(KA); s.load();
  const P = newProfile(cap, ctxOf(s)).result;
  for (const bad of [null, {}, { ...P, ok: false }, { ...P, authoritative: true }, { ...P, confirmationKind: 'server' }, { ...P, draftId: '' }, { ...P, profile: { id: 'x' } }])
    assert.equal((await s.commitProfile(bad)).adopted, false);
  const c = confirmedCheck(cap, ctxOf(s), P.profile);
  await s.commitProfile(P);
  for (const bad of [{ ...c, check: { ...c.check, confirmed: false } }, { ...c, confirmationKind: 'no_change' }, { ...c, check: { ...c.check, emergencySigns: 'vielleicht' } }])
    assert.deepEqual((await s.commitCheck(bad)).errors, [SC.RESULT_INVALID]);
});

// ------------------------------------------------------------------------------------------------------------------
// Datenpfade (isoliert) und fehlende Einbindung
// ------------------------------------------------------------------------------------------------------------------

test(pn(23, 'Datenpfad (isoliert): nur der eigene Schlüssel wird geschrieben; Umschlag ohne Freitext, wellness, Debug- oder Gerätedaten'), async () => {
  const { cap, open, storage } = world();
  const s = open(KA); s.load();
  const P = newProfile(cap, ctxOf(s)).result; await s.commitProfile(P);
  await s.commitCheck(confirmedCheck(cap, ctxOf(s), P.profile, { urgentSigns: 'yes' }));
  assert.deepEqual([...storage.data.keys()], ['azm.safety.v1.user:synthetic-a']);
  const env = JSON.parse(storage.data.get(s.storageKey));
  assert.deepEqual(Object.keys(env).sort(), ['body', 'contextKey', 'integrity', 'kind', 'localRevision', 'savedAt', 'storeVersion']);
  assert.deepEqual(Object.keys(env.body).sort(), ['checks', 'processed', 'profile', 'warnings']);
  const raw = storage.data.get(s.storageKey);
  for (const w of ['wellness', 'note', 'text', 'userAgent', 'stack', 'debug', 'email', 'name']) assert.equal(raw.includes(`"${w}"`), false, w);
});

test(pn(24, 'Quelltext Store: keine direkten Browser-/Netz-/Cloud-/KI-Zugriffe; importiert nur safety-capture.js; nicht von der App eingebunden'), async () => {
  const root = new URL('../', import.meta.url);
  const src = readFileSync(new URL('js/safety-local-store.js', root), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n');
  assert.deepEqual([...src.matchAll(/^\s*import\s.*from\s+'([^']+)'/gm)].map((m) => m[1]), ['./safety-capture.js']);
  for (const w of ['localStorage', 'sessionStorage', 'indexedDB', 'fetch(', 'XMLHttpRequest', 'supabase', 'functions.invoke', 'window.', 'document.', 'navigator.', 'Date.now', 'Math.random', 'S.state', 'cloud', 'anthropic', 'removeItem', 'clear('])
    assert.equal(code.includes(w), false, w);
  // Keine produktive Datei lädt die neuen Module (auch nicht index.html oder der Service Worker). P0.1c.3a: einzige
  // Ausnahme ist safety-gate.js – nur per dynamischem import() und nur bei eingeschaltetem Entwicklungs-Flag (Standard aus).
  const sg = readFileSync(new URL('js/safety-gate.js', root), 'utf8');
  const sgCode = sg.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n');
  assert.deepEqual([...sgCode.matchAll(/safety-local-store\.js/g)].length, 1);
  assert.match(sg, /import\('\.\/safety-local-store\.js'\)/);
  assert.match(readFileSync(new URL('js/safety-dev-config.js', root), 'utf8'), new RegExp(`export const SAFETY_STORE_INTEGRATION = ${repoFlag('js/safety-dev-config.js', 'SAFETY_STORE_INTEGRATION')};`));
  const prod = readdirSync(new URL('js/', root)).filter((f) => f.endsWith('.js') && !['safety-capture.js', 'safety-local-store.js', 'safety-gate.js'].includes(f));
  for (const f of prod) {
    const t = readFileSync(new URL(`js/${f}`, root), 'utf8');
    assert.equal(/safety-capture|safety-local-store|azm\.safety\./.test(t), false, f);
  }
  // Release 2.0: der erzeugte Release-SW listet alle Module nur zum Vorladen (kein Import, keine Ausführung).
  const swGen = /ERZEUGT von scripts\/build-sw-release\.mjs/.test(readFileSync(new URL('sw.js', root), 'utf8'));
  for (const f of swGen ? ['index.html'] : ['index.html', 'sw.js']) assert.equal(/safety-capture|safety-local-store/.test(readFileSync(new URL(f, root), 'utf8')), false, f);
});

test(pn(25, 'Bündel-Parität: Store mit Browser-Bündel und js/core verhält sich gleich (Laden, Aufbewahren, Übernahme)'), async () => {
  const run = async (core) => {
    const clock = { t: T0 }; let n = 0;
    const cap = createSafetyCapture(core, { now: () => clock.t, newId: () => `fx${++n}` });
    const st = memStorage();
    const s = createSafetyLocalStore(core, { storage: st, now: () => clock.t, contextKey: KA, generation: 0, coordinator: mutexCoordinator() }); s.load();
    await keep(s, cap.answerCheckField(cap.createWarningDraft(ctxOf(s)).draft, 'emergencySigns', 'yes', ctxOf(s)).warningEvent);
    let d = cap.createProfileDraft(ctxOf(s)).draft; s.registerDraft(d);
    for (const k of cap.REQUIRED_PROFILE_KEYS) d = cap.selectProfileAnswer(d, k, k === 'ageBand' ? 'adult_18_64' : 'no').draft;
    await s.commitProfile(cap.confirmProfileDraft(d, ctxOf(s)));
    return [...st.data.values()];
  };
  assert.deepEqual(await run(BUNDLE), await run(CORE));
});
