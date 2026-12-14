// P0.1c.3b.2 – B31: Speichernachweis je Meldung (store.covers) und Profilübernahme (Store-Ebene).
// Store-Ebene; die Weiterleitung im Gate (lateWarning) prüfen die Chromium-Tests. Ausschließlich synthetische Daten.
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
const pn = (nr, text) => `[P01C3B2-N${String(nr).padStart(2, '0')}] ${text}`;
const T0 = Date.UTC(2026, 11, 12, 10);
const KA = 'user:synthetic-a';
const KB = 'user:synthetic-b';

function world() {
  let n = 0;
  const cap = createSafetyCapture(CORE, { now: () => T0, newId: () => `fx${++n}` });
  const data = new Map();
  const st = { fail: false };
  const storage = { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => { if (st.fail) { const e = new Error('voll'); e.name = 'QuotaExceededError'; throw e; } data.set(k, String(v)); } };
  const tails = new Map();
  const coordinator = { kind: 'test', request: (nm, fn) => { const r = (tails.get(nm) || Promise.resolve()).then(fn); tails.set(nm, r.catch(() => {})); return r; } };
  const late = [];
  const open = (key, gen, extra = {}) => createSafetyLocalStore(CORE, { storage, now: () => T0, contextKey: key, generation: gen, coordinator, onLateWarning: (s) => late.push(s), ...extra });
  const ev = (key, gen, f) => { const ctx = { accountKey: key, generation: gen }; return cap.answerCheckField(cap.createWarningDraft(ctx).draft, f, 'yes', ctx).warningEvent; };
  const codes = (s) => CA.retainedWarningCodes(s.warningContext().retainedWarnings);
  const stored = (key) => { const r = data.get(storageKeyFor(key)); return r ? CA.retainedWarningCodes(JSON.parse(r).body.warnings) : null; };
  return { cap, data, st, open, ev, codes, stored, late };
}

const profileCommit = async (w, s, key, gen, sel = {}, base = null) => {
  const ctx = { accountKey: key, generation: gen };
  let d = w.cap.createProfileDraft({ ...ctx, ...(base ? { baseProfile: base } : {}) }).draft; s.registerDraft(d);
  const keys = base ? Object.keys(sel) : w.cap.REQUIRED_PROFILE_KEYS;
  for (const k of keys) d = w.cap.selectProfileAnswer(d, k, sel[k] ?? (k === 'ageBand' ? 'adult_18_64' : 'no')).draft;
  const r = w.cap.confirmProfileDraft(d, { ...ctx, ...(base ? { currentProfile: base } : {}) });
  return { r, res: await s.commitProfile(r) };
};

test(pn(1, 'covers: gespeicherte Meldung → true; nur flüchtig aufbewahrt (nicht gespeichert) → false'), async () => {
  const w = world(); const s = w.open(KA, 1); s.load();
  const e1 = w.ev(KA, 1, 'emergencySigns');
  s.retainEvent(e1);
  assert.equal(s.covers(e1), false, 'vor dem Speichern nicht nachgewiesen');
  assert.equal((await s.flush()).saved, true);
  assert.equal(s.covers(e1), true);
});

test(pn(2, 'covers: eine gespeicherte ANDERE Meldung genügt nicht'), async () => {
  const w = world(); const s = w.open(KA, 1); s.load();
  s.retainEvent(w.ev(KA, 1, 'urgentSigns')); await s.flush();
  assert.equal(s.covers(w.ev(KA, 1, 'emergencySigns')), false);
});

test(pn(3, 'covers: gleichwertige, bereits gespeicherte Meldung (unverändert) → true; „nichts zu tun“ nur dann Erfolg'), async () => {
  const w = world(); const s = w.open(KA, 1); s.load();
  s.retainEvent(w.ev(KA, 1, 'urgentSigns')); await s.flush();
  const again = w.ev(KA, 1, 'urgentSigns');
  const rr = s.retainEvent(again);
  assert.equal(rr.ok, true);
  const f = await s.flush();
  assert.equal(f.nothingToDo === true || f.saved === true, true);
  assert.equal(s.covers(again), true);
});

test(pn(4, 'covers: fremdes Konto, ungültiges Ereignis, unlesbarer Speicher → false (nie „gespeichert“)'), async () => {
  const w = world(); const s = w.open(KA, 1); s.load();
  const e = w.ev(KA, 1, 'emergencySigns'); s.retainEvent(e); await s.flush();
  assert.equal(s.covers(w.ev(KB, 1, 'emergencySigns')), false, 'fremdes Konto');
  assert.equal(s.covers({ kind: 'x' }), false, 'ungültig');
  assert.equal(s.covers(null), false);
  w.data.set(storageKeyFor(KA), '{kaputt');
  assert.equal(s.covers(e), false, 'unlesbar');
});

test(pn(5, 'covers: Speicherfehler → Meldung nicht gespeichert, covers false; flüchtig weiter vorhanden'), async () => {
  const w = world(); const s = w.open(KA, 1); s.load();
  w.st.fail = true;
  const e = w.ev(KA, 1, 'newPainOrAcuteIllness'); s.retainEvent(e);
  const f = await s.flush();
  assert.equal(f.saved, false);
  assert.equal(s.covers(e), false);
  assert.deepEqual(w.codes(s), ['ACUTE_STOP']);
});

test(pn(6, 'Profil: erste Bestätigung Revision 1; unverändert → no_change ohne neue Revision/Zeitmarke; Änderung → Revision 2, Verlauf bleibt'), async () => {
  const w = world(); const s = w.open(KA, 1); s.load();
  const a = await profileCommit(w, s, KA, 1);
  assert.equal(a.res.adopted, true); const p1 = s.snapshot().profile; assert.equal(p1.revision, 1);
  const b = await profileCommit(w, s, KA, 1, { 'answers.pregnancy': 'no' }, p1);
  assert.equal(b.res.unchanged, true); assert.equal(b.res.adopted, false);
  assert.deepEqual(s.snapshot().profile, p1, 'kein neuer Stand');
  const c = await profileCommit(w, s, KA, 1, { 'answers.exerciseRelevantMedication': 'unknown' }, p1);
  assert.equal(c.res.adopted, true);
  const p2 = s.snapshot().profile;
  assert.equal(p2.revision, 2); assert.equal(p2.answers.exerciseRelevantMedication.value, 'unknown');
  assert.equal(p2.answers.pregnancy.confirmedAt, p1.answers.pregnancy.confirmedAt, 'unveränderte Antwort behält ihre Zeitmarke');
});

test(pn(7, 'Profil: frühere „ja“-Antwort wird bei Änderung zu „nein“ als ungeklärter Verlauf erhalten (keine Herabstufung)'), async () => {
  const w = world(); const s = w.open(KA, 1); s.load();
  await profileCommit(w, s, KA, 1, { 'answers.unexplainedPainOrFunctionalLimit': 'yes' });
  const p1 = s.snapshot().profile;
  await profileCommit(w, s, KA, 1, { 'answers.unexplainedPainOrFunctionalLimit': 'no' }, p1);
  const p2 = s.snapshot().profile;
  assert.equal(p2.revision, 2);
  assert.equal(p2.historyRefs.some((h) => h.topic === 'unexplainedPainOrFunctionalLimit' && h.reportedValue === 'yes' && h.state === 'unresolved'), true);
});
