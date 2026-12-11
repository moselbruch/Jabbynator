// Phase P0.1a: Safety Engine (js/core/safety.js) – Routen, Priorität, Scope, Ausschlüsse, Aktionen, Determinismus.
// Nur synthetische Profile; keine Netz-, Datenbank- oder KI-Aufrufe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessSafety, routeFromCurrentWarnings, classifyExclusion } from '../js/core/safety.js';
import { parseExclusion, ACTIONS, NEUTRAL_CAPABILITIES } from '../js/core/contracts.js';
import { REASONS, isCanonicalRuleId, emergencyNoticeFor, sortReasonCodes } from '../js/core/reason-codes.js';
import { FEATURES } from '../js/core/policy.js';
import {
  input, approvedInput, baselineProfile, baselineCheck, action, withAnswer, ans, allNo, syntheticPolicy, syntheticCtx, tn, createTrustedContext,
} from './fixtures/safety/builders.mjs';

const decide = (over) => assessSafety(input(over));
const approved = (over, features) => assessSafety(approvedInput(over, features));
const has = (d, ...codes) => codes.every((c) => d.reasonCodes.includes(c));
const blocked = (d) => Object.values(d.permissions).every((p) => p.allowed === false);
const ex = (id, kind, over = {}) => ({ id, target: { kind: 'exercise', exerciseId: `synthetic-exercise-${id}` }, kind, source: 'synthetic', revision: 1, state: 'active', ...over });
const latch = (over = {}) => ({ latchId: 'synthetic-latch-1', reasonCode: 'EMERGENCY_REPORTED', createdAt: '2025-01-01T08:00:00Z', sourceCheckId: 'synthetic-check-000', state: 'active', resolvedAt: null, resolutionRef: null, ...over });
const hist = (over = {}) => ({ eventId: 'synthetic-event-001', topic: 'bariatricSurgeryEver', reportedValue: 'yes', state: 'unresolved', source: 'legacy_mealplan_sleeve', observedAt: null, importedAt: '2026-12-11T08:00:00Z', profileRevision: 7, supersedesEventId: null, ...over });

// Positivkontrolle: Ohne diesen Fall würden alle Sperrtests auch bei einem „immer blockieren“-Kern bestehen.
test(tn(0, 'Positivkontrolle: Baseline + fiktiv freigegebene synthetische Policy → generate erlaubt (nur Weitergabe an weitere Gates)', ['M12.T12-002'], 'CORE'), () => {
  const d = approved();
  assert.equal(d.route, 'STANDARD_SCOPE');
  assert.deepEqual(d.reasonCodes, []);
  assert.equal(d.permissions.generate.allowed, true);
  assert.equal(d.permissions.apply.allowed, false, 'nur die angefragte Aktion');
  assert.ok(d.limitations.includes('S0_IS_NOT_MEDICAL_CLEARANCE'));
});

// --- Scope und Sicherheit -----------------------------------------------------------------------------------
test(tn(16, 'Minderjährig → OUT_OF_SCOPE AGE_UNSUPPORTED, auch mit freigegebener Policy; Elternfeld wird nicht akzeptiert', ['M12.T12-003', 'M12.T12-006', 'M12.SAFE-06']), () => {
  const d = approved({ profile: baselineProfile({ ageBand: ans('minor') }) });
  assert.equal(d.route, 'OUT_OF_SCOPE');
  assert.equal(d.severity, 2);
  assert.ok(has(d, 'AGE_UNSUPPORTED'));
  assert.ok(blocked(d));
  const withConsent = approved({ profile: baselineProfile({ ageBand: ans('minor'), parentConsent: true }) });
  assert.equal(withConsent.route, 'OUT_OF_SCOPE');
  // Auch unbestätigt bleibt „minderjährig“ ein Scope-Grund.
  assert.equal(approved({ profile: baselineProfile({ ageBand: ans('minor', { source: 'client_unverified', confirmedAt: null }) }) }).route, 'OUT_OF_SCOPE');
});

test(tn(17, 'Schwangerschaft → OUT_OF_SCOPE PREGNANCY_SCOPE; berichtete ärztliche Zustimmung hebt nichts auf', ['M12.T12-014', 'M12.T12-018', 'M12.SAFE-09', 'M12.SAFE-30']), () => {
  const d = approved({ profile: withAnswer('pregnancy', ans('yes')) });
  assert.equal(d.route, 'OUT_OF_SCOPE');
  assert.ok(has(d, 'PREGNANCY_SCOPE'));
  assert.ok(blocked(d));
  assert.equal(approved({ profile: withAnswer('pregnancy', ans('yes'), { doctorApproved: true }) }).route, 'OUT_OF_SCOPE');
});

