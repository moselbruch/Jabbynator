// Phase P0.1a: reine Legacy-Adapter (js/core/legacy.js). Nicht in store.js/cloud.js/Restore angebunden.
// Nur synthetische Altzustände; nichts wird verändert oder migriert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../js/core/legacy.js';
import { validateSafetyProfile, parseExclusion } from '../js/core/contracts.js';
import { assessSafety } from '../js/core/safety.js';
import { approvedInput, baselineProfile, withAnswer, ans, tn, syntheticCtx } from './fixtures/safety/builders.mjs';

const has = (d, ...codes) => codes.every((c) => d.reasonCodes.includes(c));
const approved = (over) => assessSafety(approvedInput(over));
const deepFrozenCopy = (x) => JSON.parse(JSON.stringify(x));

// Synthetischer Altzustand im Format von js/store.js (version 1) nach Phase 4.1.
const oldState = () => ({
  version: 1,
  days: [{ id: 'd1', name: 'Training', items: [] }],
  week: ['d1', null, null, null, null, null, null],
  planMeta: { source: 'ai', validatorVersion: 1, at: 1765400000000, metrics: {}, warnings: [], ackUnverified: false },
  planBackup: { days: [], week: [], at: 1765300000000 },
  healthHistory: [{ topic: 'bariatric', source: 'mealPlanAnswers.sleeve', at: null, seenAt: 1765400000000 }],
  aiPlanAnswers: { sex: 'm', age: '30', phase: null, pains: [] },
});

test(tn(61, 'Legacy-Datensatz ohne Safety-Revision → LEGACY_REVIEW_REQUIRED; Historie lesbar; nichts verändert', ['M12.T12-072', 'M12.SAFE-26']), () => {
  const s = oldState();
  const before = JSON.stringify(s);
  const r = L.detectLegacyState(s);
  assert.equal(r.legacy, true);
  assert.deepEqual(r.reasonCodes, ['LEGACY_REVIEW_REQUIRED']);
  for (const f of ['STATE_VERSION_1', 'SAFETY_REVISION_MISSING', 'PLAN_META_UNREVIEWED', 'PLAN_BACKUP_UNREVIEWED', 'HISTORIC_BARIATRIC_UNRESOLVED', 'PREGNANCY_NOT_CONFIRMED']) assert.ok(r.findings.includes(f), f);
  assert.equal(r.historyReadable, true);
  assert.equal(JSON.stringify(s), before, 'Eingabe unverändert');
  assert.deepEqual(L.legacyPlanMetaStatus(s.planMeta), { status: 'legacy_unreviewed', reasonCodes: ['LEGACY_REVIEW_REQUIRED'] });
  // Auch ein Plan mit gefälschtem Safety-Bezug gilt nur als „gebunden, ungeprüft“.
  assert.equal(L.legacyPlanMetaStatus({ safetyDecisionId: 'dec-x', revisionVector: {} }).status, 'bound_unverified');
});

