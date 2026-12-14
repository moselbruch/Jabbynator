// P0.1c.2 – Datenbaustein js/safety-capture.js (rein, ohne Oberfläche). Ausschließlich synthetische Daten, feste
// Zeitpunkte, injizierte IDs. Kein Speicher, kein Netz, keine Supabase, keine KI. Core: js/core/* (kanonisch) und –
// für die Parität – das Browser-Bündel, das die App über js/safety-gate.js lädt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as contracts from '../js/core/contracts.js';
import * as policy from '../js/core/policy.js';
import * as legacy from '../js/core/legacy.js';
import * as safety from '../js/core/safety.js';
import * as CA from '../js/core/client-adapter.js';
import * as BUNDLE from '../js/azm-safety-core.browser.generated.js';
import { createSafetyCapture, CAPTURE_CODES as K, REQUIRED_CORE_EXPORTS, WARNING_SOURCE_NAME, CAPTURE_ANSWER_SOURCE } from '../js/safety-capture.js';

const CORE = Object.freeze({ ...contracts, ...policy, ...legacy, ...safety, ...CA });
const pn = (nr, text) => `[P01C2-${String(nr).padStart(2, '0')}] ${text}`;
const T0 = Date.UTC(2026, 11, 11, 12, 0, 0);
const ISO0 = '2026-12-11T12:00:00Z';
const ACCT = 'synthetic-account-a';
const ACCT_B = 'synthetic-account-b';
const WF = contracts.CHECK_WARNING_FIELDS;

/** Frische Instanz mit fester, steuerbarer Uhr und fortlaufenden IDs. */
function make(core = CORE, start = T0) {
  const clock = { t: start };
  let n = 0;
  const raw = createSafetyCapture(core, { now: () => clock.t, newId: () => `fx${++n}` });
  return { cap: withCtx(raw), raw, clock };
}
/** P0.1c.2.1: Kontext ist jetzt Pflicht (B8). Für die Alt-Tests (ein Konto, Generation 0) wird er hier eingesetzt;
 * die neuen Tests (safety-capture-b.test.mjs) prüfen ausdrücklich fehlenden/fremden/veralteten Kontext am Rohmodul. */
const CTX0 = Object.freeze({ accountKey: ACCT, generation: 0 });
function withCtx(raw) {
  return Object.freeze({ ...raw,
    answerCheckField: (d, f, v, ctx = CTX0) => raw.answerCheckField(d, f, v, ctx),
    cancelCheckDraft: (d, ctx = CTX0) => raw.cancelCheckDraft(d, ctx),
    retainWarningEvent: (l, e, ctx = CTX0) => raw.retainWarningEvent(l, e, ctx) });
}
/** Profilentwurf mit allen Pflichtantworten. @param {any} cap @param {Record<string,string>} over */
function fullDraft(cap, over = {}, p = { accountKey: ACCT, generation: 0 }) {
  const r = cap.createProfileDraft(p);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  let d = r.draft;
  for (const k of cap.REQUIRED_PROFILE_KEYS) {
    const v = over[k] ?? (k === 'ageBand' ? 'adult_18_64' : 'no');
    const s = cap.selectProfileAnswer(d, k, v); assert.equal(s.ok, true, k); d = s.draft;
  }
  for (const [k, v] of Object.entries(over)) if (!cap.REQUIRED_PROFILE_KEYS.includes(k)) { const s = cap.selectProfileAnswer(d, k, v); assert.equal(s.ok, true, k); d = s.draft; }
  return d;
}
function newProfile(cap, over = {}) {
  const r = cap.confirmProfileDraft(fullDraft(cap, over), { accountKey: ACCT, generation: 0 });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.profile;
}
const deepFrozen = (o) => !o || typeof o !== 'object' || (Object.isFrozen(o) && Object.values(o).every(deepFrozen));
function answerAll(cap, d, values) { for (const f of WF) { const r = cap.answerCheckField(d, f, values[f] ?? 'no'); assert.equal(r.ok, true); d = r.draft; } return d; }

// ---------------------------------------------------------------------------------------------------------------
// Aufbau / Abhängigkeiten
// ---------------------------------------------------------------------------------------------------------------

test(pn(1, 'Erzeugung nur mit vollständigem Core und injizierter Uhr/ID; Core-Bündel und js/core liefern dieselben Exporte'), () => {
  assert.throws(() => createSafetyCapture({}, { now: () => T0, newId: () => 'x' }), /unvollständig/);
  assert.throws(() => createSafetyCapture(CORE, { now: () => T0 }), /injiziert/);
  assert.throws(() => createSafetyCapture(CORE, undefined), /injiziert/);
  for (const k of REQUIRED_CORE_EXPORTS) assert.notEqual(BUNDLE[k], undefined, k);
  const { cap } = make(BUNDLE);
  assert.ok(Object.isFrozen(cap));
});

// ---------------------------------------------------------------------------------------------------------------
// Profil
// ---------------------------------------------------------------------------------------------------------------

test(pn(2, 'Vollständiges gültiges Profil: v3-gültig, revision 1, jede Antwort client_unverified mit confirmedAt=now und answerRevision 1'), () => {
  const { cap } = make();
  const p = newProfile(cap);
  const parsed = contracts.validateSafetyProfile(p);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
  assert.equal(p.revision, 1); assert.match(p.id, /^profile-fx\d+$/);
  for (const t of contracts.TRAINING_TOPICS) assert.deepEqual(p.answers[t], { value: 'no', confirmedAt: ISO0, source: CAPTURE_ANSWER_SOURCE, answerRevision: 1 });
  assert.deepEqual(p.ageBand, { value: 'adult_18_64', confirmedAt: ISO0, source: CAPTURE_ANSWER_SOURCE, answerRevision: 1 });
  assert.equal(p.exclusionsConfirmed, false); assert.deepEqual(p.stopLatches, []);
  assert.equal(Object.prototype.hasOwnProperty.call(p, 'conflictCodes'), false, 'keine Konfliktcodes vom Client');
  // Browser-Antworten gelten im Core nie als bestätigt.
  assert.equal(parsed.answers.pregnancy.confirmed, false);
});

test(pn(3, 'Keine stillschweigenden Standardantworten: neuer Entwurf ohne Auswahl; jede fehlende Pflichtantwort → INCOMPLETE, kein Profil'), () => {
  const { cap } = make();
  const d = cap.createProfileDraft({ accountKey: ACCT, generation: 0 }).draft;
  assert.deepEqual(d.selections, {}); assert.equal(d.exclusionsConfirmed, null);
  const r = cap.confirmProfileDraft(d, { accountKey: ACCT, generation: 0 });
  assert.equal(r.ok, false); assert.deepEqual(r.errors, [K.INCOMPLETE]);
  assert.deepEqual([...r.missing].sort(), [...cap.REQUIRED_PROFILE_KEYS].sort());
  assert.equal(r.profile, undefined);
  for (const k of cap.REQUIRED_PROFILE_KEYS) {
    let x = fullDraft(cap);
    x = { ...x, selections: Object.fromEntries(Object.entries(x.selections).filter(([kk]) => kk !== k)) };
    const rr = cap.confirmProfileDraft(x, { accountKey: ACCT, generation: 0 });
    assert.equal(rr.ok, false, k); assert.deepEqual(rr.missing, [k]);
  }
});

test(pn(4, 'unknown und declined sind gültige ausdrückliche Antworten und werden unverändert gespeichert'), () => {
  const { cap } = make();
  const p = newProfile(cap, { 'answers.pregnancy': 'unknown', 'answers.exerciseRelevantMedication': 'declined', ageBand: 'declined' });
  assert.equal(p.answers.pregnancy.value, 'unknown'); assert.equal(p.answers.exerciseRelevantMedication.value, 'declined'); assert.equal(p.ageBand.value, 'declined');
});