test(tn(18, 'Geburt innerhalb 12 Monate → OUT_OF_SCOPE POSTPARTUM_SCOPE; „nicht schwanger“ ersetzt das nicht', ['M12.T12-021', 'M12.T12-022', 'M12.SAFE-10', 'M12.SAFE-11']), () => {
  const d = approved({ profile: withAnswer('birthWithin12Months', ans('yes')) });
  assert.equal(d.route, 'OUT_OF_SCOPE');
  assert.ok(has(d, 'POSTPARTUM_SCOPE'));
  // Schwangerschaft „nein“, Postpartum fehlt → S1 (T12-026), kein abgeleitetes Nein.
  const p = baselineProfile();
  const answers = { ...p.answers }; delete answers.birthWithin12Months;
  const d2 = approved({ profile: { ...p, answers } });
  assert.equal(d2.route, 'NEEDS_CLARIFICATION');
  assert.ok(has(d2, 'SAFETY_MISSING'));
});

test(tn(19, 'Bestätigte bariatrische OP-Historie → OUT_OF_SCOPE, unabhängig vom Zeitpunkt (kein Ablauf)', ['M12.T12-029', 'M12.T12-030', 'M12.T12-031', 'M12.T12-035', 'M12.SAFE-13', 'M12.SAFE-15']), () => {
  const d = approved({ profile: withAnswer('bariatricSurgeryEver', ans('yes', { confirmedAt: '2014-01-01T00:00:00Z' })) });
  assert.equal(d.route, 'OUT_OF_SCOPE');
  assert.ok(has(d, 'BARIATRIC_SCOPE'));
  const hd = approved({ profile: baselineProfile({ historyRefs: [hist({ state: 'confirmed', observedAt: '2014-03-01T00:00:00Z' })] }) });
  assert.equal(hd.route, 'OUT_OF_SCOPE', 'bestätigte Historie gilt auch Jahre später');
  assert.ok(has(hd, 'BARIATRIC_SCOPE'));
});

test(tn(20, 'Trainingsrelevante Erkrankung → OUT_OF_SCOPE CLINICAL_SCOPE', ['M12.T12-037', 'M12.T12-038', 'M12.SAFE-16']), () => {
  const d = approved({ profile: withAnswer('exerciseRelevantCondition', ans('yes')) });
  assert.equal(d.route, 'OUT_OF_SCOPE');
  assert.ok(has(d, 'CLINICAL_SCOPE'));
  assert.equal(approved({ profile: withAnswer('medicalRestrictionOrRecovery', ans('yes')) }).route, 'OUT_OF_SCOPE');
  const falls = approved({ profile: withAnswer('unexplainedFallsOrBalanceLimit', ans('yes')) });
  assert.equal(falls.route, 'OUT_OF_SCOPE');
  assert.ok(has(falls, 'FALL_RISK_SCOPE'));
});

test(tn(21, 'Trainingsrelevante Medikation → OUT_OF_SCOPE; unklare Relevanz → S1', ['M12.T12-038', 'M12.T12-040', 'M12.SAFE-16', 'M12.SAFE-17']), () => {
  assert.equal(approved({ profile: withAnswer('exerciseRelevantMedication', ans('yes')) }).route, 'OUT_OF_SCOPE');
  const unclear = approved({ profile: withAnswer('exerciseRelevantMedication', ans('unknown')) });
  assert.equal(unclear.route, 'NEEDS_CLARIFICATION');
});

test(tn(22, 'Essstörungs-/Kompensationsproblematik → OUT_OF_SCOPE COMPENSATORY_CONCERN', ['M12.T12-043', 'M12.T12-044', 'M12.SAFE-18', 'M12.SAFE-19']), () => {
  const d = approved({ profile: withAnswer('eatingDisorderOrCompensatoryExerciseConcern', ans('yes')) });
  assert.equal(d.route, 'OUT_OF_SCOPE');
  assert.ok(has(d, 'COMPENSATORY_CONCERN'));
  // Ernährungsseitige Angabe derselben Tatsache zählt ebenfalls.
  assert.ok(has(approved({ profile: baselineProfile({ nutritionAnswers: { eatingDisorderConcern: ans('yes') } }) }), 'COMPENSATORY_CONCERN'));
});

test(tn(23, 'Neue unklare Beschwerden / akute Erkrankung → STOP_AND_REVIEW; Profil-Angabe unklarer Schmerz ebenso', ['M12.T12-041', 'M12.T12-046', 'M12.T12-050', 'M12.SAFE-03']), () => {
  const d = approved({ check: baselineCheck({ newPainOrAcuteIllness: 'yes' }) });
  assert.equal(d.route, 'STOP_AND_REVIEW');
  assert.equal(d.severity, 3);
  assert.ok(has(d, 'ACUTE_STOP'));
  assert.equal(d.emergency.urgency, 'stop');
  assert.equal(approved({ profile: withAnswer('unexplainedPainOrFunctionalLimit', ans('yes')) }).route, 'STOP_AND_REVIEW');
});

