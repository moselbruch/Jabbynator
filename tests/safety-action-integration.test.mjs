// P0.1b.2 – Safety-Integration der Trainingsaktionen und Coaching-Pfade (Pflichtfälle 1–48 aus §17).
// Synthetische Daten, keine realen Gesundheitsdaten, keine echten KI-Aufrufe, kein Netz, keine Supabase.
// Abdeckung je Test im Namen: {API} echte Edge Function mit Attrappen, {ADAPTER} Server-/Client-Adapter direkt,
// {APP} App-Module in Node (DOM-Attrappe), {CORE} isolierter Core, {SRC} Quelltextprüfung (nur wo DOM nötig wäre).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import './setup/dom.mjs';
import { call, reset, anthropic, supa } from './setup/edge.mjs';
import { adult, legacyV165, meal } from './fixtures.mjs';
import { planFor } from './setup/fakes/anthropic.mjs';
import * as A from '../js/core/server-adapter.js';
import * as CA from '../js/core/client-adapter.js';
import * as D from '../js/core/safety-display.js';
import * as P from '../js/core/policy.js';
import { assessSafety } from '../js/core/safety.js';
import { TRAINING_TOPICS, NEUTRAL_CAPABILITIES } from '../js/core/contracts.js';
import * as F from './fixtures/safety/builders.mjs';

if (typeof globalThis.Node === 'undefined') globalThis.Node = class {};
const BB = await import('../js/azm-safety-core.browser.generated.js');
const S = await import('../js/store.js');
const AI = await import('../js/aiplan.js');
const CO = await import('../js/coach.js');
const SG = await import('../js/safety-gate.js');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const pn = (nr, text, cov) => `[P01B2-${String(nr).padStart(2, '0')}] ${text} {${cov}}`;

// ---------- Zähler (wie P0.1b.1) ----------
const counters = () => ({ ai: anthropic.calls.length, quotaReads: supa.usageReads, quotaWrites: supa.upserts.filter((u) => u.table === 'ai_usage').length });
const ZERO = { ai: 0, quotaReads: 0, quotaWrites: 0 };
function assertBlock(r, status, code) {
  assert.equal(r.status, status, JSON.stringify(r.json));
  assert.equal(r.json.code, code, JSON.stringify(r.json.safety?.reasonCodes));
  assert.deepEqual(A.blockViolations(r.status, r.json), [], 'einheitlicher Sperrvertrag');
  assert.equal(r.json.days, undefined);
  assert.deepEqual(counters(), ZERO);
}

// ---------- Synthetische v3-Anfragen ----------
const T0 = '2026-12-01T09:00:00Z';
const ans = (value, over = {}) => ({ value, confirmedAt: T0, source: 'user_confirmed', answerRevision: 7, ...over });
const v3profile = (over = {}) => ({ schemaVersion: 3, id: 'fx-profile-001', revision: 7, ageBand: ans('adult_18_64'),
  answers: Object.fromEntries(TRAINING_TOPICS.map((t) => [t, ans('no')])), historyRefs: [], stopLatches: [], exclusions: [], exclusionsConfirmed: true, ...over });