test(pn(5, 'Alle ungültigen Antworttypen werden abgelehnt (kein Casting, kein not_applicable, keine fremden Schlüssel)'), () => {
  const { cap } = make();
  const d = cap.createProfileDraft({ accountKey: ACCT, generation: 0 }).draft;
  for (const v of [true, false, null, undefined, 0, 1, '', 'YES', 'Yes', ' yes', 'ja', 'not_applicable', 'none', [], {}, ['no'], { value: 'no' }, NaN]) {
    const r = cap.selectProfileAnswer(d, 'answers.pregnancy', v);
    assert.equal(r.ok, false, String(v)); assert.deepEqual(r.errors, [K.VALUE_INVALID]);
  }
  assert.deepEqual(cap.selectProfileAnswer(d, 'ageBand', 'yes').errors, [K.VALUE_INVALID]);
  assert.deepEqual(cap.selectProfileAnswer(d, 'answers.pregnancy', 'adult_18_64').errors, [K.VALUE_INVALID]);
  for (const k of ['answers.sex', 'gender', 'answers.__proto__', 'nutritionAnswers.unexplainedFallsOrBalanceLimit', 'answers', 'answers.exerciseRelevantConditionOrMedication', 42, null])
    assert.deepEqual(cap.selectProfileAnswer(d, /** @type {any} */ (k), 'no').errors, [K.KEY_UNKNOWN], String(k));
  assert.deepEqual(cap.selectProfileAnswer(d, 'exclusionsConfirmed', 'true').errors, [K.VALUE_INVALID]);
  assert.deepEqual(d.selections, {}, 'Eingabeentwurf unverändert');
});

test(pn(6, 'U1: exerciseRelevantCondition und exerciseRelevantMedication sind getrennte Pflichtfragen'), () => {
  const { cap } = make();
  assert.ok(cap.REQUIRED_PROFILE_KEYS.includes('answers.exerciseRelevantCondition'));
  assert.ok(cap.REQUIRED_PROFILE_KEYS.includes('answers.exerciseRelevantMedication'));
});

test(pn(7, 'Alte Altersgruppe 60 → nur Hinweis unknown mit AGE_60_PLUS_AMBIGUOUS; kein Altersband übernommen, Frage bleibt offen'), () => {
  const { cap } = make();
  const h = cap.legacyProfileHints({ aiPlanAnswers: { age: '60' } });
  assert.deepEqual(h.priors.find((x) => x.key === 'ageBand'), { key: 'ageBand', prior: 'age_group', value: 'unknown', origin: 'aiPlanAnswers.age', notes: [K.AGE_60_PLUS_AMBIGUOUS] });
  const d = cap.createProfileDraft({ accountKey: ACCT, generation: 0, hints: h }).draft;
  assert.equal(d.selections.ageBand, undefined);
  const r = cap.confirmProfileDraft(d, { accountKey: ACCT, generation: 0 });
  assert.ok(r.missing.includes('ageBand'));
});

test(pn(8, 'Unter 18: früherer Hinweis „minor“ wird nicht übernommen; ausdrücklich gewähltes minor → Core sperrt (Default-off ohnehin)'), () => {
  const { cap } = make();
  const h = cap.legacyProfileHints({ aiPlanAnswers: { age: 'u18' } });
  assert.equal(h.priors[0].value, 'minor');
  const p = newProfile(cap, { ageBand: 'minor' });
  const g = CA.evaluateClientAction({ entryPoint: 'aiplan.apply', profile: p, nowMs: T0 });
  assert.equal(g.allowed, false); assert.ok(g.reasonCodes.includes('AGE_UNSUPPORTED'), g.reasonCodes.join());
});

test(pn(9, 'U4: Schwangerschaft/Geburt unabhängig vom Geschlecht – Geschlecht wird nicht gelesen, keine Ableitung'), () => {
  const { cap } = make();
  const hm = cap.legacyProfileHints({ aiPlanAnswers: { sex: 'm' } });
  const hf = cap.legacyProfileHints({ aiPlanAnswers: { sex: 'f' } });
  assert.deepEqual(hm.priors, []); assert.deepEqual(hf.priors, []);
  // Alter Pfad schickte Männern 'not_applicable' – hier kein Hinweis, keine Antwort.
  const hna = cap.legacyProfileHints({ aiPlanAnswers: { sex: 'm', phase: 'not_applicable' } });
  assert.equal(hna.priors.some((x) => x.key.endsWith('pregnancy')), false);
  assert.ok(cap.REQUIRED_PROFILE_KEYS.includes('answers.pregnancy') && cap.REQUIRED_PROFILE_KEYS.includes('answers.birthWithin12Months'));
});

test(pn(10, 'Boolean false, none, not_applicable, leere Listen, Standardwerte → nie eine Antwort; false nur historische Information (auch foodAllergy:false)'), () => {
  const { cap } = make();
  const h = cap.legacyProfileHints({ aiPlanAnswers: { phase: 'none', pains: [] }, nutritionSafety: { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false },
    mealPlanAnswers: { foodAllergy: false }, healthHistory: [], legacyExclusionList: [] });
  assert.ok(h.priors.every((p) => p.prior === 'legacy_false' || p.prior === 'reported_no'), JSON.stringify(h.priors));
  // Jedes frühere Ernährungs-Boolean false bleibt ausdrücklich „legacy_false“ (nie eine Verneinung).
  for (const t of ['pregnancy', 'breastfeeding', 'bariatricSurgeryEver', 'eatingDisorderConcern', 'medicalNutritionCondition'])
    assert.equal(h.priors.find((p) => p.key === `nutritionAnswers.${t}`)?.prior, 'legacy_false', t);
  assert.equal(h.priors.some((p) => p.prior === 'reported_no' && p.origin.startsWith('nutrition.')), false);
  assert.deepEqual(h.priors.find((p) => p.key === 'nutritionAnswers.foodAllergy'), { key: 'nutritionAnswers.foodAllergy', prior: 'legacy_false', origin: 'mealPlanAnswers.foodAllergy', notes: [K.LEGACY_FALSE_NOT_ADOPTED] });
  assert.deepEqual(h.priors.find((p) => p.key === 'answers.pregnancy'), { key: 'answers.pregnancy', prior: 'reported_no', origin: 'aiPlanAnswers.phase', notes: [K.LEGACY_NEGATIVE_NOT_ADOPTED] });
  assert.equal(h.priors.some((p) => p.key === 'answers.unexplainedPainOrFunctionalLimit'), false, 'leere Beschwerdeliste erzeugt nichts');
  const d = cap.createProfileDraft({ accountKey: ACCT, generation: 0, hints: h }).draft;
  assert.deepEqual(d.selections, {}, 'keine Vorauswahl');
  const r = cap.confirmProfileDraft(d, { accountKey: ACCT, generation: 0 });
  assert.equal(r.ok, false); assert.equal(r.missing.length, cap.REQUIRED_PROFILE_KEYS.length);
});