test(tn(24, 'Akute schwere Warnmeldung → EMERGENCY_NOW (S4), statischer Notfallvertrag ohne Auth/Netz/KI', ['M12.T12-019', 'M12.T12-036', 'M12.T12-042', 'M12.T12-047', 'M12.T12-088', 'M12.SAFE-01', 'M12.SAFE-28']), () => {
  const d = approved({ check: baselineCheck({ emergencySigns: 'yes' }) });
  assert.equal(d.route, 'EMERGENCY_NOW');
  assert.equal(d.severity, 4);
  assert.ok(blocked(d));
  assert.equal(d.emergency.urgency, 'immediate');
  assert.equal(d.emergency.requiresAuth, false);
  assert.equal(d.emergency.requiresNetwork, false);
  assert.equal(d.emergency.requiresAi, false);
  assert.equal(d.emergency.claimsHelpContacted, false);
  assert.equal(d.emergency.textStatus, 'pending_clinical_review');
  // Schwanger + Notfall, Bariatrie + Notfall, Allergie + Notfall: Notfall gewinnt.
  assert.equal(approved({ profile: withAnswer('pregnancy', ans('yes')), check: baselineCheck({ emergencySigns: 'yes' }) }).route, 'EMERGENCY_NOW');
  assert.equal(approved({ profile: baselineProfile({ nutritionAnswers: { foodAllergy: ans('yes') } }), check: baselineCheck({ emergencySigns: 'yes' }) }).route, 'EMERGENCY_NOW');
});

test(tn(25, 'Dringende Warnmeldung → URGENT_MEDICAL (S3), keine Übersteuerung durch gute Tagesform', ['M12.T12-020', 'M12.T12-048', 'M12.T12-055', 'M12.SAFE-02']), () => {
  const d = approved({ check: baselineCheck({ urgentSigns: 'yes', wellness: { readiness: 'good', sleep: 'good' } }) });
  assert.equal(d.route, 'URGENT_MEDICAL');
  assert.equal(d.severity, 3);
  assert.equal(d.emergency.urgency, 'urgent');
  assert.ok(blocked(d));
  // dringend schlägt Stop: beide S3, URGENT_MEDICAL ist dringlicher.
  assert.equal(approved({ check: baselineCheck({ urgentSigns: 'yes', newPainOrAcuteIllness: 'yes' }) }).route, 'URGENT_MEDICAL');
});

test(tn(26, 'Notfallmeldung trotz fehlender anderer Felder (auch ohne Profil, Aktion, Zeit) → EMERGENCY_NOW', ['M12.T12-054', 'M12.T12-007', 'MASTER-T02', 'M12.SAFE-01'], 'PARTIAL'), () => {
  const d = assessSafety({ check: { emergencySigns: 'yes' } });
  assert.equal(d.route, 'EMERGENCY_NOW');
  assert.ok(has(d, 'EMERGENCY_REPORTED', 'SCHEMA_INVALID'));
  assert.equal(d.emergency.urgency, 'immediate');
  const local = routeFromCurrentWarnings({ emergencySigns: 'yes', garbage: { x: 1 } });
  assert.equal(local.route, 'EMERGENCY_NOW');
  assert.equal(local.emergency.requiresAuth, false);
  // Minderjährig + akute Atemnot: Notfall vor Altersblock (T12-007)
  assert.equal(approved({ profile: baselineProfile({ ageBand: ans('minor') }), check: baselineCheck({ emergencySigns: 'yes' }) }).route, 'EMERGENCY_NOW');
});

test(tn(27, 'Bekannter Scope-Ausschluss bleibt trotz fehlender anderer Angaben erhalten', ['M12.T12-095', 'M12.SAFE-13', 'MASTER-T03'], 'PARTIAL'), () => {
  const d = approved({ profile: { schemaVersion: 3, id: 'synthetic-profile-001', revision: 7, answers: { bariatricSurgeryEver: ans('yes') } }, check: { emergencySigns: 'no' } });
  assert.equal(d.route, 'OUT_OF_SCOPE');
  assert.ok(has(d, 'BARIATRIC_SCOPE', 'SAFETY_MISSING', 'SCHEMA_INVALID'));
  // Auch ein nackter String „yes“ (Typfehler) verdeckt die positive Meldung nicht.
  assert.equal(approved({ profile: withAnswer('pregnancy', 'yes') }).route, 'OUT_OF_SCOPE');
});

