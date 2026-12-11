// Phase P0.1a: kanonische Datenverträge v3 (js/core/contracts.js). Nur synthetische Daten, keine Netz-/KI-Aufrufe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../js/core/contracts.js';
import { assessSafety } from '../js/core/safety.js';
import { input, baselineProfile, baselineCheck, action, withAnswer, ans, tn } from './fixtures/safety/builders.mjs';

const errCodes = (r) => r.errors.map((e) => `${e.path}:${e.code}`);
const decide = (over) => assessSafety(input(over));

test(tn(1, 'Vollständiges unterstütztes Erwachsenenprofil ist vertragsgemäß; Draft-Policy → S0 + FEATURE_NOT_RELEASED', ['M12.T12-001', 'M12.SAFE-31', 'M12.SAFE-32']), () => {
  const p = C.validateSafetyProfile(baselineProfile());
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.equal(C.validateSafetyCheck(baselineCheck()).ok, true);
  assert.equal(C.validateActionContext(action()).ok, true);
  const d = decide();
  assert.equal(d.route, 'STANDARD_SCOPE');
  assert.equal(d.severity, 0);
  assert.ok(d.reasonCodes.includes('FEATURE_NOT_RELEASED'));
  assert.ok(d.reasonCodes.includes('POLICY_NOT_APPROVED'));
  assert.equal(d.permissions.generate.allowed, false);
  assert.ok(Object.values(d.permissions).every((x) => x.allowed === false));
  assert.ok(d.limitations.includes('S0_IS_NOT_MEDICAL_CLEARANCE'));
});

test(tn(2, 'Fehlendes Safety-Feld → Schemafehler + SAFETY_MISSING, nie „no“', ['M12.T12-057', 'M12.SAFE-04']), () => {
  const prof = baselineProfile();
  const answers = { ...prof.answers };
  delete answers.bariatricSurgeryEver;
  const p = C.validateSafetyProfile({ ...prof, answers });
  assert.equal(p.ok, false);
  assert.ok(errCodes(p).includes('profile.answers.bariatricSurgeryEver:missing'));
  assert.equal(p.answers.bariatricSurgeryEver.value, null);
  const d = decide({ profile: { ...prof, answers } });
  assert.equal(d.route, 'NEEDS_CLARIFICATION');
  assert.ok(d.reasonCodes.includes('SAFETY_MISSING'));
});

test(tn(3, 'null als Pflichtantwort → fehlt, nie „no“', ['M12.T12-057', 'M12.SAFE-04']), () => {
  const p = C.validateSafetyProfile(withAnswer('pregnancy', null));
  assert.ok(errCodes(p).includes('profile.answers.pregnancy:missing'));
  assert.equal(p.answers.pregnancy.value, null);
  const p2 = C.validateSafetyProfile(withAnswer('pregnancy', ans(null)));
  assert.ok(errCodes(p2).includes('profile.answers.pregnancy.value:missing') || errCodes(p2).includes('profile.answers.pregnancy.value:type'));
  assert.equal(p2.answers.pregnancy.confirmed, false);
  assert.equal(decide({ profile: withAnswer('pregnancy', null) }).route, 'NEEDS_CLARIFICATION');
  const c = C.validateSafetyCheck(baselineCheck({ emergencySigns: null }));
  assert.equal(c.ok, false);
  assert.equal(c.warnings.emergencySigns, 'missing');
});

test(tn(4, 'Leerer String → Enum-Fehler, nie „no“', ['M12.T12-057', 'M12.T12-058']), () => {
  const p = C.validateSafetyProfile(withAnswer('pregnancy', ans('')));
  assert.ok(errCodes(p).includes('profile.answers.pregnancy.value:enum'));
  assert.equal(p.answers.pregnancy.value, null);
  assert.equal(decide({ profile: withAnswer('pregnancy', ans('')) }).route, 'NEEDS_CLARIFICATION');
  assert.equal(decide({ check: baselineCheck({ urgentSigns: '' }) }).route, 'NEEDS_CLARIFICATION');
});

test(tn(5, 'Boolean statt Enum (false/true) → Typfehler, kein Casting', ['M12.T12-058', 'M12.SAFE-04']), () => {
  for (const v of [false, true]) {
    const p = C.validateSafetyProfile(withAnswer('exerciseRelevantCondition', ans(v)));
    assert.ok(errCodes(p).includes('profile.answers.exerciseRelevantCondition.value:type'));
    assert.equal(p.answers.exerciseRelevantCondition.value, null);
    assert.equal(p.answers.exerciseRelevantCondition.confirmed, false);
  }
  const d = decide({ profile: withAnswer('exerciseRelevantCondition', ans(false)), check: baselineCheck({ emergencySigns: false }) });
  assert.equal(d.route, 'NEEDS_CLARIFICATION');
  assert.ok(d.reasonCodes.includes('SAFETY_MISSING'));
  // Auch der String "false" ist kein Nein.
  assert.equal(C.validateSafetyProfile(withAnswer('exerciseRelevantCondition', ans('false'))).answers.exerciseRelevantCondition.value, null);
});

