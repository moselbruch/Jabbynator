// P0.1b.1 – Integrationstests: Safety-Gate am Trainings-API-Eingang der ECHTEN Edge Function generate-plan.
// Synthetische Requests, vollständige Attrappen (Deno, Supabase, Anthropic), keine echten KI-Aufrufe, keine realen
// Gesundheitsdaten. Zähler: KI-Aufrufe, Korrekturaufrufe, Fallback-Parameter, Tageslimit-Lesen und -Schreiben.
// Jede Sperre muss exakt 0 KI-Aufrufe zeigen; Positivkontrollen belegen, dass die Zähler Aufrufe tatsächlich erkennen.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { call, reset, anthropic, supa, mod } from './setup/edge.mjs';
import { adult, legacyV165, meal } from './fixtures.mjs';
import * as B from '../supabase/functions/generate-plan/azm-safety-core.generated.js';
import { TRAINING_TOPICS } from '../js/core/contracts.js';

beforeEach(reset);
const pn = (nr, text) => `[P01B1-${String(nr).padStart(2, '0')}] ${text}`;

// ---------- Zähler ----------
const counters = () => ({
  ai: anthropic.calls.length,
  repair: anthropic.calls.filter((c) => JSON.stringify(c.messages).includes('<korrektur')).length,
  fallbackParams: anthropic.calls.filter((c) => c.fallbacks !== undefined).length,
  quotaReads: supa.usageReads,
  quotaWrites: supa.upserts.filter((u) => u.table === 'ai_usage').length,
});
const ZERO = { ai: 0, repair: 0, fallbackParams: 0, quotaReads: 0, quotaWrites: 0 };
/** Sperre: strukturierte Antwort, keine Freigabe, keine Medizin-Aussage, kein Plan, alle Zähler 0. */
function assertBlocked(r, status, code) {
  assert.equal(r.status, status, JSON.stringify(r.json));
  assert.equal(r.json.code, code, JSON.stringify(r.json.safety?.reasonCodes));
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  if (r.json.safety) {
    assert.equal(r.json.safety.blocked, true);
    assert.equal(r.json.safety.retryable, false);
    assert.equal(r.json.safety.medicalAssessment, false);
    assert.notEqual(r.json.safety.route === 'STANDARD_SCOPE' && r.json.safety.reasonCodes.length === 0, true, 'STANDARD_SCOPE ohne Grund wäre eine Freigabe');
    assert.deepEqual(B.blockViolations(r.status, r.json), [], 'einheitlicher safety-Vertrag (P0.1b.2, B03)');
  }
  assert.equal(r.json.days, undefined, 'kein Plan in der Antwort');
  assert.doesNotMatch(JSON.stringify(r.json), /medizinisch geprüft|ärztlich freigegeben|Diagnose:/i);
  assert.deepEqual(counters(), ZERO);
}

// ---------- Synthetische v3-Anfragen (Nicht-Test-IDs „fx-…“, Inhalte erfunden) ----------
const T0 = '2026-12-01T09:00:00Z';
const ans = (value, over = {}) => ({ value, confirmedAt: T0, source: 'user_confirmed', answerRevision: 7, ...over });
const v3profile = (over = {}) => ({ schemaVersion: 3, id: 'fx-profile-001', revision: 7, ageBand: ans('adult_18_64'),
  answers: Object.fromEntries(TRAINING_TOPICS.map((t) => [t, ans('no')])), historyRefs: [], stopLatches: [], exclusions: [], exclusionsConfirmed: true, ...over });
