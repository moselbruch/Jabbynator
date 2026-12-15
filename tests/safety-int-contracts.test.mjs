// P0.1b.1 – Regressionstests der Vertragskorrekturen INT-01 … INT-07 (Core). Ausschließlich synthetische Daten.
// Jeder Fall hat eine Positivkontrolle, damit die Sperre nicht zufällig aus einem anderen Grund entsteht.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessSafety } from '../js/core/safety.js';
import * as P from '../js/core/policy.js';
import * as C from '../js/core/contracts.js';
import { NOW, ans, baselineProfile, withAnswer, baselineCheck, action, syntheticPolicy, syntheticCtx, syntheticRevisions, syntheticAnswerRevisions } from './fixtures/safety/builders.mjs';

const it = (nr, text) => `[P01B1-INT${String(nr).padStart(2, '0')}] ${text}`;
const allowed = (d) => !!d.action && d.permissions[d.action].allowed === true;
const has = (d, ...c) => c.every((x) => d.reasonCodes.includes(x));
const pol = syntheticPolicy(['auto_training_plan']);
const decide = (o = {}) => assessSafety({ action: action(), profile: baselineProfile(), check: baselineCheck(), trustedContext: syntheticCtx(pol, o.ctx || {}), policy: pol, now: NOW, ...(o.input || {}) });
const PID = 'synthetic-profile-001';

test(it(0, 'Positivkontrolle: vollständig gebundener synthetischer Kontext erlaubt generate'), () => {
  const d = decide(); assert.equal(allowed(d), true, JSON.stringify(d.reasonCodes));
});

test(it(1, 'INT-01: answerRevision ist Verweis auf die Safety-Revision; 999 bei Revision 7 → Konflikt; Schnappschuss Pflicht'), () => {
  assert.equal(C.ANSWER_REVISION_SEMANTICS, 'safety_revision_reference');
  const p = withAnswer('pregnancy', ans('no', { answerRevision: 999 }));
  const d = decide({ input: { profile: p } }); assert.equal(allowed(d), false); assert.ok(has(d, 'REVISION_CONFLICT'));
  // Ohne autoritativen Schnappschuss der Antwortrevisionen → nicht belegt.
  const noSnap = decide({ ctx: { answerRevisions: null } }); assert.equal(allowed(noSnap), false); assert.ok(has(noSnap, 'ANSWER_REVISION_UNVERIFIED'));
  // Schnappschuss unvollständig → gesperrt; abweichend → veraltet bzw. Konflikt.
  const partial = { ...syntheticAnswerRevisions() }; delete partial.exerciseRelevantMedication;
  assert.ok(has(decide({ ctx: { answerRevisions: partial } }), 'ANSWER_REVISION_UNVERIFIED'));
  assert.ok(has(decide({ ctx: { answerRevisions: syntheticAnswerRevisions({ pregnancy: 6 }) } }), 'REVISION_CONFLICT'));
  const older = withAnswer('pregnancy', ans('no', { answerRevision: 5 }));
  assert.ok(has(decide({ input: { profile: older } }), 'REVISION_STALE'));
  // Positivkontrolle: ältere, aber autoritativ belegte Antwortrevision (keine Zahlenregel außer Referenzintegrität).
  assert.equal(allowed(decide({ input: { profile: older }, ctx: { answerRevisions: syntheticAnswerRevisions({ pregnancy: 5 }) } })), true);
  assert.throws(() => P.createTrustedContext({ authority: 'synthetic_test', answerRevisions: { unbekannt: 1 } }));
  assert.throws(() => P.createTrustedContext({ authority: 'synthetic_test', answerRevisions: { pregnancy: -1 } }));
});