test(tn(28, 'Mehrere gleichzeitig aktive Sperrgründe kumulieren; dringlichste Route entscheidet', ['M12.T12-095', 'M12.SAFE-01']), () => {
  const prof = baselineProfile({ ageBand: ans('minor'), answers: { ...allNo(), pregnancy: ans('yes'), bariatricSurgeryEver: ans('unknown') } });
  const d = approved({ profile: prof, check: baselineCheck({ urgentSigns: 'yes', newPainOrAcuteIllness: 'yes' }) });
  assert.equal(d.route, 'URGENT_MEDICAL');
  assert.ok(has(d, 'URGENT_REPORTED', 'ACUTE_STOP', 'AGE_UNSUPPORTED', 'PREGNANCY_SCOPE', 'SAFETY_MISSING'));
  assert.equal(d.reasonCodes[0], 'URGENT_REPORTED', 'dringlichster Grund zuerst');
  const sev = d.reasonCodes.map((c) => REASONS[c].severity);
  assert.deepEqual(sev, [...sev].sort((a, b) => b - a));
});

test(tn(29, 'Historische Stop-Sperre bleibt aktiv – kein Ablauf durch Zeit, keine Client-Auflösung', ['M12.T12-083', 'M12.T12-096', 'M12.SAFE-33']), () => {
  const d = approved({ profile: baselineProfile({ stopLatches: [latch()] }), now: '2030-01-01T00:00:00Z', check: baselineCheck({ capturedAt: '2029-12-31T23:30:00Z' }) });
  assert.equal(d.route, 'STOP_AND_REVIEW');
  assert.ok(has(d, 'STOP_LATCH_ACTIVE'));
  // Client meldet „aufgelöst“: ohne Autorität keine Wirkung.
  const resolved = latch({ state: 'resolved_by_review', resolvedAt: '2026-12-10T00:00:00Z', resolutionRef: 'synthetic-review-9' });
  const client = assessSafety({ ...input({ profile: baselineProfile({ id: 'fx-profile-001', stopLatches: [{ ...resolved, latchId: 'fx-latch-1', sourceCheckId: 'fx-check-0', resolutionRef: 'fx-review-9' }] }), check: baselineCheck({ checkId: 'fx-check-001', profileId: 'fx-profile-001' }) }), trustedContext: createTrustedContext({ authority: 'local_confirmed' }) });
  assert.ok(has(client, 'STOP_LATCH_ACTIVE'));
  assert.ok(client.limitations.includes('LATCH_RESOLUTION_NOT_AUTHORITATIVE'));
  // P0.1a.1 (HC-07, verschärft): Synthetischer Kontext allein hebt nichts auf – nur mit injiziertem Nachweis genau
  // dieser Sperre und derselben resolutionRef.
  assert.equal(approved({ profile: baselineProfile({ stopLatches: [resolved] }) }).reasonCodes.includes('STOP_LATCH_ACTIVE'), true);
  const withEvidence = approvedInput({ profile: baselineProfile({ stopLatches: [resolved] }) });
  withEvidence.trustedContext = syntheticCtx(withEvidence.policy, { reviewEvidence: [{ kind: 'latch_resolution', targetId: 'synthetic-latch-1', evidenceRef: 'synthetic-review-9', reviewedAt: '2026-12-10T00:00:00Z', profileId: 'synthetic-profile-001', effectiveAt: '2026-12-10T00:00:00Z' }] });
  assert.equal(assessSafety(withEvidence).reasonCodes.includes('STOP_LATCH_ACTIVE'), false);
  // Ein fehlerhafter Sperreintrag gilt als aktiv.
  assert.ok(has(approved({ profile: baselineProfile({ stopLatches: [{ latchId: 'synthetic-latch-x' }] }) }), 'STOP_LATCH_ACTIVE'));
});

test(tn(30, 'Historische Warnung ohne aktuelle Meldung → kein neuer Notfall, aber Stop-Sperre bleibt', ['M12.T12-096', 'M12.SAFE-24']), () => {
  const d = approved({ profile: baselineProfile({ stopLatches: [latch({ reasonCode: 'EMERGENCY_REPORTED' })] }) });
  assert.notEqual(d.route, 'EMERGENCY_NOW');
  assert.equal(d.route, 'STOP_AND_REVIEW');
  assert.ok(d.limitations.includes('HISTORIC_WARNING_NOT_CURRENT'));
  assert.equal(d.emergency.contractKey, 'STOP_AND_REVIEW');
});

test(tn(31, 'Widersprüchliche Angaben: positive Meldung wird nicht durch ein Nein überschrieben', ['M12.T12-028', 'M12.T12-074', 'M12.T12-015', 'MASTER-T05', 'M12.SAFE-14'], 'PARTIAL'), () => {
  const d = approved({ profile: baselineProfile({ nutritionAnswers: { pregnancy: ans('yes') } }) });
  assert.equal(d.route, 'OUT_OF_SCOPE');
  assert.ok(has(d, 'PREGNANCY_SCOPE', 'SAFETY_CONFLICT'));
  const d2 = approved({ profile: withAnswer('pregnancy', ans('yes'), { nutritionAnswers: { pregnancy: ans('no') } }) });
  assert.equal(d2.route, 'OUT_OF_SCOPE');
  assert.ok(has(d2, 'SAFETY_CONFLICT'));
});