test(tn(62, 'Alte Schwangerschaftsannahme (not_applicable aus Geschlecht) → unknown, nie „no“, kein S0', ['M12.T12-017', 'MASTER-T26', 'M12.SAFE-05'], 'PARTIAL'), () => {
  const v2 = { kind: 'training', version: 2, profile: { sex: 'm', ageGroup: '30', pregnancy: 'not_applicable', pains: [] }, confirmed: { sex: true, ageGroup: true, pregnancy: true, pains: true } };
  const snap = JSON.stringify(v2);
  const draft = L.legacyV2ToV3AnswerDraft(v2);
  assert.equal(draft.answers.pregnancy.value, 'unknown');
  assert.equal(draft.answers.pregnancy.confirmedAt, null);
  assert.equal(draft.answers.pregnancy.source, 'legacy_import');
  assert.ok(draft.notes.includes('LEGACY_PREGNANCY_NOT_CONFIRMED'));
  assert.equal(draft.confirmed, false);
  assert.equal(JSON.stringify(v2), snap);
  // In ein v3-Profil eingesetzt: niemals S0.
  const prof = baselineProfile({ ageBand: draft.ageBand, answers: { ...baselineProfile().answers, ...draft.answers } });
  const d = approved({ profile: prof });
  assert.equal(d.route, 'NEEDS_CLARIFICATION');
  assert.equal(d.permissions.generate.allowed, false);
  // 'none' wird zu unbestätigtem „no“ → ebenfalls kein S0.
  const none = L.legacyV2ToV3AnswerDraft({ version: 2, profile: { ageGroup: '45', pregnancy: 'none', pains: [] } });
  const d2 = approved({ profile: baselineProfile({ ageBand: none.ageBand, answers: { ...baselineProfile().answers, ...none.answers } }) });
  assert.ok(has(d2, 'SAFETY_UNCONFIRMED'));
  // Altersgruppe „60+“ lässt die 65-Grenze offen.
  assert.equal(L.legacyV2ToV3AnswerDraft({ version: 2, profile: { ageGroup: '60' } }).ageBand.value, 'unknown');
  // Positive Altangaben bleiben positiv.
  assert.equal(L.legacyV2ToV3AnswerDraft({ version: 2, profile: { pregnancy: 'pregnant' } }).answers.pregnancy.value, 'yes');
  assert.equal(L.legacyV2ToV3AnswerDraft({ version: 2, profile: { ageGroup: 'u18' } }).ageBand.value, 'minor');
});

test(tn(63, 'Positive bariatrische Historie bei neuem widersprüchlichem Nein → nicht still gelöscht', ['M12.T12-032', 'M12.T12-033', 'M12.SAFE-14', 'M12.SAFE-26']), () => {
  const s = oldState();
  const refs = L.legacyHistoryRefs(s, '2026-12-11T08:00:00Z');
  assert.equal(refs.length, 1);
  assert.equal(refs[0].state, 'unresolved');
  assert.equal(refs[0].topic, 'bariatricSurgeryEver');
  assert.deepEqual(L.legacyHistoryRefs(s, '2026-12-11T08:00:00Z'), refs, 'deterministische IDs');
  assert.equal(s.healthHistory.length, 1, 'Altdaten unverändert');
  const syntheticRefs = refs.map((r, i) => ({ ...r, eventId: `synthetic-event-${i}` }));
  // ungeklärte Historie + aktuelles Nein → Konflikt (S1)
  const d = approved({ profile: baselineProfile({ historyRefs: syntheticRefs }) });
  assert.equal(d.route, 'NEEDS_CLARIFICATION');
  assert.ok(has(d, 'SAFETY_CONFLICT'));
  // bestätigte Historie + aktuelles Nein → Widerspruch bleibt sichtbar (Klärung); seit 15.12.2026 kein Ausschluss mehr
  const d2 = approved({ profile: baselineProfile({ historyRefs: syntheticRefs.map((r) => ({ ...r, state: 'confirmed' })) }) });
  assert.equal(d2.route, 'NEEDS_CLARIFICATION');
  assert.ok(has(d2, 'SAFETY_CONFLICT')); assert.ok(!has(d2, 'BARIATRIC_SCOPE'));
  // ungeklärte Historie ohne aktuelle Antwort → S1 (aktive Klärung)
  const p = baselineProfile({ historyRefs: syntheticRefs });
  const answers = { ...p.answers }; delete answers.bariatricSurgeryEver;
  assert.equal(approved({ profile: { ...p, answers } }).route, 'NEEDS_CLARIFICATION');
  // P0.1a.1 (HC-07, verschärft): Statusfeld 'corrected' allein hebt nichts auf.
  const corrected = baselineProfile({ historyRefs: syntheticRefs.map((r) => ({ ...r, state: 'corrected' })) });
  const d3claim = approved({ profile: corrected });
  assert.equal(d3claim.permissions.generate.allowed, false);
  assert.ok(has(d3claim, 'HISTORY_CORRECTION_UNVERIFIED'));
  // dokumentiert berichtigte Altangabe MIT injiziertem Korrekturnachweis → erneute Prüfung möglich (T12-034)
  const i3 = approvedInput({ profile: corrected });
  i3.trustedContext = syntheticCtx(i3.policy, { reviewEvidence: syntheticRefs.map((r) => ({ kind: 'history_correction', targetId: r.eventId, evidenceRef: 'synthetic-review-legacy', reviewedAt: '2026-12-11T09:00:00Z', profileId: 'synthetic-profile-001', targetRevision: r.profileRevision })) });
  const d3 = assessSafety(i3);
  assert.equal(d3.route, 'STANDARD_SCOPE');
  assert.throws(() => L.legacyHistoryRefs(s, 'heute'));
});