test(it(2, 'INT-02: Check 09:30 deckt keine Antwortbestätigung 09:59; nur belegte Wiederbestätigung ist erlaubt'), () => {
  const late = withAnswer('pregnancy', ans('no', { confirmedAt: '2026-12-11T09:59:00Z' }));
  const unproven = decide({ input: { profile: late }, ctx: { answerRevisions: null } });
  assert.equal(allowed(unproven), false); assert.ok(has(unproven, 'CHECK_PREDATES_SAFETY_CHANGE'));
  // Belegte reine Wiederbestätigung (gleiche Antwortrevision, nicht neuer als der Check) → erlaubt, als Hinweis vermerkt.
  const re = decide({ input: { profile: late } });
  assert.equal(allowed(re), true, JSON.stringify(re.reasonCodes)); assert.ok(re.limitations.includes('RECONFIRMATION_AFTER_CHECK'));
  // Inhaltliche Änderung nach dem Check (neue Revision 8) → Check veraltet.
  const changed = baselineProfile({ revision: 8 }); changed.answers = { ...changed.answers, pregnancy: ans('no', { answerRevision: 8, confirmedAt: '2026-12-11T09:59:00Z' }) };
  const dc = decide({ input: { profile: changed }, ctx: { currentRevisions: syntheticRevisions(pol, { safety: 8 }), answerRevisions: syntheticAnswerRevisions({ pregnancy: 8 }) } });
  assert.equal(allowed(dc), false); assert.ok(has(dc, 'CHECK_PREDATES_SAFETY_CHANGE', 'REVISION_STALE'));
  // Neue Historie bzw. neue Stop-Sperre nach dem Check → immer neu prüfen.
  const h = { eventId: 'synthetic-event-9', topic: 'pregnancy', reportedValue: 'no', state: 'confirmed', source: 'synthetic', observedAt: null, importedAt: '2026-12-11T09:45:00Z', profileRevision: 7, supersedesEventId: null };
  assert.ok(has(decide({ input: { profile: baselineProfile({ historyRefs: [h] }) } }), 'CHECK_PREDATES_SAFETY_CHANGE'));
});

const medEx = (over = {}) => ({ id: 'synthetic-ex-med', target: { kind: 'exercise', exerciseId: 'synthetic-exercise-row' }, kind: 'medical', source: 'synthetic', revision: 999, state: 'withdrawn', ...over });
const wEv = (over = {}) => ({ kind: 'exclusion_withdrawal', targetId: 'synthetic-ex-med', evidenceRef: 'synthetic-review-1', reviewedAt: '2026-12-01T00:00:00Z', profileId: PID, targetRevision: 999, ...over });
test(it(3, 'INT-03: Rücknahmenachweis bindet Profil, Ziel, Zielrevision und Art; älterer/fremder Nachweis wirkt nicht'), () => {
  const run = (ev) => decide({ input: { profile: baselineProfile({ exclusions: [medEx()] }) }, ctx: { reviewEvidence: ev } });
  for (const ev of [[], [wEv({ targetRevision: 1 })], [wEv({ profileId: 'synthetic-profile-002' })], [wEv({ profileId: null })], [wEv({ targetRevision: null })], [wEv({ kind: 'history_correction' })], [wEv({ targetId: 'synthetic-ex-other' })], [wEv({ reviewedAt: '2026-12-12T00:00:00Z' })]]) {
    const d = run(ev); assert.equal(allowed(d), false, JSON.stringify(ev)); assert.ok(has(d, 'EXCLUSION_WITHDRAWAL_UNVERIFIED'), JSON.stringify(ev));
  }
  assert.equal(allowed(run([wEv()])), true, 'Positivkontrolle');
  // Nachweis in einem Kontext ohne Autorität → wirkungslos.
  const lc = assessSafety({ action: action(), profile: baselineProfile({ exclusions: [medEx()] }), check: baselineCheck(), trustedContext: P.createTrustedContext({ authority: 'local_confirmed', reviewEvidence: [wEv()] }), policy: pol, now: NOW });
  assert.equal(allowed(lc), false);
});