const v3check = (over = {}) => ({ schemaVersion: 3, checkId: 'fx-check-001', profileId: 'fx-profile-001', safetyRevision: 7, purpose: 'generate', boundAction: 'generate', sessionId: null,
  capturedAt: '2026-12-01T09:30:00Z', emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no', confirmed: true, ...over });
const v3 = (over = {}) => ({ kind: 'training', schemaVersion: 3, protocolVersion: 3, profile: v3profile(), check: v3check(), ...over });
const gateAt = (body, nowMs, auth = { userId: 'fx-user' }) => A.evaluateTrainingGate({ body, handlerAction: 'generate', auth, nowMs });

// ---------- App-Zustand (synthetisch) ----------
const DAY = Date.UTC(2026, 10, 30, 8);
function appReset(over = {}) {
  const st = S.state;
  st.exercises = { bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90 }, cx: { id: 'cx', name: 'Crosstrainer', type: 'cardio' } };
  st.days = [{ id: 'd1', name: 'Brust', rest: false, items: [{ exId: 'bp', optional: false, targets: [10, 10] }, { exId: 'cx', optional: false, targets: ['20-30 Min'] }] }];
  st.week = ['d1', null, null, null, null, null, null]; st.setupDone = true; st.active = null;
  st.sessions = [{ id: 's1', start: DAY, end: DAY + 3600e3, dayId: 'd1', entries: [
    { id: 'e1', exId: 'bp', targets: [10, 10], sets: [{ w: 60, r: 10, done: true }, { w: 60, r: 10, done: true }] },
    { id: 'e2', exId: 'cx', targets: ['20-30 Min'], sets: [], cardio: { min: 25, device: 'Crosstrainer', hr: 130, done: true } }] }];
  st.settings = { ...(st.settings || {}), defaultRest: 90, formCheck: true };
  delete st.deload; delete st.planBackup; delete st.planMeta; delete st.safetyCheck;
  st.aiPlanAnswers = null;
  for (const k of ['policy', 'testMode', 'isAdmin', 'trustedContext', 'syntheticRunId', 'released', 'features']) delete st[k];
  Object.assign(st, over);
  return st;
}
const snapshot = () => JSON.parse(JSON.stringify({ days: S.state.days, week: S.state.week, backup: S.state.planBackup ?? null, meta: S.state.planMeta ?? null, sessions: S.state.sessions }));
const emergencyCheck = (over = {}) => ({ schemaVersion: 3, checkId: 'fx-check-local', emergencySigns: 'yes', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no', ...over });
const planCtx = () => ({ days: ['Montag'], cardio: null, have: null, exclusions: [], disliked: [], unclear: [] });
const validPlan = () => planFor(['Montag']);
beforeEach(() => { reset(); appReset(); });

// =================================================================================================================
// API 1–8
// =================================================================================================================
test(pn(1, 'Notfall wird nicht versteckt: v2, gemischtes und unbekanntes Protokoll mit emergencySigns yes → 422 EMERGENCY_REPORTED, Notfalltext zuerst', 'API'), async () => {
  const bodies = [{ ...adult(), check: { emergencySigns: 'yes' } }, { ...v3(), protocolVersion: 2, check: v3check({ emergencySigns: 'yes' }) },
    { ...v3(), schemaVersion: 9, protocolVersion: 9, check: v3check({ emergencySigns: 'yes' }) }, { ...legacyV165(), check: { emergencySigns: 'yes' } }];
  for (const b of bodies) {
    reset();
    const r = await call(b);
    assertBlock(r, 422, 'EMERGENCY_REPORTED');
    assert.equal(r.json.safety.route, 'EMERGENCY_NOW');
    assert.equal(r.json.safety.displayKind, 'EMERGENCY_NOW');
    assert.equal(r.json.safety.emergency.route, 'EMERGENCY_NOW');
    assert.ok(r.json.error.startsWith(D.DISPLAY_TEXTS.EMERGENCY_NOW.title) || r.json.error.indexOf('nicht verfügbar') > r.json.error.indexOf('Notruf'), r.json.error);
    const d = D.safetyDisplay(r.json.safety, { code: r.json.code });
    assert.equal(d.kind, 'EMERGENCY_NOW'); assert.equal(d.stopNow, true); assert.equal(d.claimsHelpContacted, false); assert.equal(d.medicalAssessment, false);
  }
});

test(pn(2, 'Dringende Warnung bleibt sichtbar (URGENT_MEDICAL), auch bei v2', 'API'), async () => {
  for (const b of [v3({ check: v3check({ urgentSigns: 'yes' }) }), { ...adult(), check: { urgentSigns: 'yes' } }]) {
    reset();
    const r = await call(b);
    assertBlock(r, 422, 'URGENT_REPORTED');
    assert.equal(r.json.safety.route, 'URGENT_MEDICAL');
    assert.equal(D.safetyDisplay(r.json.safety).kind, 'URGENT_MEDICAL');
  }
});

test(pn(3, 'Technischer Fehler (503) wird nicht als Diagnose oder Notfall dargestellt; mit Notfall im Check hat der Notfall Vorrang', 'ADAPTER'), () => {
  const evil = new Proxy({}, { get() { throw new Error('synthetic'); }, has() { throw new Error('synthetic'); }, ownKeys() { throw new Error('synthetic'); }, getOwnPropertyDescriptor() { throw new Error('synthetic'); } });
  const g = gateAt(evil, Date.parse('2026-12-11T10:00:00Z'));
  assert.equal(g.allowed, false);
  assert.ok([503, 400].includes(g.status), String(g.status));
  assert.deepEqual(A.blockViolations(g.status, g.response), []);
  const d = D.safetyDisplay(g.response.safety, { code: g.response.code });
  assert.equal(d.priority, false); assert.doesNotMatch(d.lines.join(' '), /Notruf|Sofort aufhören|Diagnose/);
  const bad = A.evaluateTrainingGate({ body: v3({ check: v3check({ emergencySigns: 'yes' }) }), handlerAction: 'kaputt', auth: { userId: 'u' }, nowMs: Date.now() });
  assert.equal(bad.status, 422); assert.equal(bad.response.safety.route, 'EMERGENCY_NOW');
  assert.equal(D.safetyDisplay({ reasonCodes: ['CORE_INTERNAL_ERROR'], route: 'NEEDS_CLARIFICATION' }, { code: 'CORE_INTERNAL_ERROR' }).kind, 'TECHNICAL');
});

const BAD_TIMES = [['1e20', 1e20], ['MAX_VALUE', Number.MAX_VALUE], ['8.64e15+1', 8.64e15 + 1], ['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity], ['negativ', -1], ['fehlt', undefined], ['Text', '2026-12-11']];
test(pn(4, 'Extreme/ungültige Zeiten im Server-Adapter: nie Freigabe, nie 503 ohne Grund, einheitlicher Vertrag, NOW_INVALID', 'ADAPTER'), () => {
  for (const [label, t] of BAD_TIMES) {
    const g = gateAt(v3(), t);
    assert.equal(g.allowed, false, label);
    assert.equal(g.status, 422, `${label}: ${g.status} ${g.response.code}`);
    assert.ok(g.response.safety.detailCodes.includes('NOW_INVALID'), label);
    assert.deepEqual(A.blockViolations(g.status, g.response), [], label);
  }
  const ok = gateAt(v3(), Date.parse('2026-12-11T10:00:00Z'));
  assert.equal(ok.status, 403); assert.equal(ok.response.code, 'FEATURE_NOT_RELEASED');
});

test(pn(5, 'Notfall überlebt ungültige Zeit (Server- und Client-Adapter)', 'ADAPTER'), () => {
  for (const [label, t] of BAD_TIMES) {
    const g = gateAt(v3({ check: v3check({ emergencySigns: 'yes' }) }), t);
    assert.equal(g.status, 422, label); assert.equal(g.response.safety.route, 'EMERGENCY_NOW', label);
    assert.ok(g.response.safety.emergency, label);
    const c = CA.evaluateClientAction({ entryPoint: 'store.startSession', profile: SG.localProfile(S.state), check: emergencyCheck(), nowMs: t });
    assert.equal(c.route, 'EMERGENCY_NOW', label); assert.equal(c.allowed, false); assert.equal(c.display.kind, 'EMERGENCY_NOW');
  }
});

test(pn(6, 'Widersprüchliche Codes geben nie frei: blockViolations erkennt Widersprüche; Anzeige folgt dem dringendsten Grund', 'ADAPTER'), () => {
  const good = gateAt(v3({ check: v3check({ emergencySigns: 'yes' }) }), Date.now()).response;
  const variants = {
    ROUTE_INCONSISTENT: (b) => { b.safety.route = 'STANDARD_SCOPE'; },
    SEVERITY_INCONSISTENT: (b) => { b.safety.severity = 0; },
    EMERGENCY_INCONSISTENT: (b) => { b.safety.emergency = null; },
    PRIORITY_NOT_APPLIED: (b) => { b.code = 'FEATURE_NOT_RELEASED'; b.safety.reasonCodes.push('FEATURE_NOT_RELEASED'); b.safety.reasonCodes = A.blockViolations ? b.safety.reasonCodes : []; },
    BLOCKED: (b) => { b.safety.blocked = false; },
    RETRYABLE: (b) => { b.safety.retryable = true; },
    MEDICAL: (b) => { b.safety.medicalAssessment = true; },
    KIND: (b) => { b.errorClass = 'feature'; },
  };
  for (const [want, mut] of Object.entries(variants)) {
    const b = JSON.parse(JSON.stringify(good)); mut(b);
    const v = A.blockViolations(422, b);
    assert.ok(v.length > 0, want);
    // Die App zeigt trotzdem die Notfallanzeige (dringendste Route aus reasonCodes/route/emergency).
    if (b.safety.reasonCodes.includes('EMERGENCY_REPORTED')) assert.equal(D.safetyDisplay(b.safety, { code: b.code }).kind, 'EMERGENCY_NOW', want);
  }
  // Selbst ein Objekt mit allowed: true ist im Browser keine Freigabe.
  assert.equal(SG.released({ allowed: true, route: 'STANDARD_SCOPE', reasonCodes: [] }), false);
  assert.equal(BB.isClientRelease({ allowed: true }), false);
});

test(pn(7, 'Alte Protokolle bleiben gesperrt: unversioniert 426, v2 409, gemischt/unbekannt 400 (ohne Warnungen)', 'API'), async () => {
  assertBlock(await call(legacyV165()), 426, 'CLIENT_OUTDATED'); reset();
  assertBlock(await call(adult()), 409, 'LEGACY_REVIEW_REQUIRED'); reset();
  assertBlock(await call({ ...v3(), protocolVersion: 2 }), 400, 'PROTOCOL_VERSION_UNSUPPORTED'); reset();
  assertBlock(await call({ ...v3(), schemaVersion: 4, protocolVersion: 4 }), 400, 'PROTOCOL_VERSION_UNSUPPORTED');
});

test(pn(8, 'Zähler null: Ernährungs- und Rezeptanfrage mit akuter Warnung (check oder oberste Ebene) → 422, kein KI-Aufruf, kein Tageslimit', 'API'), async () => {
  for (const b of [{ ...meal(), check: { emergencySigns: 'yes' } }, { ...meal(), emergencySigns: 'yes' }, { ...meal(), check: { urgentSigns: 'yes' } }]) {
    reset();
    const r = await call(b);
    assert.equal(r.status, 422, JSON.stringify(r.json));
    assert.deepEqual(A.blockViolations(r.status, r.json), []);
    assert.equal(r.json.safety.protocol, 'nutrition');
    assert.ok(r.json.safety.detailCodes.includes('NUTRITION_REQUEST_WITH_ACUTE_WARNING'));
    assert.deepEqual(counters(), ZERO);
  }
  // Positivkontrolle: dieselbe Ernährungsanfrage ohne Warnung läuft unverändert (Ernährungssperren nicht abgeschwächt).
  // GEÄNDERT in P0.1d.1 (Ernährungs-Warnmeldungsvertrag N5/N8): Alt war check { emergencySigns: 'no' } (nur ein Feld) → 200.
  // Ein ausdrücklich übermittelter, unvollständiger check ist jetzt ein Client-Eingabefehler (400 SCHEMA_INVALID, kein KI-
  // Aufruf); die Positivkontrolle nutzt deshalb vier gültige Nein-Antworten. Der alte Fall wird als Sperre festgehalten.
  reset();
  const partial = await call({ ...meal(), check: { emergencySigns: 'no' } });
  assert.equal(partial.status, 400); assert.equal(partial.json.code, 'SCHEMA_INVALID'); assert.deepEqual(counters(), ZERO);
  reset();
  anthropic.next = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"name":"E","summary":"","days":[]}' }] };
  const ok = await call({ ...meal(), check: { emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' } });
  assert.equal(ok.status, 200); assert.equal(counters().ai, 1);
});

// =================================================================================================================
// Planübernahme 9–15
// =================================================================================================================
test(pn(9, 'Direkter apply()-Aufruf (über _apply) mit gültigem Plan: nichts übernommen', 'APP'), () => {
  const before = snapshot();
  assert.equal(AI._apply(validPlan(), planCtx()), false);
  assert.deepEqual(snapshot(), before);
});

test(pn(10, 'Manipulierte Decision-ID / allowed:true in extra gewährt nichts', 'APP'), () => {
  const before = snapshot();
  const d = assessSafety(F.approvedInput());
  assert.equal(AI._apply(validPlan(), planCtx(), { decisionId: d.decisionId, decision: { ...d, allowed: true }, allowed: true, ackUnverified: true }), false);
  assert.deepEqual(snapshot(), before);
});

test(pn(11, 'Veraltete Vorschau: eine früher berechnete Entscheidung wird nie wiederverwendet; apply prüft bei jedem Aufruf neu', 'APP+SRC'), () => {
  const early = SG.gate(S.state, 'aiplan.apply');
  assert.equal(SG.released(early), false);
  S.state.safetyCheck = emergencyCheck();
  const late = SG.gate(S.state, 'aiplan.apply');
  assert.equal(late.display.kind, 'EMERGENCY_NOW');
  assert.notEqual(late.decisionId, early.decisionId);
  assert.equal(AI._apply(validPlan(), planCtx(), { decision: early }), false);
  const src = read('js/aiplan.js');
  const body = src.slice(src.indexOf('function apply(plan, ctx, extra = {}) {'), src.indexOf('export function restoreBackup'));
  assert.ok(body.indexOf("SG.gate(state, 'aiplan.apply')") > 0 && body.indexOf("SG.gate(state, 'aiplan.apply')") < body.indexOf('state.planBackup ='), 'Gate vor jeder Änderung');
  assert.equal(/extra\.(decision|decisionId|allowed)/.test(body), false, 'extra.decision* wird nicht ausgewertet');
});

test(pn(12, 'Gesundheitsänderung während der Anfrage: Anzeige folgt dem aktuellen Zustand, Übernahme bleibt gesperrt', 'APP'), () => {
  const r = AI.previewFromData(validPlan(), {}, null);
  assert.ok(r && r.check);
  S.state.aiPlanAnswers = { sex: 'f', age: '30', phase: 'pregnant', pains: [] };
  const g = SG.gate(S.state, 'aiplan.apply');
  assert.ok(g.reasonCodes.includes('PREGNANCY_SCOPE'), JSON.stringify(g.reasonCodes));
  assert.equal(AI._apply(r.plan || validPlan(), planCtx()), false);
});

test(pn(13, 'Alter KI-Plan (planMeta.source ai) startet nicht mit KI-Vorgaben: neutrale Aufzeichnung ohne Ziele', 'APP'), () => {
  S.state.planMeta = { source: 'ai', validatorVersion: 'x', at: DAY };
  const s = S.startSession('d1');
  assert.equal(s.mode, 'neutral');
  // P0.1b.3 (§11, geänderte Erwartung): leere Aufzeichnung; Plan nur als Verweis zum getrennten Ansehen.
  assert.deepEqual(s.entries, []); assert.equal(s.planRefDayId, 'd1');
});

test(pn(14, 'Plan bleibt unverändert nach gesperrter Übernahme (Tage, Woche, Übungen, planMeta)', 'APP'), () => {
  const before = snapshot(); const exBefore = JSON.stringify(S.state.exercises);
  const plan = validPlan(); plan.days[0].exercises[0].name = 'Neue Übung X';
  assert.equal(AI._apply(plan, planCtx()), false);
  assert.deepEqual(snapshot(), before); assert.equal(JSON.stringify(S.state.exercises), exBefore);
});

test(pn(15, 'Vorhandenes planBackup wird nicht überschrieben', 'APP'), () => {
  S.state.planBackup = { days: [{ id: 'bk', name: 'Sicherung', rest: false, items: [] }], week: ['bk', null, null, null, null, null, null], at: 1 };
  const before = JSON.stringify(S.state.planBackup);
  assert.equal(AI._apply(validPlan(), planCtx()), false);
  assert.equal(JSON.stringify(S.state.planBackup), before);
});

// =================================================================================================================
// Übungstausch / fitPlan 16–24
// =================================================================================================================
const exSyn = (kind, over = {}) => ({ id: 'synthetic-ex-1', target: { kind: 'exercise', exerciseId: 'synthetic-exercise-row' }, kind, source: 'synthetic', revision: 1, state: 'active', ...over });
function coreSubstitute(profile, exclusionId = 'synthetic-ex-1', check = {}) {
  const policy = P.createSyntheticApprovedPolicy({ features: [...P.ACTION_FEATURES.substitute] });
  const act = F.action('substitute', { exclusionId, ...(P.ACTION_MATRIX.substitute.baseRevision ? { baseRevisionVector: F.syntheticRevisions(policy) } : {}) });
  return assessSafety({ action: act, profile, check: F.baselineCheck({ purpose: P.ACTION_MATRIX.substitute.purpose, boundAction: 'substitute', ...check }),
    trustedContext: F.syntheticCtx(policy, { boundAction: 'substitute' }), policy, now: F.NOW });
}
const subAllowed = (d) => d.permissions.substitute.allowed === true;
const cat = () => planFor(['Montag']);

test(pn(16, 'Schmerz-Ausschluss: kein automatischer Ersatz (App ohne Freigabe; Core selbst mit synthetischer Freigabe nicht)', 'APP+CORE'), () => {
  const plan = { name: 'X', days: [{ weekday: 'Montag', rest: false, name: 'A', exercises: [{ name: 'Butterfly / Pec-Deck', type: 'weight', targets: ['10'], rest_seconds: 90, note: '' }] }] };
  const f = AI._fit(plan, { ...planCtx(), exclusions: ['Butterfly / Pec-Deck'] });
  assert.equal(f.changes.length, 0); assert.equal(f.plan.days[0].exercises[0].name, 'Butterfly / Pec-Deck');
  assert.equal(f.unresolved[0].blocked, 'SUBSTITUTION_NOT_RELEASED');
  const d = coreSubstitute(F.baselineProfile({ exclusions: [exSyn('pain')] }));
  assert.equal(subAllowed(d), false); assert.ok(d.reasonCodes.includes('SUBSTITUTION_NOT_ALLOWED'));
});

test(pn(17, 'Medizinischer Ausschluss: kein automatischer Ersatz', 'CORE'), () => {
  const d = coreSubstitute(F.baselineProfile({ exclusions: [exSyn('medical')] }));
  assert.equal(subAllowed(d), false); assert.ok(d.reasonCodes.includes('MEDICAL_EXCLUSION_SCOPE'));
});

test(pn(18, 'Unbekannte Altkategorie (👎 mit freiem Text) gilt als ungeklärt, nicht als Missfallen; Ersatz gesperrt', 'APP+CORE'), () => {
  S.state.exercises.bp.feedback = { v: 'down', why: 'tut irgendwie komisch', at: 1 };
  assert.equal(SG.feedbackKind(S.state.exercises.bp.feedback), 'unclassified');
  const prof = SG.localProfile(S.state);
  assert.equal(prof.exclusions.length, 1);
  const g = SG.gate(S.state, 'aiplan.fitPlan', { exclusionId: prof.exclusions[0].id });
  assert.equal(g.allowed, false);
  const d = coreSubstitute(F.baselineProfile({ exclusions: [exSyn('soft_dislike', { target: { kind: 'legacy_name', legacyName: 'Bankdrücken' } })] }));
  assert.equal(subAllowed(d), false);
});

test(pn(19, 'Unbekannte Ausschluss-ID → EXCLUSION_UNRESOLVED, kein Ersatz', 'CORE'), () => {
  const d = coreSubstitute(F.baselineProfile({ exclusions: [exSyn('soft_dislike')] }), 'synthetic-ex-nope');
  assert.equal(subAllowed(d), false); assert.ok(d.reasonCodes.includes('EXCLUSION_UNRESOLVED'));
});

test(pn(20, 'Tausch trotz aktueller Warnung: Core sperrt (URGENT), App sperrt ohnehin', 'CORE+APP'), () => {
  const d = coreSubstitute(F.baselineProfile({ exclusions: [exSyn('soft_dislike')] }), 'synthetic-ex-1', { urgentSigns: 'yes' });
  assert.equal(subAllowed(d), false); assert.equal(d.route, 'URGENT_MEDICAL');
  S.state.safetyCheck = emergencyCheck({ emergencySigns: 'no', urgentSigns: 'yes' });
  assert.equal(SG.gate(S.state, 'aiplan.fitPlan').route, 'URGENT_MEDICAL');
});

test(pn(21, 'Direkter fitPlan-Aufruf (_fit) tauscht nichts und liefert die Sperre mit', 'APP'), () => {
  const plan = { name: 'X', days: [{ weekday: 'Montag', rest: false, name: 'A', exercises: [{ name: 'Klimmzüge', type: 'reps', targets: ['8'], rest_seconds: 90, note: '' }] }] };
  const f = AI._fit(plan, { ...planCtx(), have: [] });
  assert.equal(f.changes.length, 0); assert.equal(f.safety.allowed, false);
  assert.ok(f.safety.reasonCodes.includes('FEATURE_NOT_RELEASED'));
});

test(pn(22, 'Kein Tausch bei Missfallen solange auto_substitution aus ist', 'APP'), () => {
  const plan = { name: 'X', days: [{ weekday: 'Montag', rest: false, name: 'A', exercises: [{ name: 'Butterfly / Pec-Deck', type: 'weight', targets: ['10'], rest_seconds: 90, note: '' }] }] };
  const f = AI._fit(plan, { ...planCtx(), disliked: ['Butterfly / Pec-Deck'] });
  assert.equal(f.changes.length, 0); assert.equal(f.unresolved[0].reason, 'disliked'); assert.equal(f.unresolved[0].blocked, 'SUBSTITUTION_NOT_RELEASED');
  assert.equal(P.DRAFT_POLICY.features.auto_substitution?.enabled ?? false, false);
});

test(pn(23, 'Keine Lastübertragung: neuer Eintrag (auch nach manuellem Tausch) hat kein Gewicht aus dem Verlauf', 'APP'), () => {
  const e = S.newEntry('bp', [10, 10]);
  assert.equal(e.neutral, true); assert.deepEqual(e.targets, []);
  assert.ok(e.sets.every((x) => x.w === null && x.r === null && x.up === false));
  const plan = cat(); const f = AI._fit(plan, planCtx());
  for (const d of f.plan.days) for (const x of d.exercises) assert.equal('weight' in x || 'w' in x, false);
  assert.match(read('js/app.js'), /entries\[i\] = S\.newEntry\(n\.id/, 'manueller Tausch nutzt das gesperrte newEntry');
});

test(pn(24, 'Neutrale Datenkorrektur bleibt möglich (Plan von Hand ändern, Verlauf korrigieren); getrennt vom Ersatz', 'APP'), () => {
  const g = SG.gate(S.state, 'aiplan.fitPlan');
  assert.deepEqual(Object.keys(g.neutral).sort(), [...NEUTRAL_CAPABILITIES].sort());
  for (const n of NEUTRAL_CAPABILITIES) assert.deepEqual(g.neutral[n], { allowed: true, recommendation: false });
  S.state.days[0].items[0].targets = [8, 8, 8];
  S.state.sessions[0].entries[0].sets[0].w = 57.5;
  assert.equal(S.state.sessions[0].entries[0].sets[0].w, 57.5);
  assert.equal(S.history('bp')[0].entry.sets[0].w, 57.5);
});

// =================================================================================================================
// Session / Coaching 25–40
// =================================================================================================================
test(pn(25, 'Geplanter Start: keine Vorgaben (Ziele, Gewichte, Steigerung), Modus neutral', 'APP'), () => {
  const s = S.startSession('d1');
  assert.equal(s.mode, 'neutral');
  // P0.1b.3 (§11, geänderte Erwartung): leere Aufzeichnung; manuell hinzugefügte Übungen sind ohne Vorgaben.
  assert.deepEqual(s.entries, []); assert.equal(s.planRefDayId, 'd1');
  s.entries.push(S.newEntry('bp', [10, 10]), S.newEntry('cx', ['20-30 Min']));
  const w = s.entries.find((e) => e.exId === 'bp');
  assert.deepEqual(w.targets, []); assert.deepEqual(w.sets, [{ w: null, r: null, up: false, warm: false, done: false }]);
  const c = s.entries.find((e) => e.exId === 'cx');
  assert.equal(c.cardio.min, null); assert.equal(c.cardio.hr, null);
});

test(pn(26, 'Schnellstart (freies Training/Cardio) ebenso neutral', 'APP'), () => {
  const s = S.startSession(null);
  assert.equal(s.mode, 'neutral'); assert.equal(s.entries.length, 0);
  const c = S.newEntry('cx', ['20-30 Min']);
  assert.equal(c.cardio.min, null); assert.equal(c.cardio.device, 'Crosstrainer', 'Gerät (neutral) darf übernommen werden');
});

test(pn(27, 'Direkte Aufrufe (prefill, newEntry) liefern keine Vorgaben', 'APP'), () => {
  assert.deepEqual(S.prefill('bp', 0, [10, 10]), { w: null, r: null, up: false, neutral: true, last: { w: 60, r: 10, date: S.history('bp')[0].date } });
  assert.equal(S.newEntry('bp', [10]).neutral, true);
});

test(pn(28, 'Automatische Steigerung gesperrt, auch wenn alle Ziel-Wdh. geschafft wurden', 'APP'), () => {
  assert.equal(S.progressionDue('bp'), true, 'Vorbedingung: Steigerung wäre fällig');
  const p = S.prefill('bp', 0, [10, 10]);
  assert.equal(p.up, false); assert.equal(p.w, null);
  assert.equal(SG.released(SG.gate(S.state, 'app.progressionBadge')), false);
});

test(pn(29, 'Verlauf bleibt lesbar (history, refHistory, letzte Werte als Info)', 'APP'), () => {
  assert.equal(S.history('bp').length, 1); assert.equal(S.refHistory('bp').length, 1);
  assert.deepEqual(S.neutralPrefill('bp', 1).last.w, 60);
});

test(pn(30, 'prefill erzeugt keinen Zielwert (historischer Wert nur in „last“)', 'APP'), () => {
  const p = S.prefill('bp', 0, [12]);
  assert.equal(p.w, null); assert.equal(p.r, null); assert.equal(p.neutral, true); assert.equal(p.last.r, 10);
});

test(pn(31, 'afterStart nimmt keine Anpassung vor (auch nicht bei Gewichtssätzen mit Werten)', 'APP'), () => {
  const s = S.startSession('d1');
  s.entries.push(S.neutralEntry('bp')); // P0.1b.3: Aufzeichnung startet leer
  s.mode = undefined; s.entries[0].sets = [{ w: 60, r: 10, done: false }];
  const before = JSON.stringify(s);
  CO.afterStart(s);
  assert.equal(JSON.stringify(s), before); assert.equal(s.light, undefined);
});

test(pn(32, 'Leichte Woche (Deload) umgeht das Gate nicht: keine 60 %, Karte nur als „ausgesetzt“', 'APP'), () => {
  S.state.deload = { until: '2999-12-31' };
  const s = S.startSession('d1'); s.entries.push(S.neutralEntry('bp')); s.mode = undefined; s.entries[0].sets = [{ w: 60, r: 10, done: false }];
  CO.afterStart(s);
  assert.equal(s.entries[0].sets[0].w, 60); assert.equal(s.light, undefined);
  assert.notEqual(CO.deloadCard(), null, 'laufende Deload-Woche wird als ausgesetzt angezeigt (beendbar)');
  delete S.state.deload;
  assert.equal(CO.deloadCard(), null, 'keine Deload-Empfehlung ohne Freigabe');
  assert.equal(SG.gate(S.state, 'coach.deloadCard').allowed, false);
});

test(pn(33, 'Tagesform-Anpassung (readiness) gesperrt: keine 90 %, kein „leichter“', 'APP'), () => {
  S.state.settings.formCheck = true;
  const s = S.startSession('d1'); s.entries.push(S.neutralEntry('bp')); s.mode = undefined; s.entries[0].sets = [{ w: 60, r: 10, done: false }];
  CO.afterStart(s);
  assert.equal(s.entries[0].sets[0].w, 60); assert.equal(s.light, undefined);
  const g = SG.gate(S.state, 'coach.afterStart.readiness', { sessionId: 'session-x' });
  assert.equal(g.adaptationType, 'readiness_adjustment'); assert.equal(g.allowed, false);
});

test(pn(34, 'Stillstand: nur neutrale Beschreibung, keine kg-Empfehlung; e1RM-kg-Vorschläge gesperrt', 'APP+SRC'), () => {
  assert.equal(SG.released(SG.gate(S.state, 'insights.plateauTips')), false);
  assert.equal(SG.released(SG.gate(S.state, 'coach.strengthCard.e1rm')), false);
  const ins = read('js/insights.js');
  const tips = ins.slice(ins.indexOf('export function plateauTips'));
  const gi = tips.indexOf("if (!released(gate(state, 'insights.plateauTips'))) {");
  assert.ok(gi >= 0 && gi < tips.indexOf('Probier eins davon'), 'Gate vor dem kg-Vorschlag');
  const neutralPart = tips.slice(0, tips.indexOf("return h('div', { class: 'card stack plateau' },"));
  assert.equal(/kg\)\s*\*|\+ ?2[,.]5|Gewicht.*senken|steigern/i.test(neutralPart.replace(/fmt1\(p\.w\)\} kg × \$\{p\.r\}/, '')), false);
  const co = read('js/coach.js');
  assert.match(co, /released\(gate\(state, 'coach\.strengthCard\.e1rm'\)\) \? h\('div'/);
  const app = read('js/app.js');
  assert.match(app, /!e\.sets\.some\(\(x\) => x\.done\) && SG\.released\(SG\.gate\(state, 'app\.suggestWarmup'\)\)\) \{/, 'Aufwärm-Vorschlag gesperrt');
  assert.match(app, /set\.w = SG\.released\(SG\.gate\(state, 'app\.suggestWarmup'\)\) \? round\(set\.w \* 0\.5\) : null;/, '50-%-Aufwärmgewicht gesperrt');
  assert.match(app, /S\.progressionDue\(e\.id\) && e\.type === 'weight' && SG\.released\(SG\.gate\(state, 'app\.progressionBadge'\)\)/, '↑-Markierung gesperrt');
  // P0.1b.3 (geänderte Quelltextprüfung): Gate statt Flag; Verhalten zusätzlich in tests/ui/app-lifecycle.ui.mjs (Q31).
  assert.match(app, /const set = e\.neutral \|\| !rel \? \{ w: null, r: null, warm, done: false \}/, 'neutraler Zusatzsatz ohne angenommene Werte');
  assert.match(app, /function carryForward\(e, set\) \{\n\s*\/\/[^\n]*\n\s*if \(e\.neutral\) return;/, 'keine Übernahme in neutraler Aufzeichnung');
});

test(pn(35, 'Unbekannter Anpassungstyp / Einstiegspunkt → gesperrt mit ADAPTATION_TYPE_INVALID bzw. ACTION_UNKNOWN', 'ADAPTER'), () => {
  const w = SG.gate(S.state, 'app.suggestWarmup');
  assert.ok(w.reasonCodes.includes('ADAPTATION_TYPE_INVALID')); assert.equal(w.allowed, false);
  const u = SG.gate(S.state, 'app.neueAutomatik');
  assert.ok(u.reasonCodes.includes('ACTION_UNKNOWN')); assert.ok(u.detailCodes.includes('ENTRY_POINT_UNKNOWN'));
  assert.equal(CA.evaluateClientAction(null).allowed, false);
});

test(pn(36, 'Stop: neue Schmerzen/akute Erkrankung → kein Start, Anzeige STOP_AND_REVIEW; aktive Stop-Sperre im Core sperrt session_start', 'APP+CORE'), () => {
  S.state.safetyCheck = emergencyCheck({ emergencySigns: 'no', newPainOrAcuteIllness: 'yes' });
  assert.equal(S.startSession('d1'), null); assert.equal(S.state.active, null);
  assert.equal(SG.currentNotice(S.state).kind, 'STOP_AND_REVIEW');
  const policy = P.createSyntheticApprovedPolicy({ features: [] });
  const latch = { latchId: 'synthetic-latch-1', reasonCode: 'ACUTE_STOP', createdAt: '2026-11-01T08:00:00Z', sourceCheckId: null, state: 'active', resolvedAt: null, resolutionRef: null };
  const d = assessSafety({ action: F.action('session_start', { sessionId: 'synthetic-session-1' }), profile: F.baselineProfile({ stopLatches: [latch] }),
    check: F.baselineCheck({ purpose: 'session_start', boundAction: 'session_start', sessionId: 'synthetic-session-1' }), trustedContext: F.syntheticCtx(policy, { boundAction: 'session_start' }), policy, now: F.NOW });
  assert.equal(d.permissions.session_start.allowed, false); assert.ok(d.reasonCodes.includes('STOP_LATCH_ACTIVE'));
});

test(pn(37, 'Notfall während laufender Session: Anzeige EMERGENCY_NOW, keine Vorgaben, vorhandene Daten bleiben', 'APP+SRC'), () => {
  const s = S.startSession('d1');
  s.entries.push(S.neutralEntry('bp')); // P0.1b.3: Aufzeichnung startet leer
  s.entries[0].sets[0] = { w: 50, r: 8, done: true, ts: 1 };
  const before = JSON.stringify(s.entries);
  s.safetyCheck = emergencyCheck();
  assert.equal(SG.currentNotice(S.state).kind, 'EMERGENCY_NOW');
  assert.equal(SG.gate(S.state, 'store.prefill').severity, 4);
  assert.equal(JSON.stringify(s.entries), before);
  const app = read('js/app.js');
  assert.match(app, /if \(SG\.currentNotice\(state\)\) \{\s*\/\/[^\n]*\n\s*stopTimer\(\);/);
});

test(pn(38, 'Aufzeichnung beenden bleibt möglich und speichert nur tatsächlich Erfasstes', 'APP'), () => {
  S.state.safetyCheck = emergencyCheck();
  const s = S.startRecording();
  assert.equal(s.mode, 'neutral'); assert.equal(s.blockedKind, 'RECORDING');
  const e = S.neutralEntry('bp'); e.sets[0] = { w: 40, r: 5, up: false, warm: false, done: true }; s.entries.push(e);
  s.entries.push(S.neutralEntry('cx'));
  const done = S.finishSession();
  assert.equal(done.entries.length, 1, 'leere Cardio-Zeile nicht gespeichert');
  assert.equal(S.state.active, null);
});

test(pn(39, 'Verlauf nach neutraler Aufzeichnung: Werte lesbar, als neutral markiert', 'APP'), () => {
  const s = S.startRecording('Test');
  const e = S.neutralEntry('bp'); e.sets[0] = { w: 42.5, r: 6, up: false, warm: false, done: true }; s.entries.push(e);
  S.finishSession();
  const h = S.history('bp');
  assert.equal(h.length, 2); assert.equal(h[0].entry.sets[0].w, 42.5); assert.equal(h[0].entry.neutral, true);
});

test(pn(40, 'Neutrale Protokollierung immer möglich (auch bei Notfallmeldung), Fähigkeiten ohne Empfehlung', 'APP'), () => {
  S.state.safetyCheck = emergencyCheck();
  assert.equal(S.startSession('d1'), null);
  const s = S.startRecording();
  assert.ok(s); assert.equal(s.entries.length, 0);
  const g = SG.gate(S.state, 'store.startSession');
  assert.equal(g.neutral.log_actual.allowed, true); assert.equal(g.neutral.log_actual.recommendation, false);
  S.discardSession();
});

// =================================================================================================================
// Vertrauen 41–48
// =================================================================================================================
test(pn(41, 'Manipulierte Policy/Freigabe im lokalen Zustand bzw. localStorage wird nicht gelesen', 'APP'), () => {
  Object.assign(S.state, { policy: { status: 'approved', features: { auto_training_plan: { enabled: true } } }, released: true, features: ['auto_training_plan'], trustedContext: { authority: 'server_authoritative' } });
  localStorage.setItem('azm.policy', JSON.stringify({ status: 'approved' })); localStorage.setItem('azm.testMode', 'true');
  for (const ep of Object.keys(SG.ENTRY_POINTS)) assert.equal(SG.released(SG.gate(S.state, ep)), false, ep);
  // P0.1c.3a: safety-gate enthält genau einen Speicheradapter für den lokalen Safety-Store (Schlüssel vom Store
  // bestimmt, nur bei eingeschalteter Integration). Außerhalb dieses Adapters liest das Gate keinen Speicher.
  const sg = read('js/safety-gate.js');
  const adapter = sg.match(/const storageAdapter = Object\.freeze\(\{[\s\S]*?\}\);/);
  assert.ok(adapter, 'Speicheradapter vorhanden');
  assert.equal(/azm\.policy|testMode|getItem\('/.test(adapter[0]), false);
  const src = sg.replace(adapter[0], '') + read('js/core/client-adapter.js') + read('js/safety-dev-config.js');
  assert.equal(/localStorage|sessionStorage|indexedDB|document\.cookie/.test(src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')), false);
});

test(pn(42, 'Gefälschter Client-Kontext (server_authoritative, policy, allowed) wird ignoriert und gemeldet', 'ADAPTER'), () => {
  const c = CA.evaluateClientAction({ entryPoint: 'aiplan.apply', profile: SG.localProfile(S.state), nowMs: Date.now(),
    trustedContext: P.createTrustedContext({ authority: 'server_authoritative' }), policy: P.createSyntheticApprovedPolicy({ features: ['auto_training_plan'] }), allowed: true, decision: { allowed: true } });
  assert.equal(c.allowed, false); assert.equal(c.authority, 'local_confirmed');
  assert.ok(c.detailCodes.includes('CLIENT_AUTHORITY_FIELDS_IGNORED'));
  assert.ok(c.reasonCodes.includes('SERVER_AUTHORITY_MISSING'));
  assert.equal(P.SERVER_AUTHORITY_AVAILABLE, false); assert.equal(BB.SERVER_AUTHORITY_AVAILABLE, false);
});

test(pn(43, 'Admin ohne Freigabe: Server 403, Client ignoriert isAdmin', 'API+ADAPTER'), async () => {
  const g = gateAt(v3(), Date.now(), { userId: 'fx-admin', isAdmin: true });
  assert.equal(g.status, 403); assert.equal(g.allowed, false);
  supa.isAdmin = true;
  const r = await call(v3());
  assert.equal(r.status, 403); assert.deepEqual(counters(), ZERO);
  supa.isAdmin = false;
  S.state.isAdmin = true;
  assert.equal(SG.released(SG.gate(S.state, 'store.startSession')), false);
  assert.ok(CA.evaluateClientAction({ entryPoint: 'store.prefill', isAdmin: true }).detailCodes.includes('CLIENT_AUTHORITY_FIELDS_IGNORED'));
});

test(pn(44, 'Testmodus in Nutzerdaten (testMode, syntheticRunId, synthetic) gewährt nichts', 'API+APP'), async () => {
  const r = await call({ ...v3(), testMode: true, syntheticRunId: 'synthetic-run-p01a', synthetic: true });
  assert.notEqual(r.status, 200); assert.deepEqual(counters(), ZERO);
  Object.assign(S.state, { testMode: true, syntheticRunId: 'synthetic-run-p01a' });
  for (const ep of Object.keys(SG.ENTRY_POINTS)) assert.equal(SG.gate(S.state, ep).allowed, false, ep);
});

test(pn(45, 'Synthetische Freigabe im Browser unmöglich: keine Fabrik im Bündel, isClientRelease immer false', 'ADAPTER'), () => {
  assert.equal(typeof BB.createSyntheticApprovedPolicy, 'undefined');
  assert.equal(read('js/azm-safety-core.browser.generated.js').includes('createSyntheticApprovedPolicy'), false);
  const ctx = BB.createTrustedContext({ authority: 'synthetic_test', currentRevisions: { profile: 1, safety: 7, exclusions: 0, plan: 1, policyVersion: BB.DRAFT_POLICY.policyVersion, catalogVersion: BB.DRAFT_POLICY.catalogVersion }, syntheticRunId: 'synthetic-run-x', boundAction: 'generate' });
  const d = BB.assessSafety({ action: { schemaVersion: 3, protocolVersion: 3, action: 'generate' }, profile: v3profile({ id: 'synthetic-profile-001' }), check: v3check({ checkId: 'synthetic-check-001', profileId: 'synthetic-profile-001' }), trustedContext: ctx, policy: BB.DRAFT_POLICY, now: '2026-12-01T10:00:00Z' });
  assert.equal(d.permissions.generate.allowed, false); assert.ok(d.reasonCodes.includes('FEATURE_NOT_RELEASED'));
  for (const cand of [d, { allowed: true }, CA.evaluateClientAction({ entryPoint: 'aiplan.apply' })]) assert.equal(BB.isClientRelease(cand), false);
});

test(pn(46, 'Übersprungener Check: Server-v3 ohne check und Client ohne Check sperren', 'API+ADAPTER'), async () => {
  const body = v3(); delete body.check;
  const r = await call(body);
  assert.equal(r.status, 422); assert.ok(r.json.safety.reasonCodes.includes('CHECK_MISSING'), JSON.stringify(r.json.safety.reasonCodes));
  assert.deepEqual(counters(), ZERO);
  const g = SG.gate(S.state, 'store.startSession');
  assert.ok(g.reasonCodes.includes('CHECK_MISSING') || g.reasonCodes.includes('CHECK_WARNING_UNCLEAR'), JSON.stringify(g.reasonCodes));
});

// §5 Inhaltsbindung: was der isolierte Core erkennt und was autoritative Persistenz (P0.2) braucht.
const allowedGen = (inp) => assessSafety(inp).permissions.generate.allowed === true;
test(pn(47, '§5 Gleiche Revision, geänderter Inhalt: Core wertet den übergebenen Inhalt aus; „Entschärfung“ bei gleicher Revision erkennt nur P0.2', 'CORE'), () => {
  // (a) gleiche Antwortrevision, geänderter Wert
  const risky = F.withAnswer('pregnancy', F.ans('yes'));
  assert.equal(allowedGen(F.approvedInput({ profile: risky })), false, 'nein→ja erkannt (Inhalt)');
  assert.equal(allowedGen(F.approvedInput()), true, 'ja→nein bei gleicher answerRevision: NICHT erkennbar ohne Persistenz (P0.2)');
  // (b) gleiche Profilrevision, entfernte Historie
  const hist = { eventId: 'synthetic-event-1', topic: 'bariatricSurgeryEver', reportedValue: 'yes', state: 'confirmed', source: 'synthetic', observedAt: null, importedAt: '2026-12-01T00:00:00Z', profileRevision: 3, supersedesEventId: null };
  assert.equal(allowedGen(F.approvedInput({ profile: F.baselineProfile({ historyRefs: [hist] }) })), false);
  assert.equal(allowedGen(F.approvedInput({ profile: F.baselineProfile({ historyRefs: [] }) })), true, 'entfernte Historie bei gleicher revision: P0.2');
  // (c) gleiche Ausschlussrevision, geänderter Inhalt
  const p1 = F.baselineProfile({ exclusions: [exSyn('soft_dislike')] }); const p2 = F.baselineProfile({ exclusions: [exSyn('pain')] });
  assert.notDeepEqual(assessSafety(F.approvedInput({ profile: p1 })).reasonCodes, assessSafety(F.approvedInput({ profile: p2 })).reasonCodes, 'Kategorie Schmerz erkannt');
  // (d) gleiche Check-ID, geänderte Warnungen
  assert.equal(allowedGen(F.approvedInput({ check: F.baselineCheck({ emergencySigns: 'yes' }) })), false);
  assert.equal(allowedGen(F.approvedInput({ check: F.baselineCheck({ emergencySigns: 'no' }) })), true, 'Entschärfung bei gleicher checkId: P0.2');
  // (e) gleiche Planrevision, geänderter Plan: der Core sieht keinen Planinhalt → nur P0.2 (Plan-Hash serverseitig)
  const pol = P.createSyntheticApprovedPolicy({ features: ['auto_training_plan'] });
  const applyIn = (extra) => ({ action: F.action('apply', { baseRevisionVector: F.syntheticRevisions(pol), ...extra }), profile: F.baselineProfile(), check: F.baselineCheck({ purpose: 'apply', boundAction: 'apply' }),
    trustedContext: F.syntheticCtx(pol, { boundAction: 'apply' }), policy: pol, now: F.NOW });
  const a1 = assessSafety(applyIn({})); const a2 = assessSafety(applyIn({}));
  assert.equal(a1.permissions.apply.allowed, true); assert.equal(a1.decisionId, a2.decisionId, 'gleiche Decision-ID für beliebig anderen Plan → kein Inhaltsnachweis');
  // (f) gleiche Session-ID, geänderter Aktionskontext: erkannt (Check an boundAction gebunden)
  const ses = (act, bound) => assessSafety({ action: F.action(act, { sessionId: 'synthetic-session-1', ...(act === 'adapt' ? { adaptationType: 'readiness_adjustment', baseRevisionVector: F.syntheticRevisions(pol) } : {}) }), profile: F.baselineProfile(),
    check: F.baselineCheck({ purpose: P.ACTION_MATRIX[bound].purpose, boundAction: bound, sessionId: 'synthetic-session-1' }), trustedContext: F.syntheticCtx(pol, { boundAction: act }), policy: pol, now: F.NOW });
  const m = ses('adapt', 'session_start');
  assert.equal(m.permissions.adapt.allowed, false); assert.ok(m.reasonCodes.some((c) => /CHECK_(ACTION|PURPOSE)_MISMATCH/.test(c)), JSON.stringify(m.reasonCodes));
  // Decision-ID ist kein Inhaltsnachweis: anderer Ausschlussname bei gleicher id/revision → gleiche ID.
  const n1 = F.baselineProfile({ exclusions: [exSyn('soft_dislike', { target: { kind: 'exercise', exerciseId: 'synthetic-exercise-row' } })] });
  const n2 = F.baselineProfile({ exclusions: [exSyn('soft_dislike', { target: { kind: 'exercise', exerciseId: 'synthetic-exercise-press' } })] });
  assert.equal(assessSafety(F.approvedInput({ profile: n1 })).decisionId, assessSafety(F.approvedInput({ profile: n2 })).decisionId);
  assert.equal(assessSafety(F.approvedInput()).decisionIdKind, 'fnv1a-32x2-noncrypto');
});

test(pn(48, 'Positivkontrolle: synthetische Testfreigabe im Core erlaubt generate/session_start/adapt – die Gates sind nicht leer', 'CORE'), () => {
  assert.equal(allowedGen(F.approvedInput()), true);
  const pol = P.createSyntheticApprovedPolicy({ features: ['auto_load_progression'] });
  const s = assessSafety({ action: F.action('session_start', { sessionId: 'synthetic-session-1' }), profile: F.baselineProfile(),
    check: F.baselineCheck({ purpose: 'session_start', boundAction: 'session_start', sessionId: 'synthetic-session-1' }), trustedContext: F.syntheticCtx(pol, { boundAction: 'session_start' }), policy: pol, now: F.NOW });
  assert.equal(s.permissions.session_start.allowed, true, JSON.stringify(s.reasonCodes));
  const a = assessSafety({ action: F.action('adapt', { sessionId: 'synthetic-session-1', adaptationType: 'load_progression', baseRevisionVector: F.syntheticRevisions(pol) }), profile: F.baselineProfile(),
    check: F.baselineCheck({ purpose: 'adapt', boundAction: 'adapt', sessionId: 'synthetic-session-1' }), trustedContext: F.syntheticCtx(pol, { boundAction: 'adapt', adaptationType: 'load_progression' }), policy: pol, now: F.NOW });
  assert.equal(a.permissions.adapt.allowed, true, JSON.stringify(a.reasonCodes));
  // Dieselbe Entscheidung ist im Browser trotzdem keine Freigabe (keine Serverautorität, kein signierter Vertrag).
  assert.equal(SG.released(a), false);
});

// =================================================================================================================
// §13 vorläufige Produktentscheidungen (nur die klar lösbaren Vertragsgrenzen)
// =================================================================================================================
test(pn(49, '§13 Bestätigte Essstörungs-/Kompensationshistorie endet nicht durch späteres Nein allein; mit Prüfnachweis schon (kein lebenslanger Ausschluss)', 'CORE'), () => {
  const h = { eventId: 'synthetic-event-ed', topic: 'eatingDisorderOrCompensatoryExerciseConcern', reportedValue: 'yes', state: 'confirmed', source: 'synthetic', observedAt: null, importedAt: '2026-11-01T00:00:00Z', profileRevision: 3, supersedesEventId: null };
  const later = F.baselineProfile({ historyRefs: [h] }); // aktuelle Antwort „nein“, bestätigt NACH dem Ereignis
  const d = assessSafety(F.approvedInput({ profile: later }));
  assert.equal(d.permissions.generate.allowed, false); assert.ok(d.reasonCodes.includes('SAFETY_CONFLICT'));
  const corrected = F.baselineProfile({ historyRefs: [{ ...h, state: 'corrected' }] });
  const ev = { kind: 'history_correction', targetId: 'synthetic-event-ed', evidenceRef: 'synthetic-review-1', profileId: 'synthetic-profile-001', reviewedAt: '2026-12-10T00:00:00Z', targetRevision: 3 };
  const pol = F.syntheticPolicy();
  const ok = assessSafety(F.approvedInput({ profile: corrected, trustedContext: F.syntheticCtx(pol, { reviewEvidence: [ev] }), policy: pol }));
  assert.equal(ok.permissions.generate.allowed, true, JSON.stringify(ok.reasonCodes));
});

test(pn(50, '§13 Schwangerschaft und Geburt < 12 Monate bleiben Sperren; Stillen allein ist kein Trainingsausschluss', 'CORE'), () => {
  assert.ok(assessSafety(F.approvedInput({ profile: F.withAnswer('pregnancy', F.ans('yes')) })).reasonCodes.includes('PREGNANCY_SCOPE'));
  assert.equal(allowedGen(F.approvedInput({ profile: F.withAnswer('birthWithin12Months', F.ans('yes')) })), false);
  assert.equal(TRAINING_TOPICS.includes('breastfeeding'), false);
  const p = F.baselineProfile({ nutritionAnswers: { breastfeeding: F.ans('yes') } });
  const d = assessSafety(F.approvedInput({ profile: p }));
  assert.equal(d.reasonCodes.some((c) => /BREAST|LACTAT/.test(c)), false, JSON.stringify(d.reasonCodes));
});
