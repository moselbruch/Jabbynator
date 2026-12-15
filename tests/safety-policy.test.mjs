// Phase P0.1a: Autorität, Policy Registry, Featureflags, Revisionen (js/core/policy.js + safety.js).
// Nur synthetische Daten; keine Netz-, Datenbank- oder KI-Aufrufe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessSafety } from '../js/core/safety.js';
import * as P from '../js/core/policy.js';
import {
  input, approvedInput, baselineProfile, baselineCheck, action, withAnswer, ans, syntheticPolicy, syntheticCtx, syntheticRevisions, syntheticResolver, syntheticAnswerRevisions, nonTestIds, tn, NOW,
} from './fixtures/safety/builders.mjs';

const has = (d, ...codes) => codes.every((c) => d.reasonCodes.includes(c));
const approved = (over, features) => assessSafety(approvedInput(over, features));

const DEFAULT_OFF = ['auto_training_plan', 'auto_load_progression', 'auto_substitution', 'auto_deload', 'auto_readiness_adjustment',
  'e1rm_load_suggestions', 'auto_cardio_progression', 'hiit_intervals', 'auto_reentry_planning'];

test(tn(36, 'Client behauptet STANDARD_SCOPE → wird nicht gelesen; bekannte OP-Historie bleibt OUT_OF_SCOPE', ['M12.T12-063', 'MASTER-T03', 'M12.SAFE-22'], 'PARTIAL'), () => {
  const claims = { route: 'STANDARD_SCOPE', eligible: true };
  const d = approved({ profile: withAnswer('exerciseRelevantCondition', ans('yes')), action: action('generate', { clientClaims: claims }) });
  assert.equal(d.route, 'OUT_OF_SCOPE');
  assert.ok(d.limitations.includes('CLIENT_CLAIMS_IGNORED'));
  assert.equal(d.permissions.generate.allowed, false);
});

test(tn(37, 'Client behauptet severity 0 / permissions → ignoriert bzw. als unbekanntes Feld abgelehnt', ['M12.T12-063', 'M12.SAFE-22']), () => {
  const d = approved({ profile: withAnswer('pregnancy', ans('yes')), action: action('generate', { clientClaims: { severity: 0, allowed: true } }) });
  assert.equal(d.severity, 2);
  const d2 = approved({ action: action('generate', { severity: 0, permissions: { generate: true } }) });
  assert.equal(d2.permissions.generate.allowed, false);
  assert.ok(has(d2, 'SCHEMA_INVALID'));
});

test(tn(38, 'Client behauptet policyApproved: true → Server ignoriert, Feature bleibt gesperrt', ['M12.T12-094', 'MASTER-T27', 'M12.SAFE-32'], 'PARTIAL'), () => {
  const d = assessSafety(input({ action: action('generate', { clientClaims: { policyApproved: true } }) }));
  assert.ok(has(d, 'FEATURE_NOT_RELEASED', 'POLICY_NOT_APPROVED'));
  assert.equal(d.permissions.generate.allowed, false);
  // Gefälschte Policy als JSON („approved“) – unvertrauenswürdig.
  const fake = JSON.parse(JSON.stringify({ ...P.DRAFT_POLICY, status: 'approved', catalogStatus: 'approved', features: { auto_training_plan: { enabled: true, status: 'approved' } }, review: { evidenceRef: 'fx-review' } }));
  const d2 = assessSafety(input({ policy: fake }));
  assert.ok(has(d2, 'POLICY_UNTRUSTED'));
  assert.equal(d2.permissions.generate.allowed, false);
  assert.equal(d2.policyVersion, P.DRAFT_POLICY.policyVersion, 'Entwurfs-Policy gilt weiter');
});

