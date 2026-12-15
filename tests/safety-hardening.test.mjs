// P0.1a.1 – Regressionstests für die Härtung des Safety Core (HC-01 … HC-10) und die Invarianten 1–14.
// Ausschließlich synthetische Daten. Jeder HC-Block enthält eine Positivkontrolle, damit die Negativfälle aussagekräftig sind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessSafety, routeFromCurrentWarnings, warningReasonCodes, parseNow, failClosedDecision, DECISION_ID_KIND } from '../js/core/safety.js';
import * as C from '../js/core/contracts.js';
import * as P from '../js/core/policy.js';
import { ROUTE_RANK } from '../js/core/reason-codes.js';
import {
  NOW, ans, baselineProfile, withAnswer, baselineCheck, action, syntheticRevisions, syntheticCtx, syntheticResolver, SYNTHETIC_RUN_ID,
} from './fixtures/safety/builders.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const hn = (nr, text, ids = []) => `[P011-${String(nr).padStart(2, '0')}] ${text} ‹${ids.join(', ')}› {CORE}`;
const has = (d, ...codes) => codes.every((c) => d.reasonCodes.includes(c));
const allowed = (d) => !!d.action && d.permissions[d.action].allowed === true;

const softEx = (id = 'synthetic-ex-soft', over = {}) => ({ id, target: { kind: 'exercise', exerciseId: 'synthetic-exercise-row' }, kind: 'soft_dislike', source: 'synthetic', revision: 1, state: 'active', ...over });
const famEx = (familyId, kind = 'soft_dislike', over = {}) => ({ id: 'synthetic-ex-fam', target: { kind: 'family', familyId }, kind, source: 'synthetic', revision: 1, state: 'active', ...over });
const latch = (over = {}) => ({ latchId: 'synthetic-latch-1', reasonCode: 'ACUTE_STOP', createdAt: '2026-11-01T08:00:00Z', sourceCheckId: null, state: 'active', resolvedAt: null, resolutionRef: null, ...over });
const hist = (over = {}) => ({ eventId: 'synthetic-event-1', topic: 'bariatricSurgeryEver', reportedValue: 'yes', state: 'unresolved', source: 'synthetic', observedAt: null, importedAt: '2026-12-01T00:00:00Z', profileRevision: 3, supersedesEventId: null, ...over });
// P0.1b.1 (INT-03/04): Nachweise binden Profil und Zielrevision bzw. Auflösungszeitpunkt. Standardwerte passend zu
// hist() (profileRevision 3), den Ausschluss-Fixtures in [P011-24] (revision 2) und den Sperren in [P011-18/25]
// (resolvedAt 2026-12-01; Prüfung = Auflösungszeitpunkt).
const EVIDENCE_DEFAULTS = {
  history_correction: { reviewedAt: '2026-12-10T00:00:00Z', targetRevision: 3 },
  exclusion_withdrawal: { reviewedAt: '2026-12-10T00:00:00Z', targetRevision: 2 },
  latch_resolution: { reviewedAt: '2026-12-01T00:00:00Z', effectiveAt: '2026-12-01T00:00:00Z' },
};
const evidence = (kind, targetId, over = {}) => ({ kind, targetId, evidenceRef: 'synthetic-review-1', profileId: 'synthetic-profile-001', ...(EVIDENCE_DEFAULTS[kind] || { reviewedAt: '2026-12-10T00:00:00Z' }), ...over });

/** Features, die eine Aktion in der Positivkontrolle braucht. */
const featuresFor = (a) => (a === 'adapt' ? ['auto_readiness_adjustment'] : [...P.ACTION_FEATURES[a]]);

/**
 * Vollständige, synthetisch freigegebene Eingabe für eine der elf Aktionen (Positivkontrolle). Bindungen gemäß
 * ACTION_MATRIX: Zweck, boundAction, Session, Basisvektor, Anpassungstyp; Katalog/Policy passend zum Revisionsvektor.
 */
function fullFor(a, o = {}) {
  const m = P.ACTION_MATRIX[a];
  const policy = o.policy ?? P.createSyntheticApprovedPolicy({ features: o.features ?? featuresFor(a) });
  const revPolicy = o.revPolicy ?? policy;
  const session = m.session === 'required' ? 'synthetic-session-1' : null;
  const act = action(a, {
    ...(session ? { sessionId: session } : {}),
    ...(m.baseRevision ? { baseRevisionVector: syntheticRevisions(revPolicy) } : {}),
    ...(a === 'adapt' ? { adaptationType: 'readiness_adjustment' } : {}),
    ...(a === 'substitute' ? { exclusionId: 'synthetic-ex-soft' } : {}),
    ...(o.action || {}),
  });
  const profile = o.profile ?? (a === 'substitute' ? baselineProfile({ exclusions: [softEx()] }) : baselineProfile());
  const check = baselineCheck({ purpose: m.purpose, boundAction: a, sessionId: session, ...(o.check || {}) });
  const ctx = 'ctx' in o ? o.ctx : syntheticCtx(revPolicy, { boundAction: a, ...(a === 'adapt' ? { adaptationType: 'readiness_adjustment' } : {}), ...(o.ctxOver || {}) });
  return { action: act, profile, check, trustedContext: ctx, policy, now: NOW, ...(o.input || {}) };
}
const decideFor = (a, o) => assessSafety(fullFor(a, o));

// ---------------------------------------------------------------------------------------------------------------
// Positivkontrolle
// ---------------------------------------------------------------------------------------------------------------

test(hn(0, 'Positivkontrolle: alle elf Aktionen mit vollständigem synthetischem Kontext erlaubt', ['HC-02', 'HC-03', 'HC-05']), () => {
  for (const a of C.ACTIONS) {
    const d = decideFor(a);
    assert.equal(allowed(d), true, `${a}: ${JSON.stringify(d.reasonCodes)}`);
    assert.equal(d.route, 'STANDARD_SCOPE');
    assert.ok(d.limitations.includes('S0_IS_NOT_MEDICAL_CLEARANCE'));
  }
});

// ---------------------------------------------------------------------------------------------------------------
// HC-01 Warnfelder
// ---------------------------------------------------------------------------------------------------------------

const WARN_STATES = [['yes', 'yes'], ['no', 'no'], ['unknown', 'unknown'], ['declined', 'declined'], ['fehlt', undefined], ['maybe', 'maybe'], ['true', true], ['null', null], ['YES', 'YES'], ['leer', ''], ['1', 1]];
const WARN_YES = { emergencySigns: ['EMERGENCY_NOW', 'EMERGENCY_REPORTED'], urgentSigns: ['URGENT_MEDICAL', 'URGENT_REPORTED'], newPainOrAcuteIllness: ['STOP_AND_REVIEW', 'ACUTE_STOP'], newRestrictionOrHealthChange: ['NEEDS_CLARIFICATION', 'SAFETY_CHANGED'] };

test(hn(1, 'Jedes der vier Warnfelder mit allen gültigen und ungültigen Zuständen; nur „no“ erlaubt', ['HC-01', 'M12.SAFE-01', 'M12.SAFE-04']), () => {
  for (const f of C.CHECK_WARNING_FIELDS) {
    for (const [label, v] of WARN_STATES) {
      const check = baselineCheck();
      if (v === undefined) delete check[f]; else check[f] = v;
      const d = decideFor('generate', { check: {} , input: { check } });
      const local = routeFromCurrentWarnings(check);
      assert.equal(local.grantsPermission, false);
      if (label === 'no') { assert.equal(allowed(d), true, `${f}=no`); assert.equal(local.route, null); continue; }
      assert.equal(allowed(d), false, `${f}=${label}`);
      if (label === 'yes') {
        assert.equal(d.route, WARN_YES[f][0], f); assert.ok(has(d, WARN_YES[f][1]));
        assert.equal(local.route, WARN_YES[f][0]);
      } else {
        assert.ok(has(d, 'CHECK_WARNING_UNCLEAR'), `${f}=${label}`);
        assert.equal(local.route, 'NEEDS_CLARIFICATION');
        assert.ok(local.reasonCodes.includes('CHECK_WARNING_UNCLEAR'));
      }
      // Lokale Route und zentrale Entscheidung widersprechen sich nie: zentral mindestens so dringlich.
      assert.ok(ROUTE_RANK[d.route] <= ROUTE_RANK[local.route], `${f}=${label}`);
    }
  }
});

