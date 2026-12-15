// N1 (C-165) – gemeinsames Server-Gate (js/server-gate-core.js): Parität mit dem bisherigen Trainings-Gate (generate-plan
// unverändert), Katalog-Gate, Policy-Gate je KI-Aufgabe, erzeugte Kopien/Dateien aktuell. Ohne Netz, ohne Datenbank.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as G from '../js/server-gate-core.js';
import * as P from '../js/core/policy.js';
import * as SA from '../js/core/server-adapter.js';
import { SCHEMA_VERSION, PROTOCOL_VERSION } from '../js/core/contracts.js';
import * as EXDB from '../js/exercise-db.js';
import { simulatedDb } from '../js/p6-preview/sim-catalog.js';
import { draftDb } from './fixtures/draft-db.mjs';
import * as B from '../supabase/functions/generate-plan/azm-safety-core.generated.js';
import * as GB from '../supabase/functions/generate-plan/azm-server-gate.generated.js';
import * as EXB from '../supabase/functions/generate-plan/azm-exercise-db.generated.js';
import { buildGate, GATE_OUT } from '../scripts/build-ai-coach.mjs';
import { buildCatalogSql, OUT as CATALOG_OUT } from '../scripts/build-catalog-sql.mjs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-14T10:00:00Z');

test('N1-GATE-01 Erzeugte Dateien aktuell: Gate-Kopie für generate-plan, Katalog-SQL', () => {
  assert.equal(read(GATE_OUT), buildGate(), 'node scripts/build-ai-coach.mjs ausführen');
  assert.equal(read(CATALOG_OUT), buildCatalogSql(), 'node scripts/build-catalog-sql.mjs ausführen');
  assert.deepEqual(Object.keys(GB).sort(), Object.keys(G).sort());
  // Gate ohne Importe; Server-Bündel des Core und Exercise-DB-Kopie erfüllen die Schnittstelle
  assert.equal(/^\s*import\s/m.test(read('js/server-gate-core.js')), false);
  assert.equal(G.hasServerGateCore(B), true); assert.equal(G.hasServerGateCatalog(EXB), true);
  assert.equal(G.hasServerGateCore({ ...P, ...SA }), true);
  assert.equal(G.hasServerGateCore({}), false); assert.equal(G.hasServerGateCore(null), false); assert.equal(G.hasServerGateCatalog({ byId: () => null }), false);
});

test('N1-GATE-02 Trainingsanfrage: trainingRequestGate = bisheriges evaluateTrainingGate (Quelle und Bündel, identische Antworten)', () => {
  const bodies = [{}, { training: {} }, { version: 2, training: { days: ['Montag'] } }, { schemaVersion: SCHEMA_VERSION, protocolVersion: PROTOCOL_VERSION },
    { schemaVersion: SCHEMA_VERSION, protocolVersion: PROTOCOL_VERSION, check: { emergencySigns: 'yes' } }, { version: 2, schemaVersion: SCHEMA_VERSION },
    { emergencySigns: 'yes' }, null, 'x'];
  for (const body of bodies) for (const handlerAction of ['generate', 'repair', 'kaputt']) for (const auth of [{ userId: 'u1', isAdmin: true }, {}]) {
    const p = { body, handlerAction, auth, nowMs: NOW };
    assert.deepEqual(GB.trainingRequestGate(B, p), B.evaluateTrainingGate(p), JSON.stringify(p));
    assert.deepEqual(G.trainingRequestGate(SA, p), SA.evaluateTrainingGate(p), JSON.stringify(p));
    assert.equal(GB.trainingRequestGate(B, p).allowed, false, 'Entwurfs-Policy: nie freigegeben');
  }
  assert.throws(() => G.trainingRequestGate({}, { body: {} }), /SERVER_GATE_CORE_MISSING/);
});