test(pn(11, 'Alte positive bariatrische Hinweise (healthHistory, Ernährungsflag, sleeve) bleiben nach Antwort „no“ als ungeklärter Verlauf'), () => {
  const { cap } = make();
  const h = cap.legacyProfileHints({ healthHistory: [{ topic: 'bariatric', source: 'meal', at: Date.UTC(2026, 0, 1) }], nutritionSafety: { bariatric: true }, mealPlanAnswers: { sleeve: true } });
  assert.equal(h.historyRefs.length, 1); assert.equal(h.historyRefs[0].state, 'unresolved');
  const r = cap.confirmProfileDraft(fullDraft(cap, {}, { accountKey: ACCT, generation: 0, hints: h }), { accountKey: ACCT, generation: 0 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const refs = r.profile.historyRefs.filter((x) => x.topic === 'bariatricSurgeryEver');
  assert.ok(refs.length >= 2, JSON.stringify(refs));
  assert.ok(refs.every((x) => x.reportedValue === 'yes' && x.state === 'unresolved'));
  assert.ok(r.localConflicts.some((c) => c.fact === 'bariatricSurgeryEver' && c.authoritative === false));
  const parsed = contracts.validateSafetyProfile(r.profile);
  assert.equal(parsed.ok, true);
  const dec = safety.assessSafety({ action: { schemaVersion: 3, protocolVersion: 3, action: 'generate' }, profile: r.profile, check: undefined, trustedContext: CA.clientTrustedContext('generate'), policy: policy.DRAFT_POLICY, now: T0 });
  assert.equal(dec.permissions.generate.allowed, false); assert.ok(dec.reasonCodes.includes('BARIATRIC_SCOPE') || dec.reasonCodes.includes('SAFETY_CONFLICT'), dec.reasonCodes.join());
});

test(pn(12, 'Widersprüchliche Altangaben → lokaler Konflikthinweis (nicht autoritativ), Profil enthält keine conflictCodes'), () => {
  const { cap } = make();
  const h = cap.legacyProfileHints({ aiPlanAnswers: { phase: 'pregnant' }, nutritionSafety: { pregnant: false } });
  assert.deepEqual(h.localConflicts.map((c) => [c.fact, c.code, c.authoritative]), [['pregnancy', K.LOCAL_PRIOR_CONFLICT, false]]);
  const r = cap.confirmProfileDraft(fullDraft(cap, { 'answers.pregnancy': 'no' }, { accountKey: ACCT, generation: 0, hints: h }), { accountKey: ACCT, generation: 0 });
  assert.equal(r.ok, true);
  assert.equal(r.profile.conflictCodes, undefined);
  assert.ok(r.profile.historyRefs.some((x) => x.topic === 'pregnancy' && x.reportedValue === 'yes' && x.source === 'legacy_prior_positive'));
});

test(pn(13, 'Unbekannte/nicht auflösbare Altausschlüsse: unresolved legacy_name, nie zurückgenommen; unlesbare Einträge entfallen nur als Hinweis'), () => {
  const { cap } = make();
  const h = cap.legacyProfileHints({ legacyExclusionList: [{ name: 'Kniebeuge', category: 'pain' }, { name: 'Unbekannt', category: 'mystery' }, { name: '', category: 'pain' }, 42] });
  assert.equal(h.exclusions.length, 2);
  assert.ok(h.exclusions.every((x) => x.state === 'unresolved' && x.target.kind === 'legacy_name'));
  const r = cap.confirmProfileDraft(fullDraft(cap, {}, { accountKey: ACCT, generation: 0, hints: h }), { accountKey: ACCT, generation: 0 });
  assert.equal(r.profile.exclusions.length, 2);
  assert.deepEqual(r.profile.exclusions.map((x) => x.kind), ['pain', null]);
});

test(pn(14, 'Erhalt der Historie, Sperren und Ausschlüsse: Änderung kopiert bestehende historyRefs/stopLatches/exclusions unverändert'), () => {
  const { cap, clock } = make();
  const base = structuredClone(newProfile(cap));
  base.historyRefs = [{ eventId: 'hist-1', topic: 'unexplainedPainOrFunctionalLimit', reportedValue: 'yes', state: 'confirmed', source: 'fixture', observedAt: ISO0, importedAt: ISO0, profileRevision: 1, supersedesEventId: null }];
  base.stopLatches = [{ latchId: 'latch-1', reasonCode: 'URGENT_REPORTED', createdAt: ISO0, sourceCheckId: 'c1', state: 'active', resolvedAt: null, resolutionRef: null }];
  base.exclusions = [{ id: 'ex-1', target: { kind: 'legacy_name', legacyName: 'Kreuzheben' }, kind: 'medical', source: 'user', revision: 1, state: 'active' }];
  base.exclusionsConfirmed = true;
  assert.equal(contracts.validateSafetyProfile(base).ok, true, JSON.stringify(contracts.validateSafetyProfile(base).errors));
  clock.t += 60_000;
  let d = cap.createProfileDraft({ accountKey: ACCT, generation: 0, baseProfile: base }).draft;
  d = cap.selectProfileAnswer(d, 'answers.unexplainedFallsOrBalanceLimit', 'unknown').draft;
  const r = cap.confirmProfileDraft(d, { accountKey: ACCT, generation: 0, currentProfile: base });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.profile.historyRefs, base.historyRefs);
  assert.deepEqual(r.profile.stopLatches, base.stopLatches, 'keine Auflösung von stopLatches');
  assert.deepEqual(r.profile.exclusions, base.exclusions, 'keine Rücknahme medizinischer Ausschlüsse');
  assert.equal(r.profile.exclusionsConfirmed, true);
});

test(pn(15, 'Profiländerung: ID bleibt, revision+1, nur geänderte Antworten neu (answerRevision/confirmedAt), unveränderte Objekte identisch'), () => {
  const { cap, clock } = make();
  const p1 = newProfile(cap);
  clock.t += 3_600_000;
  let d = cap.createProfileDraft({ accountKey: ACCT, generation: 0, baseProfile: p1 }).draft;
  d = cap.selectProfileAnswer(d, 'answers.pregnancy', 'no').draft; // unverändert
  d = cap.selectProfileAnswer(d, 'answers.medicalRestrictionOrRecovery', 'yes').draft;
  const r = cap.confirmProfileDraft(d, { accountKey: ACCT, generation: 0, currentProfile: p1 });
  assert.equal(r.ok, true); assert.equal(r.changed, true);
  assert.equal(r.profile.id, p1.id); assert.equal(r.profile.revision, 2);
  assert.deepEqual(r.changedKeys, ['answers.medicalRestrictionOrRecovery']);
  assert.deepEqual(r.profile.answers.pregnancy, p1.answers.pregnancy);
  assert.deepEqual(r.profile.answers.medicalRestrictionOrRecovery, { value: 'yes', confirmedAt: '2026-12-11T13:00:00Z', source: CAPTURE_ANSWER_SOURCE, answerRevision: 2 });
});

test(pn(16, 'Bloßes erneutes Bestätigen ohne Änderung → changed=false, keine neue Revision, keine neuen Zeitstempel'), () => {
  const { cap, clock } = make();
  const p1 = newProfile(cap);
  clock.t += 1000;
  let d = cap.createProfileDraft({ accountKey: ACCT, generation: 0, baseProfile: p1 }).draft;
  d = cap.selectProfileAnswer(d, 'answers.pregnancy', 'no').draft;
  const r = cap.confirmProfileDraft(d, { accountKey: ACCT, generation: 0, currentProfile: p1 });
  assert.equal(r.ok, true); assert.equal(r.changed, false); assert.deepEqual(r.profile, p1);
});

test(pn(17, 'Positive Profilantwort → spätere „no“: bleibt als ungeklärter Verlaufseintrag (answer_superseded), lokaler Konflikt sichtbar'), () => {
  const { cap, clock } = make();
  const p1 = newProfile(cap, { 'answers.unexplainedPainOrFunctionalLimit': 'yes' });
  clock.t += 1000;
  let d = cap.createProfileDraft({ accountKey: ACCT, generation: 0, baseProfile: p1 }).draft;
  d = cap.selectProfileAnswer(d, 'answers.unexplainedPainOrFunctionalLimit', 'no').draft;
  const r = cap.confirmProfileDraft(d, { accountKey: ACCT, generation: 0, currentProfile: p1 });
  assert.equal(r.ok, true);
  const h = r.profile.historyRefs.find((x) => x.source === 'answer_superseded');
  assert.deepEqual(h, { eventId: h.eventId, topic: 'unexplainedPainOrFunctionalLimit', reportedValue: 'yes', state: 'unresolved', source: 'answer_superseded', observedAt: ISO0, importedAt: '2026-12-11T12:00:01Z', profileRevision: 2, supersedesEventId: null });
  const dec = safety.assessSafety({ action: { schemaVersion: 3, protocolVersion: 3, action: 'generate' }, profile: r.profile, check: undefined, trustedContext: CA.clientTrustedContext('generate'), policy: policy.DRAFT_POLICY, now: T0 + 2000 });
  assert.equal(dec.permissions.generate.allowed, false); assert.ok(dec.reasonCodes.includes('UNEXPLAINED_PAIN_OR_LIMIT') || dec.reasonCodes.includes('SAFETY_CONFLICT'), dec.reasonCodes.join());
});

test(pn(18, 'Veralteter Entwurf: neuere Revision, anderes Profil, fehlendes Profil oder anderes Konto → keine Bestätigung, nichts überschrieben'), () => {
  const { cap, clock } = make();
  const p1 = newProfile(cap);
  const dOld = cap.selectProfileAnswer(cap.createProfileDraft({ accountKey: ACCT, generation: 0, baseProfile: p1 }).draft, 'answers.pregnancy', 'yes').draft;
  clock.t += 1000;
  const p2 = cap.confirmProfileDraft(cap.selectProfileAnswer(cap.createProfileDraft({ accountKey: ACCT, generation: 0, baseProfile: p1 }).draft, 'answers.pregnancy', 'unknown').draft, { accountKey: ACCT, generation: 0, currentProfile: p1 }).profile;
  assert.equal(p2.revision, 2);
  const r = cap.confirmProfileDraft(dOld, { accountKey: ACCT, generation: 0, currentProfile: p2 });
  assert.equal(r.ok, false); assert.deepEqual(r.errors, [K.DRAFT_STALE]);
  assert.deepEqual(cap.profileDraftStatus(dOld, { accountKey: ACCT, generation: 0, currentProfile: p2 }), { stale: true, reasons: [K.DRAFT_STALE] });
  assert.ok(cap.confirmProfileDraft(dOld, { accountKey: ACCT_B, generation: 0, currentProfile: p1 }).errors.includes(K.ACCOUNT_MISMATCH));
  assert.ok(cap.confirmProfileDraft(dOld, { accountKey: ACCT, generation: 0 }).errors.includes(K.PROFILE_MISSING));
  const other = { ...structuredClone(p1), id: 'profile-other' };
  assert.ok(cap.confirmProfileDraft(dOld, { accountKey: ACCT, generation: 0, currentProfile: other }).errors.includes(K.PROFILE_MISMATCH));
  // Neuer Entwurf ohne Basis, aber inzwischen existiert ein Profil → veraltet.
  const dNew = fullDraft(cap);
  assert.ok(cap.confirmProfileDraft(dNew, { accountKey: ACCT, generation: 0, currentProfile: p1 }).errors.includes(K.DRAFT_STALE));
});

test(pn(19, 'Abbruch ohne Bestätigung: kein Profil, Entwurf geschlossen, danach keine Auswahl/Bestätigung mehr'), () => {
  const { cap } = make();
  const c = cap.cancelProfileDraft(fullDraft(cap));
  assert.equal(c.ok, true); assert.equal(c.draft.status, 'cancelled'); assert.equal(c.profile, undefined);
  assert.deepEqual(cap.confirmProfileDraft(c.draft, { accountKey: ACCT, generation: 0 }).errors, [K.DRAFT_NOT_OPEN]);
  assert.deepEqual(cap.selectProfileAnswer(c.draft, 'answers.pregnancy', 'no').errors, [K.DRAFT_NOT_OPEN]);
  assert.deepEqual(cap.cancelProfileDraft(c.draft).errors, [K.DRAFT_NOT_OPEN]);
});

test(pn(20, 'Doppelte Bestätigung: bestätigter Entwurf → DRAFT_NOT_OPEN; derselbe offene Entwurf erneut → DRAFT_STALE (keine zweite Änderung)'), () => {
  const { cap } = make();
  const p1 = newProfile(cap);
  const d = cap.selectProfileAnswer(cap.createProfileDraft({ accountKey: ACCT, generation: 0, baseProfile: p1 }).draft, 'answers.pregnancy', 'yes').draft;
  const r1 = cap.confirmProfileDraft(d, { accountKey: ACCT, generation: 0, currentProfile: p1 });
  assert.equal(r1.ok, true); assert.equal(r1.profile.revision, 2);
  assert.deepEqual(cap.confirmProfileDraft(r1.draft, { accountKey: ACCT, generation: 0, currentProfile: r1.profile }).errors, [K.DRAFT_NOT_OPEN, K.DRAFT_STALE]);
  assert.deepEqual(cap.confirmProfileDraft(d, { accountKey: ACCT, generation: 0, currentProfile: r1.profile }).errors, [K.DRAFT_STALE]);
});

test(pn(21, 'Ungültige Basis/Uhr/ID-Erzeugung: kein Entwurf, keine erfundenen Zeitstempel oder IDs'), () => {
  const { cap } = make();
  assert.deepEqual(cap.createProfileDraft({ accountKey: ACCT, generation: 0, baseProfile: { id: 'x' } }).errors, [K.BASE_PROFILE_INVALID]);
  assert.deepEqual(cap.createProfileDraft({ accountKey: '' }).errors, [K.ACCOUNT_INVALID]);
  assert.deepEqual(cap.createProfileDraft({}).errors, [K.ACCOUNT_INVALID]);
  const trap = { get id() { throw new Error('boom'); } };
  assert.deepEqual(cap.createProfileDraft({ accountKey: ACCT, generation: 0, baseProfile: trap }).errors, [K.BASE_UNREADABLE]);
  for (const bad of [() => NaN, () => -1, () => 9e15, () => { throw new Error('x'); }, () => '2026']) {
    const c2 = createSafetyCapture(CORE, { now: bad, newId: () => 'fx1' });
    assert.deepEqual(c2.createProfileDraft({ accountKey: ACCT, generation: 0 }).errors, [K.CLOCK_INVALID]);
  }
  for (const bad of [() => '', () => 'a b', () => null, () => { throw new Error('x'); }, () => 'x'.repeat(200)]) {
    const c3 = createSafetyCapture(CORE, { now: () => T0, newId: bad });
    assert.deepEqual(c3.createProfileDraft({ accountKey: ACCT, generation: 0 }).errors, [K.ID_GENERATOR_INVALID]);
    assert.deepEqual(c3.reserveSessionRef().errors, [K.ID_GENERATOR_INVALID]);
  }
  // Uhr fällt zwischen Entwurf und Bestätigung aus → keine Bestätigung.
  const clock = { t: T0 };
  const c4 = createSafetyCapture(CORE, { now: () => clock.t, newId: (() => { let n = 0; return () => `q${++n}`; })() });
  const d = fullDraft(c4);
  clock.t = NaN;
  assert.deepEqual(c4.confirmProfileDraft(d, { accountKey: ACCT, generation: 0 }).errors, [K.CLOCK_INVALID]);
});

test(pn(22, 'Ernährungsantworten optional, nur ausdrücklich; Ernährungs-Booleans werden nicht synchronisiert (U5)'), () => {
  const { cap } = make();
  const p = newProfile(cap);
  assert.equal(p.nutritionAnswers, undefined);
  const p2 = newProfile(make().cap, { 'nutritionAnswers.foodAllergy': 'declined' });
  assert.deepEqual(Object.keys(p2.nutritionAnswers), ['foodAllergy']);
  assert.equal(p2.nutritionAnswers.foodAllergy.value, 'declined');
});

test(pn(23, 'Grenzen: zu viele Verlaufseinträge/Ausschlüsse → Abbruch statt stillem Verwerfen'), () => {
  const { cap } = make();
  const hh = Array.from({ length: contracts.LIMITS.historyRefs + 5 }, (_, i) => ({ topic: 'bariatric', source: `s${i}`, at: 1 }));
  const h = cap.legacyProfileHints({ healthHistory: hh, nutritionSafety: { pregnant: true } });
  const big = structuredClone(newProfile(make().cap));
  big.historyRefs = h.historyRefs.slice();
  // legacyHistoryRefs selbst begrenzt; die Ergänzung um einen weiteren Eintrag muss scheitern
  const r = cap.confirmProfileDraft(cap.createProfileDraft({ accountKey: ACCT, generation: 0, baseProfile: big, hints: { priors: h.priors, historyRefs: [], exclusions: [] } }).draft, { accountKey: ACCT, generation: 0, currentProfile: big });
  assert.equal(r.ok, false); assert.deepEqual(r.errors, [K.HISTORY_LIMIT]);
});

// ---------------------------------------------------------------------------------------------------------------
// Check
// ---------------------------------------------------------------------------------------------------------------

function ctxFor(cap) {
  const P = newProfile(cap);
  const s = cap.reserveSessionRef();
  return { P, s };
}

test(pn(30, 'Alle vier Warnfelder, nur bestehende Felder/Werte; vollständiger Check v3-gültig, confirmed:true, an Aktion/Zweck/Session gebunden'), () => {
  const { cap } = make();
  const { P, s } = ctxFor(cap);
  let d = cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'session_start', profile: P, sessionRef: s.sessionRef }).draft;
  assert.deepEqual(d.answers, {}); assert.equal(d.purpose, 'session_start'); assert.equal(d.boundAction, 'session_start'); assert.equal(d.sessionId, s.sessionRef);
  assert.deepEqual(cap.answerCheckField(d, 'fever', 'yes').errors, [K.FIELD_UNKNOWN]);
  for (const v of ['YES', true, null, 'not_applicable', '']) assert.deepEqual(cap.answerCheckField(d, 'emergencySigns', v).errors, [K.VALUE_INVALID]);
  d = answerAll(cap, d, {});
  const r = cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: P, sessionRef: s.sessionRef });
  assert.equal(r.ok, true, JSON.stringify(r));
  const parsed = contracts.validateSafetyCheck(r.check);
  assert.equal(parsed.ok, true); assert.equal(parsed.confirmed, true);
  assert.deepEqual(Object.keys(r.check).sort(), ['boundAction', 'capturedAt', 'checkId', 'confirmed', 'emergencySigns', 'newPainOrAcuteIllness', 'newRestrictionOrHealthChange', 'profileId', 'purpose', 'safetyRevision', 'schemaVersion', 'sessionId', 'urgentSigns'].sort());
  assert.equal(r.check.profileId, P.id); assert.equal(r.check.safetyRevision, P.revision); assert.equal(r.warningEvent, null);
  // Default-off: auch ein vollständiger unauffälliger Check gibt nichts frei; Core erkennt die Bindung als passend.
  const g = CA.evaluateClientAction({ entryPoint: 'store.startSession', profile: P, check: r.check, nowMs: T0, sessionId: s.sessionRef });
  assert.equal(g.allowed, false);
  for (const c of ['CHECK_SESSION_MISMATCH', 'CHECK_ACTION_MISMATCH', 'CHECK_PURPOSE_MISMATCH', 'CHECK_PROFILE_MISMATCH', 'CHECK_NOT_CONFIRMED', 'SCHEMA_INVALID']) assert.equal(g.reasonCodes.includes(c), false, c);
  assert.ok(g.reasonCodes.includes('FEATURE_NOT_RELEASED') && g.reasonCodes.includes('SERVER_AUTHORITY_MISSING'));
});

