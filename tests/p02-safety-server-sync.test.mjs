// P0.2 – datensparsamer Safety-Abgleich (nur Codes/Quelle/Zeit; Server-Warnungen nur hinzufügen, nie Freigabe).
import { test } from 'node:test';
import { repoFlag } from './setup/release-profile.mjs';
import assert from 'node:assert/strict';
import * as SS from '../js/safety-server-sync.js';
import * as CFG from '../js/p02-dev-config.js';

const NOW = Date.parse('2026-12-13T10:00:00Z');
const w = (o) => ({ kind: 'local_unverified_warning', authoritative: false, medicalClearance: false, source: 'active.safetyCheck', checkId: 'c1', capturedAt: '2026-12-13T09:00:00Z', reasonCodes: ['ACUTE_STOP'], retainedAt: '2026-12-13T09:00:01Z', ...o });

test('P02-SS01 alle P0.2-Übermittlungsschalter stehen auf AUS', () => {
  // Übermittlung von Gesundheitsdaten bleibt immer aus; SERVER_SYNC_V2 folgt dem aktiven Release-Profil (Revisionssync nach M1).
  assert.deepEqual({ ...CFG }, { SERVER_SYNC_V2: repoFlag('js/p02-dev-config.js', 'SERVER_SYNC_V2'), SAFETY_SERVER_SYNC: false, NUTRITION_CHECK_TRANSMIT: false, PROFILE_DIGEST_TRANSMIT: false });
});