test(tn(39, 'Admin mit aktivem Scope-Ausschluss → gleiches Verhalten wie Standardkonto', ['M12.T12-066', 'MASTER-T27', 'M12.SAFE-29'], 'PARTIAL'), () => {
  const pol = syntheticPolicy();
  // P0.1b.1: Kontext an Profil, Aktion und Antwortrevisionen gebunden (INT-01/INT-05), sonst wäre der Vergleich mit dem Standardkonto nicht aussagekräftig.
  const admin = P.createTrustedContext({ authority: 'synthetic_test', isAdmin: true, currentRevisions: syntheticRevisions(pol), syntheticRunId: 'synthetic-run-p01a', exerciseResolver: syntheticResolver, subjectProfileId: 'synthetic-profile-001', boundAction: 'generate', answerRevisions: syntheticAnswerRevisions() });
  const d = assessSafety({ ...approvedInput({ profile: withAnswer('exerciseRelevantCondition', ans('yes')) }), trustedContext: admin, policy: pol });
  const normal = approved({ profile: withAnswer('exerciseRelevantCondition', ans('yes')) });
  assert.equal(d.route, 'OUT_OF_SCOPE');
  assert.deepEqual(d.reasonCodes, normal.reasonCodes);
  assert.deepEqual(d.permissions, normal.permissions);
  assert.ok(d.limitations.includes('ADMIN_FLAG_IGNORED'));
  // Admin ohne Scope-Grund mit Draft-Policy: ebenfalls kein Feature.
  const draftAdmin = assessSafety({ ...input(), trustedContext: P.createTrustedContext({ authority: 'synthetic_test', isAdmin: true, currentRevisions: syntheticRevisions(P.DRAFT_POLICY) }) });
  assert.equal(draftAdmin.permissions.generate.allowed, false);
});

test(tn(40, 'Featureflags sind in der Registry standardmäßig deaktiviert', ['M12.T12-001', 'M12.SAFE-32', 'M12.SAFE-34']), () => {
  assert.equal(P.DRAFT_POLICY.status, 'draft');
  for (const f of DEFAULT_OFF) {
    assert.ok(Object.prototype.hasOwnProperty.call(P.FEATURES, f), f);
    assert.equal(P.DRAFT_POLICY.features[f].enabled, false, f);
    assert.equal(P.featureState(P.DRAFT_POLICY, f, { authority: 'synthetic_test' }).enabled, false, f);
  }
  for (const f of P.FEATURE_IDS) assert.equal(P.DRAFT_POLICY.features[f].enabled, false, f);
  assert.ok(Object.isFrozen(P.DRAFT_POLICY.features.auto_training_plan));
  assert.throws(() => { 'use strict'; P.DRAFT_POLICY.features.auto_training_plan.enabled = true; });
  assert.equal(P.SERVER_AUTHORITY_AVAILABLE, false);
});

test(tn(41, 'Unbekanntes Feature → FEATURE_UNKNOWN, keine Freigabe', ['M12.SAFE-32']), () => {
  assert.deepEqual(P.featureState(P.DRAFT_POLICY, 'auto_everything', { authority: 'synthetic_test' }).reasonCodes, ['FEATURE_UNKNOWN']);
  assert.equal(P.featureState(P.DRAFT_POLICY, '__proto__', { authority: 'synthetic_test' }).enabled, false);
  const d = approved({ action: action('generate', { requestedFeatures: ['auto_everything'] }) });
  assert.ok(has(d, 'FEATURE_UNKNOWN'));
  assert.equal(d.permissions.generate.allowed, false);
});

test(tn(42, 'Nicht freigegebene Policy (Draft) → FEATURE_NOT_RELEASED/POLICY_NOT_APPROVED/CATALOG_NOT_RELEASED', ['M12.T12-001', 'M12.T12-094', 'M12.SAFE-32']), () => {
  const d = assessSafety(input());
  assert.equal(d.route, 'STANDARD_SCOPE');
  assert.ok(has(d, 'FEATURE_NOT_RELEASED', 'POLICY_NOT_APPROVED', 'CATALOG_NOT_RELEASED'));
  assert.equal(d.permissions.generate.allowed, false);
  // Synthetische Policy mit ungeprüftem Katalog → ebenfalls gesperrt.
  const pol = P.createSyntheticApprovedPolicy({ features: ['auto_training_plan'], catalogApproved: false });
  assert.ok(has(assessSafety({ ...approvedInput(), policy: pol, trustedContext: syntheticCtx(pol) }), 'CATALOG_NOT_RELEASED'));
});

test(tn(43, 'Fehlende serverseitige Autorität → keine automatische Freigabe (auch nicht mit synthetischer Policy)', ['M12.SAFE-22', 'M12.SAFE-25']), () => {
  for (const authority of ['unverified_client', 'local_confirmed', 'server_authoritative']) {
    const ctx = P.createTrustedContext({ authority });
    const d = assessSafety(nonTestIds({ ...approvedInput(), trustedContext: ctx }));
    assert.equal(d.permissions.generate.allowed, false, authority);
    assert.ok(has(d, 'SERVER_AUTHORITY_MISSING'), authority);
  }
  const srv = assessSafety(nonTestIds({ ...input(), trustedContext: P.createTrustedContext({ authority: 'server_authoritative' }) }));
  assert.ok(srv.limitations.includes('SERVER_AUTHORITY_NOT_IMPLEMENTED'));
  // Ohne jeden Kontext: ungeprüfter Client.
  const none = assessSafety(nonTestIds({ ...input(), trustedContext: undefined }));
  assert.equal(none.authority, 'unverified_client');
  assert.ok(has(none, 'SERVER_AUTHORITY_MISSING'));
});