test(pn(31, 'Fehlende Felder → INCOMPLETE mit Liste; unknown/declined vollständig, Core: CHECK_WARNING_UNCLEAR, gesperrt; kein automatisches no'), () => {
  const { cap } = make();
  const { P } = ctxFor(cap);
  let d = cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P }).draft;
  d = cap.answerCheckField(d, 'emergencySigns', 'no').draft;
  const r = cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: P });
  assert.equal(r.ok, false); assert.deepEqual(r.missing, ['urgentSigns', 'newPainOrAcuteIllness', 'newRestrictionOrHealthChange']);
  d = answerAll(cap, d, { urgentSigns: 'unknown', newPainOrAcuteIllness: 'declined' });
  const r2 = cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: P });
  assert.equal(r2.ok, true); assert.equal(r2.check.urgentSigns, 'unknown'); assert.equal(r2.check.newPainOrAcuteIllness, 'declined');
  const route = safety.routeFromCurrentWarnings(r2.check);
  assert.ok(route.reasonCodes.includes('CHECK_WARNING_UNCLEAR'));
});

test(pn(32, 'Aktions-/Zweckbindung: Zweck immer aus ACTION_PURPOSE; ungültige Aktion abgelehnt; Core erkennt falsche Aktion'), () => {
  const { cap } = make();
  const { P, s } = ctxFor(cap);
  for (const a of ['bogus', '', null, 'GENERATE', 'session-start', 42]) assert.deepEqual(cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: a, profile: P }).errors, [K.ACTION_INVALID]);
  for (const a of contracts.ACTIONS) {
    const m = policy.ACTION_MATRIX[a];
    const r = cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: a, profile: P, ...(m.session === 'required' ? { sessionRef: s.sessionRef } : {}) });
    assert.equal(r.ok, true, a); assert.equal(r.draft.purpose, contracts.ACTION_PURPOSE[a]); assert.equal(r.draft.boundAction, a);
  }
  // Check für 'deload' darf nicht für 'store.prefill' (adapt) gelten – gleicher Zweck, andere Aktion.
  const d = answerAll(cap, cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'deload', profile: P }).draft, {});
  const c = cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: P }).check;
  const g = CA.evaluateClientAction({ entryPoint: 'store.prefill', profile: P, check: c, nowMs: T0, sessionId: s.sessionRef });
  assert.ok(g.reasonCodes.includes('CHECK_ACTION_MISMATCH'), g.reasonCodes.join());
});