const latch = (over = {}) => ({ latchId: 'synthetic-latch-1', reasonCode: 'ACUTE_STOP', createdAt: '2026-11-01T08:00:00Z', sourceCheckId: null, state: 'resolved_by_review', resolvedAt: '2026-12-09T08:00:00Z', resolutionRef: 'synthetic-review-9', ...over });
const lEv = (over = {}) => ({ kind: 'latch_resolution', targetId: 'synthetic-latch-1', evidenceRef: 'synthetic-review-9', reviewedAt: '2026-12-09T08:00:00Z', effectiveAt: '2026-12-09T08:00:00Z', profileId: PID, ...over });
test(it(4, 'INT-04: Sperrauflösung nur mit Nachweis genau dieser Auflösung (effectiveAt = resolvedAt, Prüfung zwischen Entstehung und Auflösung)'), () => {
  const run = (ev, l = latch()) => decide({ input: { profile: baselineProfile({ stopLatches: [l] }) }, ctx: { reviewEvidence: ev } });
  for (const ev of [[lEv({ reviewedAt: '2026-12-02T00:00:00Z', effectiveAt: null })], [lEv({ effectiveAt: '2026-12-02T00:00:00Z' })], [lEv({ reviewedAt: '2026-12-10T00:00:00Z' })],
    [lEv({ reviewedAt: '2026-10-01T00:00:00Z' })], [lEv({ evidenceRef: 'synthetic-review-8' })], [lEv({ profileId: 'synthetic-profile-002' })]]) {
    const d = run(ev); assert.ok(has(d, 'STOP_LATCH_ACTIVE', 'LATCH_RESOLUTION_UNVERIFIED'), JSON.stringify(ev));
  }
  // Prüfung vor der wirksamen Auflösung (z. B. 02.12. geprüft, 09.12. wirksam) ist zulässig, wenn der Nachweis die Auflösung (09.12.) bindet.
  assert.equal(allowed(run([lEv({ reviewedAt: '2026-12-02T00:00:00Z' })])), true);
  assert.equal(allowed(run([lEv()])), true, 'Positivkontrolle');
});

test(it(5, 'INT-05: Kontext ist an Profil und Aktion gebunden; fehlende oder fremde Bindung sperrt'), () => {
  const p2 = baselineProfile({ id: 'synthetic-profile-002' }); const c2 = baselineCheck({ profileId: 'synthetic-profile-002' });
  const d = decide({ input: { profile: p2, check: c2 } }); assert.equal(allowed(d), false); assert.ok(has(d, 'CONTEXT_BINDING_MISMATCH')); assert.ok(d.detailCodes.includes('CONTEXT_PROFILE_UNBOUND'));
  assert.ok(has(decide({ ctx: { subjectProfileId: null } }), 'CONTEXT_BINDING_MISMATCH'));
  assert.ok(has(decide({ ctx: { boundAction: null } }), 'CONTEXT_BINDING_MISMATCH'));
  const rep = decide({ input: { action: action('repair', { baseRevisionVector: syntheticRevisions(pol) }), check: baselineCheck({ boundAction: 'repair' }) } });
  assert.equal(allowed(rep), false); assert.ok(rep.detailCodes.includes('CONTEXT_ACTION_UNBOUND'));
  assert.equal(allowed(decide({ input: { profile: p2, check: c2 }, ctx: { subjectProfileId: 'synthetic-profile-002' } })), true, 'Positivkontrolle');
  assert.throws(() => P.createTrustedContext({ authority: 'synthetic_test', boundAction: 'fly' }));
});