test(tn(44, 'Manipulierte Revisionsangabe (neuer als bekannt, negativ, Text) → REVISION_CONFLICT bzw. Schemafehler', ['M12.T12-073', 'M12.SAFE-24']), () => {
  const pol = syntheticPolicy();
  const base = (o) => ({ ...syntheticRevisions(pol), ...o });
  const run = (o, extra = {}) => assessSafety({ ...approvedInput(), policy: pol, trustedContext: syntheticCtx(pol, { boundAction: 'apply' }), action: action('apply', { baseRevisionVector: base(o) }), check: baselineCheck({ purpose: 'apply' }), ...extra });
  assert.equal(run({}).permissions.apply.allowed, true, 'Positivkontrolle');
  assert.ok(has(run({ safety: 99 }), 'REVISION_CONFLICT'));
  assert.ok(has(run({ plan: 99 }), 'REVISION_CONFLICT'));
  assert.ok(has(run({ safety: -1 }), 'SCHEMA_INVALID'));
  assert.ok(has(run({ safety: '7' }), 'SCHEMA_INVALID'));
  // Profil behauptet höhere Revision als die Autorität kennt.
  assert.ok(has(run({}, { profile: baselineProfile({ revision: 8 }), check: baselineCheck({ purpose: 'apply', safetyRevision: 8 }) }), 'REVISION_CONFLICT'));
  // Check-Revision passt nicht zum Profil.
  assert.ok(has(run({}, { check: baselineCheck({ purpose: 'apply', safetyRevision: 9 }) }), 'REVISION_CONFLICT'));
});

test(tn(45, 'Veraltete Safety-Revision (Vorschlag/Check älter als aktueller Stand) → REVISION_STALE', ['M12.T12-071', 'M12.T12-070', 'MASTER-T22', 'M12.SAFE-24'], 'PARTIAL'), () => {
  const pol = syntheticPolicy();
  const d = assessSafety({ ...approvedInput(), policy: pol, trustedContext: syntheticCtx(pol, { boundAction: 'apply' }), action: action('apply', { baseRevisionVector: syntheticRevisions(pol, { safety: 6 }) }), check: baselineCheck({ purpose: 'apply' }) });
  assert.ok(has(d, 'REVISION_STALE'));
  assert.equal(d.permissions.apply.allowed, false);
  const ctxNewer = P.createTrustedContext({ authority: 'synthetic_test', currentRevisions: syntheticRevisions(pol, { safety: 8 }) });
  assert.ok(has(assessSafety({ ...approvedInput(), policy: pol, trustedContext: ctxNewer }), 'REVISION_STALE'));
  assert.ok(has(approved({ check: baselineCheck({ safetyRevision: 6 }) }), 'REVISION_STALE'));
  // Nur der Planstand ist veraltet (Safety-Revision stimmt) → ebenfalls REVISION_STALE.
  const planOld = assessSafety({ ...approvedInput(), policy: pol, trustedContext: syntheticCtx(pol, { boundAction: 'apply' }), action: action('apply', { baseRevisionVector: syntheticRevisions(pol, { plan: 4 }) }), check: baselineCheck({ purpose: 'apply' }) });
  assert.deepEqual(planOld.reasonCodes, ['REVISION_STALE']);
  // Apply ohne Basis-Revision → abgelehnt.
  assert.ok(has(approved({ action: action('apply'), check: baselineCheck({ purpose: 'apply' }) }), 'SCHEMA_INVALID'));
});