test('N1-GATE-03 Katalog-Gate: existiert, erlaubt, Muster/Kategorie, Grenzen, simulierte Einträge nur mit Erlaubnis', () => {
  // Katalog im Entwurf → nichts erlaubt (Default-off); freigegebener Katalog (Prüfliste B1) → erlaubt, HIIT gesperrt
  assert.deepEqual(G.catalogGate(draftDb(), ['goblet_squat']), { ok: false, code: 'CATALOG_ID_NOT_ALLOWED', index: 0 });
  assert.deepEqual(G.catalogGate(EXDB, ['goblet_squat']), { ok: true, code: 'OK' });
  const gated = EXDB.exercises().find((x) => x.safety.intensityClassOpen);
  assert.equal(G.catalogGate(EXDB, [gated.exerciseId]).code, 'CATALOG_ID_NOT_ALLOWED');
  assert.deepEqual(G.catalogGate(EXDB, ['gibt_es_nicht']), { ok: false, code: 'CATALOG_ID_UNKNOWN', index: 0 });
  const sim = simulatedDb();
  assert.deepEqual(G.catalogGate(sim, ['sim.goblet_squat']), { ok: false, code: 'CATALOG_ID_NOT_ALLOWED', index: 0 });
  assert.deepEqual(G.catalogGate(sim, ['sim.goblet_squat'], { allowSimulated: true, pattern: 'knee_dominant' }), { ok: true, code: 'OK' });
  assert.deepEqual(G.catalogGate(sim, ['sim.goblet_squat', 'sim.bench_press_dumbbell'], { allowSimulated: true, pattern: 'knee_dominant' }), { ok: false, code: 'CATALOG_PATTERN_MISMATCH', index: 1 });
  assert.equal(G.catalogGate(sim, ['sim.goblet_squat'], { allowSimulated: true, category: 'cardio' }).code, 'CATALOG_CATEGORY_MISMATCH');
  for (const ids of [[], 'goblet_squat', [1], ['A B'], Array.from({ length: 201 }, () => 'goblet_squat'), [`${'a'.repeat(81)}`]]) assert.equal(G.catalogGate(EXDB, ids).code, 'CATALOG_IDS_INVALID', JSON.stringify(ids).slice(0, 40));
  assert.equal(G.catalogGate(null, ['goblet_squat']).code, 'CATALOG_UNAVAILABLE');
  // Katalog, der eine andere ID zurückgibt, oder wirft → unbekannt / nicht erlaubt (fail closed)
  const odd = { exercises: () => [], byId: () => ({ exerciseId: 'anders', provenance: { status: 'verified' } }), recommendable: () => true };
  assert.equal(G.catalogGate(odd, ['goblet_squat']).code, 'CATALOG_ID_UNKNOWN');
  const thrower = { exercises: () => [], byId: () => ({ exerciseId: 'x', provenance: { status: 'verified' } }), recommendable: () => { throw new Error('x'); } };
  assert.equal(G.catalogGate(thrower, ['x']).code, 'CATALOG_ID_NOT_ALLOWED');
  assert.equal(G.catalogEntryAllowed(sim, { ...sim.byId('sim.goblet_squat'), provenance: { status: 'deprecated', simulated: true } }, true), false);
});

test('N1-GATE-04 catalogRows: Spiegel der Exercise DB für die Datenbank, gleiche Definition von „erlaubt“', () => {
  const rows = G.catalogRows(EXDB);
  assert.equal(rows.length, EXDB.exercises().length);
  assert.equal(rows.filter((r) => r.allowed).length, EXDB.exercises().filter((x) => !x.safety.intensityClassOpen).length);
  assert.equal(G.catalogRows(draftDb()).filter((r) => r.allowed).length, 0);
  assert.deepEqual(rows.map((r) => r.id), [...rows.map((r) => r.id)].sort());
  for (const r of rows) { assert.deepEqual(Object.keys(r), ['id', 'family', 'category', 'pattern', 'status', 'allowed']); assert.match(r.id, /^[a-z0-9_.]{1,80}$/); }
  assert.equal(G.catalogRows(simulatedDb()).length, 0, 'simulierte Einträge nie im Serverkatalog');
  const verified = { ...draftDb(), recommendable: (ex) => ex.exerciseId === 'goblet_squat' };
  assert.deepEqual(G.catalogRows(verified).filter((r) => r.allowed).map((r) => r.id), ['goblet_squat']);
  assert.throws(() => G.catalogRows({}), /CATALOG_UNAVAILABLE/);
});

