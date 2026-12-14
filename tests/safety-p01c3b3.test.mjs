// P0.1c.3b.3 – B39 (Core: minimale Aufbewahrung von SAFETY_CHANGED) und B40 (begrenzter Entwurfslebenszyklus) auf
// Core- und Store-Ebene. Gate/UI prüfen die Chromium-Tests (tests/ui/safety-final-hardening.ui.mjs). Nur synthetische Daten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as contracts from '../js/core/contracts.js';
import * as policy from '../js/core/policy.js';
import * as legacy from '../js/core/legacy.js';
import * as safety from '../js/core/safety.js';
import * as CA from '../js/core/client-adapter.js';
import { createSafetyCapture } from '../js/safety-capture.js';
import { createSafetyLocalStore, storageKeyFor } from '../js/safety-local-store.js';

const CORE = Object.freeze({ ...contracts, ...policy, ...legacy, ...safety, ...CA });
const pn = (nr, text) => `[P01C3B3-N${String(nr).padStart(2, '0')}] ${text}`;
const T0 = Date.UTC(2026, 11, 12, 10);
const KA = 'user:synthetic-a';
const KB = 'user:synthetic-b';


function world() {
  let n = 0;
  const clock = { t: T0 };
  const now = () => clock.t;
  const cap = createSafetyCapture(CORE, { now, newId: () => `fx${++n}` });
  const data = new Map();
  const st = { fail: false };
  const storage = { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => { if (st.fail) { const e = new Error('voll'); e.name = 'QuotaExceededError'; throw e; } data.set(k, String(v)); } };
  const tails = new Map();
  const coordinator = { kind: 'test', request: (nm, fn) => { const r = (tails.get(nm) || Promise.resolve()).then(fn); tails.set(nm, r.catch(() => {})); return r; } };
  const open = (key, gen = 1) => createSafetyLocalStore(CORE, { storage, now, contextKey: key, generation: gen, coordinator });
  const ctx = (key, gen = 1) => ({ accountKey: key, generation: gen });
  const ev = (key, f, gen = 1) => cap.answerCheckField(cap.createWarningDraft(ctx(key, gen)).draft, f, 'yes', ctx(key, gen)).warningEvent;
  const raw = (key) => { const r = data.get(storageKeyFor(key)); return r ? JSON.parse(r) : null; };
  return { cap, clock, data, st, open, ctx, ev, raw };
}
const profileDraft = (w, key, gen = 1) => w.cap.createProfileDraft(w.ctx(key, gen)).draft;
const fillProfile = (w, d, sel = {}) => { for (const k of w.cap.REQUIRED_PROFILE_KEYS) d = w.cap.selectProfileAnswer(d, k, sel[k] ?? (k === 'ageBand' ? 'adult_18_64' : 'no')).draft; return d; };
const commitProfile = async (w, s, key, sel = {}) => {
  let d = profileDraft(w, key); assert.equal(s.registerDraft(d).ok, true); d = fillProfile(w, d, sel);
  return s.commitProfile(w.cap.confirmProfileDraft(d, w.ctx(key)));
};

// ------------------------------------------------------------- B39 Core ---------------------------------------------
test(pn(1, 'Core: ohne Option bleibt retainWarnings unverändert (SAFETY_CHANGED wird nicht aufbewahrt)'), () => {
  const src = [{ id: 'fx-c1', check: { schemaVersion: 3, checkId: 'fx-c1', emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'yes' } }];
  const a = CA.retainWarnings([], src, T0).list;
  assert.deepEqual(CA.retainedWarningCodes(a), []);
  assert.deepEqual(CA.retainedClarificationCodes(a), []);
});

test(pn(2, 'Core: mit Option eigener Eintrag „local_unverified_clarification“ nur mit SAFETY_CHANGED; Akutcodes getrennt'), () => {
  const src = [{ id: 'fx-c2', check: { schemaVersion: 3, checkId: 'fx-c2', emergencySigns: 'yes', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'yes' } }];
  const a = CA.retainWarnings([], src, T0, { clarifications: true }).list;
  const clar = a.filter((x) => x.kind === 'local_unverified_clarification');
  assert.equal(clar.length, 1); assert.deepEqual([...clar[0].reasonCodes], ['SAFETY_CHANGED']);
  assert.equal(a.some((x) => x.kind !== 'local_unverified_clarification' && x.reasonCodes.includes('SAFETY_CHANGED')), false);
  assert.deepEqual(CA.retainedClarificationCodes(a), ['SAFETY_CHANGED']);
  assert.ok(CA.retainedWarningCodes(a).includes('EMERGENCY_REPORTED'));
  assert.equal(CA.retainedWarningCodes(a).includes('SAFETY_CHANGED'), false, 'Klärung zählt nicht als Akutwarnung');
});