test(pn(33, 'Sessionbindung laut ACTION_MATRIX: Pflicht/verboten/optional; Bestätigung nur mit exakt derselben Session-Referenz'), () => {
  const { cap } = make();
  const { P, s } = ctxFor(cap);
  assert.deepEqual(cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'session_start', profile: P }).errors, [K.SESSION_REQUIRED]);
  assert.deepEqual(cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'adapt', profile: P, sessionRef: 'bad id' }).errors, [K.SESSION_INVALID]);
  assert.deepEqual(cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P, sessionRef: s.sessionRef }).errors, [K.SESSION_FORBIDDEN]);
  assert.equal(cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'deload', profile: P }).ok, true);
  assert.equal(cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'deload', profile: P, sessionRef: s.sessionRef }).ok, true);
  const d = answerAll(cap, cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'session_start', profile: P, sessionRef: s.sessionRef }).draft, {});
  const s2 = cap.reserveSessionRef();
  assert.ok(cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: P, sessionRef: s2.sessionRef }).errors.includes(K.SESSION_MISMATCH));
  assert.ok(cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: P }).errors.includes(K.SESSION_MISMATCH));
  const dg = answerAll(cap, cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P }).draft, {});
  assert.ok(cap.confirmCheckDraft(dg, { accountKey: ACCT, generation: 0, currentProfile: P, sessionRef: s.sessionRef }).errors.includes(K.SESSION_MISMATCH));
});