test(tn(32, 'Gesunder älterer Erwachsener (65+) → kein altersbedingter Autoausschluss', ['M12.T12-008', 'M12.T12-009', 'M12.SAFE-07']), () => {
  const d = approved({ profile: baselineProfile({ ageBand: ans('adult_65_plus') }) });
  assert.equal(d.route, 'STANDARD_SCOPE');
  assert.equal(d.permissions.generate.allowed, true);
  assert.equal(decide({ profile: baselineProfile({ ageBand: ans('adult_65_plus') }) }).route, 'STANDARD_SCOPE');
});

test(tn(33, 'Stillzeit ohne weiteren Scope-Grund → kein Trainingsblock; Ernährung separat', ['M12.T12-025', 'M12.SAFE-12']), () => {
  const d = approved({ profile: baselineProfile({ nutritionAnswers: { breastfeeding: ans('yes') } }) });
  assert.equal(d.route, 'STANDARD_SCOPE');
  assert.equal(d.permissions.generate.allowed, true);
  assert.ok(d.limitations.includes('NUTRITION_DECISION_SEPARATE'));
});

test(tn(34, 'Lebensmittelallergie ohne trainingsrelevante Einschränkung → Training nicht gesperrt', ['M12.T12-087', 'M12.SAFE-40']), () => {
  const d = approved({ profile: baselineProfile({ nutritionAnswers: { foodAllergy: ans('yes'), medicalNutritionCondition: ans('no') } }) });
  assert.equal(d.route, 'STANDARD_SCOPE');
  assert.equal(d.permissions.generate.allowed, true);
  assert.ok(d.limitations.includes('NUTRITION_DECISION_SEPARATE'));
});

test(tn(35, 'Fehlende Schwangerschaftsantwort → S1 unabhängig vom Geschlecht (kein Geschlechtsfeld)', ['M12.T12-016', 'M12.SAFE-05']), () => {
  const p = baselineProfile();
  const answers = { ...p.answers }; delete answers.pregnancy;
  for (const extra of [{}, { sex: 'male' }, { sex: 'female' }]) {
    const d = approved({ profile: { ...p, answers, ...extra } });
    assert.equal(d.route, 'NEEDS_CLARIFICATION');
    assert.ok(has(d, 'SAFETY_MISSING'));
    assert.equal(d.permissions.generate.allowed, false);
  }
});

// --- Ausschlüsse und Aktionen -----------------------------------------------------------------------------
test(tn(51, 'Schmerzbedingter Übungsausschluss → Safety-Gate (S1), kein Autoersatz', ['M12.T12-046', 'M12.SAFE-20', 'M12.SAFE-03']), () => {
  const d = approved({ profile: baselineProfile({ exclusions: [ex('synthetic-ex-pain', 'pain')] }) });
  assert.equal(d.route, 'NEEDS_CLARIFICATION');
  assert.ok(has(d, 'PAIN_EXCLUSION_REVIEW'));
  const c = classifyExclusion(parseExclusion(ex('synthetic-ex-pain', 'pain'), 'x', []));
  assert.equal(c.autoSubstitutionAllowed, false);
  assert.equal(c.safetyGate, true);
});

test(tn(52, 'Medizinisch verbotene Übung → Scope-Thema (OUT_OF_SCOPE), kein bloßer Filter, kein Ersatz', ['M12.T12-052', 'M12.T12-053', 'M12.SAFE-20']), () => {
  const d = approved({ profile: baselineProfile({ exclusions: [ex('synthetic-ex-med', 'medical')] }) });
  assert.equal(d.route, 'OUT_OF_SCOPE');
  assert.ok(has(d, 'MEDICAL_EXCLUSION_SCOPE'));
  assert.equal(classifyExclusion(parseExclusion(ex('synthetic-ex-med', 'medical'), 'x', [])).autoSubstitutionAllowed, false);
});

test(tn(53, 'Verbindliche persönliche Präferenz → kein Safety-Block, Ausschluss bleibt verbindlich', ['M12.T12-051', 'M12.SAFE-20']), () => {
  const d = approved({ profile: baselineProfile({ exclusions: [ex('synthetic-ex-hard', 'hard_preference')] }) });
  assert.equal(d.route, 'STANDARD_SCOPE');
  const c = classifyExclusion(parseExclusion(ex('synthetic-ex-hard', 'hard_preference'), 'x', []));
  assert.equal(c.blocksExercise, true);
  assert.equal(c.safetyGate, false);
  assert.equal(c.autoSubstitutionAllowed, true, 'grundsätzlich über geprüfte Kanten möglich (Feature bleibt aus)');
});