test(tn(64, 'Fehlende Pflichtbestätigung (unbestätigtes „no“, unbestätigter Check) → kein S0', ['M12.T12-057', 'M12.SAFE-04', 'M12.SAFE-26']), () => {
  const d = approved({ profile: withAnswer('pregnancy', ans('no', { source: 'client_unverified' })) });
  assert.ok(has(d, 'SAFETY_UNCONFIRMED'));
  assert.equal(d.permissions.generate.allowed, false);
  const d2 = approved({ profile: withAnswer('pregnancy', ans('no', { confirmedAt: null })) });
  assert.ok(has(d2, 'SAFETY_UNCONFIRMED'));
  const d3 = approved({ profile: withAnswer('pregnancy', ans('no', { source: 'legacy_import', confirmedAt: null })) });
  assert.ok(has(d3, 'SAFETY_UNCONFIRMED'));
  const d4 = approved({ check: { ...approvedInput().check, confirmed: false } });
  assert.ok(has(d4, 'CHECK_NOT_CONFIRMED'));
  assert.ok(has(approved({ check: undefined }), 'CHECK_MISSING'));
});

test(tn(112, 'Protokollerkennung: v2 bleibt v2, v3 bleibt v3, Mischformen werden abgelehnt', ['M12.T12-064', 'MASTER-T17'], 'PARTIAL'), () => {
  assert.equal(L.classifyTrainingRequest({ kind: 'training', version: 2 }).protocol, 'v2');
  assert.equal(L.classifyTrainingRequest({ schemaVersion: 3, protocolVersion: 3 }).protocol, 'v3');
  const mixed = L.classifyTrainingRequest({ version: 2, protocolVersion: 3, schemaVersion: 3 });
  assert.equal(mixed.protocol, 'mixed');
  assert.deepEqual(mixed.reasonCodes, ['PROTOCOL_VERSION_UNSUPPORTED']);
  assert.equal(L.classifyTrainingRequest({ kind: 'training' }).protocol, 'unknown');
  assert.equal(L.classifyTrainingRequest({ version: 1 }).protocol, 'unknown');
  assert.equal(L.classifyTrainingRequest(null).protocol, 'unknown');
});

test(tn(113, 'Alte Ausschlüsse ({name, category}) → ungeklärte v3-Ausschlüsse ohne ID; „forbidden“ → medical, „pain“ → pain', ['M12.SAFE-20', 'M12.SAFE-14']), () => {
  const old = [{ name: 'Latzug, breiter Griff', category: 'pain' }, { name: 'Kreuzheben', category: 'forbidden' }, { name: 'Dips', category: 'unclassified' }];
  const snap = deepFrozenCopy(old);
  const xs = L.legacyExclusions(old);
  assert.deepEqual(old, snap);
  assert.deepEqual(xs.map((x) => x.kind), ['pain', 'medical', null]);
  for (const x of xs) {
    assert.equal(x.state, 'unresolved');
    assert.equal(x.target.kind, 'legacy_name');
    const p = parseExclusion(x, 'x', []);
    assert.equal(p.valid, true);
    assert.equal(p.idAuthoritative, false);
  }
  assert.equal(validateSafetyProfile(baselineProfile({ id: 'fx-p', exclusions: xs })).ok, true);
});