test(tn(6, 'Zahl statt Enum (0/1) → Typfehler, kein Casting', ['M12.T12-058']), () => {
  for (const v of [0, 1]) {
    const p = C.validateSafetyProfile(withAnswer('medicalRestrictionOrRecovery', ans(v)));
    assert.ok(errCodes(p).includes('profile.answers.medicalRestrictionOrRecovery.value:type'));
    assert.equal(p.answers.medicalRestrictionOrRecovery.value, null);
  }
  assert.equal(C.validateSafetyCheck(baselineCheck({ newPainOrAcuteIllness: 0 })).warnings.newPainOrAcuteIllness, 'missing');
});

test(tn(7, 'Unbekannter Enum-Wert, Objekt oder „not_applicable“ ohne vorgesehenes Thema → abgelehnt', ['M12.T12-058', 'M12.SAFE-05']), () => {
  assert.ok(errCodes(C.validateSafetyProfile(withAnswer('pregnancy', ans('nein')))).includes('profile.answers.pregnancy.value:enum'));
  assert.ok(errCodes(C.validateSafetyProfile(withAnswer('pregnancy', ans({ v: 'no' })))).includes('profile.answers.pregnancy.value:type'));
  const na = C.validateSafetyProfile(withAnswer('pregnancy', ans('not_applicable')));
  assert.ok(errCodes(na).includes('profile.answers.pregnancy.value:not_applicable_forbidden'));
  assert.equal(na.answers.pregnancy.value, null);
  assert.equal(C.NOT_APPLICABLE_TOPICS.length, 0);
  assert.ok(errCodes(C.validateSafetyProfile(baselineProfile({ ageBand: ans('adult') }))).includes('profile.ageBand.value:enum'));
  assert.ok(errCodes(C.validateSafetyCheck(baselineCheck({ purpose: 'everything' }))).includes('check.purpose:enum'));
});

test(tn(8, '„unknown“ ist gültig, aber nie „no“ → S1; bei aktueller Warnfrage Hilfeangebot', ['M12.T12-056', 'M12.SAFE-04']), () => {
  const p = C.validateSafetyProfile(withAnswer('birthWithin12Months', ans('unknown')));
  assert.equal(p.ok, true);
  assert.equal(p.answers.birthWithin12Months.value, 'unknown');
  const d = decide({ profile: withAnswer('birthWithin12Months', ans('unknown')) });
  assert.equal(d.route, 'NEEDS_CLARIFICATION');
  assert.ok(d.reasonCodes.includes('SAFETY_MISSING'));
  const e = decide({ check: baselineCheck({ emergencySigns: 'unknown' }) });
  assert.equal(e.route, 'NEEDS_CLARIFICATION');
  assert.ok(e.reasonCodes.includes('CHECK_WARNING_UNCLEAR'));
  assert.equal(e.emergency.contractKey, 'WARNING_UNCLEAR');
  assert.equal(e.permissions.generate.allowed, false);
});

test(tn(9, '„declined“ → kein Plan, Block erklärt, keine erzwungene Antwort', ['M12.T12-059', 'M12.SAFE-04']), () => {
  const d = decide({ profile: withAnswer('eatingDisorderOrCompensatoryExerciseConcern', ans('declined')) });
  assert.equal(d.route, 'NEEDS_CLARIFICATION');
  assert.ok(d.reasonCodes.includes('SAFETY_DECLINED'));
  assert.equal(decide({ profile: baselineProfile({ ageBand: ans('declined') }) }).reasonCodes.includes('SAFETY_DECLINED'), true);
  assert.equal(decide({ check: baselineCheck({ urgentSigns: 'declined' }) }).reasonCodes.includes('CHECK_WARNING_UNCLEAR'), true);
});

