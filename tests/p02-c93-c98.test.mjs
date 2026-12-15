// P0.2 – C-93 (Althinweise nicht lesbar ≠ keine Hinweise) und C-98 (werfender Getter verdeckt keine Akutmeldung).
import { test } from 'node:test';
import { repoFlag } from './setup/release-profile.mjs';
import assert from 'node:assert/strict';
import './setup/dom.mjs';
import * as A from '../js/core/server-adapter.js';

if (typeof globalThis.Node === 'undefined') globalThis.Node = class {};
const SG = await import('../js/safety-gate.js');

const throwingField = (base, key) => { const o = { ...base }; Object.defineProperty(o, key, { enumerable: true, get() { throw new Error('boom'); } }); return o; };

test('P02-C98 werfendes Warnfeld: lesbare Akutmeldungen der anderen Felder bleiben, Ergebnis als Fehler markiert', () => {
  const check = throwingField({ urgentSigns: 'yes', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' }, 'emergencySigns');
  const codes = A.knownCurrentWarnings({ check });
  assert.deepEqual(codes, ['URGENT_REPORTED']);
  const blk = A.acuteWarningBlock({ check }, 'training', 'generate', []);
  assert.ok(blk); assert.equal(blk.status, 422);
  assert.ok(blk.response.safety.reasonCodes.includes('URGENT_REPORTED')); assert.ok(blk.response.safety.reasonCodes.includes('CORE_INTERNAL_ERROR'));
  // nur werfend, nichts lesbar → technische Sperre statt „keine Warnung“
  const t = A.acuteWarningBlock({ check: throwingField({}, 'emergencySigns') }, 'training', 'generate', []);
  assert.ok(t); assert.equal(t.status, 503);
  assert.equal(A.acuteWarningBlock({ check: { emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' } }, 'training', 'generate', []), null);
});

test('P02-C93 nicht lesbare frühere Gesundheitshinweise → Gate meldet technischen Fehler (nie still leer)', () => {
  const ok = SG.gate({ aiPlanAnswers: {}, healthHistory: [] }, 'aiplan.apply');
  const st = throwingField({ aiPlanAnswers: {} }, 'healthHistory');
  const g = SG.gate(st, 'aiplan.apply');
  assert.equal(g.allowed, false);
  assert.ok(g.reasonCodes.includes('CORE_INTERNAL_ERROR') || (g.detailCodes || []).some((c) => /READ|EXCEPTION|ERROR/.test(c)), JSON.stringify(g.reasonCodes) + JSON.stringify(g.detailCodes));
  // Mit lokalem Safety-Store (Produktiv-Release) fehlt dieser in Node → technischer Fehler ist dort korrektes fail closed.
  if (!repoFlag('js/safety-dev-config.js', 'SAFETY_STORE_INTEGRATION')) assert.ok(!ok.reasonCodes.includes('CORE_INTERNAL_ERROR'), 'Kontrollfall ohne Fehler');
});