test(pn(3, 'Core: keine pauschale Aufbewahrung – andere Klärungs-/Integritätscodes werden nie aufbewahrt'), () => {
  assert.deepEqual([...CA.RETAINED_CLARIFICATION_CODES], ['SAFETY_CHANGED']);
  const list = [{ kind: 'local_unverified_clarification', reasonCodes: ['SAFETY_CHANGED', 'SAFETY_MISSING', 'CHECK_MISSING'] }];
  assert.deepEqual(CA.retainedClarificationCodes(list), ['SAFETY_CHANGED']);
});

test(pn(4, 'Core: evaluateClientAction mit retainedClarifications → SAFETY_CHANGED + RETAINED_CLARIFICATION, Route Klärung, nie frei'), () => {
  const list = CA.retainWarnings([], [{ id: 'fx-c4', check: { schemaVersion: 3, checkId: 'fx-c4', emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'yes' } }], T0, { clarifications: true }).list;
  const g = CA.evaluateClientAction({ entryPoint: 'aiplan.apply', nowMs: T0, warningSources: [], retainedWarnings: [], retainedClarifications: list });
  assert.ok(g.reasonCodes.includes('SAFETY_CHANGED')); assert.ok(g.detailCodes.includes('RETAINED_CLARIFICATION'));
  assert.equal(g.allowed, false);
  const g0 = CA.evaluateClientAction({ entryPoint: 'aiplan.apply', nowMs: T0, warningSources: [], retainedWarnings: [] });
  assert.equal(g0.reasonCodes.includes('SAFETY_CHANGED'), false, 'ohne Feld unverändert');
});

test(pn(5, 'Core: Akutwarnung hat Vorrang vor aufbewahrter Klärung (Route)'), () => {
  const list = CA.retainWarnings([], [{ id: 'fx-c5', check: { schemaVersion: 3, checkId: 'fx-c5', emergencySigns: 'yes', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'yes' } }], T0, { clarifications: true }).list;
  const g = CA.evaluateClientAction({ entryPoint: 'aiplan.apply', nowMs: T0, warningSources: [], retainedWarnings: list, retainedClarifications: list });
  assert.equal(g.route, 'EMERGENCY_NOW'); assert.ok(g.reasonCodes.includes('SAFETY_CHANGED'));
});

// ------------------------------------------------------------- B39 Store --------------------------------------------
test(pn(6, 'Store: Klärung „Ja“ wird gespeichert, covers() weist sie nach, Zurücklesen in neuer Instanz'), async () => {
  const w = world(); const s = w.open(KA); s.load();
  const e = w.ev(KA, 'newRestrictionOrHealthChange');
  s.retainEvent(e); assert.equal((await s.flush()).saved, true);
  assert.equal(s.covers(e), true);
  const s2 = w.open(KA); s2.load();
  assert.deepEqual(CA.retainedClarificationCodes(s2.warningContext().retainedWarnings), ['SAFETY_CHANGED']);
  assert.deepEqual(CA.retainedWarningCodes(s2.warningContext().retainedWarnings), [], 'keine Akutwarnung daraus');
});

test(pn(7, 'Store: Kontotrennung – Klärung von A nie bei B'), async () => {
  const w = world(); const a = w.open(KA); a.load(); a.retainEvent(w.ev(KA, 'newRestrictionOrHealthChange')); await a.flush();
  const b = w.open(KB); b.load();
  assert.deepEqual(CA.retainedClarificationCodes(b.warningContext().retainedWarnings), []);
  assert.equal(w.raw(KB), null);
});

test(pn(8, 'Store: keine Auflösung – spätere Profilbestätigung (auch mit „nein“) entfernt die Klärung nicht'), async () => {
  const w = world(); const s = w.open(KA); s.load();
  s.retainEvent(w.ev(KA, 'newRestrictionOrHealthChange')); await s.flush();
  const r = await commitProfile(w, s, KA);
  assert.equal(r.adopted, true);
  assert.deepEqual(CA.retainedClarificationCodes(w.raw(KA).body.warnings), ['SAFETY_CHANGED']);
});