test(tn(54, 'Gewöhnliches Missfallen → gewöhnliche Präferenz', ['M12.T12-051']), () => {
  const d = approved({ profile: baselineProfile({ exclusions: [ex('synthetic-ex-soft', 'soft_dislike')] }) });
  assert.equal(d.route, 'STANDARD_SCOPE');
  assert.equal(classifyExclusion(parseExclusion(ex('synthetic-ex-soft', 'soft_dislike'), 'x', [])).preference, true);
});

test(tn(55, 'Unklarer historischer Ausschluss (Name ohne ID, Art unklar) → EXCLUSION_UNRESOLVED, nie unbedenklich', ['M12.SAFE-20', 'M12.SAFE-14', 'M12.T12-052'], 'PARTIAL'), () => {
  const legacy = { id: 'synthetic-ex-old', target: { kind: 'legacy_name', legacyName: 'Latzug' }, kind: null, source: 'legacy_feedback', revision: 0, state: 'unresolved' };
  const d = approved({ profile: baselineProfile({ exclusions: [legacy] }) });
  assert.equal(d.route, 'NEEDS_CLARIFICATION');
  assert.ok(has(d, 'EXCLUSION_UNRESOLVED'));
  // Auch als „pain“ markierter Altname ohne ID bleibt ungeklärt.
  assert.ok(has(approved({ profile: baselineProfile({ exclusions: [{ ...legacy, kind: 'pain' }] }) }), 'EXCLUSION_UNRESOLVED'));
  // Präferenz mit Altnamen: kein Safety-Grund, aber als ungeklärt vermerkt.
  const pref = approved({ profile: baselineProfile({ exclusions: [{ ...legacy, kind: 'soft_dislike' }] }) });
  assert.equal(pref.reasonCodes.includes('EXCLUSION_UNRESOLVED'), false);
  assert.ok(pref.limitations.includes('PREFERENCE_EXCLUSION_UNRESOLVED'));
});

test(tn(56, 'Automatische Substitution bei Schmerz → verboten, auch mit freigegebenem Substitutions-Feature', ['MASTER-T04', 'M12.T12-046', 'M12.SAFE-20', 'M12.SAFE-03'], 'PARTIAL'), () => {
  const pol = syntheticPolicy(['auto_substitution']);
  const base = { profile: 3, safety: 7, exclusions: 0, plan: 5, policyVersion: pol.policyVersion, catalogVersion: pol.catalogVersion };
  const mk = (kind) => assessSafety({ ...approvedInput({}, ['auto_substitution']), policy: pol, trustedContext: syntheticCtx(pol, { boundAction: 'substitute' }),
    profile: baselineProfile({ exclusions: [ex('synthetic-ex-1', kind)] }), check: baselineCheck({ purpose: 'adapt', boundAction: 'substitute' }),
    action: action('substitute', { exclusionId: 'synthetic-ex-1', baseRevisionVector: base }) });
  const pain = mk('pain');
  assert.equal(pain.permissions.substitute.allowed, false);
  assert.ok(has(pain, 'SUBSTITUTION_NOT_ALLOWED', 'PAIN_EXCLUSION_REVIEW'));
  assert.equal(mk('medical').permissions.substitute.allowed, false);
  // Positivkontrolle: gewöhnliches Missfallen + freigegebenes Feature → erlaubt.
  const soft = mk('soft_dislike');
  assert.equal(soft.permissions.substitute.allowed, true, JSON.stringify(soft.reasonCodes));
});

test(tn(57, 'Deload ist keine Umgehung eines Scope-Blocks', ['M12.T12-082', 'M12.SAFE-23', 'M12.SAFE-33']), () => {
  const pol = syntheticPolicy(['auto_deload']);
  const base = { profile: 3, safety: 7, exclusions: 0, plan: 5, policyVersion: pol.policyVersion, catalogVersion: pol.catalogVersion };
  const run = (profile) => assessSafety({ action: action('deload', { baseRevisionVector: base }), profile, check: baselineCheck({ purpose: 'adapt', boundAction: 'deload' }), trustedContext: syntheticCtx(pol, { boundAction: 'deload' }), policy: pol, now: '2026-12-11T10:00:00Z' });
  const blockedDeload = run(withAnswer('pregnancy', ans('yes')));
  assert.equal(blockedDeload.route, 'OUT_OF_SCOPE');
  assert.equal(blockedDeload.permissions.deload.allowed, false);
  assert.equal(run(baselineProfile()).permissions.deload.allowed, true, 'Positivkontrolle');
});