test(hn(2, 'Notfallmeldung behält Vorrang bei fehlenden, unklaren und widersprüchlichen Feldern', ['HC-01', 'M12.SAFE-01', 'M12.SAFE-28']), () => {
  const variants = [
    { emergencySigns: 'yes' },
    { emergencySigns: 'yes', urgentSigns: 'no', newPainOrAcuteIllness: 'unknown', newRestrictionOrHealthChange: 'declined' },
    { emergencySigns: 'yes', urgentSigns: 'yes', newPainOrAcuteIllness: 'yes', newRestrictionOrHealthChange: 'yes' },
    { emergencySigns: 'yes', checkId: 42, purpose: 'nonsense', confirmed: 'ja', garbage: { x: 1 } },
  ];
  for (const check of variants) {
    for (const extra of [{}, { profile: undefined }, { policy: {} }, { action: { action: 'fly' } }, { trustedContext: { authority: 'server_authoritative' } }, { now: 'gestern' }]) {
      const d = assessSafety({ ...fullFor('generate'), check, ...extra });
      assert.equal(d.route, 'EMERGENCY_NOW', JSON.stringify(check));
      assert.equal(d.reasonCodes[0], 'EMERGENCY_REPORTED');
      assert.equal(d.emergency.urgency, 'immediate');
      assert.equal(d.emergency.requiresNetwork, false);
      assert.equal(routeFromCurrentWarnings(check).route, 'EMERGENCY_NOW');
    }
  }
});

test(hn(3, 'Gesundheitsveränderung gemeldet → Klärungsprozess (SAFETY_CHANGED, S1), kein Sessionstart', ['HC-01', 'M12.SAFE-24']), () => {
  for (const a of ['generate', 'session_start', 'adapt']) {
    const d = decideFor(a, { check: { newRestrictionOrHealthChange: 'yes' } });
    assert.equal(d.route, 'NEEDS_CLARIFICATION');
    assert.ok(has(d, 'SAFETY_CHANGED'));
    assert.equal(allowed(d), false);
  }
});

test(hn(4, 'Lokale Warnroute ist nie eine Freigabe: alle „no“ → route null, grantsPermission false; fehlender Check → Klärung', ['HC-01']), () => {
  const ok = routeFromCurrentWarnings(baselineCheck());
  assert.deepEqual([ok.route, ok.grantsPermission, ok.complete, ok.reasonCodes], [null, false, true, []]);
  for (const raw of [undefined, null, {}, [], 'yes', 42]) {
    const r = routeFromCurrentWarnings(raw);
    assert.equal(r.route, 'NEEDS_CLARIFICATION');
    assert.equal(r.complete, false);
    assert.equal(r.grantsPermission, false);
  }
  assert.deepEqual(warningReasonCodes(C.readCurrentWarnings(baselineCheck({ urgentSigns: 'declined' }))), ['CHECK_WARNING_UNCLEAR']);
});

// ---------------------------------------------------------------------------------------------------------------
// HC-02 Allgemeines Policy-Gate
// ---------------------------------------------------------------------------------------------------------------

test(hn(5, 'Policy-Gate für alle elf Aktionen: Draft, unbekannt, Kopie, retired, draft-synthetisch, unvollständig, fehlend → gesperrt', ['HC-02', 'M12.SAFE-22', 'M12.SAFE-32']), () => {
  for (const a of C.ACTIONS) {
    const feats = featuresFor(a);
    const synth = P.createSyntheticApprovedPolicy({ features: feats });
    const cases = {
      draft: { policy: P.DRAFT_POLICY, revPolicy: P.DRAFT_POLICY, expect: 'POLICY_NOT_APPROVED' },
      unknown: { policy: {}, revPolicy: P.DRAFT_POLICY, expect: 'POLICY_UNTRUSTED' },
      spreadCopy: { policy: { ...synth }, revPolicy: synth, expect: 'POLICY_UNTRUSTED' },
      jsonCopy: { policy: JSON.parse(JSON.stringify(synth)), revPolicy: synth, expect: 'POLICY_UNTRUSTED' },
      retired: { policy: P.createSyntheticApprovedPolicy({ features: feats, status: 'retired' }), expect: 'POLICY_NOT_APPROVED', detail: 'POLICY_RETIRED' },
      draftSynthetic: { policy: P.createSyntheticApprovedPolicy({ features: feats, status: 'draft' }), expect: 'POLICY_NOT_APPROVED', detail: 'POLICY_DRAFT' },
      noReview: { policy: P.createSyntheticApprovedPolicy({ features: feats, review: { reviewedBy: null, reviewedAt: null, evidenceRef: null } }), expect: 'POLICY_NOT_APPROVED', detail: 'POLICY_INCOMPLETE' },
      noWindow: { policy: P.createSyntheticApprovedPolicy({ features: feats, checkMaxAgeSec: { return: null } }), expect: 'POLICY_NOT_APPROVED', detail: 'POLICY_INCOMPLETE' },
      futureReview: { policy: P.createSyntheticApprovedPolicy({ features: feats, review: { reviewedBy: 'synthetic-reviewer', reviewedAt: '2027-01-01T00:00:00Z', evidenceRef: 'synthetic-review-1' } }), expect: 'POLICY_NOT_APPROVED', detail: 'POLICY_REVIEW_NOT_IN_PAST' },
    };
    for (const [name, c] of Object.entries(cases)) {
      const d = decideFor(a, { policy: c.policy, revPolicy: c.revPolicy ?? c.policy });
      assert.equal(allowed(d), false, `${a}/${name}`);
      assert.ok(has(d, c.expect), `${a}/${name}: ${JSON.stringify(d.reasonCodes)}`);
      if (c.detail) assert.ok(d.detailCodes.includes(c.detail), `${a}/${name}`);
    }
    // Keine Policy übergeben → Draft-Fallback, nie Freigabe.
    const none = assessSafety({ ...fullFor(a, { revPolicy: P.DRAFT_POLICY }), policy: undefined });
    assert.equal(allowed(none), false, `${a}/undefined`);
    assert.ok(none.limitations.includes('POLICY_NOT_PROVIDED'));
  }
});

test(hn(6, 'Policy-Gate: fehlende Autorität und Admin-Kontext erteilen keine Berechtigung', ['HC-02', 'M12.SAFE-22', 'M12.SAFE-29']), () => {
  for (const a of C.ACTIONS) {
    const base = fullFor(a);
    for (const authority of ['unverified_client', 'local_confirmed', 'server_authoritative']) {
      const ctx = P.createTrustedContext({ authority, currentRevisions: syntheticRevisions(base.policy), syntheticRunId: SYNTHETIC_RUN_ID, exerciseResolver: syntheticResolver });
      const d = assessSafety({ ...base, trustedContext: ctx });
      assert.equal(allowed(d), false, `${a}/${authority}`);
    }
    // Admin: gleiche Entscheidung wie ohne Admin – mit Draft gesperrt, mit synthetischer Freigabe identisch erlaubt.
    const adminCtx = syntheticCtx(base.policy, { isAdmin: true, boundAction: a, ...(a === 'adapt' ? { adaptationType: 'readiness_adjustment' } : {}) });
    const adm = assessSafety({ ...base, trustedContext: adminCtx });
    assert.deepEqual(adm.permissions, assessSafety(base).permissions, a);
    assert.ok(adm.limitations.includes('ADMIN_FLAG_IGNORED'));
    const admDraft = decideFor(a, { policy: P.DRAFT_POLICY, revPolicy: P.DRAFT_POLICY, ctxOver: { isAdmin: true } });
    assert.equal(allowed(admDraft), false, `${a}/admin+draft`);
  }
});

test(hn(7, 'Neutrale Fähigkeiten bleiben getrennt und sind nie eine Trainingsfreigabe', ['HC-02', 'M12.SAFE-28', 'M12.SAFE-37']), () => {
  const blocked = decideFor('session_start', { policy: P.DRAFT_POLICY, revPolicy: P.DRAFT_POLICY });
  for (const n of C.NEUTRAL_CAPABILITIES) {
    assert.deepEqual(blocked.neutral[n], { allowed: true, recommendation: false });
    assert.equal(n in blocked.permissions, false);
  }
  assert.equal(C.ACTIONS.some((a) => C.NEUTRAL_CAPABILITIES.includes(a)), false);
  // Eine Entscheidung über eine neutrale Fähigkeit als „Aktion“ ist unbekannt und sperrt.
  const d = assessSafety({ ...fullFor('generate'), action: action('log_actual') });
  assert.ok(has(d, 'ACTION_UNKNOWN'));
  assert.equal(Object.values(d.permissions).some((p) => p.allowed), false);
});

// ---------------------------------------------------------------------------------------------------------------
// HC-03 Revisionskontext
// ---------------------------------------------------------------------------------------------------------------

test(hn(8, 'Fehlender aktueller Revisionsvektor sperrt jede Aktion (Autoritätsbezeichnung allein reicht nicht)', ['HC-03', 'M12.SAFE-24', 'M12.SAFE-25']), () => {
  assert.equal(P.SERVER_AUTHORITY_AVAILABLE, false);
  for (const a of C.ACTIONS) {
    const d = decideFor(a, { ctxOver: { currentRevisions: null } });
    assert.equal(allowed(d), false, a);
    assert.ok(has(d, 'REVISION_CONTEXT_MISSING'), a);
  }
  assert.throws(() => P.createTrustedContext({ authority: 'synthetic_test', currentRevisions: { profile: 1 } }));
  assert.throws(() => P.createTrustedContext({ authority: 'synthetic_test', currentRevisions: { ...syntheticRevisions(P.DRAFT_POLICY), safety: -1 } }));
});