test(pn(9, 'Store: Speicherfehler → nicht gespeichert, flüchtig weiter vorhanden, kein „covers“'), async () => {
  const w = world(); const s = w.open(KA); s.load();
  w.st.fail = true; const e = w.ev(KA, 'newRestrictionOrHealthChange'); s.retainEvent(e);
  const f = await s.flush(); assert.equal(f.saved, false);
  assert.equal(s.covers(e), false);
  assert.deepEqual(CA.retainedClarificationCodes(s.warningContext().retainedWarnings), ['SAFETY_CHANGED']);
});

// ------------------------------------------------------------- B40 Store --------------------------------------------
test(pn(10, 'Register: aufgegebener Entwurf ist nicht bestätigbar, auch nicht erneut registrierbar'), async () => {
  const w = world(); const s = w.open(KA); s.load();
  let d = profileDraft(w, KA); assert.equal(s.registerDraft(d).ok, true);
  assert.equal(s.abandonDraft(d.draftId).ok, true);
  d = fillProfile(w, d);
  const r = await s.commitProfile(w.cap.confirmProfileDraft(d, w.ctx(KA)));
  assert.equal(r.adopted, false); assert.equal(s.snapshot().profile, null);
  assert.equal(s.registerDraft(d).ok, false, 'kein Wiederbeleben');
});

test(pn(11, 'Register: voll → ältester verbrauchter/offener Eintrag wird ausgemustert; Untergrenze schließt ältere Entwürfe aus'), () => {
  const w = world(); const s = w.open(KA); s.load();
  const first = profileDraft(w, KA); assert.equal(s.registerDraft(first).ok, true);
  for (let i = 1; i < 500; i++) { w.clock.t += 1; assert.equal(s.registerDraft(profileDraft(w, KA)).ok, true); }
  assert.equal(s.status().draftRegistry.size, 500);
  w.clock.t += 2000;
  const late = profileDraft(w, KA);
  assert.equal(s.registerDraft(late).ok, true, 'neuer, später angelegter Entwurf geht');
  assert.equal(s.status().draftRegistry.size, 500, 'begrenzt');
  assert.ok(s.status().draftRegistry.retired >= 1);
  const again = s.registerDraft(first);
  assert.equal(again.ok, false); assert.ok(again.errors.includes('DRAFT_RETIRED'), again.errors.join());
});

test(pn(12, 'Register: gleicher Zeitstempel wie ausgemustert → DRAFT_RETIRED (fail-closed, keine Wiederholungslücke)'), () => {
  const w = world(); const s = w.open(KA); s.load();
  for (let i = 0; i < 501; i++) s.registerDraft(profileDraft(w, KA));
  const r = s.registerDraft(profileDraft(w, KA));
  assert.equal(r.ok, false); assert.ok(r.errors.includes('DRAFT_RETIRED'));
});

test(pn(13, 'Register: laufende (processing) Entwürfe werden nie ausgemustert → bei vollem Register DRAFT_LIMIT'), async () => {
  const w = world(); const s = w.open(KA); s.load();
  // Sperre blockieren, damit Bestätigungen „laufend“ bleiben.
  let release; const gate = new Promise((ok) => { release = ok; });
  const w2 = w; const blocked = createSafetyLocalStore(CORE, { storage: { getItem: () => null, setItem: () => {} }, now: () => w2.clock.t, contextKey: KA, generation: 1,
    coordinator: { kind: 'test', request: async (_n, fn) => { await gate; return fn(); } } });
  blocked.load();
  const pending = [];
  for (let i = 0; i < 500; i++) {
    w.clock.t += 1; let d = profileDraft(w, KA); blocked.registerDraft(d); d = fillProfile(w, d);
    pending.push(blocked.commitProfile(w.cap.confirmProfileDraft(d, w.ctx(KA))));
  }
  w.clock.t += 5000;
  const r = blocked.registerDraft(profileDraft(w, KA));
  assert.equal(r.ok, false); assert.ok(r.errors.includes('DRAFT_LIMIT'), r.errors.join());
  release(); await Promise.allSettled(pending);
  assert.ok(s);
});

test(pn(14, 'Register voll: Akutpfad (retainEvent/flush) bleibt unberührt'), async () => {
  const w = world(); const s = w.open(KA); s.load();
  for (let i = 0; i < 501; i++) s.registerDraft(profileDraft(w, KA));
  const e = w.ev(KA, 'emergencySigns'); s.retainEvent(e);
  assert.equal((await s.flush()).saved, true); assert.equal(s.covers(e), true);
  assert.ok(CA.retainedWarningCodes(w.raw(KA).body.warnings).includes('EMERGENCY_REPORTED'));
});