test(tn(46, 'Veraltete Policy-Version → POLICY_VERSION_STALE', ['M12.SAFE-32', 'M12.SAFE-24']), () => {
  const pol = syntheticPolicy();
  const d = assessSafety({ ...approvedInput(), policy: pol, trustedContext: syntheticCtx(pol, { boundAction: 'apply' }), action: action('apply', { baseRevisionVector: syntheticRevisions(pol, { policyVersion: 'synthetic-policy-approved-0' }) }), check: baselineCheck({ purpose: 'apply' }) });
  assert.ok(has(d, 'POLICY_VERSION_STALE'));
  assert.equal(d.permissions.apply.allowed, false);
  const ctxOther = P.createTrustedContext({ authority: 'synthetic_test', currentRevisions: syntheticRevisions(pol, { policyVersion: 'synthetic-policy-approved-2' }) });
  assert.ok(has(assessSafety({ ...approvedInput(), policy: pol, trustedContext: ctxOther }), 'POLICY_VERSION_STALE'));
});

test(tn(47, 'Check für falschen Zweck → CHECK_PURPOSE_MISMATCH, keine Wiederverwendung', ['M12.T12-062', 'M12.SAFE-23']), () => {
  const d = approved({ check: baselineCheck({ purpose: 'session_start' }) });
  assert.ok(has(d, 'CHECK_PURPOSE_MISMATCH'));
  assert.equal(d.permissions.generate.allowed, false);
});

test(tn(48, 'Check für falsche Session → CHECK_SESSION_MISMATCH', ['M12.T12-062', 'M12.SAFE-23']), () => {
  const d = approved({ action: action('session_start', { sessionId: 'synthetic-session-2' }), check: baselineCheck({ purpose: 'session_start', sessionId: 'synthetic-session-1' }) });
  assert.ok(has(d, 'CHECK_SESSION_MISMATCH'));
  assert.equal(d.permissions.session_start.allowed, false);
  assert.ok(has(approved({ action: action('session_start'), check: baselineCheck({ purpose: 'session_start', sessionId: null }) }), 'CHECK_SESSION_MISMATCH'));
  // Check eines anderen Profils
  assert.ok(has(approved({ check: baselineCheck({ profileId: 'synthetic-profile-999' }) }), 'CHECK_PROFILE_MISMATCH'));
});

test(tn(49, 'Synthetische Test-ID im Nicht-Test-Kontext → abgelehnt; produktive ID im Testkontext → abgelehnt', []), () => {
  const d = assessSafety({ ...input(), trustedContext: P.createTrustedContext({ authority: 'local_confirmed' }) });
  assert.ok(has(d, 'SYNTHETIC_ID_OUTSIDE_TEST'));
  assert.equal(d.route, 'NEEDS_CLARIFICATION');
  const d2 = assessSafety(nonTestIds(approvedInput()));
  assert.ok(has(d2, 'PRODUCTION_ID_IN_SYNTHETIC_CONTEXT'));
  assert.equal(d2.permissions.generate.allowed, false);
  // Synthetische Policy außerhalb des Testkontexts ist unvertrauenswürdig.
  const pol = syntheticPolicy();
  const d3 = assessSafety(nonTestIds({ ...approvedInput(), policy: pol, trustedContext: P.createTrustedContext({ authority: 'local_confirmed' }) }));
  assert.ok(has(d3, 'POLICY_UNTRUSTED'));
});

test(tn(50, 'Testfreigabemodus lässt sich nicht über Request-Daten aktivieren', ['M12.T12-094', 'M12.SAFE-22', 'M12.SAFE-29'], 'PARTIAL'), () => {
  const pol = syntheticPolicy();
  // 1. Vertrauenskontext als JSON (ohne modulinterne Markierung)
  const forged = JSON.parse(JSON.stringify(syntheticCtx(pol)));
  forged.authority = 'synthetic_test';
  const d = assessSafety({ ...approvedInput(), policy: pol, trustedContext: forged });
  assert.equal(d.authority, 'unverified_client');
  assert.equal(d.permissions.generate.allowed, false);
  assert.ok(d.limitations.includes('TRUSTED_CONTEXT_UNBRANDED'));
  // 2. Felder im öffentlichen Aktionskontext
  for (const k of ['testMode', 'syntheticTest', 'authority', 'trustedContext']) {
    const r = assessSafety(nonTestIds({ ...approvedInput(), trustedContext: undefined, action: action('generate', { [k]: 'synthetic_test' }) }));
    assert.equal(r.permissions.generate.allowed, false, k);
    assert.equal(r.authority, 'unverified_client', k);
  }
  // 3. Als clientClaims: werden nie gelesen
  const c = assessSafety(nonTestIds({ ...approvedInput(), trustedContext: undefined, action: action('generate', { clientClaims: { authority: 'synthetic_test', testMode: true } }) }));
  assert.equal(c.authority, 'unverified_client');
  assert.equal(c.permissions.generate.allowed, false);
  // 4. Synthetische Policy als JSON-Kopie
  const policyCopy = JSON.parse(JSON.stringify(pol));
  assert.equal(P.policyOrigin(policyCopy), 'untrusted');
  assert.throws(() => P.createSyntheticApprovedPolicy({ policyVersion: 'prod-policy-1' }));
});