const hist = (over = {}) => ({ eventId: 'synthetic-event-1', topic: 'pregnancy', reportedValue: 'yes', state: 'corrected', source: 'synthetic', observedAt: null, importedAt: '2026-12-01T00:00:00Z', profileRevision: 3, supersedesEventId: null, ...over });
const hEv = (over = {}) => ({ kind: 'history_correction', targetId: 'synthetic-event-1', evidenceRef: 'synthetic-review-1', reviewedAt: '2026-12-05T00:00:00Z', profileId: PID, targetRevision: 3, ...over });
test(it(6, 'INT-06: doppelte eventId/latchId/Ausschluss-ID und doppelte Nachweise sperren; positive Angaben bleiben wirksam'), () => {
  const two = baselineProfile({ historyRefs: [hist(), hist({ profileRevision: 5, importedAt: '2026-12-03T00:00:00Z' })] });
  const d = decide({ input: { profile: two }, ctx: { reviewEvidence: [hEv()] } }); assert.equal(allowed(d), false); assert.ok(has(d, 'IDENTITY_CONFLICT', 'HISTORY_CORRECTION_UNVERIFIED'));
  // Doppelte ID mit positiver bestätigter Meldung: die Meldung geht nicht verloren.
  const pos = baselineProfile({ historyRefs: [hist({ topic: 'bariatricSurgeryEver', state: 'confirmed' }), hist({ topic: 'bariatricSurgeryEver', state: 'corrected' })] });
  assert.ok(has(decide({ input: { profile: pos }, ctx: { reviewEvidence: [hEv()] } }), 'IDENTITY_CONFLICT')); // BARIATRIC_SCOPE entfällt seit 15.12.2026
  const l2 = baselineProfile({ stopLatches: [latch(), latch({ createdAt: '2026-11-20T08:00:00Z' })] });
  assert.ok(has(decide({ input: { profile: l2 }, ctx: { reviewEvidence: [lEv()] } }), 'IDENTITY_CONFLICT', 'STOP_LATCH_ACTIVE'));
  const soft = (id) => ({ id, target: { kind: 'exercise', exerciseId: 'synthetic-exercise-row' }, kind: 'soft_dislike', source: 'synthetic', revision: 1, state: 'active' });
  assert.ok(has(decide({ input: { profile: baselineProfile({ exclusions: [soft('synthetic-ex-1'), soft('synthetic-ex-1')] }) } }), 'IDENTITY_CONFLICT'));
  assert.ok(has(decide({ input: { profile: baselineProfile({ historyRefs: [hist()] }) }, ctx: { reviewEvidence: [hEv(), hEv({ evidenceRef: 'synthetic-review-2' })] } }), 'IDENTITY_CONFLICT'));
  assert.equal(allowed(decide({ input: { profile: baselineProfile({ historyRefs: [hist()] }) }, ctx: { reviewEvidence: [hEv()] } })), true, 'Positivkontrolle');
  assert.equal(allowed(decide({ input: { profile: baselineProfile({ historyRefs: [hist()] }) }, ctx: { reviewEvidence: [hEv({ targetRevision: 5 })] } })), false, 'Revision gebunden');
});

test(it(7, 'INT-07: Nahrungsmittelallergie (nur Ernährung) sperrt Training nicht; geteilte und offene Themen bleiben konservativ'), () => {
  const h = (topic, state = 'confirmed') => ({ eventId: `synthetic-event-${topic}`, topic, reportedValue: 'yes', state, source: 'synthetic', observedAt: null, importedAt: '2026-12-01T00:00:00Z', profileRevision: 3, supersedesEventId: null });
  const fa = decide({ input: { profile: baselineProfile({ historyRefs: [h('foodAllergy')] }) } });
  assert.equal(allowed(fa), true, JSON.stringify(fa.reasonCodes)); assert.ok(fa.limitations.includes('NUTRITION_ONLY_HISTORY_NOT_TRAINING_RELEVANT'));
  assert.equal(allowed(decide({ input: { profile: baselineProfile({ historyRefs: [h('foodAllergy', 'unresolved')] }) } })), true);
  assert.deepEqual([...C.NUTRITION_ONLY_TOPICS], ['foodAllergy']);
  for (const t of ['breastfeeding', 'medicalNutritionCondition', 'bariatricSurgeryEver']) assert.equal(allowed(decide({ input: { profile: baselineProfile({ historyRefs: [h(t)] }) } })), false, t);
  // Geteiltes Thema (Essstörung → Trainingsthema) wird weiter über die Trainingsregeln geprüft: ungeklärt → gesperrt.
  // Hinweis (unverändert seit P0.1a.1, D9): eine BESTÄTIGTE frühere Meldung endet durch ein späteres bestätigtes „nein“,
  // weil das Thema nicht als „jemals“-Thema geführt wird – fachlich offen, im Bericht als Freigabefrage aufgeführt.
  assert.equal(allowed(decide({ input: { profile: baselineProfile({ historyRefs: [h('eatingDisorderConcern', 'unresolved')] }) } })), false);
  // Aktuelle Warnzeichen gelten domänenübergreifend, auch mit Allergie-Historie.
  const w = decide({ input: { profile: baselineProfile({ historyRefs: [h('foodAllergy')] }), check: baselineCheck({ emergencySigns: 'yes' }) } });
  assert.equal(w.route, 'EMERGENCY_NOW');
});