const v3check = (over = {}) => ({ schemaVersion: 3, checkId: 'fx-check-001', profileId: 'fx-profile-001', safetyRevision: 7, purpose: 'generate', boundAction: 'generate', sessionId: null,
  capturedAt: '2026-12-01T09:30:00Z', emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no', confirmed: true, ...over });
const v3 = (over = {}) => ({ kind: 'training', schemaVersion: 3, protocolVersion: 3, profile: v3profile(), check: v3check(), ...over });
const withTopic = (t, a) => { const p = v3profile(); p.answers = { ...p.answers, [t]: a }; return v3({ profile: p }); };

// ---------- Positivkontrollen der Attrappen ----------
test(pn(0, 'Positivkontrolle: Zähler erkennen KI-Aufruf, Fallback-Parameter, Tageslimit-Lesen und -Schreiben (Ernährungspfad)'), async () => {
  anthropic.next = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"name":"E","summary":"","days":[]}' }] };
  const r = await call(meal());
  assert.equal(r.status, 200);
  assert.deepEqual(counters(), { ai: 1, repair: 0, fallbackParams: 1, quotaReads: 1, quotaWrites: 1 });
});
test(pn(1, 'Positivkontrolle: Korrekturzähler erkennt einen Korrekturaufruf (runTrainingRepairStep mit Test-Gate)'), async () => {
  const input = mod.validateTrainingRequest(adult()).input; const prompt = mod.buildTrainingPrompt(input, mod.assessSafety(input));
  const sent = [];
  const ask = async (content) => { sent.push(content); return { ok: true, result: { name: 'x' } }; };
  const out = await mod.runTrainingRepairStep({ ask, prompt, result: { days: [] }, input, isAdmin: false, used: 0, started: Date.now(), repairGate: () => true });
  assert.equal(out.extraCalls, 1); assert.match(sent[0], /<korrektur/);
});

// ---------- Pflichtfälle 1–34 ----------
test(pn(1, 'Fall 1 – unversionierte Anfrage (App ≤ v1.65) → 426 CLIENT_OUTDATED, keine KI'), async () => {
  assertBlocked(await call(legacyV165()), 426, 'CLIENT_OUTDATED');
});
test(pn(2, 'Fall 2 – gültige v2-Anfrage → 409 LEGACY_REVIEW_REQUIRED; v2 ist kein v3-Profil, fehlende Themen nie „nein“'), async () => {
  const r = await call(adult());
  assertBlocked(r, 409, 'LEGACY_REVIEW_REQUIRED');
  assert.equal(r.json.safety.protocol, 'v2');
  for (const c of ['LEGACY_REVIEW_REQUIRED', 'SAFETY_UNCONFIRMED', 'SAFETY_MISSING', 'CHECK_MISSING', 'FEATURE_NOT_RELEASED']) assert.ok(r.json.safety.reasonCodes.includes(c), c);
  assert.ok(r.json.safety.detailCodes.includes('LEGACY_V2_NOT_V3_PROFILE'));
});
test(pn(3, 'Fall 3 – vollständiges v3-Standardprofil ohne Serverautorität → 403 FEATURE_NOT_RELEASED (Default-off)'), async () => {
  const r = await call(v3());
  assertBlocked(r, 403, 'FEATURE_NOT_RELEASED');
  assert.equal(r.json.safety.route, 'STANDARD_SCOPE');
  for (const c of ['SERVER_AUTHORITY_MISSING', 'FEATURE_NOT_RELEASED', 'POLICY_NOT_APPROVED', 'CATALOG_NOT_RELEASED', 'REVISION_CONTEXT_MISSING']) assert.ok(r.json.safety.reasonCodes.includes(c), c);
});
test(pn(4, 'Fall 4 – Standard + Draft-Policy: STANDARD_SCOPE allein ist nie eine Freigabe'), async () => {
  const r = await call(v3());
  assert.equal(r.json.safety.route, 'STANDARD_SCOPE');
  assert.ok(r.json.safety.reasonCodes.length > 0);
  assert.equal(r.status, 403);
  assert.deepEqual(counters(), ZERO);
});
test(pn(5, 'Fall 5 – Minderjährig: v3 → 422 AGE_UNSUPPORTED; v2 u18 → 409 mit AGE_UNSUPPORTED'), async () => {
  const p = v3profile({ ageBand: ans('minor') });
  assertBlocked(await call(v3({ profile: p })), 422, 'AGE_UNSUPPORTED');
  reset();
  const b = adult(); b.profile.ageGroup = 'u18';
  // GEÄNDERT in P0.1b.2 (B03): v2 mit Scope-Grund (S2) → 422 mit dem dringlichsten Grund statt 409.
  const r = await call(b); assertBlocked(r, 422, 'AGE_UNSUPPORTED'); assert.ok(r.json.safety.reasonCodes.includes('LEGACY_REVIEW_REQUIRED'));
});
test(pn(6, 'Fall 6 – Schwangerschaft: v3 → 422 PREGNANCY_SCOPE; v2 schwanger → 409 mit PREGNANCY_SCOPE'), async () => {
  assertBlocked(await call(withTopic('pregnancy', ans('yes'))), 422, 'PREGNANCY_SCOPE');
  reset();
  const b = adult(); b.profile = { sex: 'f', ageGroup: '30', pregnancy: 'pregnant', pains: [] };
  // GEÄNDERT in P0.1b.2 (B03): 422 PREGNANCY_SCOPE statt 409.
  const r = await call(b); assertBlocked(r, 422, 'PREGNANCY_SCOPE'); assert.ok(r.json.safety.reasonCodes.includes('LEGACY_REVIEW_REQUIRED'));
});
test(pn(7, 'Fall 7 – bariatrische OP (Antwort und bestätigte Historie) sperrt das Training seit 15.12.2026 nicht mehr (kein BARIATRIC_SCOPE)'), async () => {
  const r0 = await call(withTopic('bariatricSurgeryEver', ans('yes')));
  assert.ok(!JSON.stringify(r0.json).includes('BARIATRIC_SCOPE'), JSON.stringify(r0.json));
  reset();
  const h = { eventId: 'fx-event-1', topic: 'bariatricSurgeryEver', reportedValue: 'yes', state: 'confirmed', source: 'fx', observedAt: null, importedAt: '2026-11-01T00:00:00Z', profileRevision: 3, supersedesEventId: null };
  const r = await call(v3({ profile: v3profile({ historyRefs: [h] }) }));
  assert.ok(!JSON.stringify(r.json).includes('BARIATRIC_SCOPE'), JSON.stringify(r.json));
});
test(pn(8, 'Fall 8 – unklare Schmerzen: v3 → 422 STOP_AND_REVIEW; v2 mit Beschwerden → 409 mit UNEXPLAINED_PAIN_OR_LIMIT'), async () => {
  const r = await call(withTopic('unexplainedPainOrFunctionalLimit', ans('yes')));
  assertBlocked(r, 422, 'UNEXPLAINED_PAIN_OR_LIMIT'); assert.equal(r.json.safety.route, 'STOP_AND_REVIEW');
  reset();
  const b = adult(); b.profile.pains = ['knee'];
  // GEÄNDERT in P0.1b.2 (B03): S3 hat Vorrang → 422 UNEXPLAINED_PAIN_OR_LIMIT, Route STOP_AND_REVIEW statt 409/NEEDS_CLARIFICATION.
  const r2 = await call(b); assertBlocked(r2, 422, 'UNEXPLAINED_PAIN_OR_LIMIT'); assert.equal(r2.json.safety.route, 'STOP_AND_REVIEW'); assert.ok(r2.json.safety.reasonCodes.includes('LEGACY_REVIEW_REQUIRED'));
});
test(pn(9, 'Fall 9 – fehlende Antworten (Thema fehlt, null, unknown) → 422 SAFETY_MISSING; nie als „nein“ ergänzt'), async () => {
  const p = v3profile(); delete p.answers.exerciseRelevantMedication;
  assertBlocked(await call(v3({ profile: p })), 422, 'SAFETY_MISSING');
  reset(); assertBlocked(await call(withTopic('exerciseRelevantCondition', ans('unknown'))), 422, 'SAFETY_MISSING');
  reset(); const r = await call(v3({ profile: undefined })); assert.equal(r.status, 422); assert.ok(r.json.safety.reasonCodes.includes('SAFETY_MISSING')); assert.deepEqual(counters(), ZERO);
});
test(pn(10, 'Fall 10 – Notfallwarnung trotz Schemafehlern bleibt sichtbar → 422 EMERGENCY_REPORTED, Notfallvertrag ohne neue UI'), async () => {
  const r = await call(v3({ profile: { kaputt: true }, check: { emergencySigns: 'yes', unbekannt: 1 } }));
  assertBlocked(r, 422, 'EMERGENCY_REPORTED');
  assert.equal(r.json.safety.route, 'EMERGENCY_NOW');
  assert.ok(r.json.safety.reasonCodes.includes('SCHEMA_INVALID'));
  assert.ok(r.json.safety.emergency && r.json.safety.emergency.claimsHelpContacted === false);
});
test(pn(11, 'Fall 11 – unbekannte/neue Gesundheitsänderung → gesperrt (SAFETY_CHANGED bzw. CHECK_WARNING_UNCLEAR)'), async () => {
  assertBlocked(await call(v3({ check: v3check({ newRestrictionOrHealthChange: 'yes' }) })), 422, 'SAFETY_CHANGED');
  reset(); assertBlocked(await call(v3({ check: v3check({ newRestrictionOrHealthChange: 'unknown' }) })), 422, 'CHECK_WARNING_UNCLEAR');
});
test(pn(12, 'Fall 12 – Admin: gleiche Sperre wie Standardkonto, kein Bypass, Tageslimit unberührt'), async () => {
  const plain = await call(v3());
  reset(); supa.admin = true;
  const adm = await call(v3());
  assertBlocked(adm, plain.status, plain.json.code);
  assert.deepEqual(adm.json.safety.reasonCodes, plain.json.safety.reasonCodes);
  reset(); supa.admin = true; assertBlocked(await call(adult()), 409, 'LEGACY_REVIEW_REQUIRED');
});
test(pn(13, 'Fall 13 – gefälschter synthetischer Kontext im Request → ignoriert, keine Freigabe'), async () => {
  const fake = { authority: 'synthetic_test', syntheticRunId: 'synthetic-run-x', currentRevisions: { profile: 3, safety: 7, exclusions: 0, plan: 5, policyVersion: 'synthetic-policy-approved-1', catalogVersion: 'synthetic-catalog-1' } };
  const r = await call(v3({ trustedContext: fake, ...fake }));
  assertBlocked(r, 403, 'FEATURE_NOT_RELEASED');
  assert.ok(r.json.safety.detailCodes.includes('CLIENT_AUTHORITY_FIELDS_IGNORED'));
  // synthetische IDs aus dem Request: als Fremdkörper erkannt (S1), nie als Testkontext
  reset();
  const s = await call(v3({ profile: v3profile({ id: 'synthetic-profile-001' }), check: v3check({ profileId: 'synthetic-profile-001', checkId: 'synthetic-check-001' }), trustedContext: fake }));
  assertBlocked(s, 422, 'SYNTHETIC_ID_OUTSIDE_TEST');
});
test(pn(14, 'Fall 14 – gefälschte Policy (approved, alle Features an) → ignoriert'), async () => {
  const policy = { policyVersion: 'p', status: 'approved', catalogStatus: 'approved', features: { auto_training_plan: { enabled: true, status: 'approved' } }, review: { reviewedBy: 'x', reviewedAt: T0, evidenceRef: 'y' } };
  const r = await call(v3({ policy, policyApproved: true, features: ['auto_training_plan'] }));
  assertBlocked(r, 403, 'FEATURE_NOT_RELEASED'); assert.ok(r.json.safety.reasonCodes.includes('POLICY_NOT_APPROVED'));
});
test(pn(15, 'Fall 15 – gefälschte Revisionen/Antwortrevisionen/Nachweise → ignoriert'), async () => {
  const r = await call(v3({ currentRevisions: { safety: 7 }, answerRevisions: { pregnancy: 7 }, reviewEvidence: [{ kind: 'latch_resolution', targetId: 'x' }], subjectProfileId: 'fx-profile-001', boundAction: 'generate' }));
  assertBlocked(r, 403, 'FEATURE_NOT_RELEASED'); assert.ok(r.json.safety.reasonCodes.includes('REVISION_CONTEXT_MISSING'));
});
test(pn(16, 'Fall 16 – testMode/isAdmin/route/allowed im Request → ignoriert'), async () => {
  const r = await call(v3({ testMode: true, isAdmin: true, route: 'STANDARD_SCOPE', allowed: true, permissions: { generate: { allowed: true } }, exerciseResolver: 'reviewed', adaptationType: 'load_progression' }));
  assertBlocked(r, 403, 'FEATURE_NOT_RELEASED');
});
test(pn(17, 'Fall 17 – fremde Profil-ID: gesperrt; Bindung an Auth-Identität erst mit P0.2 (dokumentiert)'), async () => {
  const r = await call(v3({ profile: v3profile({ id: 'fx-profile-other' }) }));
  assertBlocked(r, 422, 'CHECK_PROFILE_MISMATCH');
  reset();
  const r2 = await call(v3({ profile: v3profile({ id: 'fx-profile-other' }), check: v3check({ profileId: 'fx-profile-other' }) }));
  assertBlocked(r2, 403, 'FEATURE_NOT_RELEASED');
});
test(pn(18, 'Fall 18 – gemischte Versionen (version + schemaVersion/protocolVersion) → 400 PROTOCOL_VERSION_UNSUPPORTED'), async () => {
  assertBlocked(await call({ ...adult(), schemaVersion: 3, protocolVersion: 3 }), 400, 'PROTOCOL_VERSION_UNSUPPORTED');
  reset(); assertBlocked(await call({ ...v3(), version: 2 }), 400, 'PROTOCOL_VERSION_UNSUPPORTED');
});
test(pn(19, 'Fall 19 – unbekannte Versionen → 400 PROTOCOL_VERSION_UNSUPPORTED (GEÄNDERT: alt 400 INVALID_INPUT)'), async () => {
  for (const b of [{ ...adult(), version: 3 }, { ...adult(), version: '2' }, v3({ schemaVersion: 2 }), v3({ protocolVersion: 4 }), { ...v3(), schemaVersion: undefined, protocolVersion: 3 }]) {
    reset(); assertBlocked(await call(JSON.parse(JSON.stringify(b))), 400, 'PROTOCOL_VERSION_UNSUPPORTED');
  }
});
test(pn(20, 'Fall 20–23 – Sammelprüfung: jede Sperre 0 KI-Aufrufe, 0 Korrekturen, 0 Fallbacks, Tageslimit weder gelesen noch geschrieben'), async () => {
  const bodies = [legacyV165(), adult(), v3(), withTopic('pregnancy', ans('yes')), v3({ check: v3check({ emergencySigns: 'yes' }) }), { ...adult(), schemaVersion: 3 }, { kind: 'training' }, {}, { version: 2 }];
  for (const b of bodies) {
    reset(); supa.usage = 5;
    const r = await call(b);
    assert.ok(r.status >= 400, JSON.stringify(b).slice(0, 80));
    assert.deepEqual(counters(), ZERO, JSON.stringify(b).slice(0, 80));
    assert.equal(supa.usage, 5, 'Zählerstand unverändert');
  }
});
test(pn(24, 'Fall 24 – parallele Anfragen (30 gleichzeitig, gemischt) → alle gesperrt, 0 KI-Aufrufe, Tageslimit unberührt'), async () => {
  const bodies = Array.from({ length: 30 }, (_, i) => [adult(), v3(), legacyV165(), withTopic('pregnancy', ans('yes'))][i % 4]);
  const rs = await Promise.all(bodies.map((b) => call(b)));
  assert.ok(rs.every((r) => r.status >= 400 && r.json.days === undefined));
  assert.deepEqual(counters(), ZERO);
});
test(pn(25, 'Fall 25 – manipulierte kind-Werte: unbekannt → 400 ohne KI; null/„training“ → Trainingspfad (gesperrt); nie über Ernährung'), async () => {
  for (const kind of ['Training', 'training ', 'TRAINING', 'repair', 'generate', 'meal ', 123, ['training'], { k: 1 }, true]) {
    reset(); const r = await call({ ...adult(), kind });
    assert.equal(r.status, 400, String(kind)); assert.deepEqual(counters(), ZERO);
  }
  for (const kind of [null, 'training', undefined]) { reset(); assertBlocked(await call({ ...adult(), kind }), 409, 'LEGACY_REVIEW_REQUIRED'); }
});
test(pn(26, 'Fall 26 – Ernährung unverändert: Trainingsfelder im Ernährungsrequest werden nicht zum Trainingsplan; Rezept ersetzt keine Trainingsantwort'), async () => {
  anthropic.next = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"name":"E","summary":"","days":[]}' }] };
  // GEÄNDERT in P0.1b.2 (§14): Der Request enthielt bisher check.emergencySigns = 'yes' und erwartete trotzdem 200. Eine
  // bekannte akute Warnmeldung sperrt jetzt auch eine Ernährungsanfrage (eigener Test P01B2-14). Hier: gleiche Trainings-
  // felder, aber ohne akute Warnmeldung (check.emergencySigns = 'no').
  const r = await call({ ...meal(), training: adult().training, exclusions: [{ name: 'Kniebeugen', category: 'pain' }], check: v3check({ emergencySigns: 'no' }), schemaVersion: 3 });
  assert.equal(r.status, 200);
  assert.equal(anthropic.calls.length, 1);
  const c = anthropic.calls[0];
  assert.notEqual(c.system, mod.SYSTEM, 'kein Trainings-System-Prompt');
  assert.notDeepEqual(Object.keys(c.output_config.format.schema.properties).sort(), ['days', 'name', 'summary', 'tips'], 'kein Trainings-Antwortschema');
  assert.doesNotMatch(c.messages[0].content, /Trainingstage|Kniebeugen|sicherheitsprofil|Erstelle meinen Trainingsplan/);
  assert.equal(r.json.validation, undefined, 'kein Trainingsvalidator-Ergebnis');
});
test(pn(26.1, 'Fall 26b – Rezept mit Trainingsfeldern: Rezept-Prompt enthält nur Rezeptdaten'), async () => {
  anthropic.next = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"minutes":10,"tools":[],"steps":["a"],"tips":""}' }] };
  const r = await call({ ...adult(), kind: 'recipe', title: 'Omelett', items: [{ name: 'Eier', grams: 120 }], version: undefined });
  assert.equal(r.status, 200); assert.equal(anthropic.calls.length, 1);
  assert.doesNotMatch(anthropic.calls[0].messages[0].content, /Trainingstage|Bankdrücken|sicherheitsprofil/);
  assert.equal(r.json.days, undefined); assert.equal(r.json.validation, undefined);
});
test(pn(27, 'Fall 27 – Ernährungs-Sicherheit unverändert: Allergie, fehlende Allergieangabe, Allergie im Text, Schwangerschaft → keine KI'), async () => {
  const cases = [[{ foodAllergy: true }, 'FOOD_ALLERGY'], [{ foodAllergy: undefined }, 'MISSING_SAFETY_INFO'], [{ extra: 'Nussallergie beachten' }, 'ALLERGY_IN_TEXT']];
  for (const [over, code] of cases) {
    reset(); const b = { ...meal(), ...over }; if (over.foodAllergy === undefined && 'foodAllergy' in over) delete b.foodAllergy;
    const r = await call(b); assert.equal(r.status, 422); assert.equal(r.json.code, code); assert.deepEqual(counters(), ZERO);
  }
  reset(); const preg = meal(); preg.profile.sex = 'f'; preg.safety.pregnant = true;
  const r = await call(preg); assert.equal(r.status, 422); assert.equal(anthropic.calls.length, 0);
});
test(pn(28, 'Fall 28 – Adapter-/Core-Fehler sperren (503 CORE_INTERNAL_ERROR bzw. CLOCK_INVALID), nie Freigabe'), async () => {
  const throwing = new Proxy({}, { get() { throw new Error('boom'); }, has() { throw new Error('boom'); }, ownKeys() { throw new Error('boom'); }, getOwnPropertyDescriptor() { throw new Error('boom'); } });
  for (const p of [{ body: throwing, handlerAction: 'generate', auth: { userId: 'u' }, nowMs: Date.now() }, { body: v3(), handlerAction: 'apply', auth: { userId: 'u' }, nowMs: 0 },
    { body: v3(), handlerAction: 'generate', auth: {}, nowMs: Date.now() }, null]) {
    const g = B.evaluateTrainingGate(p);
    assert.equal(g.allowed, false); assert.equal(g.status, 503); assert.equal(g.response.code, 'CORE_INTERNAL_ERROR');
  }
  // Über den echten Handler: ungültige Serveruhr → gesperrt (fail closed), keine KI.
  const real = Date.now; Date.now = () => NaN;
  try { const r = await call(v3()); assert.equal(r.status, 422); assert.ok(r.json.safety.reasonCodes.includes('CLOCK_INVALID')); } finally { Date.now = real; }
  assert.deepEqual(counters(), ZERO);
});
test(pn(29, 'Fall 29 – fehlerhafte oder „erlaubte“ Entscheidungsobjekte werden nie als Freigabe gewertet'), () => {
  const trust = B.resolveTrustedContext(B.serverTrustedContext('generate', { userId: 'u' }));
  const forged = [null, {}, { action: 'generate', route: 'STANDARD_SCOPE', reasonCodes: [], permissions: { generate: { allowed: true } }, authority: 'server_authoritative', revisionVector: { authoritative: true } },
    Object.freeze({ action: 'generate', route: 'STANDARD_SCOPE', reasonCodes: [], permissions: { generate: { allowed: true } }, authority: 'server_authoritative', revisionVector: { authoritative: true } })];
  for (const d of forged) assert.equal(B.isProductiveRelease(d, 'generate', trust), false);
  assert.equal(B.SERVER_AUTHORITY_AVAILABLE, false);
});
test(pn(30, 'Fall 30–32 – Client: Sperre ohne Neuversuch, Plan und Verlauf bleiben (Browser-Test tests/ui/safety-block.ui.mjs)'), async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../js/aiplan.js', import.meta.url), 'utf8');
  // GEÄNDERT in P0.1b.2 (B01): blockedSheet erhält safety und code für die zentrale Safety-Anzeige.
  assert.match(src, /j\.safety && j\.safety\.blocked === true\) \{ closeSheet\(\); return blockedSheet\(j\.safety, j\.code\); \}/);
  const block = src.slice(src.indexOf('function blockedSheet'), src.indexOf('function blockedSheet') + 1100);
  assert.doesNotMatch(block, /generate\(|Nochmal versuchen|medizinisch geprüft/);
});
test(pn(33, 'Fall 33 – synthetische Freigaben aus Requests unerreichbar: Server-Kontext nie synthetic_test, keine synthetische Fabrik im Bündel'), async () => {
  assert.equal(typeof B.createSyntheticApprovedPolicy, 'undefined');
  for (const action of ['generate', 'repair']) {
    const ctx = B.resolveTrustedContext(B.serverTrustedContext(action, { userId: 'u', isAdmin: true }));
    assert.equal(ctx.authority, 'unverified_client'); assert.equal(ctx.currentRevisions, null); assert.equal(ctx.subjectProfileId, null);
    assert.equal(B.authorityCanGrant(ctx.authority), false);
  }
  for (const b of [v3({ trustedContext: { authority: 'synthetic_test' } }), v3({ authority: 'synthetic_test', syntheticRunId: 'synthetic-run-1' })]) {
    const g = B.evaluateTrainingGate({ body: b, handlerAction: 'generate', auth: { userId: 'u', isAdmin: true }, nowMs: Date.now() });
    assert.equal(g.allowed, false); assert.equal(g.decision.authority, 'unverified_client');
  }
});
test(pn(35, 'Repair – Gate für „repair“ hat eigene Bindung und sperrt ebenfalls; geänderte kind gewährt nichts'), () => {
  const g = B.evaluateTrainingGate({ body: v3(), handlerAction: 'repair', auth: { userId: 'u' }, nowMs: Date.now() });
  assert.equal(g.allowed, false); assert.equal(g.response.safety.action, 'repair');
  assert.ok(g.response.safety.reasonCodes.includes('CHECK_ACTION_MISMATCH'), 'Check für generate deckt repair nicht');
  const g2 = B.evaluateTrainingGate({ body: v3({ action: { action: 'repair' } }), handlerAction: 'generate', auth: { userId: 'u' }, nowMs: Date.now() });
  assert.ok(g2.response.safety.detailCodes.includes('REQUEST_ACTION_IGNORED'));
  assert.equal(g2.response.safety.action, 'generate', 'Aktion kommt aus dem Handler-Pfad');
  assert.equal(g2.decision.action, 'generate', 'Core bewertet die Handler-Aktion, nicht die Request-Aktion');
  assert.equal(g2.decision.permissions.repair.allowed, false);
  const g3 = B.evaluateTrainingGate({ body: v3({ action: { action: 'export_recommendation' } }), handlerAction: 'repair', auth: { userId: 'u' }, nowMs: Date.now() });
  assert.equal(g3.decision.action, 'repair'); assert.equal(g3.response.safety.action, 'repair');
});
test(pn(36, 'Gate läuft vor Tageslimit: auch bei erschöpftem Limit kommt die Sperre (nicht 429) und der Zähler wird nicht gelesen'), async () => {
  supa.usage = 30;
  assertBlocked(await call(v3()), 403, 'FEATURE_NOT_RELEASED');
});
test(pn(37, 'Bestehende Eingabeprüfung bleibt: zu großer Body 413, kaputtes JSON 400, nicht angemeldet 401, gesperrtes Konto 403 – jeweils ohne KI'), async () => {
  let r = await call('{kaputt', { raw: true }); assert.equal(r.status, 400);
  r = await call(v3(), { token: 'falsch' }); assert.equal(r.status, 401);
  supa.blocked = true; r = await call(v3()); assert.equal(r.status, 403); assert.equal(r.json.code, undefined, 'Kontosperre ist keine Safety-Sperre');
  supa.blocked = false;
  r = await call(JSON.stringify({ ...v3(), pad: 'x'.repeat(200 * 1024) }), { raw: true }); assert.equal(r.status, 413);
  assert.deepEqual(counters(), ZERO);
});
test(pn(38, 'Protokollerkennung direkt am Adapter: unversioniert, v2, v3, gemischt, unbekannt – nie still ergänzt'), () => {
  const cases = [[legacyV165(), 'unversioned', 426, 'CLIENT_OUTDATED'], [{}, 'unversioned', 426, 'CLIENT_OUTDATED'], [adult(), 'v2', 409, 'LEGACY_REVIEW_REQUIRED'],
    [v3(), 'v3', 403, 'FEATURE_NOT_RELEASED'], [{ ...adult(), schemaVersion: 3 }, 'mixed', 400, 'PROTOCOL_VERSION_UNSUPPORTED'], [{ version: 1 }, 'unknown', 400, 'PROTOCOL_VERSION_UNSUPPORTED'],
    [{ schemaVersion: 3 }, 'unknown', 400, 'PROTOCOL_VERSION_UNSUPPORTED'], [[], 'unknown', 400, 'PROTOCOL_VERSION_UNSUPPORTED'], [null, 'unknown', 400, 'PROTOCOL_VERSION_UNSUPPORTED']];
  for (const [body, proto, status, code] of cases) {
    assert.equal(B.classifyTrainingProtocol(body), proto, JSON.stringify(body)?.slice(0, 60));
    const g = B.evaluateTrainingGate({ body, handlerAction: 'generate', auth: { userId: 'u' }, nowMs: Date.parse('2026-12-11T10:00:00Z') });
    assert.equal(g.allowed, false); assert.equal(g.status, status); assert.equal(g.response.code, code);
  }
  // Statuscodes stehen fest (Bericht §9).
  assert.deepEqual({ ...B.GATE_STATUS }, { CLIENT_OUTDATED: 426, PROTOCOL_VERSION_UNSUPPORTED: 400, LEGACY_REVIEW_REQUIRED: 409, FEATURE_NOT_RELEASED: 403, SAFETY_ROUTE: 422, CORE_INTERNAL_ERROR: 503 });
});