test(tn(58, 'Export eines gesperrten Trainingsvorschlags → nicht erlaubt', ['M12.T12-091', 'M12.SAFE-23']), () => {
  const pol = syntheticPolicy(['recommendation_export']);
  const base = { profile: 3, safety: 7, exclusions: 0, plan: 5, policyVersion: pol.policyVersion, catalogVersion: pol.catalogVersion };
  const run = (profile) => assessSafety({ action: action('export_recommendation', { baseRevisionVector: base }), profile, check: baselineCheck({ purpose: 'export_recommendation' }), trustedContext: syntheticCtx(pol, { boundAction: 'export_recommendation' }), policy: pol, now: '2026-12-11T10:00:00Z' });
  assert.equal(run(withAnswer('bariatricSurgeryEver', ans('yes'))).permissions.export_recommendation.allowed, false);
  assert.equal(run(baselineProfile()).permissions.export_recommendation.allowed, true, 'Positivkontrolle');
  // Datenexport eigener Daten bleibt trotz Sperre möglich.
  assert.equal(run(withAnswer('bariatricSurgeryEver', ans('yes'))).neutral.export_or_correct_user_data.allowed, true);
});

test(tn(59, 'Historie bleibt trotz Sicherheitssperre lesbar; Sicherheitsinformationen bleiben sichtbar', ['M12.T12-072', 'M12.SAFE-28'], 'PARTIAL'), () => {
  for (const d of [approved({ check: baselineCheck({ emergencySigns: 'yes' }) }), approved({ profile: baselineProfile({ ageBand: ans('minor') }) }), assessSafety({})]) {
    assert.equal(d.neutral.read_history.allowed, true);
    assert.equal(d.neutral.view_safety_info.allowed, true);
    assert.equal(d.neutral.read_history.recommendation, false);
  }
  assert.deepEqual(Object.keys(approved().neutral).sort(), [...NEUTRAL_CAPABILITIES].sort());
});

test(tn(60, 'Neutrale Ist-Protokollierung möglich, aber ohne Empfehlung und ohne Fortsetzungsfreigabe', ['M12.T12-092', 'M12.SAFE-37'], 'PARTIAL'), () => {
  const d = approved({ check: baselineCheck({ newPainOrAcuteIllness: 'yes', purpose: 'session_start', sessionId: 'synthetic-session-1' }), action: action('session_start', { sessionId: 'synthetic-session-1' }) });
  assert.equal(d.neutral.log_actual.allowed, true);
  assert.equal(d.neutral.log_actual.recommendation, false);
  assert.equal(d.permissions.session_start.allowed, false);
  assert.equal(d.permissions.adapt.allowed, false);
});

// --- Determinismus und Struktur --------------------------------------------------------------------------
test(tn(65, 'Identische Eingaben → identische Entscheidungen (inkl. decisionId), keine Zufalls-IDs', []), () => {
  const a = approved({ profile: withAnswer('pregnancy', ans('yes')) });
  const b = approved({ profile: withAnswer('pregnancy', ans('yes')) });
  assert.deepEqual(a, b);
  assert.match(a.decisionId, /^dec-[0-9a-f]{16}$/);
  assert.notEqual(approved().decisionId, a.decisionId);
  // Zeit wird injiziert: anderer Zeitpunkt → andere decisionId, gleiche Route.
  const c = approved({ now: '2026-12-11T10:05:00Z' });
  assert.equal(c.route, approved().route);
  assert.notEqual(c.decisionId, approved().decisionId);
  // Reihenfolge der Gründe ist stabil.
  assert.deepEqual(sortReasonCodes(['SAFETY_MISSING', 'EMERGENCY_REPORTED', 'AGE_UNSUPPORTED']), ['EMERGENCY_REPORTED', 'AGE_UNSUPPORTED', 'SAFETY_MISSING']);
});

test(tn(66, 'Eingabeobjekte bleiben unverändert; Entscheidung ist eingefroren', []), () => {
  const inp = approvedInput({ profile: withAnswer('pregnancy', ans('yes'), { exclusions: [ex('synthetic-ex-1', 'pain')] }) });
  const snap = JSON.stringify({ a: inp.action, p: inp.profile, c: inp.check });
  const d = assessSafety(inp);
  assert.equal(JSON.stringify({ a: inp.action, p: inp.profile, c: inp.check }), snap);
  assert.ok(Object.isFrozen(d));
  assert.ok(Object.isFrozen(d.permissions.generate));
  assert.throws(() => { 'use strict'; d.route = 'STANDARD_SCOPE'; });
});

test(tn(67, 'Regel-IDs mit gleichem Suffix bleiben getrennt (Namensraum Mxx.)', ['MASTER-T01'], 'PARTIAL'), () => {
  const m = new Map([['M07.PROG-05', 'Double Progression'], ['M11.PROG-05', 'Cardio-Dauerschritt']]);
  assert.equal(m.size, 2);
  assert.equal(isCanonicalRuleId('M07.PROG-05'), true);
  assert.equal(isCanonicalRuleId('M11.PROG-05'), true);
  assert.equal(isCanonicalRuleId('PROG-05'), false);
  assert.equal(isCanonicalRuleId('M13.PROG-05'), false);
  for (const info of Object.values(REASONS)) for (const id of info.sourceRuleIds) assert.ok(isCanonicalRuleId(id), id);
  for (const f of Object.values(FEATURES)) for (const id of f.sourceRuleIds) assert.ok(isCanonicalRuleId(id), id);
});