test(hn(9, 'Basisvektor: fehlend, veraltet, widersprüchlich, ungültig numerisch, andere Policy/Katalog/Plan → gesperrt', ['HC-03', 'HC-04', 'M12.SAFE-24']), () => {
  for (const a of C.ACTIONS.filter((x) => P.ACTION_MATRIX[x].baseRevision)) {
    const pol = P.createSyntheticApprovedPolicy({ features: featuresFor(a) });
    const rv = (o) => syntheticRevisions(pol, o);
    const cases = [
      ['fehlt', { baseRevisionVector: undefined }, 'SCHEMA_INVALID'],
      ['null', { baseRevisionVector: null }, 'SCHEMA_INVALID'],
      ['veraltet', { baseRevisionVector: rv({ exclusions: 0, plan: 4 }) }, 'REVISION_STALE'],
      ['Konflikt', { baseRevisionVector: rv({ profile: 9 }) }, 'REVISION_CONFLICT'],
      ['Safety älter', { baseRevisionVector: rv({ safety: 6 }) }, 'REVISION_STALE'],
      ['negativ', { baseRevisionVector: rv({ safety: -1 }) }, 'SCHEMA_INVALID'],
      ['Bruch', { baseRevisionVector: rv({ plan: 4.5 }) }, 'SCHEMA_INVALID'],
      ['Text', { baseRevisionVector: rv({ profile: '3' }) }, 'SCHEMA_INVALID'],
      ['NaN', { baseRevisionVector: rv({ exclusions: NaN }) }, 'SCHEMA_INVALID'],
      ['unsicher groß', { baseRevisionVector: rv({ profile: 2 ** 53 }) }, 'SCHEMA_INVALID'],
      ['andere Policy', { baseRevisionVector: rv({ policyVersion: 'synthetic-policy-other' }) }, 'POLICY_VERSION_STALE'],
      ['anderer Katalog', { baseRevisionVector: rv({ catalogVersion: 'synthetic-catalog-2' }) }, 'CATALOG_VERSION_MISMATCH'],
      ['Katalog null', { baseRevisionVector: rv({ catalogVersion: null }) }, 'CATALOG_VERSION_MISMATCH'],
    ];
    for (const [name, over, code] of cases) {
      const act = { ...fullFor(a, { policy: pol }).action, ...over };
      if (over.baseRevisionVector === undefined) delete act.baseRevisionVector;
      const d = assessSafety({ ...fullFor(a, { policy: pol }), action: act });
      assert.equal(allowed(d), false, `${a}/${name}`);
      assert.ok(has(d, code), `${a}/${name}: ${JSON.stringify(d.reasonCodes)}`);
    }
  }
});