test(pn(15, 'Register: abandonDraft verweigert laufende und unbekannte Entwürfe'), async () => {
  const w = world(); const s = w.open(KA); s.load();
  assert.deepEqual([...s.abandonDraft('fx-unbekannt').errors], ['DRAFT_UNKNOWN']);
  let d = profileDraft(w, KA); s.registerDraft(d); d = fillProfile(w, d);
  const p = s.commitProfile(w.cap.confirmProfileDraft(d, w.ctx(KA)));
  assert.deepEqual([...s.abandonDraft(d.draftId).errors], ['DRAFT_IN_PROGRESS'], 'laufende Bestätigung unberührt');
  assert.equal((await p).adopted, true);
  assert.equal(s.snapshot().profile.revision, 1);
});

test(pn(16, 'Core: Sammeleintrag bei Überlauf behält SAFETY_CHANGED als Klärung (nie stilles Entfernen), ohne Akutcode daraus'), () => {
  let list = CA.retainWarnings([], [{ id: 'fx-c16', check: { schemaVersion: 3, checkId: 'fx-c16', emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'yes' } }], T0, { clarifications: true }).list;
  for (let i = 0; i < 400; i++) list = CA.retainWarnings(list, [{ id: `fx-u${i}`, check: { schemaVersion: 3, checkId: `fx-u${i}`, emergencySigns: 'no', urgentSigns: 'yes', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' } }], T0, { clarifications: true }).list;
  assert.ok(list.some((x) => x.source === 'collapsed'), 'Sammeleintrag entstanden');
  assert.deepEqual(CA.retainedClarificationCodes(list), ['SAFETY_CHANGED']);
  assert.deepEqual(CA.retainedWarningCodes(list), ['URGENT_REPORTED']);
});

test(pn(17, 'Store: bestätigter Check mit „neue Einschränkung = ja“ → Klärung aus dem Check aufbewahrt (eigener Eintrag)'), async () => {
  const w = world(); const s = w.open(KA); s.load();
  await commitProfile(w, s, KA);
  const prof = s.snapshot().profile; const ctx = w.ctx(KA);
  let cd = w.cap.createCheckDraft({ ...ctx, action: 'generate', profile: prof }).draft; assert.equal(s.registerDraft(cd).ok, true);
  for (const f of CORE.CHECK_WARNING_FIELDS) cd = w.cap.answerCheckField(cd, f, f === 'newRestrictionOrHealthChange' ? 'yes' : 'no', ctx).draft;
  const cr = w.cap.confirmCheckDraft(cd, { ...ctx, currentProfile: prof, existingCheckIds: [] });
  assert.equal(cr.ok, true, JSON.stringify(cr.errors));
  const r = await s.commitCheck(cr); assert.equal(r.adopted, true);
  const list = w.raw(KA).body.warnings;
  assert.deepEqual(CA.retainedClarificationCodes(list), ['SAFETY_CHANGED']);
  assert.ok(list.some((x) => x.kind === 'local_unverified_clarification'));
  assert.deepEqual(CA.retainedWarningCodes(list), []);
});

test(pn(18, 'Store: gespeicherter Check mit „neue Einschränkung = ja“ ohne zugehörigen Aufbewahrungseintrag → beim Lesen als Klärung abgeleitet'), async () => {
  const { integrityOf } = await import('../js/safety-local-store.js');
  const w = world(); const s = w.open(KA); s.load();
  await commitProfile(w, s, KA);
  const prof = s.snapshot().profile; const ctx = w.ctx(KA);
  let cd = w.cap.createCheckDraft({ ...ctx, action: 'generate', profile: prof }).draft; s.registerDraft(cd);
  for (const f of CORE.CHECK_WARNING_FIELDS) cd = w.cap.answerCheckField(cd, f, f === 'newRestrictionOrHealthChange' ? 'yes' : 'no', ctx).draft;
  assert.equal((await s.commitCheck(w.cap.confirmCheckDraft(cd, { ...ctx, currentProfile: prof, existingCheckIds: [] }))).adopted, true);
  // Aufbewahrungsliste entfernen (wie ein älterer Stand), Integrität neu berechnen.
  const key = storageKeyFor(KA); const e = JSON.parse(w.data.get(key));
  e.body.warnings = []; e.localRevision += 1; e.integrity = integrityOf(KA, e.localRevision, e.body);
  w.data.set(key, JSON.stringify(e));
  const s2 = w.open(KA); s2.load();
  assert.equal(s2.status().readError, false);
  assert.deepEqual(CA.retainedClarificationCodes(s2.warningContext().retainedWarnings), ['SAFETY_CHANGED']);
});