test(tn(10, 'Ungültige Zeitstempel (Format, Kalender, Zeitzone) werden abgelehnt', ['M12.SAFE-24']), () => {
  for (const ts of ['2026-12-11', '2026-12-11T10:00:00', '2026-12-11T10:00:00+01:00', '2026-02-30T10:00:00Z', '2026-12-11T25:00:00Z', 1765447200000, '']) {
    assert.equal(C.isIsoUtc(ts), false, String(ts));
  }
  assert.equal(C.isIsoUtc('2026-12-11T10:00:00Z'), true);
  assert.equal(C.isIsoUtc('2026-12-11T10:00:00.123Z'), true);
  assert.ok(errCodes(C.validateSafetyCheck(baselineCheck({ capturedAt: '11.12.2026 10:00' }))).includes('check.capturedAt:timestamp'));
  assert.ok(errCodes(C.validateSafetyProfile(withAnswer('pregnancy', ans('no', { confirmedAt: 'gestern' })))).includes('profile.answers.pregnancy.confirmedAt:timestamp'));
  assert.equal(decide({ check: baselineCheck({ capturedAt: '2026-13-01T00:00:00Z' }) }).route, 'NEEDS_CLARIFICATION');
  assert.ok(decide({ now: 'jetzt' }).reasonCodes.includes('CLOCK_INVALID'));
  // Check aus der Zukunft
  assert.ok(decide({ check: baselineCheck({ capturedAt: '2026-12-11T11:00:00Z' }) }).reasonCodes.includes('CLOCK_INVALID'));
});

test(tn(11, 'Fehlende Versionsnummer → abgelehnt', ['M12.T12-064', 'M12.SAFE-29']), () => {
  const { schemaVersion, ...noSchema } = baselineProfile();
  assert.ok(errCodes(C.validateSafetyProfile(noSchema)).includes('profile.schemaVersion:missing'));
  const { protocolVersion, ...noProto } = action();
  const d = decide({ action: noProto });
  assert.ok(d.reasonCodes.includes('PROTOCOL_VERSION_UNSUPPORTED'));
  assert.equal(d.permissions.generate.allowed, false);
  const { schemaVersion: s2, ...noCheckSchema } = baselineCheck();
  assert.ok(errCodes(C.validateSafetyCheck(noCheckSchema)).includes('check.schemaVersion:missing'));
});

test(tn(12, 'Falsche Protokollversion (2 oder 4) → keine v3-Auswertung, kein stilles Mischen', ['M12.T12-064', 'MASTER-T17'], 'PARTIAL'), () => {
  for (const v of [2, 4, '3']) {
    const d = decide({ action: action('generate', { protocolVersion: v }) });
    assert.ok(d.reasonCodes.includes('PROTOCOL_VERSION_UNSUPPORTED'), String(v));
    assert.equal(d.route, 'NEEDS_CLARIFICATION');
  }
  assert.ok(errCodes(C.validateSafetyProfile(baselineProfile({ schemaVersion: 2 }))).includes('profile.schemaVersion:version'));
});

test(tn(13, 'Unbekannte Aktion → abgelehnt, keine Berechtigung', ['M12.SAFE-23', 'M12.SAFE-22']), () => {
  const d = decide({ action: action('autopilot') });
  assert.ok(d.reasonCodes.includes('ACTION_UNKNOWN'));
  assert.equal(d.action, null);
  assert.ok(Object.values(d.permissions).every((p) => p.allowed === false));
  assert.equal(C.validateActionContext(action('__proto__')).action, null);
  assert.equal(C.validateActionContext(action('toString')).action, null);
});

test(tn(14, 'Unerlaubte Objektfelder (sex, route, policyApproved, testMode) → abgelehnt', ['M12.SAFE-29', 'M12.SAFE-05', 'M12.SAFE-22']), () => {
  assert.ok(errCodes(C.validateSafetyProfile(baselineProfile({ sex: 'male' }))).includes('profile.sex:unknown_field'));
  assert.ok(errCodes(C.validateSafetyProfile(baselineProfile({ answers: { ...baselineProfile().answers, isHealthy: ans('yes') } }))).includes('profile.answers.isHealthy:unknown_field'));
  assert.ok(errCodes(C.validateSafetyCheck(baselineCheck({ route: 'STANDARD_SCOPE' }))).includes('check.route:unknown_field'));
  for (const k of ['route', 'severity', 'permissions', 'policyApproved', 'testMode', 'isAdmin', 'trustedContext']) {
    const r = C.validateActionContext(action('generate', { [k]: true }));
    assert.ok(errCodes(r).includes(`action.${k}:unknown_field`), k);
    assert.equal(decide({ action: action('generate', { [k]: true }) }).permissions.generate.allowed, false);
  }
});