test('N1-GATE-05 Policy-Gate je KI-Aufgabe: Server-Bündel (Entwurf) sperrt immer; Request-Policy wirkungslos; Fehler → fail closed', () => {
  for (const task of Object.keys(G.COACH_TASK_POLICY)) {
    const r = G.coachPolicyGate(B, { task, nowMs: NOW, trustedContextFor: (a) => B.serverTrustedContext(a, { userId: 'u1', isAdmin: true }) });
    assert.equal(r.ok, false); assert.equal(r.code, 'AI_POLICY_BLOCKED');
    for (const c of ['POLICY_NOT_APPROVED', 'CATALOG_NOT_RELEASED', 'SERVER_AUTHORITY_MISSING']) assert.ok(r.reasonCodes.includes(c), `${task}:${c}`);
  }
  // Policy als JSON-Objekt (z. B. aus einem Request kopiert) → nicht vertrauenswürdig
  const pol = P.createSyntheticApprovedPolicy({ features: ['auto_substitution'] });
  const ctx = (a) => P.createTrustedContext({ authority: 'synthetic_test', syntheticRunId: 'synthetic-run-n1-gate', boundAction: a,
    currentRevisions: { profile: 1, safety: 1, exclusions: 0, plan: 1, policyVersion: pol.policyVersion, catalogVersion: pol.catalogVersion } });
  const core = { ...P, ...SA };
  assert.deepEqual(G.coachPolicyGate(core, { task: 'exercise_selection', nowMs: NOW, policy: pol, trustedContextFor: ctx }), { ok: true, code: 'OK', action: 'substitute' });
  assert.ok(G.coachPolicyGate(core, { task: 'exercise_selection', nowMs: NOW, policy: JSON.parse(JSON.stringify(pol)), trustedContextFor: ctx }).reasonCodes.includes('POLICY_UNTRUSTED'));
  assert.ok(G.coachPolicyGate(core, { task: 'exercise_selection', nowMs: null, policy: pol, trustedContextFor: ctx }).reasonCodes.includes('POLICY_NOT_APPROVED'), 'ohne Uhr keine Freigabe');
  assert.equal(G.coachPolicyGate(core, { task: 'cardio_modality_selection', nowMs: NOW, policy: pol, trustedContextFor: ctx }).code, 'AI_POLICY_BLOCKED', 'Feature fehlt');
  assert.equal(G.coachPolicyGate(core, { task: 'erfunden', nowMs: NOW }).code, 'AI_TASK_UNKNOWN');
  assert.equal(G.coachPolicyGate(core, { task: 'explanation', nowMs: NOW, trustedContextFor: () => { throw new Error('x'); } }).code, 'SERVER_GATE_ERROR');
  assert.equal(G.coachPolicyGate({}, { task: 'explanation', nowMs: NOW }).code, 'SERVER_GATE_UNAVAILABLE');
  // Anfrage-Gate: akute Warnmeldung hat Vorrang vor allem anderen (auch vor der Policy)
  const w = G.coachRequestGate(B, EXB, { task: 'explanation', input: {}, body: { check: { emergencySigns: 'yes' } }, nowMs: NOW });
  assert.equal(w.code, 'SAFETY_WARNING_IN_REQUEST'); assert.equal(w.status, 422); assert.ok(w.reasonCodes.length > 0);
  assert.equal(G.coachRequestGate(B, null, { task: 'explanation', input: {}, body: {}, nowMs: NOW }).code, 'CATALOG_UNAVAILABLE');
  const sel = (byPattern) => G.coachRequestGate(core, simulatedDb(), { task: 'exercise_selection', input: { candidateSpace: { ok: true, byPattern } }, body: {}, nowMs: NOW, policy: pol, trustedContextFor: ctx, allowSimulated: true });
  assert.deepEqual(sel({ knee_dominant: ['sim.goblet_squat', 'sim.leg_press'] }), { ok: true, code: 'OK' });
  assert.equal(sel({ knee_dominant: ['sim.erfunden'] }).code, 'CATALOG_ID_UNKNOWN');
  assert.equal(sel(Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`p${i}`, ['sim.goblet_squat']]))).code, 'CATALOG_IDS_INVALID');
  assert.equal(sel([]).code, 'CATALOG_IDS_INVALID');
});

test('N1-GATE-06 Quellen ohne Core-Pfade und ohne Test-Fabriken (Importwächter-tauglich); generate-plan nutzt das Gate', () => {
  for (const f of ['js/server-gate-core.js', GATE_OUT, 'supabase/functions/ai-coach/azm-ai-coach.generated.js']) {
    const s = read(f);
    for (const n of ['createSyntheticApprovedPolicy', 'synthetic_test', 'js/core/', './core/', 'azm-safety-core', 'syntheticResolver']) assert.equal(s.includes(n), false, `${f}: ${n}`);
  }
  const idx = read('supabase/functions/generate-plan/index.ts');
  assert.equal((idx.match(/GATE\.trainingRequestGate\(AZM, /g) || []).length, 2); assert.equal(/AZM\.evaluateTrainingGate\(/.test(idx), false);
  const coach = read('supabase/functions/ai-coach/index.ts');
  assert.match(coach, /serverGate: \{\n\s+core: AZM,\n\s+catalog: EXDB,/); assert.match(coach, /allowSimulated: false/);
  assert.equal(/policy:/.test(coach), false, 'ai-coach übergibt keine eigene Policy (Standard: Entwurfs-Policy des Core)');
});