test(hn(10, 'Aktueller Vektor: andere Policy-Version, fehlende Planrevision (nur wo Plan nötig) → gesperrt', ['HC-03', 'M12.SAFE-24', 'M12.SAFE-25']), () => {
  for (const a of C.ACTIONS) {
    const pol = P.createSyntheticApprovedPolicy({ features: featuresFor(a) });
    const other = decideFor(a, { policy: pol, ctxOver: { currentRevisions: syntheticRevisions(pol, { policyVersion: 'synthetic-policy-other' }) } });
    assert.equal(allowed(other), false, a); assert.ok(has(other, 'POLICY_VERSION_STALE'), a);
    const noPlan = assessSafety({ ...fullFor(a, { policy: pol, ctxOver: { currentRevisions: syntheticRevisions(pol, { plan: null }) } }),
      action: { ...fullFor(a, { policy: pol }).action, ...(P.ACTION_MATRIX[a].baseRevision ? { baseRevisionVector: syntheticRevisions(pol, { plan: null }) } : {}) } });
    if (P.ACTION_MATRIX[a].plan === 'required') { assert.equal(allowed(noPlan), false, a); assert.ok(has(noPlan, 'PLAN_REVISION_MISSING'), a); }
    else assert.equal(allowed(noPlan), true, `${a}: Plan optional ${JSON.stringify(noPlan.reasonCodes)}`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// HC-04 Katalogbindung
// ---------------------------------------------------------------------------------------------------------------

test(hn(11, 'Katalogversion: Policy ≠ aktueller Vektor, null oder ungeprüft → für alle elf Aktionen gesperrt', ['HC-04', 'M12.SAFE-32']), () => {
  for (const a of C.ACTIONS) {
    assert.equal(P.ACTION_MATRIX[a].catalog, 'approved_bound', a);
    const pol = P.createSyntheticApprovedPolicy({ features: featuresFor(a) });
    for (const cv of ['synthetic-catalog-2', null]) {
      const d = decideFor(a, { policy: pol, ctxOver: { currentRevisions: syntheticRevisions(pol, { catalogVersion: cv }) } });
      assert.equal(allowed(d), false, `${a}/${cv}`); assert.ok(has(d, 'CATALOG_VERSION_MISMATCH'), `${a}/${cv}`);
    }
    const unrev = P.createSyntheticApprovedPolicy({ features: featuresFor(a), catalogApproved: false });
    const u = decideFor(a, { policy: unrev });
    assert.equal(allowed(u), false, a); assert.ok(has(u, 'CATALOG_NOT_RELEASED'), a);
    // Abweichender, aber in sich konsistenter Katalog (Policy = Vektor) bleibt erlaubt.
    const pol2 = P.createSyntheticApprovedPolicy({ features: featuresFor(a), catalogVersion: 'synthetic-catalog-2' });
    // (Der synthetische Resolver kennt nur synthetic-catalog-1; für substitute deshalb ein passender Resolver.)
    const res2 = ({ catalogVersion }) => (catalogVersion === 'synthetic-catalog-2' ? 'reviewed' : 'syntax_valid');
    assert.equal(allowed(decideFor(a, { policy: pol2, ctxOver: { exerciseResolver: res2 } })), true, `${a}/konsistent`);
  }
  assert.throws(() => P.createSyntheticApprovedPolicy({ catalogVersion: 'catalog-prod-1' }));
});

// ---------------------------------------------------------------------------------------------------------------
// HC-05 Bindungsmatrix
// ---------------------------------------------------------------------------------------------------------------

test(hn(12, 'Bindungsmatrix für alle elf Aktionen ist vollständig und eindeutig', ['HC-05', 'D5', 'D6']), () => {
  const expected = {
    generate: ['generate', 'forbidden', 'optional', false], repair: ['generate', 'forbidden', 'optional', true], apply: ['apply', 'forbidden', 'optional', true],
    session_start: ['session_start', 'required', 'required', false], adapt: ['adapt', 'required', 'required', true], substitute: ['adapt', 'optional', 'required', true],
    deload: ['adapt', 'optional', 'required', true], return: ['return', 'forbidden', 'required', true], restore: ['apply', 'forbidden', 'optional', true],
    import: ['apply', 'forbidden', 'optional', true], export_recommendation: ['export_recommendation', 'forbidden', 'required', true],
  };
  assert.deepEqual(Object.keys(P.ACTION_MATRIX).sort(), [...C.ACTIONS].sort());
  for (const [a, [purpose, session, plan, baseRev]] of Object.entries(expected)) {
    const m = P.ACTION_MATRIX[a];
    assert.deepEqual([m.purpose, m.session, m.plan, m.baseRevision, m.currentRevisions], [purpose, session, plan, baseRev, 'required'], a);
    assert.equal(C.ACTION_PURPOSE[a], purpose, a);
    assert.equal(m.adaptationType, a === 'adapt');
  }
  assert.ok(Object.isFrozen(P.ACTION_MATRIX.adapt));
});

test(hn(13, 'Sessionbindung: erforderlich, optional, unzulässig – einseitige oder abweichende Bindung wird nie still akzeptiert', ['HC-05', 'M12.SAFE-23']), () => {
  const S1 = 'synthetic-session-1'; const S2 = 'synthetic-session-2';
  const combos = [[S1, S1], [S1, null], [null, S1], [S1, S2], [null, null]];
  for (const a of C.ACTIONS) {
    const mode = P.ACTION_MATRIX[a].session;
    for (const [as, cs] of combos) {
      const d = decideFor(a, { action: { sessionId: as }, check: { sessionId: cs } });
      const ok = mode === 'required' ? as !== null && as === cs : mode === 'optional' ? as === cs : as === null && cs === null;
      assert.equal(allowed(d), ok, `${a} (${mode}) action=${as} check=${cs}: ${JSON.stringify(d.reasonCodes)}`);
      if (!ok) assert.ok(has(d, 'CHECK_SESSION_MISMATCH'), `${a} ${as}/${cs}`);
    }
  }
});

test(hn(14, 'Geteilte Check-Zwecke nur mit exakter Aktionsbindung (boundAction); Zweck aus der Aktion, nie aus dem Request', ['HC-05', 'D5', 'M12.SAFE-23']), () => {
  for (const [a, other] of [['repair', 'generate'], ['restore', 'apply'], ['import', 'apply'], ['substitute', 'adapt'], ['deload', 'adapt'], ['generate', 'repair']]) {
    const d = decideFor(a, { check: { boundAction: other } });
    assert.equal(allowed(d), false, a); assert.ok(has(d, 'CHECK_ACTION_MISMATCH'), a);
  }
  // Fehlende Aktionsbindung im Check → Schemafehler + Mismatch.
  const c = baselineCheck(); delete c.boundAction;
  const d = assessSafety({ ...fullFor('generate'), check: c });
  assert.ok(has(d, 'SCHEMA_INVALID', 'CHECK_ACTION_MISMATCH'));
  // Check-Zweck und boundAction müssen zusammenpassen.
  assert.ok(C.validateSafetyCheck(baselineCheck({ purpose: 'apply', boundAction: 'repair' })).errors.some((e) => e.code === 'purpose_mismatch'));
  // Falscher Zweck bei passender Aktion → Zweckfehler.
  assert.ok(has(decideFor('apply', { check: { purpose: 'generate', boundAction: 'apply' } }), 'CHECK_PURPOSE_MISMATCH'));
});

// ---------------------------------------------------------------------------------------------------------------
// HC-06 Zeit
// ---------------------------------------------------------------------------------------------------------------

const BAD_NOW = [NaN, Infinity, -Infinity, -1, -8.64e15, 1e20, 8.64e15 + 1, Number.MAX_VALUE, '2026-13-01T00:00:00Z', '2026-02-30T10:00:00Z', '2026-12-11T10:00:00', '2026-12-11T10:00:00+01:00', '+275760-09-13T00:00:00.000Z', '', null, undefined, {}, [], true];

test(hn(15, 'Ungültiges now (NaN, ±Infinity, negativ, 1e20, Grenzen, ungültige ISO-Daten, fehlend) → keine Ausnahme, gesperrt', ['HC-06']), () => {
  assert.equal(parseNow(0), 0);
  assert.equal(parseNow(C.TIME_MAX_MS), C.TIME_MAX_MS);
  assert.equal(parseNow(C.TIME_MAX_MS + 1), null);
  for (const n of BAD_NOW) {
    assert.equal(parseNow(n), null, String(n));
    let d; assert.doesNotThrow(() => { d = assessSafety({ ...fullFor('generate'), now: n }); }, String(n));
    assert.equal(allowed(d), false, String(n)); assert.ok(has(d, 'CLOCK_INVALID'), String(n));
    assert.equal(d.evaluatedAt, null);
  }
  // Grenzwerte des Datumsbereichs selbst sind auswertbar (keine Ausnahme), aber Bestätigungen/Checks liegen dann
  // weit zurück bzw. in der Zukunft → gesperrt.
  for (const n of [0, C.TIME_MAX_MS]) {
    let d; assert.doesNotThrow(() => { d = assessSafety({ ...fullFor('generate'), now: n }); });
    assert.equal(allowed(d), false);
  }
});

test(hn(16, 'Notfallmeldung bei jedem ungültigen now, fehlerhaftem Profil und ungültiger Policy → EMERGENCY_NOW', ['HC-06', 'HC-01', 'M12.SAFE-01']), () => {
  for (const n of BAD_NOW) {
    for (const extra of [{}, { profile: { broken: true } }, { policy: { status: 'approved' } }, { profile: null, policy: undefined, trustedContext: undefined }]) {
      let d; assert.doesNotThrow(() => { d = assessSafety({ ...fullFor('generate'), check: baselineCheck({ emergencySigns: 'yes' }), now: n, ...extra }); });
      assert.equal(d.route, 'EMERGENCY_NOW', String(n)); assert.equal(allowed(d), false);
    }
  }
});

test(hn(17, 'Zukünftige Bestätigungen (Alter, Thema, Ernährung) → nicht bestätigt, TIMESTAMP_IN_FUTURE', ['HC-06', 'M12.SAFE-04']), () => {
  const fut = { confirmedAt: '2030-01-01T00:00:00Z' };
  const profiles = [
    baselineProfile({ ageBand: ans('adult_18_64', fut) }),
    withAnswer('pregnancy', ans('no', fut)),
    withAnswer('unexplainedFallsOrBalanceLimit', ans('no', { confirmedAt: '2026-12-11T10:00:01Z' })),
    baselineProfile({ nutritionAnswers: { foodAllergy: ans('no', fut) } }),
  ];
  for (const profile of profiles) {
    const d = decideFor('generate', { profile });
    assert.equal(allowed(d), false); assert.ok(has(d, 'TIMESTAMP_IN_FUTURE'));
  }
  // Grenzfall: Bestätigung genau zum Auswertungszeitpunkt ist zulässig.
  assert.equal(allowed(decideFor('generate', { profile: withAnswer('pregnancy', ans('no', { confirmedAt: NOW })) })), true);
});

test(hn(18, 'Zeitliche Konsistenz: Check, Historie und Stop-Sperren; zukünftige Auflösungen heben nichts auf', ['HC-06', 'HC-07', 'M12.SAFE-26', 'M12.SAFE-33']), () => {
  assert.ok(has(decideFor('generate', { check: { capturedAt: '2026-12-11T10:00:01Z' } }), 'TIMESTAMP_IN_FUTURE', 'CLOCK_INVALID'));
  const pNo = (o) => baselineProfile({ historyRefs: [hist({ topic: 'pregnancy', state: 'confirmed', ...o })] });
  assert.ok(has(decideFor('generate', { profile: pNo({ observedAt: '2026-12-05T00:00:00Z', importedAt: '2026-12-01T00:00:00Z' }) }), 'TIMESTAMP_ORDER_INVALID'));
  assert.ok(has(decideFor('generate', { profile: pNo({ importedAt: '2027-01-01T00:00:00Z' }) }), 'TIMESTAMP_IN_FUTURE'));
  assert.ok(has(decideFor('generate', { profile: baselineProfile({ stopLatches: [latch({ createdAt: '2027-01-01T00:00:00Z' })] }) }), 'TIMESTAMP_IN_FUTURE', 'STOP_LATCH_ACTIVE'));
  // Auflösung vor Entstehung → Reihenfolge unmöglich, Sperre bleibt.
  const before = latch({ state: 'resolved_by_review', resolvedAt: '2026-10-01T00:00:00Z', resolutionRef: 'synthetic-review-1' });
  const ev = [evidence('latch_resolution', 'synthetic-latch-1')];
  assert.ok(has(decideFor('generate', { profile: baselineProfile({ stopLatches: [before] }), ctxOver: { reviewEvidence: ev } }), 'TIMESTAMP_ORDER_INVALID', 'STOP_LATCH_ACTIVE'));
  // Zukünftige Auflösung bzw. zukünftiger Nachweis → Sperre bleibt.
  const futureRes = latch({ state: 'resolved_by_review', resolvedAt: '2026-12-12T00:00:00Z', resolutionRef: 'synthetic-review-1' });
  assert.ok(has(decideFor('generate', { profile: baselineProfile({ stopLatches: [futureRes] }), ctxOver: { reviewEvidence: ev } }), 'STOP_LATCH_ACTIVE'));
  const okRes = latch({ state: 'resolved_by_review', resolvedAt: '2026-12-01T00:00:00Z', resolutionRef: 'synthetic-review-1' });
  const futEv = decideFor('generate', { profile: baselineProfile({ stopLatches: [okRes] }), ctxOver: { reviewEvidence: [evidence('latch_resolution', 'synthetic-latch-1', { reviewedAt: '2026-12-12T00:00:00Z' })] } });
  assert.ok(has(futEv, 'STOP_LATCH_ACTIVE')); assert.ok(futEv.limitations.includes('EVIDENCE_IN_FUTURE_IGNORED'));
  // Kein Ablauf durch Zeit: dieselbe aktive Sperre bleibt auch 10 Jahre später bestehen.
  const later = decideFor('generate', { profile: baselineProfile({ stopLatches: [latch()] }), input: { now: '2036-12-11T10:00:00Z' }, check: { capturedAt: '2036-12-11T09:30:00Z' } });
  assert.ok(has(later, 'STOP_LATCH_ACTIVE'));
});

test(hn(19, 'Keine erfundenen Gültigkeitsfenster: Draft hat nur den 12-h-Sessionstart-Vorschlag, sonst null', ['HC-06', 'M12.SAFE-23']), () => {
  for (const p of C.CHECK_PURPOSES) assert.equal(P.checkMaxAgeSec(P.DRAFT_POLICY, p), p === 'session_start' ? 43200 : null, p);
  // Fremde Policy → Entwurfswerte, nie Werte aus dem Objekt.
  assert.equal(P.checkMaxAgeSec({ parameters: { checkMaxAgeSec: { generate: 999999 } } }, 'generate'), null);
});

test(hn(20, 'Unerwartete Ausnahme (werfender Getter/Proxy) → gesperrte Ersatzentscheidung, Notfall bleibt erkennbar', ['HC-06', 'HC-01']), () => {
  const evil = new Proxy({}, { getPrototypeOf() { throw new Error('boom'); }, ownKeys() { throw new Error('boom'); } });
  let d; assert.doesNotThrow(() => { d = assessSafety({ ...fullFor('generate'), profile: evil }); });
  assert.ok(has(d, 'CORE_INTERNAL_ERROR')); assert.equal(allowed(d), false); assert.ok(d.limitations.includes('FAIL_CLOSED'));
  assert.ok(Object.values(d.permissions).every((p) => p.allowed === false));
  const e = assessSafety({ ...fullFor('generate'), profile: evil, check: baselineCheck({ emergencySigns: 'yes' }) });
  assert.equal(e.route, 'EMERGENCY_NOW');
  assert.equal(failClosedDecision(evil).route, 'NEEDS_CLARIFICATION');
  assert.ok(Object.isFrozen(d));
});

// ---------------------------------------------------------------------------------------------------------------
// HC-07 Historie, Korrekturen, Rücknahmen
// ---------------------------------------------------------------------------------------------------------------

test(hn(21, 'Positive bariatrische Historie: kein Statusfeld hebt sie auf; nur injizierter Korrekturnachweis für genau diesen Eintrag', ['HC-07', 'D9', 'M12.SAFE-13', 'M12.SAFE-26']), () => {
  for (const state of ['unresolved', 'confirmed', 'corrected', 'superseded']) {
    const d = decideFor('generate', { profile: baselineProfile({ historyRefs: [hist({ state })] }) });
    assert.equal(allowed(d), false, state);
    if (state === 'corrected' || state === 'superseded') assert.ok(has(d, 'HISTORY_CORRECTION_UNVERIFIED'), state);
    if (state === 'confirmed') assert.ok(!has(d, 'BARIATRIC_SCOPE') && has(d, 'SAFETY_CONFLICT'), 'seit 15.12.2026 kein Ausschluss, nur Klärung des Widerspruchs');
  }
  const corrected = baselineProfile({ historyRefs: [hist({ state: 'corrected' })] });
  // Synthetischer Kontext allein genügt nicht.
  assert.equal(allowed(decideFor('generate', { profile: corrected })), false);
  // Nachweis für anderen Eintrag, vor dem Ereignis oder in der Zukunft → wirkungslos.
  for (const ev of [evidence('history_correction', 'synthetic-event-2'), evidence('history_correction', 'synthetic-event-1', { reviewedAt: '2026-11-01T00:00:00Z' }),
    evidence('history_correction', 'synthetic-event-1', { reviewedAt: '2026-12-12T00:00:00Z' }), evidence('latch_resolution', 'synthetic-event-1')]) {
    assert.equal(allowed(decideFor('generate', { profile: corrected, ctxOver: { reviewEvidence: [ev] } })), false, JSON.stringify(ev));
  }
  // Nachweis in einem Kontext ohne Autorität → wirkungslos.
  const lc = P.createTrustedContext({ authority: 'local_confirmed', reviewEvidence: [evidence('history_correction', 'synthetic-event-1')] });
  assert.equal(allowed(assessSafety({ ...fullFor('generate', { profile: corrected }), trustedContext: lc })), false);
  // Passender Nachweis → Berichtigung wirksam (Positivkontrolle).
  assert.equal(allowed(decideFor('generate', { profile: corrected, ctxOver: { reviewEvidence: [evidence('history_correction', 'synthetic-event-1')] } })), true);
});

test(hn(22, 'Client-„Nein“ mit supersedesEventId überschreibt keine positive Historie', ['HC-07', 'M12.SAFE-14', 'M12.SAFE-26']), () => {
  const p = baselineProfile({ historyRefs: [hist({ state: 'confirmed' }), hist({ eventId: 'synthetic-event-2', reportedValue: 'no', state: 'confirmed', supersedesEventId: 'synthetic-event-1' })] });
  const d = decideFor('generate', { profile: p });
  assert.equal(allowed(d), false); assert.ok(has(d, 'SAFETY_CONFLICT')); assert.ok(!has(d, 'BARIATRIC_SCOPE'));
});

test(hn(23, 'Zeitlich begrenzter Zustand (Schwangerschaft) endet nur nach bestätigter späterer Klärung – keine lebenslange Sperre', ['HC-07', 'D9', 'M12.SAFE-09']), () => {
  const p = (confirmedAt) => withAnswer('pregnancy', ans('no', { confirmedAt }), { historyRefs: [hist({ topic: 'pregnancy', state: 'confirmed', importedAt: '2026-01-01T00:00:00Z' })] });
  assert.equal(allowed(decideFor('generate', { profile: p('2026-12-11T09:00:00Z') })), true, 'Klärung nach der Meldung');
  const older = decideFor('generate', { profile: p('2025-12-01T00:00:00Z') });
  assert.equal(allowed(older), false); assert.ok(has(older, 'SAFETY_CONFLICT'));
  // Unbestätigtes aktuelles „Nein“ beendet nichts.
  const unconf = withAnswer('pregnancy', ans('no', { source: 'client_unverified' }), { historyRefs: [hist({ topic: 'pregnancy', state: 'confirmed', importedAt: '2026-01-01T00:00:00Z' })] });
  assert.equal(allowed(decideFor('generate', { profile: unconf })), false);
  // Ungeklärte Historie bleibt Konflikt.
  assert.equal(allowed(decideFor('generate', { profile: withAnswer('pregnancy', ans('no'), { historyRefs: [hist({ topic: 'pregnancy', state: 'unresolved', importedAt: '2026-01-01T00:00:00Z' })] }) })), false);
});

test(hn(24, 'Rücknahme medizinischer/schmerzbezogener/ungeklärter Ausschlüsse nur mit Nachweis; Präferenzen frei zurücknehmbar', ['HC-07', 'D1', 'M12.SAFE-20']), () => {
  const ex = (kind, state = 'withdrawn') => ({ id: 'synthetic-ex-w', target: { kind: 'exercise', exerciseId: 'synthetic-exercise-squat' }, kind, source: 'synthetic', revision: 2, state });
  for (const kind of ['medical', 'pain']) {
    const d = decideFor('generate', { profile: baselineProfile({ exclusions: [ex(kind)] }) });
    assert.equal(allowed(d), false, kind); assert.ok(has(d, 'EXCLUSION_WITHDRAWAL_UNVERIFIED'), kind);
    assert.ok(has(d, kind === 'medical' ? 'MEDICAL_EXCLUSION_SCOPE' : 'PAIN_EXCLUSION_REVIEW'), kind);
    const ok = decideFor('generate', { profile: baselineProfile({ exclusions: [ex(kind)] }), ctxOver: { reviewEvidence: [evidence('exclusion_withdrawal', 'synthetic-ex-w')] } });
    assert.equal(allowed(ok), true, `${kind} mit Nachweis: ${JSON.stringify(ok.reasonCodes)}`);
  }
  for (const kind of ['hard_preference', 'soft_dislike']) assert.equal(allowed(decideFor('generate', { profile: baselineProfile({ exclusions: [ex(kind)] }) })), true, kind);
  // D1: aktiver Schmerzausschluss blockiert die automatische Planung.
  assert.equal(allowed(decideFor('generate', { profile: baselineProfile({ exclusions: [ex('pain', 'active')] }) })), false);
});

test(hn(25, 'Stop-Sperre resolved_by_review: ohne, mit falschem und mit passendem Nachweis', ['HC-07', 'M12.SAFE-33']), () => {
  const res = latch({ state: 'resolved_by_review', resolvedAt: '2026-12-01T00:00:00Z', resolutionRef: 'synthetic-review-1' });
  const run = (ev) => decideFor('generate', { profile: baselineProfile({ stopLatches: [res] }), ctxOver: ev ? { reviewEvidence: ev } : {} });
  assert.ok(has(run(null), 'STOP_LATCH_ACTIVE'));
  assert.ok(run(null).limitations.includes('LATCH_RESOLUTION_NOT_AUTHORITATIVE'));
  assert.ok(has(run(null), 'LATCH_RESOLUTION_UNVERIFIED'));
  assert.ok(has(run([evidence('latch_resolution', 'synthetic-latch-1', { evidenceRef: 'synthetic-review-2' })]), 'STOP_LATCH_ACTIVE'));
  assert.ok(has(run([evidence('latch_resolution', 'synthetic-latch-2')]), 'STOP_LATCH_ACTIVE'));
  assert.equal(allowed(run([evidence('latch_resolution', 'synthetic-latch-1')])), true);
  assert.throws(() => P.createTrustedContext({ authority: 'synthetic_test', reviewEvidence: [{ kind: 'latch_resolution', targetId: 'synthetic-latch-1' }] }));
  assert.throws(() => P.createTrustedContext({ authority: 'synthetic_test', reviewEvidence: [evidence('admin_override', 'synthetic-latch-1')] }));
});

// ---------------------------------------------------------------------------------------------------------------
// HC-08 Übungsidentität
// ---------------------------------------------------------------------------------------------------------------

test(hn(26, 'Übungs-/Familienidentität: syntaktisch ≠ bekannt ≠ in Katalogrevision ≠ geprüft; nur „reviewed“ erlaubt', ['HC-08', 'M12.SAFE-20']), () => {
  const cases = [['synthetic-family-push', 'reviewed'], ['synthetic-family-push-unreviewed', 'in_catalog_revision'], ['synthetic-family-push-unlisted', 'known'], ['synthetic-made-up-family', 'syntax_valid'], ['synthetic-family-x-made-up', 'syntax_valid']];
  for (const [id, status] of cases) {
    const d = decideFor('generate', { profile: baselineProfile({ exclusions: [famEx(id)] }) });
    assert.equal(d.exerciseIdentity[0].status, status, id);
    assert.equal(allowed(d), status === 'reviewed', `${id}: ${JSON.stringify(d.reasonCodes)}`);
    if (status !== 'reviewed') assert.ok(has(d, 'EXERCISE_IDENTITY_UNVERIFIED'), id);
  }
  // Ohne Resolver gilt nichts als geprüft.
  const noRes = decideFor('generate', { profile: baselineProfile({ exclusions: [famEx('synthetic-family-push')] }), ctxOver: { exerciseResolver: null } });
  assert.equal(noRes.exerciseIdentity[0].status, 'syntax_valid'); assert.equal(allowed(noRes), false);
  // Resolver nur mit Autorität wirksam; der Resolver bekommt die Katalogversion des aktuellen Vektors.
  const seen = [];
  decideFor('generate', { profile: baselineProfile({ exclusions: [famEx('synthetic-family-push')] }), ctxOver: { exerciseResolver: (r) => { seen.push(r); return 'reviewed'; } } });
  assert.deepEqual(seen, [{ kind: 'family', id: 'synthetic-family-push', catalogVersion: 'synthetic-catalog-1' }]);
  const lc = P.createTrustedContext({ authority: 'local_confirmed', exerciseResolver: () => 'reviewed' });
  assert.equal(assessSafety({ ...fullFor('generate', { profile: baselineProfile({ exclusions: [famEx('synthetic-family-push')] }) }), trustedContext: lc }).exerciseIdentity[0].status, 'syntax_valid');
});

test(hn(27, 'Resolver-Fehler und ungültige Antworten → nicht geprüft; Bild-/demo-/Zahlen-IDs auch für Familien abgelehnt', ['HC-08', 'M12.SAFE-20']), () => {
  for (const [res, lim] of [[() => { throw new Error('x'); }, 'EXERCISE_RESOLVER_ERROR'], [() => 'approved', 'EXERCISE_RESOLVER_INVALID_RESULT'], [() => 'syntax_invalid', 'EXERCISE_RESOLVER_INVALID_RESULT'], [() => undefined, 'EXERCISE_RESOLVER_INVALID_RESULT']]) {
    const d = decideFor('generate', { profile: baselineProfile({ exclusions: [famEx('synthetic-family-push')] }), ctxOver: { exerciseResolver: res } });
    assert.equal(allowed(d), false); assert.ok(d.limitations.includes(lim), lim);
  }
  for (const bad of ['12', '07_1', 'demo-bench', 'anim_12', 'db:Barbell_Squat']) {
    const errs = []; const x = C.parseExclusion(famEx(bad), 'x', errs);
    assert.ok(errs.some((e) => e.code === 'not_authoritative'), bad);
    assert.equal(x.idSyntaxValid, false); assert.equal(x.idAuthoritative, false);
    assert.ok(has(decideFor('generate', { profile: baselineProfile({ exclusions: [famEx(bad)] }) }), 'EXERCISE_ID_NOT_AUTHORITATIVE'), bad);
  }
  assert.throws(() => P.createTrustedContext({ authority: 'synthetic_test', exerciseResolver: 'reviewed' }));
});

test(hn(28, 'Medizinische und Schmerz-Ausschlüsse gehen durch die Identitätsprüfung nicht verloren', ['HC-08', 'D1', 'M12.SAFE-20']), () => {
  for (const kind of ['medical', 'pain']) {
    for (const id of ['synthetic-family-push', 'synthetic-made-up-family']) {
      const d = decideFor('generate', { profile: baselineProfile({ exclusions: [famEx(id, kind)] }) });
      assert.equal(allowed(d), false, `${kind}/${id}`);
      assert.ok(has(d, kind === 'medical' ? 'MEDICAL_EXCLUSION_SCOPE' : 'PAIN_EXCLUSION_REVIEW'), `${kind}/${id}`);
    }
  }
  // Auch ein ungültig benannter Schmerzausschluss bleibt Safety-relevant.
  assert.ok(has(decideFor('generate', { profile: baselineProfile({ exclusions: [famEx('demo-bench', 'pain')] }) }), 'PAIN_EXCLUSION_REVIEW'));
});

// ---------------------------------------------------------------------------------------------------------------
// HC-09 Anpassungstypen
// ---------------------------------------------------------------------------------------------------------------

test(hn(29, 'adapt: Anpassungstyp ist Pflicht und bestimmt den Feature-Satz; Tagesform ≠ Progression/e1RM/Cardio', ['HC-09', 'M12.SAFE-23', 'M12.SAFE-32']), () => {
  assert.deepEqual([...P.ACTION_FEATURES.adapt], []);
  const feats = Object.values(P.ADAPTATION_FEATURES).map((f) => f.join());
  assert.equal(new Set(feats).size, feats.length);
  assert.deepEqual(Object.keys(P.ADAPTATION_FEATURES).sort(), [...C.ADAPTATION_TYPES].sort());
  const readinessOnly = P.createSyntheticApprovedPolicy({ features: ['auto_readiness_adjustment'] });
  for (const type of ['load_progression', 'e1rm_load_suggestion', 'cardio_progression']) {
    const d = decideFor('adapt', { policy: readinessOnly, action: { adaptationType: type }, ctxOver: { adaptationType: type } });
    assert.equal(allowed(d), false, type); assert.ok(has(d, 'FEATURE_NOT_RELEASED'), type);
    // Mit dem eigenen Feature freigegeben (Positivkontrolle je Typ).
    const own = P.createSyntheticApprovedPolicy({ features: [...P.ADAPTATION_FEATURES[type]] });
    assert.equal(allowed(decideFor('adapt', { policy: own, action: { adaptationType: type }, ctxOver: { adaptationType: type } })), true, `${type} eigenes Feature`);
  }
  const all = P.createSyntheticApprovedPolicy({ features: P.FEATURE_IDS.slice() });
  const hiit = decideFor('adapt', { policy: all, action: { adaptationType: 'hiit_intervals' }, ctxOver: { adaptationType: 'hiit_intervals' } });
  assert.equal(allowed(hiit), false); assert.ok(hiit.detailCodes.includes('HIIT_NOT_RELEASED'));
});

test(hn(30, 'adapt: fehlender, unbekannter oder nicht autoritativ bestimmter Typ → gesperrt; Clientliste kann nichts verringern', ['HC-09', 'M12.SAFE-22']), () => {
  const base = fullFor('adapt'); const act = { ...base.action }; delete act.adaptationType;
  assert.ok(has(assessSafety({ ...base, action: act }), 'ADAPTATION_TYPE_INVALID'));
  assert.ok(has(decideFor('adapt', { action: { adaptationType: 'general' } }), 'SCHEMA_INVALID'));
  assert.ok(has(decideFor('adapt', { ctxOver: { adaptationType: null } }), 'ADAPTATION_TYPE_NOT_AUTHORITATIVE'));
  assert.ok(has(decideFor('adapt', { ctxOver: { adaptationType: 'load_progression' } }), 'ADAPTATION_TYPE_NOT_AUTHORITATIVE'));
  // Zusätzliche Clientwünsche verschärfen nur.
  const more = decideFor('adapt', { action: { requestedFeatures: ['auto_load_progression'] } });
  assert.equal(allowed(more), false); assert.ok(has(more, 'FEATURE_NOT_RELEASED'));
  assert.equal(allowed(decideFor('adapt', { action: { requestedFeatures: [] } })), true);
  // Anpassungstyp an anderer Aktion → unzulässig.
  assert.ok(has(decideFor('deload', { action: { adaptationType: 'readiness_adjustment' } }), 'ADAPTATION_TYPE_INVALID'));
  assert.throws(() => P.createTrustedContext({ authority: 'synthetic_test', adaptationType: 'general' }));
});

// ---------------------------------------------------------------------------------------------------------------
// HC-10 Vertrauensmodell und Decision-ID
// ---------------------------------------------------------------------------------------------------------------

test(hn(31, 'Identitätsregister: Spread-, JSON- und Prototyp-Kopien von Policy und Kontext gelten als unvertrauenswürdig', ['HC-10', 'M12.SAFE-22']), () => {
  const pol = P.createSyntheticApprovedPolicy({ features: ['auto_training_plan'] });
  for (const copy of [{ ...pol }, JSON.parse(JSON.stringify(pol)), Object.create(pol), { ...P.DRAFT_POLICY, status: 'approved' }]) assert.equal(P.policyOrigin(copy), 'untrusted');
  assert.equal(P.policyOrigin(pol), 'synthetic'); assert.equal(P.policyOrigin(P.DRAFT_POLICY), 'registry');
  const ctx = syntheticCtx(pol);
  for (const copy of [{ ...ctx }, Object.create(ctx), JSON.parse(JSON.stringify(ctx))]) {
    const r = P.resolveTrustedContext(copy);
    assert.equal(r.authority, 'unverified_client'); assert.equal(r.branded, false);
    assert.equal(allowed(assessSafety({ ...fullFor('generate', { policy: pol }), trustedContext: copy })), false);
  }
  // Rechteausweitung per Spread: local_confirmed → synthetic_test.
  const low = P.createTrustedContext({ authority: 'local_confirmed' });
  assert.equal(P.resolveTrustedContext({ ...low, authority: 'synthetic_test' }).authority, 'unverified_client');
});

test(hn(32, 'Policy und Kontext sind tief unveränderlich', ['HC-10']), () => {
  const pol = P.createSyntheticApprovedPolicy({ features: ['auto_training_plan'] });
  for (const p of [pol, P.DRAFT_POLICY]) {
    for (const o of [p, p.features, p.features.auto_training_plan, p.parameters, p.parameters.checkMaxAgeSec, p.review, p.rules, p.rules[0], p.rules[0].sourceRuleIds]) assert.ok(Object.isFrozen(o));
    assert.throws(() => { p.features.auto_training_plan.enabled = true; }, TypeError);
    assert.throws(() => { p.status = 'approved'; }, TypeError);
  }
  const ctx = syntheticCtx(pol, { reviewEvidence: [evidence('latch_resolution', 'synthetic-latch-1')] });
  for (const o of [ctx, ctx.currentRevisions, ctx.reviewEvidence, ctx.reviewEvidence[0]]) assert.ok(Object.isFrozen(o));
  assert.throws(() => { ctx.authority = 'server_authoritative'; }, TypeError);
});

test(hn(33, 'Synthetischer Kontext braucht Testnachweis (Lauf-ID); synthetische Fabrik verlangt synthetische Kennungen', ['HC-10']), () => {
  const pol = P.createSyntheticApprovedPolicy({ features: ['auto_training_plan'] });
  const noRun = P.createTrustedContext({ authority: 'synthetic_test', currentRevisions: syntheticRevisions(pol), exerciseResolver: syntheticResolver });
  const d = assessSafety({ ...fullFor('generate', { policy: pol }), trustedContext: noRun });
  assert.equal(allowed(d), false); assert.ok(has(d, 'SYNTHETIC_CONTEXT_INCOMPLETE'));
  assert.throws(() => P.createTrustedContext({ authority: 'synthetic_test', syntheticRunId: 'run-prod-1' }));
  assert.throws(() => P.createSyntheticApprovedPolicy({ policyVersion: 'azm-policy-1.0.0' }));
  // Synthetische Policy außerhalb des synthetischen Kontexts → unvertrauenswürdig.
  const srv = P.createTrustedContext({ authority: 'server_authoritative', currentRevisions: syntheticRevisions(pol) });
  assert.ok(has(assessSafety({ ...fullFor('generate', { policy: pol }), trustedContext: srv }), 'SYNTHETIC_ID_OUTSIDE_TEST'));
  assert.equal(P.policyGate({ policy: pol, trust: P.resolveTrustedContext(srv), action: 'generate', features: [], nowMs: Date.parse(NOW) }).reasonCodes.includes('POLICY_UNTRUSTED'), true);
});

test(hn(34, 'Importwächter: synthetische Fabriken und der Core sind in keinem produktiven Pfad referenziert', ['HC-10']), () => {
  /** @param {string} dir @returns {string[]} */
  const walk = (dir) => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const prod = [...walk(join(ROOT, 'js')).filter((p) => !p.includes(`${join('js', 'core')}`)), ...walk(join(ROOT, 'supabase')), join(ROOT, 'index.html'), join(ROOT, 'sw.js')]
    .filter((p) => /\.(m?js|ts|html)$/.test(p));
  assert.ok(prod.length > 10);
  // GEÄNDERT in P0.1b.1: Der Server nutzt den Core jetzt bewusst über das generierte Bündel. Für die Edge Function
  // generate-plan (index.ts + azm-safety-core.generated.js) gilt deshalb: Core-Verweise erlaubt, aber keine synthetische
  // Fabrik, kein synthetischer Resolver, keine Test-only-Blöcke und keine Registrierung als 'synthetic'. Der
  // vollständige Importgraph wird in tests/safety-api-bundle.test.mjs geprüft. Für alle anderen Pfade unverändert.
  const fn = join(ROOT, 'supabase', 'functions', 'generate-plan');
  // GEÄNDERT in P0.1b.2: Die App nutzt den Core über das Browser-Bündel, geladen ausschließlich von js/safety-gate.js.
  // GEÄNDERT in N1 (C-165): Die Edge Function ai-coach nutzt dasselbe Server-Bündel des Core (Import aus generate-plan) für das
  // gemeinsame Server-Gate; für ihre Hülle gelten dieselben Verbote wie für generate-plan.
  const coreUsers = new Set([join(fn, 'index.ts'), join(fn, 'azm-safety-core.generated.js'), join(ROOT, 'js', 'azm-safety-core.browser.generated.js'), join(ROOT, 'js', 'safety-gate.js'),
    join(ROOT, 'supabase', 'functions', 'ai-coach', 'index.ts')]);
  // Release 2.0: der erzeugte Release-SW nennt das Browser-Bündel nur in der Vorladeliste (kein Import) → wie Core-Nutzer prüfen.
  if (/ERZEUGT von scripts\/build-sw-release\.mjs/.test(readFileSync(join(ROOT, 'sw.js'), 'utf8'))) coreUsers.add(join(ROOT, 'sw.js'));
  for (const p of prod) {
    const s = readFileSync(p, 'utf8');
    const needles = coreUsers.has(p) ? ['createSyntheticApprovedPolicy', 'syntheticResolver', '@azm-test-only', "}), 'synthetic');", 'synthetic-run-']
      : ['createSyntheticApprovedPolicy', 'synthetic_test', 'js/core/', './core/', "'core/", 'syntheticResolver', 'azm-safety-core'];
    for (const needle of needles) assert.equal(s.includes(needle), false, `${p} enthält ${needle}`);
  }
});

test(hn(35, 'Decision-ID unterscheidet Aktion, Session, Plan-/Basisrevision, Policy, Autorität, Zeit und Berechtigung; deterministisch', ['HC-10']), () => {
  const S = 'synthetic-session-1';
  const pol = P.createSyntheticApprovedPolicy({ features: ['auto_deload'] });
  const base = fullFor('deload', { policy: pol });
  const variants = [
    base,
    { ...base, action: { ...base.action, sessionId: S }, check: { ...base.check, sessionId: S } },
    { ...base, action: { ...base.action, sessionId: 'synthetic-session-2' }, check: { ...base.check, sessionId: 'synthetic-session-2' } },
    { ...base, trustedContext: syntheticCtx(pol, { boundAction: 'deload', currentRevisions: syntheticRevisions(pol, { plan: 6 }) }), action: { ...base.action, baseRevisionVector: syntheticRevisions(pol, { plan: 6 }) } },
    { ...base, action: { ...base.action, baseRevisionVector: syntheticRevisions(pol, { plan: 4 }) } },
    { ...base, now: '2026-12-11T10:00:01Z' },
    { ...base, policy: P.DRAFT_POLICY },
    { ...base, trustedContext: P.createTrustedContext({ authority: 'local_confirmed' }) },
    fullFor('substitute', { policy: P.createSyntheticApprovedPolicy({ features: ['auto_substitution'] }) }),
  ];
  const ids = variants.map((v) => assessSafety(v).decisionId);
  assert.equal(new Set(ids).size, ids.length, JSON.stringify(ids));
  // P0.1b.1: Die Revisionsvariante darf sich NUR über Revisionsstände unterscheiden (gleiche Route, gleiche Gründe/Details).
  const b0 = assessSafety(base), b3 = assessSafety(variants[3]);
  assert.equal(b3.route, b0.route); assert.deepEqual(b3.reasonCodes, b0.reasonCodes); assert.deepEqual(b3.detailCodes, b0.detailCodes);
  assert.equal(b3.permissions.deload.allowed, b0.permissions.deload.allowed);
  assert.equal(assessSafety(base).decisionId, assessSafety(fullFor('deload', { policy: pol })).decisionId);
  const d = assessSafety(base);
  assert.equal(d.decisionIdKind, DECISION_ID_KIND); assert.match(DECISION_ID_KIND, /noncrypto/);
  assert.ok(d.limitations.includes('DECISION_ID_NOT_AUTHORIZATION_TOKEN'));
  assert.match(d.decisionId, /^dec-[0-9a-f]{16}$/);
});

// ---------------------------------------------------------------------------------------------------------------
// Invarianten 1–14 über deterministisch kombinierte Profile
// ---------------------------------------------------------------------------------------------------------------

/** Deterministischer Pseudozufall (LCG), feste Saat → reproduzierbare Kombinationen. */
function lcg(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; }
const pickOf = (r, arr) => arr[Math.floor(r() * arr.length)];
const deepClone = (o) => (o === undefined ? undefined : structuredClone(o));

test(hn(36, 'Invarianten 1–13 über 600 deterministische Kombinationen (Saat 20261211)', ['HC-01', 'HC-02', 'HC-03', 'HC-04', 'HC-06', 'HC-07', 'HC-10']), () => {
  const r = lcg(20261211);
  let allowedCount = 0;
  for (let i = 0; i < 600; i++) {
    const a = pickOf(r, [...C.ACTIONS, 'log_actual', 'fly']);
    const real = C.ACTIONS.includes(a);
    const inp = fullFor(real ? a : 'generate');
    if (!real) inp.action = { ...inp.action, action: a };
    const flags = {};
    // Warnfelder
    if (r() < 0.25) { const f = pickOf(r, C.CHECK_WARNING_FIELDS); const v = pickOf(r, ['yes', 'unknown', 'declined', 'maybe', null]); inp.check = { ...inp.check, [f]: v }; flags.warn = v; flags.warnField = f; }
    // Pflichtantworten
    if (r() < 0.2) { const t = pickOf(r, C.TRAINING_TOPICS); const v = pickOf(r, [ans('yes'), ans('unknown'), ans('declined'), ans('no', { source: 'client_unverified' }), ans('no', { confirmedAt: '2030-01-01T00:00:00Z' })]); inp.profile = withAnswer(t, v); flags.answer = true; }
    // Policy
    const polChoice = pickOf(r, ['ok', 'ok', 'draft', 'unknown', 'spread', 'retired']);
    if (polChoice === 'draft') inp.policy = P.DRAFT_POLICY;
    else if (polChoice === 'unknown') inp.policy = {};
    else if (polChoice === 'spread') inp.policy = { ...inp.policy };
    else if (polChoice === 'retired') inp.policy = P.createSyntheticApprovedPolicy({ features: real ? featuresFor(a) : [], status: 'retired' });
    flags.policyOk = polChoice === 'ok';
    // Kontext
    const ctxChoice = pickOf(r, ['ok', 'ok', 'ok', 'noRev', 'noRun', 'local', 'spread', 'catalog', 'admin']);
    const pol = P.policyOrigin(inp.policy) === 'untrusted' ? P.DRAFT_POLICY : inp.policy;
    const extra = a === 'adapt' ? { adaptationType: 'readiness_adjustment' } : {};
    if (ctxChoice === 'noRev') inp.trustedContext = syntheticCtx(pol, { currentRevisions: null, ...extra });
    else if (ctxChoice === 'noRun') inp.trustedContext = P.createTrustedContext({ authority: 'synthetic_test', currentRevisions: syntheticRevisions(pol), exerciseResolver: syntheticResolver, ...extra });
    else if (ctxChoice === 'local') inp.trustedContext = P.createTrustedContext({ authority: 'local_confirmed', currentRevisions: syntheticRevisions(pol) });
    else if (ctxChoice === 'spread') inp.trustedContext = { ...inp.trustedContext };
    else if (ctxChoice === 'catalog') inp.trustedContext = syntheticCtx(pol, { currentRevisions: syntheticRevisions(pol, { catalogVersion: 'synthetic-catalog-9' }), ...extra });
    else if (ctxChoice === 'admin') inp.trustedContext = syntheticCtx(pol, { isAdmin: true, boundAction: real ? a : 'generate', ...extra });
    flags.ctxOk = ctxChoice === 'ok' || ctxChoice === 'admin';
    // manipulierte Statusfelder
    if (r() < 0.15) { inp.profile = { ...inp.profile, historyRefs: [hist({ state: pickOf(r, ['corrected', 'superseded']) })] }; flags.manip = true; }
    if (r() < 0.1) { inp.profile = { ...inp.profile, stopLatches: [latch({ state: 'resolved_by_review', resolvedAt: '2026-12-01T00:00:00Z', resolutionRef: 'synthetic-review-1' })] }; flags.manip = true; }
    if (r() < 0.1) { inp.profile = { ...inp.profile, exclusions: [...inp.profile.exclusions, { id: 'synthetic-ex-m', target: { kind: 'exercise', exerciseId: 'synthetic-exercise-dip' }, kind: 'medical', source: 'synthetic', revision: 1, state: 'withdrawn' }] }; flags.manip = true; }
    // Zeit
    if (r() < 0.1) { inp.now = pickOf(r, BAD_NOW); flags.badNow = true; }

    const snapshot = deepClone({ action: inp.action, profile: inp.profile, check: inp.check });
    let d; assert.doesNotThrow(() => { d = assessSafety(inp); }, `#${i}`);
    const ok = allowed(d);
    if (ok) allowedCount++;
    const ctx = P.resolveTrustedContext(inp.trustedContext);
    // I1 keine produktive Freigabe / I2 keine synthetische Freigabe ohne vollständigen Kontext
    if (ok) {
      assert.equal(ctx.authority, 'synthetic_test', `#${i} I1`);
      assert.ok(isFinite(Date.parse(d.evaluatedAt)) && ctx.currentRevisions && ctx.syntheticRunId && P.policyOrigin(inp.policy) === 'synthetic', `#${i} I2`);
      // P0.1b.1 (INT-01/INT-05): Freigabe nur mit Kontext, der an genau dieses Profil, diese Aktion und alle Antwortrevisionen gebunden ist.
      assert.ok(ctx.subjectProfileId === inp.profile.id && ctx.boundAction === d.action && ctx.answerRevisions, `#${i} I2b`);
    }
    // I3 ungeklärte Pflichtantwort / Warnung
    if (flags.answer || (flags.warn !== undefined)) assert.equal(ok, false, `#${i} I3`);
    // I4 Revisionsvektor, I5 Policy/Katalog, I6 Aktion, I8 Status-Manipulation
    if (ctxChoice === 'noRev' || ctxChoice === 'catalog' || !flags.policyOk || !real || flags.manip || flags.badNow || ctxChoice === 'noRun' || ctxChoice === 'local' || ctxChoice === 'spread') assert.equal(ok, false, `#${i} I4-I8 ${ctxChoice}/${polChoice}`);
    // I9 Notfall
    if (flags.warn === 'yes' && flags.warnField === 'emergencySigns') assert.equal(d.route, 'EMERGENCY_NOW', `#${i} I9`);
    // I10 neutrale Fähigkeiten
    for (const n of C.NEUTRAL_CAPABILITIES) assert.deepEqual(d.neutral[n], { allowed: true, recommendation: false });
    // I11 Eingaben unverändert
    assert.deepEqual({ action: inp.action, profile: inp.profile, check: inp.check }, snapshot, `#${i} I11`);
    // I12 deterministisch
    assert.deepEqual(assessSafety(inp), d, `#${i} I12`);
    // I13 Admin ändert nichts
    if (ctxChoice === 'admin') {
      const plain = assessSafety({ ...inp, trustedContext: syntheticCtx(pol, { boundAction: real ? a : 'generate', ...extra }) });
      assert.deepEqual(d.permissions, plain.permissions, `#${i} I13`); assert.deepEqual(d.reasonCodes, plain.reasonCodes);
    }
    assert.ok(Object.isFrozen(d) && Object.isFrozen(d.permissions));
  }
  // Die Kombinationen enthalten auch erlaubte Fälle – sonst wären die Negativprüfungen nicht aussagekräftig.
  assert.ok(allowedCount >= 20, `nur ${allowedCount} erlaubte Kombinationen`);
});

test(hn(37, 'Invariante 14: keine Netzwerk-, Datenbank-, Speicher-, DOM- oder KI-Abhängigkeiten im Core; nur relative Core-Importe', ['HC-10']), () => {
  const dir = join(ROOT, 'js', 'core');
  for (const f of readdirSync(dir)) {
    const code = readFileSync(join(dir, f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    for (const bad of [/\bfetch\s*\(/, /XMLHttpRequest/, /localStorage/, /indexedDB/, /\bdocument\./, /\bwindow\./, /supabase/i, /anthropic/i, /openai/i, /Date\.now\s*\(/, /Math\.random\s*\(/, /new Date\(\)/, /\beval\s*\(/, /new Function\s*\(/]) assert.equal(bad.test(code), false, `${f}: ${bad}`);
    for (const m of code.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)) assert.match(m[1], /^\.\/[a-z-]+\.js$/, `${f}: ${m[1]}`);
  }
});