test('P02-SS02 Meldungen enthalten nur Codes, Quellart, Zeit – keine Inhalte', async () => {
  const list = [w({ note: 'Brustschmerz seit gestern', answers: { pain: 'yes' } }), w({ checkId: 'c2', source: 'mealplan.nutritionCheck', reasonCodes: ['SAFETY_CHANGED', 'X_UNKNOWN'] }),
    w({ source: 'server' }), w({ reasonCodes: ['CORE_INTERNAL_ERROR'] }), 'kaputt', null, w({ capturedAt: '2099-01-01T00:00:00Z', retainedAt: 'x', checkId: 'c3' })];
  const calls = [];
  const rpc = async (n, a) => { calls.push({ n, a }); return { data: { ok: true, duplicate: false }, error: null }; };
  const r = await SS.reportWarnings({ rpc, accountId: 'acc-1', list, nowMs: NOW });
  assert.equal(r.sent, 3);
  for (const c of calls) {
    assert.deepEqual(Object.keys(c.a).sort(), ['p_codes', 'p_id', 'p_reported_at', 'p_source']);
    assert.match(c.a.p_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.ok(!JSON.stringify(c.a).includes('Brust') && !JSON.stringify(c.a).includes('pain'));
  }
  assert.deepEqual(calls.map((c) => [c.a.p_codes, c.a.p_source]), [[['ACUTE_STOP'], 'training_check'], [['SAFETY_CHANGED'], 'nutrition_check'], [['ACUTE_STOP'], 'training_check']]);
  assert.equal(calls[2].a.p_reported_at, new Date(NOW).toISOString(), 'Zeit aus der Zukunft/ungültig → jetzt');
  // gleiche Eingabe, gleiches Konto → gleiche IDs (idempotent); anderes Konto → andere IDs
  const ids1 = calls.map((c) => c.a.p_id); calls.length = 0;
  await SS.reportWarnings({ rpc, accountId: 'acc-1', list, nowMs: NOW }); assert.deepEqual(calls.map((c) => c.a.p_id), ids1);
  calls.length = 0; await SS.reportWarnings({ rpc, accountId: 'acc-2', list, nowMs: NOW });
  assert.ok(calls.every((c, i) => c.a.p_id !== ids1[i]));
});

test('P02-SS03 Fehler und Kontowechsel werden ehrlich gezählt', async () => {
  const list = [w({}), w({ checkId: 'c2' }), w({ checkId: 'c3' })];
  let n = 0; const rpc = async () => (++n === 1 ? { data: null, error: { m: 1 } } : n === 2 ? { data: { ok: false, code: 'ID_CONFLICT' }, error: null } : { data: { ok: true, duplicate: true }, error: null });
  assert.deepEqual(await SS.reportWarnings({ rpc, accountId: 'a', list, nowMs: NOW }), { sent: 0, duplicate: 1, failed: 1, conflicts: 1, aborted: false });
  let cur = true; const rpc2 = async () => { cur = false; return { data: { ok: true }, error: null }; };
  const r = await SS.reportWarnings({ rpc: rpc2, accountId: 'a', list, nowMs: NOW, isCurrent: () => cur });
  assert.equal(r.sent, 1); assert.equal(r.aborted, true);
});

test('P02-SS04 Serverwarnungen → lokale Einträge nur hinzufügend, nie autoritativ; Unlesbares = Fehler', () => {
  const ok = SS.serverWarningEntries({ warnings: [{ id: 'u1', reasonCodes: ['ACUTE_STOP', 'SAFETY_CHANGED'], reportedAt: '2026-12-13T09:00:00Z', state: 'unresolved' }], overflow: { reasonCodes: ['EMERGENCY_REPORTED'], count: 4 } });
  assert.equal(ok.ok, true); assert.equal(ok.entries.length, 3);
  assert.ok(ok.entries.every((e) => e.authoritative === false && e.medicalClearance === false && e.source === 'server'));
  assert.deepEqual(ok.entries.map((e) => [e.kind, e.reasonCodes]), [['local_unverified_warning', ['ACUTE_STOP']], ['local_unverified_clarification', ['SAFETY_CHANGED']], ['local_unverified_warning', ['EMERGENCY_REPORTED']]]);
  for (const bad of [null, {}, { warnings: 'x' }, { warnings: [{ id: 1 }] }, { warnings: [{ id: 'a', reasonCodes: ['RESOLVED'] }] }, { warnings: [{ id: 'a', reasonCodes: [] }] }])
    assert.equal(SS.serverWarningEntries(bad).ok, false);
  // Server-Einträge werden nicht zurückgemeldet
  assert.equal(SS.reportableWarnings(ok.entries, NOW).length, 0);
});

test('P02-SS05 Profilbestätigung: ohne Schalter kein Fingerabdruck; nie Freigabe', async () => {
  const calls = []; const rpc = async (n, a) => { calls.push(a); return { data: { ok: true, revision: 2, confirmedAt: 't' }, error: null }; };
  const r = await SS.confirmProfileOnServer({ rpc, baseRevision: 1, profileRevision: 4, profile: { pregnant: 'no' } });
  assert.deepEqual(calls[0], { p_base_revision: 1, p_profile_revision: 4, p_digest: null }); assert.equal(r.released, false); assert.equal(r.ok, true);
  await SS.confirmProfileOnServer({ rpc, baseRevision: 1, profileRevision: 4, profile: { b: 1, a: 2 }, includeDigest: true });
  const d1 = calls[1].p_digest; await SS.confirmProfileOnServer({ rpc, baseRevision: 1, profileRevision: 4, profile: { a: 2, b: 1 }, includeDigest: true });
  assert.match(d1, /^[0-9a-f]{64}$/); assert.equal(calls[2].p_digest, d1, 'kanonisch');
  const c = await SS.confirmProfileOnServer({ rpc: async () => ({ data: { ok: false, code: 'CONFLICT', revision: 9 }, error: null }), baseRevision: 1, profileRevision: 1 });
  assert.deepEqual(c, { ok: false, code: 'CONFLICT', revision: 9, released: false });
  assert.equal((await SS.confirmProfileOnServer({ rpc: async () => { throw new Error(); }, baseRevision: 1, profileRevision: 1 })).code, 'RPC_ERROR');
});