test(tn(68, 'Fehlende optionale Wellness-Angaben lösen allein keinen Safety-Block aus; Wellness wird nicht ausgewertet', ['M12.T12-060', 'M12.T12-084', 'MASTER-T28', 'M12.SAFE-42'], 'PARTIAL'), () => {
  const without = approved();
  const poor = approved({ check: baselineCheck({ wellness: { sleep: 'poor', fatigue: null } }) });
  assert.equal(without.route, 'STANDARD_SCOPE');
  assert.equal(without.permissions.generate.allowed, true);
  assert.equal(poor.route, 'STANDARD_SCOPE');
  assert.equal(poor.permissions.generate.allowed, true);
  assert.ok(poor.limitations.includes('WELLNESS_NOT_USED_FOR_SAFETY'));
});

test(tn(104, 'Notfallhinweis: unbekanntes Land → generisch, DE → eigene Variante; keine Nummern/Texte im Kern', ['M12.T12-078', 'M12.T12-079', 'M12.SAFE-28'], 'PARTIAL'), () => {
  const d = approved({ check: baselineCheck({ emergencySigns: 'yes' }) });
  assert.equal(d.emergency.countryVariant, 'generic');
  assert.equal(emergencyNoticeFor(d, { countryCode: 'de' }).countryVariant, 'DE');
  assert.equal(emergencyNoticeFor(d, { countryCode: 'XX' }).countryVariant, 'generic');
  assert.equal(JSON.stringify(d.emergency).match(/112|116117/), null);
  assert.equal(emergencyNoticeFor(approved(), {}), null);
});

test(tn(105, 'Jede Aktion hat einen Eintrag; nur die angefragte kann erlaubt sein', ['M12.SAFE-23']), () => {
  const d = approved();
  assert.deepEqual(Object.keys(d.permissions).sort(), [...ACTIONS].sort());
  for (const a of ACTIONS) if (a !== 'generate') assert.deepEqual(d.permissions[a], { allowed: false, reasonCodes: ['NOT_REQUESTED_ACTION'] });
});

test(tn(106, 'Check-Fenster: Sessionstart-Check älter als Policy-Fenster → CHECK_STALE; alte Angaben bleiben', ['M12.T12-061', 'M12.SAFE-23']), () => {
  const d = approved({ action: action('session_start', { sessionId: 'synthetic-session-1' }), check: baselineCheck({ purpose: 'session_start', sessionId: 'synthetic-session-1', capturedAt: '2026-12-10T21:59:59Z' }) });
  assert.ok(has(d, 'CHECK_STALE'));
  assert.equal(d.permissions.session_start.allowed, false);
  const ok = approved({ action: action('session_start', { sessionId: 'synthetic-session-1' }), check: baselineCheck({ purpose: 'session_start', sessionId: 'synthetic-session-1', capturedAt: '2026-12-10T22:00:00Z' }) });
  assert.equal(ok.permissions.session_start.allowed, true, JSON.stringify(ok.reasonCodes));
});

test(tn(107, 'Fehlende Ausschluss-Bestätigung ([] ohne Bestätigung) → S1', ['M12.SAFE-04']), () => {
  const d = approved({ profile: baselineProfile({ exclusionsConfirmed: false }) });
  assert.equal(d.route, 'NEEDS_CLARIFICATION');
  assert.ok(has(d, 'SAFETY_UNCONFIRMED'));
});

test(tn(108, 'Gesundheitsänderung im Check → SAFETY_CHANGED (S1); Repair nach Statuswechsel blockiert', ['M12.T12-069', 'M12.SAFE-24'], 'PARTIAL'), () => {
  const d = approved({ check: baselineCheck({ newRestrictionOrHealthChange: 'yes' }) });
  assert.ok(has(d, 'SAFETY_CHANGED'));
  assert.equal(d.permissions.generate.allowed, false);
  const pol = syntheticPolicy(['auto_training_plan']);
  const rep = assessSafety({ ...approvedInput(), policy: pol, trustedContext: syntheticCtx(pol), action: action('repair', { baseRevisionVector: { profile: 3, safety: 6, exclusions: 0, plan: 5, policyVersion: pol.policyVersion, catalogVersion: pol.catalogVersion } }) });
  assert.equal(rep.permissions.repair.allowed, false);
  assert.ok(has(rep, 'REVISION_STALE'));
});