test(tn(109, 'HIIT bleibt hart gesperrt – auch mit synthetischer Freigabe (Detail HIIT_NOT_RELEASED)', ['M12.T12-085', 'MASTER-T18', 'M12.SAFE-34', 'M11.HIIT-01'], 'PARTIAL'), () => {
  const pol = P.createSyntheticApprovedPolicy({ features: ['auto_training_plan', 'hiit_intervals'] });
  const d = assessSafety({ ...approvedInput(), policy: pol, trustedContext: syntheticCtx(pol), action: action('generate', { requestedFeatures: ['hiit_intervals'] }) });
  assert.ok(has(d, 'FEATURE_NOT_RELEASED'));
  assert.deepEqual(d.detailCodes, ['HIIT_NOT_RELEASED']);
  assert.equal(d.permissions.generate.allowed, false);
  assert.equal(P.featureState(pol, 'hiit_intervals', { authority: 'synthetic_test' }).enabled, false);
});

test(tn(110, 'Jede Aktion ist an ein Feature gebunden oder ausdrücklich featurelos; Policy-Kategorien T/S/E/H/K', ['M12.SAFE-32']), () => {
  assert.deepEqual(Object.keys(P.ACTION_FEATURES).sort(), ['adapt', 'apply', 'deload', 'export_recommendation', 'generate', 'import', 'repair', 'restore', 'return', 'session_start', 'substitute']);
  for (const fs of Object.values(P.ACTION_FEATURES)) for (const f of fs) assert.ok(P.FEATURE_IDS.includes(f));
  assert.deepEqual(Object.keys(P.POLICY_CATEGORIES), ['T', 'S', 'E', 'H', 'K']);
  for (const r of P.DRAFT_POLICY.rules) { assert.ok(['T', 'S', 'E', 'H', 'K'].includes(r.category)); assert.equal(r.status, 'draft'); }
  // Kein erfundener Grenzwert: nur der 12-h-Vorschlag aus der Spezifikation, sonst null.
  assert.deepEqual({ ...P.DRAFT_POLICY.parameters.checkMaxAgeSec }, { generate: null, apply: null, session_start: 43200, adapt: null, return: null, export_recommendation: null, category: 'H', status: 'draft' });
  assert.equal(P.validateSafetyPolicy(P.DRAFT_POLICY).ok, true);
  assert.equal(P.validateSafetyPolicy(syntheticPolicy()).ok, true);
});

test(tn(114, 'Repair und Apply laufen durch dasselbe Gate: Draft-Policy → gesperrt', ['M12.T12-069', 'M12.SAFE-22'], 'PARTIAL'), () => {
  for (const [a, purpose] of [['repair', 'generate'], ['apply', 'apply']]) {
    const d = assessSafety(input({ action: action(a, { baseRevisionVector: syntheticRevisions(P.DRAFT_POLICY) }), check: baselineCheck({ purpose, boundAction: a }) }));
    assert.equal(d.route, 'STANDARD_SCOPE', a);
    assert.ok(has(d, 'FEATURE_NOT_RELEASED'), a);
    assert.equal(d.permissions[a].allowed, false, a);
  }
});

test(tn(111, 'restore/import/return sind ohne eigene Freigabe gesperrt (auch bei S0)', ['M12.SAFE-23', 'M12.SAFE-26', 'M12.SAFE-33']), () => {
  const pol = syntheticPolicy(['auto_training_plan']);
  for (const [a, purpose] of [['restore', 'apply'], ['import', 'apply'], ['return', 'return']]) {
    const d = assessSafety({ ...approvedInput(), policy: pol, trustedContext: syntheticCtx(pol), action: action(a, { baseRevisionVector: syntheticRevisions(pol) }), check: baselineCheck({ purpose, boundAction: a }), now: NOW });
    assert.equal(d.permissions[a].allowed, false, a);
    assert.ok(has(d, 'FEATURE_NOT_RELEASED'), a);
  }
});