test(pn(34, 'Session-Reservierung: eindeutig, Format session-<id> wie store/coach, erzeugt nichts (rein)'), () => {
  const { cap } = make();
  const a = cap.reserveSessionRef(); const b = cap.reserveSessionRef();
  assert.equal(a.ok, true); assert.notEqual(a.sessionRef, b.sessionRef);
  assert.equal(a.sessionRef, `session-${a.sessionId}`); assert.equal(contracts.isId(a.sessionRef), true);
  assert.deepEqual(Object.keys(a).sort(), ['errors', 'ok', 'sessionId', 'sessionRef']);
});

test(pn(35, 'Profilwechsel und Revisionswechsel nach Entwurf → keine Bestätigung (PROFILE_MISMATCH / DRAFT_STALE); Status-Funktion meldet es'), () => {
  const { cap, clock } = make();
  const { P } = ctxFor(cap);
  const d = answerAll(cap, cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P }).draft, {});
  clock.t += 1000;
  const P2 = cap.confirmProfileDraft(cap.selectProfileAnswer(cap.createProfileDraft({ accountKey: ACCT, generation: 0, baseProfile: P }).draft, 'answers.pregnancy', 'unknown').draft, { accountKey: ACCT, generation: 0, currentProfile: P }).profile;
  assert.deepEqual(cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: P2 }).errors, [K.DRAFT_STALE]);
  assert.deepEqual(cap.checkDraftStatus(d, { accountKey: ACCT, generation: 0, currentProfile: P2 }), { stale: true, reasons: [K.DRAFT_STALE] });
  const other = { ...structuredClone(P), id: 'profile-other' };
  assert.ok(cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: other }).errors.includes(K.PROFILE_MISMATCH));
  assert.deepEqual(cap.checkDraftStatus(d, { accountKey: ACCT, generation: 0, currentProfile: P }), { stale: false, reasons: [] });
});

test(pn(36, 'Kontotrennung: Entwurf aus Konto A wird in Konto B nie bestätigt'), () => {
  const { cap } = make();
  const { P } = ctxFor(cap);
  const d = answerAll(cap, cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P }).draft, {});
  assert.ok(cap.confirmCheckDraft(d, { accountKey: ACCT_B, generation: 0, currentProfile: P }).errors.includes(K.ACCOUNT_MISMATCH));
  // P0.1c.2.1 (B8): fehlender Kontext ist jetzt CONTEXT_REQUIRED (vorher ACCOUNT_MISMATCH); kein Warnereignis.
  assert.ok(cap.confirmCheckDraft(d, {}).errors.includes(K.CONTEXT_REQUIRED));
  assert.deepEqual(cap.createCheckDraft({ accountKey: 7, action: 'generate', profile: P }).errors, [K.ACCOUNT_INVALID]);
});

test(pn(37, 'Abbruch und wiederholte Bestätigung: Abbruch erzeugt keinen Check; bestätigter Entwurf und bekannte checkId → keine zweite Erzeugung'), () => {
  const { cap } = make();
  const { P } = ctxFor(cap);
  const d = answerAll(cap, cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P }).draft, {});
  const c = cap.cancelCheckDraft(d);
  assert.equal(c.ok, true); assert.equal(c.check, undefined); assert.equal(c.warningEvent, null);
  assert.ok(cap.confirmCheckDraft(c.draft, { accountKey: ACCT, generation: 0, currentProfile: P }).errors.includes(K.DRAFT_NOT_OPEN));
  const r1 = cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: P });
  assert.equal(r1.ok, true);
  assert.ok(cap.confirmCheckDraft(r1.draft, { accountKey: ACCT, generation: 0, currentProfile: P }).errors.includes(K.DRAFT_NOT_OPEN));
  assert.ok(cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: P, existingCheckIds: [r1.check.checkId] }).errors.includes(K.DUPLICATE_CHECK));
  assert.notEqual(cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P }).draft.checkId, d.checkId);
});

test(pn(38, 'Akutmeldung im unvollständigen Check: Warnereignis sofort, Core-Route, Abbruch/Unvollständigkeit verlieren es nicht'), () => {
  const { cap, clock } = make();
  const { P, s } = ctxFor(cap);
  const cases = [['emergencySigns', 'EMERGENCY_NOW', 'EMERGENCY_REPORTED'], ['urgentSigns', 'URGENT_MEDICAL', 'URGENT_REPORTED'], ['newPainOrAcuteIllness', 'STOP_AND_REVIEW', 'ACUTE_STOP']];
  for (const [f, route, code] of cases) {
    const d0 = cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'session_start', profile: P, sessionRef: s.sessionRef }).draft;
    clock.t += 1000;
    const a = cap.answerCheckField(d0, f, 'yes');
    assert.equal(a.ok, true);
    assert.equal(a.warningEvent.state.route, route); assert.deepEqual(a.warningEvent.state.reasonCodes, [code]);
    assert.deepEqual(a.warningEvent.source, { source: WARNING_SOURCE_NAME, check: { checkId: d0.checkId, capturedAt: new Date(clock.t).toISOString().replace('.000Z', 'Z'), [f]: 'yes' } });
    const inc = cap.confirmCheckDraft(a.draft, { accountKey: ACCT, generation: 0, currentProfile: P, sessionRef: s.sessionRef });
    assert.equal(inc.ok, false); assert.equal(inc.warningEvent.state.route, route);
    assert.equal(cap.cancelCheckDraft(a.draft).warningEvent.state.route, route);
    // Kern-Aufbewahrung nimmt das Ereignis auf; die bestehende Warnlage zeigt es.
    const kept = cap.retainWarningEvent(undefined, a.warningEvent);
    assert.equal(kept.changed, true); assert.deepEqual(kept.list[0].reasonCodes, [code]); assert.equal(kept.list[0].authoritative, false);
    assert.equal(CA.localWarningState([], kept.list).route, route);
  }
});

test(pn(39, 'Neuere negative Antwort im selben Entwurf hebt die Meldung nicht auf; bestätigter Check behält yes'), () => {
  const { cap } = make();
  const { P } = ctxFor(cap);
  let d = cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P }).draft;
  d = cap.answerCheckField(d, 'urgentSigns', 'yes').draft;
  d = cap.answerCheckField(d, 'urgentSigns', 'no').draft;
  assert.equal(d.answers.urgentSigns, 'no'); assert.deepEqual(d.reportedYes, ['urgentSigns']);
  assert.equal(cap.warningEventOf(d).state.route, 'URGENT_MEDICAL');
  d = answerAll(cap, d, { urgentSigns: 'no' });
  const r = cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: P });
  assert.equal(r.ok, true); assert.equal(r.check.urgentSigns, 'yes');
  assert.equal(r.warningEvent.state.route, 'URGENT_MEDICAL');
});