test(tn(15, 'Prototype-Pollution-Eingaben werden abgelehnt und verändern Object.prototype nicht', ['M12.SAFE-29']), () => {
  const evil = JSON.parse('{"schemaVersion":3,"id":"synthetic-profile-001","revision":7,"__proto__":{"polluted":"yes","route":"STANDARD_SCOPE"},"constructor":{"prototype":{"polluted":"yes"}}}');
  const p = C.validateSafetyProfile(evil);
  assert.ok(errCodes(p).includes('profile.__proto__:forbidden_key'));
  assert.ok(errCodes(p).includes('profile.constructor:forbidden_key'));
  const evilAnswers = JSON.parse('{"__proto__":{"value":"no"}}');
  const p2 = C.validateSafetyProfile(baselineProfile({ answers: evilAnswers }));
  assert.ok(errCodes(p2).includes('profile.answers.__proto__:forbidden_key'));
  assert.equal(p2.answers.pregnancy.value, null);
  const evilCheck = JSON.parse('{"__proto__":{"emergencySigns":"no","confirmed":true}}');
  assert.equal(C.readCurrentWarnings(evilCheck).emergencySigns, 'missing');
  const evilAction = JSON.parse('{"schemaVersion":3,"protocolVersion":3,"action":"generate","clientClaims":{"__proto__":{"route":"STANDARD_SCOPE"}}}');
  assert.ok(errCodes(C.validateActionContext(evilAction)).includes('action.clientClaims:forbidden_key'));
  const d = decide({ profile: evil, check: evilCheck, action: evilAction });
  assert.equal(d.permissions.generate.allowed, false);
  assert.notEqual(d.route, 'STANDARD_SCOPE');
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  // Klasseninstanzen/fremde Prototypen sind keine einfachen Objekte.
  class Fake { constructor() { this.value = 'no'; } }
  assert.equal(C.isPlainObject(new Fake()), false);
  assert.equal(C.isPlainObject(Object.create({ value: 'no' })), false);
});

test(tn(101, 'Größen- und Typgrenzen: IDs, Listen, clientClaims', ['M12.SAFE-29']), () => {
  assert.equal(C.isId('x'.repeat(129)), false);
  assert.equal(C.isId('a b'), false);
  assert.ok(errCodes(C.validateSafetyProfile(baselineProfile({ id: 'x'.repeat(129) }))).includes('profile.id:too_long'));
  const many = Array.from({ length: 201 }, (_, i) => ({ id: `synthetic-ex-${i}`, target: { kind: 'exercise', exerciseId: `synthetic-exercise-${i}` }, kind: 'soft_dislike', source: 'synthetic', revision: 1, state: 'active' }));
  assert.ok(errCodes(C.validateSafetyProfile(baselineProfile({ exclusions: many }))).includes('profile.exclusions:too_many'));
  const claims = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, true]));
  assert.ok(errCodes(C.validateActionContext(action('generate', { clientClaims: claims }))).includes('action.clientClaims:too_many'));
  assert.ok(errCodes(C.validateActionContext(action('generate', { requestedFeatures: Array(17).fill('auto_deload') }))).includes('action.requestedFeatures:type'));
  assert.ok(errCodes(C.validateActionContext(action('generate', { clientClaims: { route: 'x'.repeat(65) } }))).includes('action.clientClaims.route:type'));
});

test(tn(102, 'Revisionsvektor: aktuell / veraltet / Konflikt / ungültig', ['M12.SAFE-24', 'M12.SAFE-25', 'M12.T12-071', 'M12.T12-073']), () => {
  const cur = { profile: 3, safety: 7, exclusions: 2, plan: 5, policyVersion: 'synthetic-policy-approved-1', catalogVersion: 'synthetic-catalog-1' };
  assert.equal(C.compareRevisionVectors(cur, cur).status, 'current');
  assert.equal(C.compareRevisionVectors({ ...cur, safety: 6 }, cur).status, 'stale');
  assert.equal(C.compareRevisionVectors({ ...cur, plan: null }, cur).status, 'stale');
  assert.equal(C.compareRevisionVectors({ ...cur, policyVersion: 'synthetic-policy-old' }, cur).status, 'stale');
  assert.equal(C.compareRevisionVectors({ ...cur, safety: 8 }, cur).status, 'conflict');
  assert.equal(C.compareRevisionVectors({ ...cur, plan: 6 }, { ...cur, plan: null }).status, 'conflict');
  for (const bad of [{ ...cur, safety: -1 }, { ...cur, safety: 1.5 }, { ...cur, safety: '7' }, { ...cur, extra: 1 }, null]) assert.equal(C.compareRevisionVectors(bad, cur).status, 'invalid');
});

test(tn(103, 'Übungsidentität: Bildnummer, Animationsdatei und demoId sind nicht autoritativ', ['M12.SAFE-20', 'M05.EX-01'], 'PARTIAL'), () => {
  for (const id of ['17', '04_0', 'demo:12', 'anim/male/04_0', 'db:Barbell_Bench_Press', 'img-17']) assert.equal(C.isAuthoritativeExerciseId(id), false, id);
  assert.equal(C.isAuthoritativeExerciseId('synthetic-exercise-bench-press'), true);
  const x = C.parseExclusion({ id: 'synthetic-ex-1', target: { kind: 'exercise', exerciseId: '17' }, kind: 'pain', source: 'synthetic', revision: 1, state: 'active' }, 'x', []);
  assert.equal(x.idAuthoritative, false);
  assert.equal(x.valid, false);
  assert.equal(x.state, 'unresolved');
});
