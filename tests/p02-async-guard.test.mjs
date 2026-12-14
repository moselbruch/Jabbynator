// P0.2 – Absicherung asynchroner Ergebnisse (request-guard) und Ernährungs-Warncheck (nutrition-check), rein.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as RG from '../js/request-guard.js';
import * as NC from '../js/nutrition-check.js';
import * as A from '../js/core/server-adapter.js';

function env() {
  const e = { ctx: 1, user: 'u1', sig: 's0' };
  e.g = RG.createRequestGuards({ context: () => e.ctx, isCurrent: (c) => c === e.ctx, userId: () => e.user, safetySig: () => e.sig });
  return e;
}

test('P02-G01 unverändert → gültig; Doppelanfrage abgewiesen bis end()', () => {
  const e = env(); const g = e.g.begin('meal_plan');
  assert.deepEqual(g.check(), { ok: true });
  assert.equal(e.g.begin('meal_plan'), null, 'Doppelanfrage');
  assert.ok(e.g.begin('recipe:1'), 'andere Art läuft unabhängig');
  g.end(); g.end();
  assert.ok(e.g.begin('meal_plan'));
});

test('P02-G02 Kontowechsel, Abmelden, Kontextwechsel, neue Warnung, unlesbare Lage, neuere Anfrage → verworfen', () => {
  const cases = [['CONTEXT_CHANGED', (e) => { e.ctx = 2; }], ['ACCOUNT_CHANGED', (e) => { e.user = 'u2'; }], ['ACCOUNT_CHANGED', (e) => { e.user = null; }],
    ['SAFETY_CHANGED', (e) => { e.sig = 's1'; }], ['SAFETY_UNREADABLE', (e) => { e.sig = null; }]];
  for (const [reason, mutate] of cases) {
    const e = env(); const g = e.g.begin('k'); mutate(e);
    assert.deepEqual(g.check(), { ok: false, reason }, reason);
  }
  const e = env(); const g1 = e.g.begin('k'); g1.end(); const g2 = e.g.begin('k');
  assert.deepEqual(g1.check(), { ok: false, reason: 'SUPERSEDED' }, 'späte Antwort / veralteter Bestätigungsdialog');
  assert.deepEqual(g2.check(), { ok: true });
  const t = env(); t.g = RG.createRequestGuards({ context: () => 1, isCurrent: () => { throw new Error('x'); }, userId: () => 'u', safetySig: () => 's' });
  assert.equal(t.g.begin('k').check().ok, false);
  const u = env(); u.sig = null; assert.equal(u.g.begin('k'), null, 'Start nur bei lesbarer Safety-Lage');
  assert.match(RG.discardText('SAFETY_CHANGED'), /Sicherheitsangaben/);
});

test('P02-N01 Warncheck: keine Vorauswahl, kein automatisches Nein, nur vier Felder', () => {
  const c = NC.newNutritionCheck('meal_plan', 1);
  assert.deepEqual(Object.values(c.answers), [null, null, null, null]);
  assert.equal(NC.evaluate(c).state, 'incomplete'); assert.equal(NC.payload(c), null);
  assert.deepEqual(NC.attachCheck({ kind: 'meal' }, c, true), { kind: 'meal' }, 'unvollständig → kein check');
  for (const f of NC.NUTRITION_CHECK_FIELDS) NC.answer(c, f, 'no');
  assert.equal(NC.answer(c, 'freitext', 'no'), false); assert.equal(NC.answer(c, 'urgentSigns', 'vielleicht'), false);
  assert.equal(NC.evaluate(c).state, 'clear');
  const body = NC.attachCheck({ kind: 'meal' }, c, true);
  assert.deepEqual(Object.keys(body.check), NC.NUTRITION_CHECK_FIELDS);
  assert.deepEqual(NC.attachCheck({ kind: 'meal' }, c, false), { kind: 'meal' }, 'ohne Übermittlungsschalter nichts');
  // Serververtrag: vier Nein → keine Sperre; ohne check ebenfalls (Abwärtskompatibilität)
  assert.equal(A.nutritionWarningBlock(body, 'meal'), null);
  assert.equal(A.classifyNutritionCheck(body).state, 'complete');
});

test('P02-N02 Einstufung lokal = Serververtrag (akut, Änderung, unklar)', () => {
  const mk = (o) => { const c = NC.newNutritionCheck('recipe', 1); for (const f of NC.NUTRITION_CHECK_FIELDS) NC.answer(c, f, o[f] || 'no'); return c; };
  const cases = [[{ emergencySigns: 'yes' }, 'acute', 'EMERGENCY_REPORTED', 422], [{ urgentSigns: 'yes' }, 'acute', 'URGENT_REPORTED', 422], [{ newPainOrAcuteIllness: 'yes' }, 'acute', 'ACUTE_STOP', 422],
    [{ newRestrictionOrHealthChange: 'yes' }, 'changed', 'SAFETY_CHANGED', 422], [{ urgentSigns: 'unknown' }, 'unclear', 'CHECK_WARNING_UNCLEAR', 422], [{ newPainOrAcuteIllness: 'declined' }, 'unclear', 'CHECK_WARNING_UNCLEAR', 422]];
  for (const [o, st, code, status] of cases) {
    const c = mk(o); const ev = NC.evaluate(c);
    assert.equal(ev.state, st); assert.equal(ev.codes[0], code);
    const blk = A.nutritionWarningBlock(NC.attachCheck({ kind: 'recipe' }, c, true), 'recipe');
    assert.ok(blk, JSON.stringify(o)); assert.equal(blk.status, status); assert.equal(blk.response.code, code);
  }
  const both = mk({ emergencySigns: 'yes', newRestrictionOrHealthChange: 'yes' });
  assert.equal(NC.evaluate(both).state, 'acute', 'Akut hat Vorrang');
  const src = NC.retentionSource(both, 'nc-1');
  assert.equal(src.source, 'nutrition.check.recipe'); assert.deepEqual(Object.keys(src.check).sort(), ['capturedAt', 'checkId', 'schemaVersion', ...NC.NUTRITION_CHECK_FIELDS].sort());
});