test(pn(40, 'Akutmeldung trotz beschädigter Daten: ungültiges Profil, unlesbares Profil, falsche Werte in anderen Feldern'), () => {
  const { cap } = make();
  for (const prof of [undefined, null, 'kaputt', { id: 'x' }, { get id() { throw new Error('boom'); } }]) {
    const r = cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: prof });
    assert.equal(r.ok, true); assert.equal(r.draft.bindable, false);
    let d = cap.answerCheckField(r.draft, 'urgentSigns', 'YES').draft ?? r.draft; // ungültiger Wert ändert nichts
    const a = cap.answerCheckField(d, 'emergencySigns', 'yes');
    assert.equal(a.warningEvent.state.route, 'EMERGENCY_NOW');
    d = answerAll(cap, a.draft, { emergencySigns: 'no' });
    const c = cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: prof });
    assert.equal(c.ok, false); assert.ok(c.errors.includes(K.CHECK_UNBINDABLE));
    assert.equal(c.warningEvent.state.route, 'EMERGENCY_NOW');
  }
  // Beschädigter Entwurf: Warnereignis-Lesen wirft nie.
  // P0.1c.2.1 (B11): Unlesbares ist nie „keine Meldung“ (vorher null) → technischer Fehler ohne erfundene Codes.
  for (const bad of [{ get reportedYes() { throw new Error('x'); } }, null]) {
    const e = cap.warningEventOf(bad);
    assert.equal(e.unreadable, true); assert.deepEqual(e.fields, []); assert.equal(e.state, null); assert.equal(e.source, null);
  }
});

test(pn(41, 'Mehrere unabhängige Warnquellen: höchste lesbare Stufe bleibt; spätere negative Quelle entfernt nichts'), () => {
  const { cap } = make();
  const { P, s } = ctxFor(cap);
  const urgent = cap.answerCheckField(cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P }).draft, 'urgentSigns', 'yes').warningEvent;
  const emerg = cap.answerCheckField(cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'session_start', profile: P, sessionRef: s.sessionRef }).draft, 'emergencySigns', 'yes').warningEvent;
  let list = cap.retainWarningEvent(undefined, urgent).list;
  list = cap.retainWarningEvent(list, emerg).list;
  const st = CA.localWarningState([], list);
  assert.equal(st.route, 'EMERGENCY_NOW'); assert.deepEqual(st.reasonCodes, ['EMERGENCY_REPORTED', 'URGENT_REPORTED']);
  // Spätere vollständige Verneinung aus anderer Quelle
  const negDraft = answerAll(cap, cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P }).draft, {});
  const neg = cap.confirmCheckDraft(negDraft, { accountKey: ACCT, generation: 0, currentProfile: P });
  const list2 = cap.retainWarningEvent(list, neg.warningEvent).list;
  assert.deepEqual(list2, list);
  assert.equal(CA.localWarningState([neg.check], list2).route, 'EMERGENCY_NOW');
  // Idempotent: dasselbe Ereignis zweimal → ein Eintrag
  assert.equal(cap.retainWarningEvent(list, emerg).changed, false);
});

test(pn(42, 'Keine automatische Warnungsauflösung: resolved-Felder, Zeitablauf, späteres no, neuer Tag, Kontowechsel heben nichts auf'), () => {
  const { cap, clock } = make();
  const { P } = ctxFor(cap);
  const ev = cap.answerCheckField(cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P }).draft, 'urgentSigns', 'yes').warningEvent;
  const list = structuredClone(cap.retainWarningEvent(undefined, ev).list);
  list[0].resolved = true; list[0].authoritative = true; list[0].medicalClearance = true;
  clock.t += 400 * 86_400_000;
  const again = cap.retainWarningEvent(list, null);
  assert.equal(CA.localWarningState([], again.list).route, 'URGENT_MEDICAL');
  const { cap: capB } = make(CORE, clock.t);
  assert.equal(CA.localWarningState([], capB.retainWarningEvent(again.list, null).list).route, 'URGENT_MEDICAL');
  // Der Baustein kennt keine Auflösungsfunktion.
  assert.equal(Object.keys(cap).some((k) => /resolv|clear|withdraw|remove|delete/i.test(k)), false);
});

test(pn(43, 'Wellness optional nach bestehendem Vertrag, ohne Bewertung; ungültige Felder/Werte abgelehnt'), () => {
  const { cap } = make();
  const { P } = ctxFor(cap);
  let d = cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P }).draft;
  assert.deepEqual(cap.setCheckWellness(d, 'hrv', 'good').errors, [K.FIELD_UNKNOWN]);
  assert.deepEqual(cap.setCheckWellness(d, 'sleep', 'great').errors, [K.VALUE_INVALID]);
  d = cap.setCheckWellness(d, 'sleep', 'poor').draft;
  d = answerAll(cap, d, {});
  const r = cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: P });
  assert.deepEqual(r.check.wellness, { sleep: 'poor' }); assert.equal(contracts.validateSafetyCheck(r.check).ok, true);
  assert.equal(r.warningEvent, null, 'Wellness erzeugt keine Warnung');
});

test(pn(44, 'newRestrictionOrHealthChange=yes: Ereignis vorbereitet, Stufe bestimmt allein der Core (keine eigene Einstufung)'), () => {
  const { cap } = make();
  const { P } = ctxFor(cap);
  const a = cap.answerCheckField(cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P }).draft, 'newRestrictionOrHealthChange', 'yes');
  assert.deepEqual(a.warningEvent.fields, ['newRestrictionOrHealthChange']);
  assert.deepEqual(a.warningEvent.state, CA.localWarningState([a.warningEvent.source.check], []));
});

// ---------------------------------------------------------------------------------------------------------------
// Datenintegrität
// ---------------------------------------------------------------------------------------------------------------

test(pn(50, 'Reine Funktionen: Eingaben bleiben unverändert (tief eingefroren übergeben), Ergebnisse tief eingefroren'), () => {
  const { cap } = make();
  const base = Object.freeze(structuredClone(newProfile(cap)));
  const frozenBase = JSON.parse(JSON.stringify(base));
  const deep = (o) => { if (o && typeof o === 'object') { Object.freeze(o); Object.values(o).forEach(deep); } return o; };
  deep(frozenBase);
  const snap = JSON.stringify(frozenBase);
  const hints = deep(cap.legacyProfileHints({ aiPlanAnswers: { age: '30', phase: 'pregnant' } }));
  const r = cap.createProfileDraft({ accountKey: ACCT, generation: 0, baseProfile: frozenBase, hints });
  assert.ok(deepFrozen(r));
  const s = cap.selectProfileAnswer(r.draft, 'answers.pregnancy', 'no');
  const c = cap.confirmProfileDraft(s.draft, { accountKey: ACCT, generation: 0, currentProfile: frozenBase });
  assert.equal(c.ok, true); assert.ok(deepFrozen(c));
  assert.equal(JSON.stringify(frozenBase), snap);
  assert.notEqual(c.profile, frozenBase);
  const list = deep([{ kind: 'local_unverified_warning', source: 'x', checkId: 'c', capturedAt: ISO0, reasonCodes: ['URGENT_REPORTED'] }]);
  const ls = JSON.stringify(list);
  const ev = cap.answerCheckField(cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: c.profile }).draft, 'emergencySigns', 'yes').warningEvent;
  const kept = cap.retainWarningEvent(list, ev);
  assert.equal(JSON.stringify(list), ls); assert.equal(kept.list.length, 2); assert.ok(deepFrozen(kept));
  // Auch nicht eingefrorene Eingaben bleiben unverändert (Profil, Hinweise, Aufbewahrungsliste, Entwürfe).
  const loose = [{ kind: 'local_unverified_warning', source: 'y', checkId: 'c2', capturedAt: ISO0, reasonCodes: ['ACUTE_STOP'] }];
  const looseSnap = JSON.stringify(loose);
  cap.retainWarningEvent(loose, ev);
  assert.equal(JSON.stringify(loose), looseSnap);
  const looseBase = structuredClone(c.profile); const lb = JSON.stringify(looseBase);
  const d2 = cap.selectProfileAnswer(cap.createProfileDraft({ accountKey: ACCT, generation: 0, baseProfile: looseBase }).draft, 'answers.pregnancy', 'yes').draft;
  cap.confirmProfileDraft(d2, { accountKey: ACCT, generation: 0, currentProfile: looseBase });
  assert.equal(JSON.stringify(looseBase), lb);
});

