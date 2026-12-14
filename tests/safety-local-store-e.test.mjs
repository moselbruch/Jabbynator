// P0.1c.3b.1 – B28: verspätete Warnungen an geschlossene Store-Instanzen (nach close/carryOver/erfolgreichem Speichern).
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
const pn = (nr, text) => `[P01C3B1-N${String(nr).padStart(2, '0')}] ${text}`;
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

test(pn(1, 'Verspätete Warnung an geschlossene Instanz nach carryOver: Instanz meldet sich (onLateWarning), neue Instanz übernimmt per carryOver, nichts verloren'), async () => {
  const w = world();
  const a1 = w.open(KA, 1); a1.load(); a1.retainEvent(w.ev(KA, 1, 'emergencySigns')); a1.close();
  const a2 = w.open(KA, 3); a2.load(); a2.carryOver(a1);
  assert.equal(w.late.length, 0, 'carryOver allein ist keine verspätete Warnung');
  const r = a1.retainEvent(w.ev(KA, 1, 'urgentSigns'));
  assert.equal(r.ok, true);
  assert.deepEqual(w.late, [a1], 'genau ein Rückruf mit der alten Instanz');
  a2.carryOver(a1); // so verfährt das Gate (lateWarning)
  assert.deepEqual(w.codes(a2).sort(), ['EMERGENCY_REPORTED', 'URGENT_REPORTED']);
  const f = await a2.flush(); assert.equal(f.saved, true);
  assert.deepEqual(w.stored(KA).sort(), ['EMERGENCY_REPORTED', 'URGENT_REPORTED']);
});

test(pn(2, 'Verspätete Warnung nach erfolgreichem Speichern der geparkten Instanz: Rückruf, erneutes Speichern derselben Instanz bewahrt beide'), async () => {
  const w = world();
  const a1 = w.open(KA, 1); a1.load(); a1.retainEvent(w.ev(KA, 1, 'emergencySigns')); a1.close();
  assert.equal((await a1.flush()).saved, true);
  a1.retainEvent(w.ev(KA, 1, 'newPainOrAcuteIllness'));
  assert.equal(w.late.length, 1); assert.equal(a1.status().dirty, true);
  assert.equal((await a1.flush()).saved, true, 'geschlossene Instanz speichert im eigenen Kontext');
  assert.deepEqual(w.stored(KA).sort(), ['ACUTE_STOP', 'EMERGENCY_REPORTED']);
});

test(pn(3, 'Fremde verspätete Warnung an geschlossene Instanz: ACCOUNT_MISMATCH, kein Rückruf, nichts geändert'), () => {
  const w = world();
  const a1 = w.open(KA, 1); a1.load(); a1.close();
  const r = a1.retainEvent(w.ev(KB, 2, 'emergencySigns'));
  assert.equal(r.ok, false); assert.ok(r.errors.includes('ACCOUNT_MISMATCH'));
  assert.equal(w.late.length, 0); assert.deepEqual(w.codes(a1), []);
});

test(pn(4, 'Gleiche Warnung erneut an geschlossene Instanz (keine Änderung): kein Rückruf; offene Instanz: nie Rückruf'), () => {
  const w = world();
  const a1 = w.open(KA, 1); a1.load(); const e = w.ev(KA, 1, 'urgentSigns'); a1.retainEvent(e);
  assert.equal(w.late.length, 0, 'offene Instanz');
  a1.close(); a1.retainEvent(e);
  assert.equal(w.late.length, 0, 'unverändert → kein Rückruf');
});

test(pn(5, 'Rückruf wirft: Warnung bleibt in der geschlossenen Instanz, retainEvent meldet Erfolg'), () => {
  const w = world();
  const a1 = w.open(KA, 1, { onLateWarning: () => { throw new Error('Empfänger'); } }); a1.load(); a1.close();
  const r = a1.retainEvent(w.ev(KA, 1, 'emergencySigns'));
  assert.equal(r.ok, true); assert.deepEqual(w.codes(a1), ['EMERGENCY_REPORTED']);
});

test(pn(6, 'Ohne Rückruf (Altverhalten): Warnung bleibt in der geschlossenen Instanz erhalten'), () => {
  const w = world();
  const a1 = w.open(KA, 1, { onLateWarning: undefined }); a1.load(); a1.close();
  assert.equal(a1.retainEvent(w.ev(KA, 1, 'emergencySigns')).ok, true);
  assert.deepEqual(w.codes(a1), ['EMERGENCY_REPORTED']);
});