test(pn(51, 'Keine Persistenz, kein Netz, keine KI, keine Cloud: alle Funktionen laufen ohne localStorage/fetch/Supabase und rühren sie nicht an'), () => {
  const saved = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, supabase: globalThis.supabase, XMLHttpRequest: globalThis.XMLHttpRequest, sessionStorage: globalThis.sessionStorage };
  const touched = [];
  const trap = (name) => new Proxy({}, { get(_, k) { touched.push(`${name}.${String(k)}`); throw new Error(`${name} verboten`); } });
  globalThis.fetch = () => { touched.push('fetch'); throw new Error('fetch verboten'); };
  globalThis.localStorage = trap('localStorage'); globalThis.sessionStorage = trap('sessionStorage'); globalThis.supabase = trap('supabase');
  globalThis.XMLHttpRequest = function () { touched.push('xhr'); throw new Error('xhr verboten'); };
  try {
    const { cap } = make();
    const h = cap.legacyProfileHints({ aiPlanAnswers: { age: '30', pains: ['knee'] }, healthHistory: [{ topic: 'bariatric', source: 'x', at: 1 }] });
    const P = cap.confirmProfileDraft(fullDraft(cap, {}, { accountKey: ACCT, generation: 0, hints: h }), { accountKey: ACCT, generation: 0 }).profile;
    const s = cap.reserveSessionRef();
    let d = cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'session_start', profile: P, sessionRef: s.sessionRef }).draft;
    const a = cap.answerCheckField(d, 'urgentSigns', 'yes');
    cap.retainWarningEvent(undefined, a.warningEvent);
    d = answerAll(cap, a.draft, {});
    cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: P, sessionRef: s.sessionRef });
    cap.cancelCheckDraft(d); cap.checkDraftStatus(d, { accountKey: ACCT, generation: 0, currentProfile: P, sessionRef: s.sessionRef });
  } finally { Object.assign(globalThis, saved); }
  assert.deepEqual(touched, []);
});

test(pn(52, 'Quelltext: keine Importe, kein Speicher-/Netzzugriff, kein Bündel-Lader, keine Autoritäts-/Nachweisfelder'), async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../js/safety-capture.js', import.meta.url), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n');
  assert.equal(/^\s*import\s/m.test(src), false, 'keine Importe (Core wird injiziert)');
  for (const w of ['localStorage', 'sessionStorage', 'fetch(', 'XMLHttpRequest', 'supabase', 'functions.invoke', 'Date.now', 'Math.random', 'crypto', 'azm-safety-core', 'reviewEvidence', "'server_authoritative'", "'user_confirmed', confirmedAt", 'allowed: true', 'resolved_by_review', 'withdrawn'])
    assert.equal(code.includes(w), false, w);
});

test(pn(53, 'Keine Serverautorität, keine Freigabe: Ergebnisprofil+Check → jede Einstiegsstelle bleibt gesperrt; Antworten nie confirmed im Core'), () => {
  const { cap } = make();
  const { P, s } = ctxFor(cap);
  const parsed = contracts.validateSafetyProfile(P);
  for (const t of contracts.TRAINING_TOPICS) assert.equal(parsed.answers[t].confirmed, false);
  for (const ep of Object.keys(CA.CLIENT_ENTRY_POINTS)) {
    const meta = CA.CLIENT_ENTRY_POINTS[ep];
    const m = policy.ACTION_MATRIX[meta.action];
    const ref = m.session === 'forbidden' ? null : s.sessionRef;
    const d = answerAll(cap, cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: meta.action, profile: P, sessionRef: ref }).draft, {});
    const c = cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: P, sessionRef: ref });
    assert.equal(c.ok, true, ep);
    const g = CA.evaluateClientAction({ entryPoint: ep, profile: P, check: c.check, nowMs: T0, ...(ref ? { sessionId: ref } : {}) });
    assert.equal(g.allowed, false, ep); assert.ok(g.reasonCodes.includes('SERVER_AUTHORITY_MISSING'), ep);
  }
});

test(pn(54, 'Manipulierte Entwürfe: fremde kind, bestätigte Felder, Autoritätsfelder → keine Bestätigung, keine Freigabe-Felder im Ergebnis'), () => {
  const { cap } = make();
  const { P } = ctxFor(cap);
  const d = answerAll(cap, cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'generate', profile: P }).draft, {});
  assert.deepEqual(cap.confirmCheckDraft({ ...d, kind: 'x' }, { accountKey: ACCT, generation: 0, currentProfile: P }).errors, [K.DRAFT_INVALID]);
  assert.ok(cap.confirmCheckDraft({ ...d, bindable: true, profileId: null }, { accountKey: ACCT, generation: 0, currentProfile: P }).errors.includes(K.CHECK_UNBINDABLE));
  const r = cap.confirmCheckDraft({ ...d, authority: 'server_authoritative', allowed: true, reviewEvidence: [{}] }, { accountKey: ACCT, generation: 0, currentProfile: P });
  assert.equal(r.ok, true);
  for (const k of ['authority', 'allowed', 'reviewEvidence']) assert.equal(Object.prototype.hasOwnProperty.call(r.check, k), false, k);
  // Manipulierter Antwortwert im Entwurf → Ergebnis ungültig, keine Bestätigung
  const bad = { ...d, answers: { ...d.answers, emergencySigns: 'nope' } };
  assert.ok(cap.confirmCheckDraft(bad, { accountKey: ACCT, generation: 0, currentProfile: P }).errors.includes(K.INCOMPLETE));
  // Profilentwurf mit eingeschmuggeltem ungültigem Wert → RESULT_INVALID statt Profil
  const pd = fullDraft(make().cap);
  const rp = make().cap.confirmProfileDraft({ ...pd, selections: { ...pd.selections, 'answers.pregnancy': 'not_applicable' } }, { accountKey: ACCT, generation: 0 });
  assert.equal(rp.ok, false); assert.deepEqual(rp.errors, [K.RESULT_INVALID]);
});

test(pn(55, 'Parität: gleiche Abläufe liefern mit Browser-Bündel und js/core identische Ergebnisse'), () => {
  const run = (core) => {
    const { cap } = make(core);
    const h = cap.legacyProfileHints({ aiPlanAnswers: { age: '60', phase: 'postpartum', pains: ['back'] }, nutritionSafety: { pregnant: false }, healthHistory: [{ topic: 'bariatric', source: 's', at: 5 }], legacyExclusionList: [{ name: 'Dips', category: 'forbidden' }] });
    const pr = cap.confirmProfileDraft(fullDraft(cap, { 'answers.birthWithin12Months': 'unknown' }, { accountKey: ACCT, generation: 0, hints: h }), { accountKey: ACCT, generation: 0 });
    const s = cap.reserveSessionRef();
    let d = cap.createCheckDraft({ accountKey: ACCT, generation: 0, action: 'session_start', profile: pr.profile, sessionRef: s.sessionRef }).draft;
    const a = cap.answerCheckField(d, 'newPainOrAcuteIllness', 'yes');
    d = answerAll(cap, a.draft, { newPainOrAcuteIllness: 'no' });
    const c = cap.confirmCheckDraft(d, { accountKey: ACCT, generation: 0, currentProfile: pr.profile, sessionRef: s.sessionRef });
    return JSON.stringify([h, pr, a.warningEvent, c, cap.retainWarningEvent(undefined, a.warningEvent)]);
  };
  assert.equal(run(BUNDLE), run(CORE));
});
