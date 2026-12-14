// P0.1c.2.1 – Korrekturen B8–B13 und freiwilliger Warnentwurf (§12) in js/safety-capture.js. Isolierte Vertragstests
// (rein, ohne App-Einbindung). Ausschließlich synthetische Daten, feste Uhr, injizierte IDs. Kein Speicher, kein Netz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as contracts from '../js/core/contracts.js';
import * as policy from '../js/core/policy.js';
import * as legacy from '../js/core/legacy.js';
import * as safety from '../js/core/safety.js';
import * as CA from '../js/core/client-adapter.js';
import * as BUNDLE from '../js/azm-safety-core.browser.generated.js';
import { createSafetyCapture, CAPTURE_CODES as K, canonicalJson, retainEventInto, WARNING_EVENT_KIND, WARNING_DRAFT_KIND, CAPTURE_VERSION } from '../js/safety-capture.js';

const CORE = Object.freeze({ ...contracts, ...policy, ...legacy, ...safety, ...CA });
const pn = (nr, text) => `[P01C21-${String(nr).padStart(2, '0')}] ${text}`;
const T0 = Date.UTC(2026, 11, 12, 9, 0, 0);
const WF = contracts.CHECK_WARNING_FIELDS;
const A = Object.freeze({ accountKey: 'user:synthetic-a', generation: 0 });
const B = Object.freeze({ accountKey: 'user:synthetic-b', generation: 1 });
const A2 = Object.freeze({ accountKey: 'user:synthetic-a', generation: 2 }); // Ab- und erneute Anmeldung
const G0 = Object.freeze({ accountKey: 'guest', generation: 0 });
const G1 = Object.freeze({ accountKey: 'guest', generation: 1 });

function make(core = CORE, start = T0) {
  const clock = { t: start };
  let n = 0;
  return { clock, cap: createSafetyCapture(core, { now: () => clock.t, newId: () => `fx${++n}` }) };
}
function profileFor(cap, ctx = A, over = {}) {
  let d = cap.createProfileDraft({ ...ctx }).draft;
  for (const k of cap.REQUIRED_PROFILE_KEYS) d = cap.selectProfileAnswer(d, k, over[k] ?? (k === 'ageBand' ? 'adult_18_64' : 'no')).draft;
  const r = cap.confirmProfileDraft(d, { ...ctx });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  return r.profile;
}
function checkDraft(cap, P, ctx = A, action = 'generate') {
  const r = cap.createCheckDraft({ ...ctx, action, profile: P });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  return r.draft;
}
function answerAll(cap, d, ctx = A, values = {}) {
  for (const f of WF) { const r = cap.answerCheckField(d, f, values[f] ?? 'no', ctx); assert.equal(r.ok, true, JSON.stringify(r.errors)); d = r.draft; }
  return d;
}
const reorder = (o) => (Array.isArray(o) ? o.map(reorder) : o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).reverse().map((k) => [k, reorder(o[k])])) : o);
const frozenAny = (o, seen = new Set()) => { if (!o || typeof o !== 'object' || seen.has(o)) return false; seen.add(o); return Object.isFrozen(o) || Object.values(o).some((v) => frozenAny(v, seen)); };

// ------------------------------------------------------------------------------------------------------------------
// B8 – Kontobindung
// ------------------------------------------------------------------------------------------------------------------

test(pn(1, 'B8 veralteter Callback nach Kontowechsel A→B: Eingabe abgelehnt, KEIN Warnereignis, Entwurf unverändert'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const d = checkDraft(cap, P);
  const late = cap.answerCheckField(d, 'emergencySigns', 'yes', B);
  assert.equal(late.ok, false); assert.deepEqual(late.errors, [K.ACCOUNT_MISMATCH]);
  assert.equal(late.warningEvent, null); assert.equal(late.contextRejected, true); assert.equal(late.draft, undefined);
  assert.deepEqual(d.reportedYes, []);
  for (const r of [cap.confirmCheckDraft(d, { ...B, currentProfile: P }), cap.cancelCheckDraft(d, B)]) {
    assert.equal(r.ok, false); assert.ok(r.errors.includes(K.ACCOUNT_MISMATCH)); assert.equal(r.warningEvent, null);
  }
  assert.ok(cap.checkDraftStatus(d, { ...B, currentProfile: P }).reasons.includes(K.ACCOUNT_MISMATCH));
});

test(pn(2, 'B8 Ab-/Neuanmeldung desselben Kontos und Gastwechsel: neue Generation → CONTEXT_STALE, kein Ereignis'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const d = checkDraft(cap, P);
  const r = cap.answerCheckField(d, 'urgentSigns', 'yes', A2);
  assert.deepEqual(r.errors, [K.CONTEXT_STALE]); assert.equal(r.warningEvent, null);
  const w = cap.createWarningDraft(G0).draft;
  const g = cap.answerCheckField(w, 'emergencySigns', 'yes', G1);
  assert.deepEqual(g.errors, [K.CONTEXT_STALE]); assert.equal(g.warningEvent, null);
  // Gast → Konto: fremder Kontext
  assert.deepEqual(cap.answerCheckField(w, 'emergencySigns', 'yes', A).errors, [K.ACCOUNT_MISMATCH]);
  const pd = cap.createProfileDraft({ ...A }).draft;
  assert.ok(cap.profileDraftStatus(pd, A2).reasons.includes(K.CONTEXT_STALE));
  assert.ok(cap.confirmProfileDraft(pd, { ...A2 }).errors.includes(K.CONTEXT_STALE));
});

test(pn(3, 'B8 fehlender oder ungültiger Kontext → CONTEXT_REQUIRED (Antwort, Bestätigung, Abbruch, Status, Entwürfe)'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const d = checkDraft(cap, P);
  for (const ctx of [undefined, null, {}, { accountKey: 'user:synthetic-a' }, { accountKey: 'user:synthetic-a', generation: -1 }, { accountKey: 'user:synthetic-a', generation: 1.5 }, { accountKey: '', generation: 0 }]) {
    assert.deepEqual(cap.answerCheckField(d, 'urgentSigns', 'yes', ctx).errors, [K.CONTEXT_REQUIRED]);
    assert.ok(cap.confirmCheckDraft(d, ctx).errors.includes(K.CONTEXT_REQUIRED));
    assert.ok(cap.cancelCheckDraft(d, ctx).errors.includes(K.CONTEXT_REQUIRED));
    assert.ok(cap.checkDraftStatus(d, ctx).reasons.includes(K.CONTEXT_REQUIRED));
  }
  assert.deepEqual(cap.createCheckDraft({ accountKey: 'user:synthetic-a', action: 'generate', profile: P }).errors, [K.CONTEXT_REQUIRED]);
  assert.deepEqual(cap.createProfileDraft({ accountKey: 'user:synthetic-a' }).errors, [K.CONTEXT_REQUIRED]);
  assert.deepEqual(cap.createWarningDraft({ accountKey: 'guest' }).errors, [K.CONTEXT_REQUIRED]);
});

test(pn(4, 'B8 Warnereignis trägt accountKey/Generation/draftId; Übernahme nur in die Liste desselben Kontos'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const a = cap.answerCheckField(checkDraft(cap, P), 'emergencySigns', 'yes', A);
  const ev = a.warningEvent;
  assert.equal(ev.kind, WARNING_EVENT_KIND); assert.equal(ev.accountKey, A.accountKey); assert.equal(ev.contextGeneration, 0); assert.equal(ev.draftId, a.draft.draftId);
  const intoB = cap.retainWarningEvent([], ev, B);
  assert.equal(intoB.ok, false); assert.deepEqual(intoB.errors, [K.ACCOUNT_MISMATCH]); assert.deepEqual(intoB.list, []); assert.equal(intoB.changed, false);
  assert.deepEqual(cap.retainWarningEvent([], ev, {}).errors, [K.CONTEXT_REQUIRED]);
  const intoA = cap.retainWarningEvent([], ev, A);
  assert.equal(intoA.ok, true); assert.equal(intoA.changed, true); assert.deepEqual(intoA.list[0].reasonCodes, ['EMERGENCY_REPORTED']);
  // Gast-Ereignis nie in ein Konto, Konto-Ereignis nie in den Gast.
  const gev = cap.answerCheckField(cap.createWarningDraft(G0).draft, 'urgentSigns', 'yes', G0).warningEvent;
  assert.deepEqual(retainEventInto(CORE, [], gev, A.accountKey, T0).errors, [K.ACCOUNT_MISMATCH]);
  assert.deepEqual(retainEventInto(CORE, [], ev, 'guest', T0).errors, [K.ACCOUNT_MISMATCH]);
});

test(pn(5, 'B8 akute Meldung kurz vor dem Wechsel bleibt im ursprünglichen Kontext; nach dem Wechsel kein neues Ereignis'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const before = cap.answerCheckField(checkDraft(cap, P), 'emergencySigns', 'yes', A); // vor dem Wechsel erfasst
  // Wechsel A → B. Der alte Callback liefert eine weitere Eingabe:
  const after = cap.answerCheckField(before.draft, 'urgentSigns', 'yes', B);
  assert.equal(after.warningEvent, null);
  // Das vorher erfasste Ereignis lässt sich weiterhin (nur) in A aufbewahren – keine stille Neuzuordnung zu B.
  assert.equal(retainEventInto(CORE, [], before.warningEvent, A.accountKey, T0).changed, true);
  assert.equal(retainEventInto(CORE, [], before.warningEvent, B.accountKey, T0).changed, false);
  assert.deepEqual(before.warningEvent.fields, ['emergencySigns']);
});

// ------------------------------------------------------------------------------------------------------------------
// B9 – vollständige Validierung des aktuellen Profils
// ------------------------------------------------------------------------------------------------------------------

test(pn(6, 'B9 ungültiges aktuelles Profil mit lesbarer id/revision bindet nie; akute Meldung bleibt'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const bad = structuredClone(P); delete bad.answers.pregnancy; bad.ageBand = 'kaputt';
  const parsed = contracts.validateSafetyProfile(bad);
  assert.equal(parsed.ok, false); assert.equal(parsed.id, P.id); assert.equal(parsed.revision, P.revision); // Vorbedingung
  const d = answerAll(cap, checkDraft(cap, P), A, { urgentSigns: 'yes' });
  const r = cap.confirmCheckDraft(d, { ...A, currentProfile: bad });
  assert.equal(r.ok, false); assert.ok(r.errors.includes(K.CURRENT_PROFILE_INVALID)); assert.equal(r.check, undefined);
  assert.deepEqual(r.warningEvent.fields, ['urgentSigns']);
  assert.ok(cap.checkDraftStatus(d, { ...A, currentProfile: bad }).reasons.includes(K.CURRENT_PROFILE_INVALID));
  const pd = cap.selectProfileAnswer(cap.createProfileDraft({ ...A, baseProfile: P }).draft, 'answers.pregnancy', 'unknown').draft;
  assert.ok(cap.profileDraftStatus(pd, { ...A, currentProfile: bad }).reasons.includes(K.CURRENT_PROFILE_INVALID));
  assert.equal(cap.confirmProfileDraft(pd, { ...A, currentProfile: bad }).ok, false);
  // Ein ungültiges Profil beim Anlegen → nicht bindbar, Erfassung akuter Meldungen bleibt möglich.
  const nd = cap.createCheckDraft({ ...A, action: 'generate', profile: bad }).draft;
  assert.equal(nd.bindable, false); assert.equal(nd.profileId, null);
  assert.equal(cap.answerCheckField(nd, 'emergencySigns', 'yes', A).warningEvent.state.route, 'EMERGENCY_NOW');
});

// ------------------------------------------------------------------------------------------------------------------
// B10 – gleiche Revision, anderer Inhalt
// ------------------------------------------------------------------------------------------------------------------

test(pn(7, 'B10 gleiche id+Revision, anderer Inhalt → PROFILE_CONTENT_CHANGED; kein Überschreiben, kein Check, Warnung bleibt'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const other = structuredClone(P); other.answers.pregnancy = { ...other.answers.pregnancy, value: 'yes' };
  assert.equal(contracts.validateSafetyProfile(other).ok, true);
  const d = answerAll(cap, checkDraft(cap, P), A, { emergencySigns: 'yes' });
  const r = cap.confirmCheckDraft(d, { ...A, currentProfile: other });
  assert.equal(r.ok, false); assert.ok(r.errors.includes(K.PROFILE_CONTENT_CHANGED)); assert.equal(r.check, undefined);
  assert.equal(r.warningEvent.state.route, 'EMERGENCY_NOW');
  const pd = cap.selectProfileAnswer(cap.createProfileDraft({ ...A, baseProfile: P }).draft, 'answers.pregnancy', 'no').draft;
  const pr = cap.confirmProfileDraft(pd, { ...A, currentProfile: other });
  assert.equal(pr.ok, false); assert.ok(pr.errors.includes(K.PROFILE_CONTENT_CHANGED)); assert.equal(pr.profile, undefined);
  assert.ok(cap.profileDraftStatus(pd, { ...A, currentProfile: other }).reasons.includes(K.PROFILE_CONTENT_CHANGED));
});

test(pn(8, 'B10 gleicher Inhalt in anderer JSON-Schlüsselreihenfolge → gleichwertig (Bestätigung möglich)'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const R = reorder(P);
  assert.notEqual(JSON.stringify(R), JSON.stringify(P)); assert.equal(canonicalJson(R), canonicalJson(P));
  const d = answerAll(cap, checkDraft(cap, P), A);
  assert.equal(cap.confirmCheckDraft(d, { ...A, currentProfile: R }).ok, true);
  const pd = cap.selectProfileAnswer(cap.createProfileDraft({ ...A, baseProfile: R }).draft, 'answers.pregnancy', 'unknown').draft;
  assert.equal(cap.confirmProfileDraft(pd, { ...A, currentProfile: P }).ok, true);
});

test(pn(9, 'B10 canonicalJson: deterministisch, Arrays behalten Reihenfolge, nicht serialisierbare Daten werfen (vom Aufrufer abgefangen)'), () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [3, 1], c: null } }), '{"a":{"c":null,"d":[3,1]},"b":1}');
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
  const cyc = {}; cyc.self = cyc;
  assert.throws(() => canonicalJson(cyc));
  assert.throws(() => canonicalJson(undefined));
  // Abfangen im Modul: zyklisches aktuelles Profil → BASE_UNREADABLE, nie ok.
  const { cap } = make();
  const P = profileFor(cap);
  const d = answerAll(cap, checkDraft(cap, P), A);
  const r = cap.confirmCheckDraft(d, { ...A, currentProfile: cyc });
  assert.equal(r.ok, false); assert.ok(r.errors.includes(K.BASE_UNREADABLE));
});

// ------------------------------------------------------------------------------------------------------------------
// B11 – Robustheit und Reinheit
// ------------------------------------------------------------------------------------------------------------------

test(pn(10, 'B11 lesbare Notfallmeldung + unlesbarer Eintrag in derselben Quelle: Notfall bleibt, technischer Fehler, nichts erfunden'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const d = cap.answerCheckField(checkDraft(cap, P), 'emergencySigns', 'yes', A).draft;
  const broken = structuredClone(d);
  Object.defineProperty(broken.reportedYes, 1, { get() { throw new Error('unlesbar'); }, enumerable: true });
  const ev = cap.warningEventOf(broken);
  assert.deepEqual(ev.fields, ['emergencySigns']); assert.equal(ev.unreadable, true); assert.equal(ev.state.route, 'EMERGENCY_NOW');
  assert.ok(ev.technicalNotes.includes(K.EVENT_UNREADABLE));
  const r = cap.retainWarningEvent([], ev, A);
  assert.equal(r.ok, true); assert.equal(r.technicalError, true);
  assert.deepEqual(r.list.map((x) => x.reasonCodes), [['EMERGENCY_REPORTED'], []]);
  assert.equal(r.list[1].unreadable, true);
  // Unbekannter Feldname im Entwurf erfindet keine Meldung.
  const odd = structuredClone(d); odd.reportedYes.push('ausgedacht');
  const e2 = cap.warningEventOf(odd);
  assert.deepEqual(e2.fields, ['emergencySigns']); assert.equal(e2.unreadable, true);
});

test(pn(11, 'B11 werfender Getter vor und nach einer lesbaren Warnung: keine Ausnahme, lesbare Meldung bleibt (nur im eigenen Kontext)'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const d = cap.answerCheckField(checkDraft(cap, P), 'urgentSigns', 'yes', A).draft;
  for (const where of ['before', 'after']) {
    // Getter an der ursprünglichen Schlüsselposition: 'answers' liegt vor reportedYes, 'wellness' danach.
    const bad = where === 'before' ? 'answers' : 'wellness';
    const g = {};
    for (const [k, v] of Object.entries(structuredClone(d))) {
      if (k === bad) Object.defineProperty(g, k, { get() { throw new Error('g'); }, enumerable: true });
      else g[k] = v;
    }
    for (const r of [cap.answerCheckField(g, 'emergencySigns', 'yes', A), cap.confirmCheckDraft(g, { ...A, currentProfile: P }), cap.cancelCheckDraft(g, A)]) {
      assert.equal(r.ok, false); assert.ok(r.errors.includes(K.DRAFT_INVALID));
      assert.deepEqual(r.warningEvent.fields, ['urgentSigns'], where);
    }
    // fremder Kontext: auch hier kein Ereignis
    assert.equal(cap.confirmCheckDraft(g, { ...B, currentProfile: P }).warningEvent, null);
    assert.doesNotThrow(() => cap.checkDraftStatus(g, A)); assert.doesNotThrow(() => cap.setCheckWellness(g, 'sleep', 'good'));
  }
  // Profilfunktionen mit werfenden Objekten
  const evil = new Proxy({}, { get() { throw new Error('proxy'); }, ownKeys() { throw new Error('proxy'); } });
  for (const fn of ['createProfileDraft', 'selectProfileAnswer', 'cancelProfileDraft', 'confirmProfileDraft', 'createCheckDraft', 'createWarningDraft', 'legacyProfileHints', 'setCheckWellness']) {
    assert.doesNotThrow(() => cap[fn](evil, evil, evil), fn);
    const r = cap[fn](evil, evil, evil);
    assert.notEqual(r.ok, true, fn);
  }
  assert.doesNotThrow(() => cap.profileDraftStatus(evil, evil));
  assert.equal(cap.warningEventOf(evil).unreadable, true);
  // Proxy, der schon die Eigenschaftsprüfung (hasOwnProperty) scheitern lässt: erreicht die Fehlergrenze → INTERNAL_ERROR.
  const t = () => { throw new Error('desc'); };
  const deep = new Proxy({}, { getOwnPropertyDescriptor: t, get: t, ownKeys: t, has: t });
  for (const fn of ['createProfileDraft', 'createCheckDraft', 'createWarningDraft', 'legacyProfileHints']) {
    let r;
    assert.doesNotThrow(() => { r = cap[fn](deep); }, fn);
    assert.notEqual(r.ok, true, fn); assert.ok(r.errors.includes(K.INTERNAL_ERROR) || r.errors.includes(K.ACCOUNT_INVALID) || r.errors.includes(K.BASE_UNREADABLE), `${fn}: ${r.errors}`);
  }
  assert.deepEqual(cap.createCheckDraft(deep).errors, [K.INTERNAL_ERROR]);
});

test(pn(12, 'B11 Kopierfehler der Eingabeliste: Platzhalter statt Verlust, keine geteilten Referenzen, Eingaben weder verändert noch eingefroren'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const entry = { kind: 'local_unverified_warning', authoritative: false, medicalClearance: false, source: 'global', checkId: 'c1', capturedAt: null, reasonCodes: ['URGENT_REPORTED'], retainedAt: null };
  const list = [entry, { toJSON() { throw new Error('nope'); } }];
  const before = JSON.stringify(entry);
  const ev = cap.answerCheckField(checkDraft(cap, P), 'emergencySigns', 'yes', A).warningEvent;
  const r = cap.retainWarningEvent(list, ev, A);
  assert.equal(r.ok, true); assert.equal(r.technicalError, true);
  assert.equal(Object.isFrozen(entry), false); assert.equal(JSON.stringify(entry), before); assert.equal(list.length, 2);
  assert.notEqual(r.list[0], entry); assert.deepEqual(r.list[0].reasonCodes, ['URGENT_REPORTED']);
  assert.equal(r.list[1].unreadable, true); assert.deepEqual(r.list[2].reasonCodes, ['EMERGENCY_REPORTED']);
  // Unlesbare Länge → nur Platzhalter, nie still leer.
  const evilList = new Proxy([], { get(t, k) { if (k === 'length') throw new Error('len'); return Reflect.get(t, k); } });
  const r2 = cap.retainWarningEvent(evilList, ev, A);
  assert.equal(r2.list[0].unreadable, true); assert.equal(r2.technicalError, true);
});

test(pn(13, 'B11 beschädigte Ereignisstruktur → EVENT_INVALID/technischer Fehler, Liste unverändert, nie Ausnahme'), () => {
  const { cap } = make();
  const keep = [{ kind: 'local_unverified_warning', source: 'global', checkId: 'c1', capturedAt: null, reasonCodes: ['EMERGENCY_REPORTED'], retainedAt: null }];
  for (const ev of [null, 7, {}, { kind: 'x' }, { source: { source: 'safety_capture', check: { get emergencySigns() { throw new Error('e'); } } } },
    new Proxy({}, { get() { throw new Error('p'); } })]) {
    const r = cap.retainWarningEvent(keep, ev, A);
    assert.equal(r.ok, false); assert.ok(r.errors.includes(K.EVENT_INVALID)); assert.equal(r.technicalError, true);
    assert.deepEqual(r.list, keep); assert.notEqual(r.list[0], keep[0]);
  }
});

test(pn(14, 'B11 mehrere Quellen: zwei Ereignisse (dringend, Notfall) bleiben beide; identisches Ereignis zweimal → keine Änderung'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const e1 = cap.answerCheckField(checkDraft(cap, P), 'urgentSigns', 'yes', A).warningEvent;
  const e2 = cap.answerCheckField(cap.createWarningDraft(A).draft, 'emergencySigns', 'yes', A).warningEvent;
  let r = cap.retainWarningEvent([], e1, A);
  r = cap.retainWarningEvent(r.list, e2, A);
  assert.equal(r.list.length, 2);
  assert.equal(CA.localWarningState([], r.list).route, 'EMERGENCY_NOW');
  const again = cap.retainWarningEvent(r.list, e2, A);
  assert.equal(again.changed, false); assert.equal(again.list.length, 2);
  // Ein lesbares 'no' in einer anderen Quelle hebt nichts auf.
  const no = cap.answerCheckField(cap.createWarningDraft(A).draft, 'emergencySigns', 'no', A);
  assert.equal(no.warningEvent, null);
  assert.equal(CA.localWarningState([], r.list).route, 'EMERGENCY_NOW');
});

test(pn(15, 'B11 nur Unlesbares erfindet keinen Notfall: Platzhalter ohne Codes; Core wertet ihn als technischen Fehler (CORE_INTERNAL_ERROR)'), () => {
  const { cap } = make();
  const ev = cap.warningEventOf({ kind: 'azm_safety_check_draft', accountKey: A.accountKey, contextGeneration: 0, reportedYes: 'kaputt' });
  assert.equal(ev.unreadable, true); assert.equal(ev.state, null); assert.deepEqual(ev.fields, []);
  const r = cap.retainWarningEvent([], ev, A);
  assert.equal(r.list.length, 1); assert.deepEqual(r.list[0].reasonCodes, []); assert.equal(r.list[0].unreadable, true);
  assert.equal(CA.localWarningState([], r.list), null, 'keine erfundene Warnstufe');
  const g = CA.evaluateClientAction({ entryPoint: 'aiplan.apply', retainedWarnings: r.list, nowMs: T0 });
  assert.equal(g.allowed, false); assert.ok(g.reasonCodes.includes('CORE_INTERNAL_ERROR'));
});

test(pn(16, 'B11 Ergebnisse teilen keine Referenzen mit Eingaben; Eingaben bleiben unverändert und nicht eingefroren'), () => {
  const { cap } = make();
  const P = structuredClone(profileFor(cap));
  const hints = { priors: [{ key: 'answers.pregnancy', prior: 'reported_yes', origin: 'x', notes: [] }], historyRefs: [], exclusions: [] };
  const legacyIn = { aiPlanAnswers: { age: '30_39', phase: 'pregnant', pains: [] }, legacyExclusionList: [{ name: 'Kniebeuge', category: 'pain' }], healthHistory: [{ topic: 'pregnancy', at: T0 }] };
  const snap = JSON.stringify([P, hints, legacyIn]);
  const h = cap.legacyProfileHints(legacyIn);
  const pd = cap.createProfileDraft({ ...A, baseProfile: P, hints });
  const sel = cap.selectProfileAnswer(pd.draft, 'answers.pregnancy', 'unknown');
  const cr = cap.confirmProfileDraft(sel.draft, { ...A, currentProfile: P });
  const cd = cap.createCheckDraft({ ...A, action: 'generate', profile: P });
  assert.equal(JSON.stringify([P, hints, legacyIn]), snap);
  assert.equal(frozenAny(P) || frozenAny(hints) || frozenAny(legacyIn), false);
  assert.equal(cr.ok, true); assert.notEqual(cr.profile, P); assert.notEqual(pd.draft.base, P);
  assert.ok(Object.isFrozen(cr.profile) && Object.isFrozen(h) && Object.isFrozen(cd.draft));
  P.answers.pregnancy.value = 'yes';
  assert.equal(cr.profile.answers.pregnancy.value, 'unknown');
});

// ------------------------------------------------------------------------------------------------------------------
// B12 – Idempotenz (rein, ohne globalen Zustand)
// ------------------------------------------------------------------------------------------------------------------

test(pn(17, 'B12 kein versteckter globaler Zustand: zwei Instanzen, gleiche Eingaben → gleiche Ergebnisse; Quelltext ohne Modul-Variablen'), () => {
  const run = () => { const { cap } = make(); const P = profileFor(cap); return cap.confirmCheckDraft(answerAll(cap, checkDraft(cap, P), A, { urgentSigns: 'yes' }), { ...A, currentProfile: P }); };
  assert.deepEqual(run(), run());
  const src = readFileSync(new URL('../js/safety-capture.js', import.meta.url), 'utf8');
  assert.equal(/^(let|var)\s/m.test(src), false, 'keine veränderlichen Modul-Variablen');
});

test(pn(18, 'B12 changed:false ist keine neue Bestätigung (no_change); Änderung → local_unverified_revision; nie autoritativ'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const same = cap.confirmProfileDraft(cap.selectProfileAnswer(cap.createProfileDraft({ ...A, baseProfile: P }).draft, 'answers.pregnancy', 'no').draft, { ...A, currentProfile: P });
  assert.equal(same.ok, true); assert.equal(same.changed, false); assert.equal(same.confirmationKind, 'no_change'); assert.equal(same.authoritative, false);
  assert.equal(same.profile.revision, P.revision); assert.equal(canonicalJson(same.profile), canonicalJson(P));
  const diff = cap.confirmProfileDraft(cap.selectProfileAnswer(cap.createProfileDraft({ ...A, baseProfile: P }).draft, 'answers.pregnancy', 'unknown').draft, { ...A, currentProfile: P });
  assert.equal(diff.confirmationKind, 'local_unverified_revision'); assert.equal(diff.profile.revision, P.revision + 1);
  assert.equal(diff.baseSnapshot, canonicalJson(P)); assert.equal(diff.accountKey, A.accountKey); assert.equal(diff.contextGeneration, 0);
  const c = cap.confirmCheckDraft(answerAll(cap, checkDraft(cap, P), A), { ...A, currentProfile: P });
  assert.equal(c.confirmationKind, 'local_unverified_check'); assert.equal(c.authoritative, false); assert.equal(c.profileSnapshot, canonicalJson(P));
});

test(pn(19, 'B12 derselbe offene Entwurf zweimal bestätigt: rein identisches Ergebnis (gleiche draftId) – Einmaligkeit sichert der Store'), () => {
  const { cap } = make();
  const P = profileFor(cap);
  const pd = cap.selectProfileAnswer(cap.createProfileDraft({ ...A, baseProfile: P }).draft, 'answers.pregnancy', 'unknown').draft;
  const r1 = cap.confirmProfileDraft(pd, { ...A, currentProfile: P });
  const r2 = cap.confirmProfileDraft(pd, { ...A, currentProfile: P });
  assert.equal(r1.draftId, r2.draftId); assert.equal(r1.profile.revision, r2.profile.revision);
  // Der bestätigte Entwurf selbst ist nicht erneut bestätigbar.
  assert.ok(cap.confirmProfileDraft(r1.draft, { ...A, currentProfile: P }).errors.includes(K.DRAFT_NOT_OPEN));
});

// ------------------------------------------------------------------------------------------------------------------
// B13 – Zeitstempel
// ------------------------------------------------------------------------------------------------------------------

test(pn(20, 'B13 ungültige Uhr bei der Meldung: Warnung bleibt, Meldezeit null (nie openedAt), technischer Hinweis, keine Bestätigung'), () => {
  for (const bad of [NaN, -1, 9e15, 'x', () => { throw new Error('uhr'); }]) {
    const { cap, clock } = make();
    const P = profileFor(cap);
    const d = checkDraft(cap, P);
    clock.t = bad;
    const savedNow = typeof bad === 'function' ? bad : null;
    const capN = savedNow ? createSafetyCapture(CORE, { now: savedNow, newId: (() => { let n = 100; return () => `fy${++n}`; })() }) : cap;
    const a = capN.answerCheckField(d, 'emergencySigns', 'yes', A);
    assert.equal(a.ok, true);
    assert.equal(a.draft.firstYesAt, null); assert.equal(a.draft.firstYesAtStatus, 'unknown'); assert.ok(a.draft.technicalNotes.includes(K.CLOCK_INVALID));
    assert.notEqual(a.warningEvent.capturedAt, d.openedAt); assert.equal(a.warningEvent.capturedAt, null); assert.equal(a.warningEvent.capturedAtStatus, 'unknown');
    assert.equal(a.warningEvent.state.route, 'EMERGENCY_NOW');
    const r = capN.retainWarningEvent([], a.warningEvent, A);
    assert.equal(r.list[0].capturedAt, null); assert.deepEqual(r.list[0].reasonCodes, ['EMERGENCY_REPORTED']);
    clock.t = T0 + 60e3;
    const c = cap.confirmCheckDraft(answerAll(cap, a.draft, A), { ...A, currentProfile: P });
    assert.equal(c.ok, false); assert.ok(c.errors.includes(K.CLOCK_INVALID)); assert.equal(c.check, undefined);
    assert.equal(c.warningEvent.state.route, 'EMERGENCY_NOW');
  }
});

test(pn(21, 'B13 Uhr springt zurück: Meldung vor openedAt → Meldezeit unbekannt (CLOCK_INCONSISTENT); bleibt unbekannt; Bestätigung vor Entwurf unmöglich'), () => {
  const { cap, clock } = make();
  const P = profileFor(cap);
  const d = checkDraft(cap, P);
  clock.t = T0 - 3600e3;
  const a = cap.answerCheckField(d, 'urgentSigns', 'yes', A);
  assert.equal(a.draft.firstYesAt, null); assert.ok(a.draft.technicalNotes.includes(K.CLOCK_INCONSISTENT));
  clock.t = T0 + 120e3;
  const b = cap.answerCheckField(a.draft, 'emergencySigns', 'yes', A);
  assert.equal(b.draft.firstYesAt, null, 'eine spätere Uhrzeit ist nicht die Zeit der ersten Meldung');
  // Bestätigung vor der Entwurfserstellung (Uhr vor openedAt)
  const { cap: cap2, clock: c2 } = make();
  const P2 = profileFor(cap2);
  const d2 = answerAll(cap2, checkDraft(cap2, P2), A);
  c2.t = T0 - 86400e3;
  const r = cap2.confirmCheckDraft(d2, { ...A, currentProfile: P2 });
  assert.equal(r.ok, false); assert.ok(r.errors.includes(K.CLOCK_INCONSISTENT));
  // Normalfall: Meldezeit = Zeit der ersten Meldung (nicht openedAt), Bestätigung danach möglich
  const { cap: cap3, clock: c3 } = make();
  const P3 = profileFor(cap3);
  const d3 = checkDraft(cap3, P3);
  c3.t = T0 + 30e3;
  const y = cap3.answerCheckField(d3, 'urgentSigns', 'yes', A);
  assert.equal(y.draft.firstYesAt, '2026-12-12T09:00:30Z'); assert.equal(y.warningEvent.capturedAtStatus, 'clock');
  c3.t = T0 + 60e3;
  const ok = cap3.confirmCheckDraft(answerAll(cap3, y.draft, A), { ...A, currentProfile: P3 });
  assert.equal(ok.ok, true); assert.equal(ok.check.capturedAt, '2026-12-12T09:01:00Z');
});

test(pn(22, 'B13 Entwurf bei ungültiger Uhr: Erfassung akuter Meldung möglich (openedAt null + Hinweis), nie bestätigbar'), () => {
  const { cap, clock } = make();
  const P = profileFor(cap);
  clock.t = NaN;
  const r = cap.createCheckDraft({ ...A, action: 'generate', profile: P });
  assert.equal(r.ok, true); assert.equal(r.draft.openedAt, null); assert.deepEqual(r.draft.technicalNotes, [K.CLOCK_INVALID]);
  const a = cap.answerCheckField(r.draft, 'emergencySigns', 'yes', A);
  assert.equal(a.warningEvent.state.route, 'EMERGENCY_NOW'); assert.equal(a.warningEvent.capturedAt, null);
  clock.t = T0;
  const c = cap.confirmCheckDraft(answerAll(cap, a.draft, A), { ...A, currentProfile: P });
  assert.equal(c.ok, false); assert.ok(c.errors.includes(K.CLOCK_INVALID));
  clock.t = NaN;
  assert.equal(cap.createWarningDraft(A).ok, true);
  assert.deepEqual(cap.createProfileDraft({ ...A }).errors, [K.CLOCK_INVALID]);
});

// ------------------------------------------------------------------------------------------------------------------
// §12 – freiwilliger lokaler Warnentwurf
// ------------------------------------------------------------------------------------------------------------------

test(pn(23, '§12 Warnentwurf: ohne Zweck/Aktion/Profil/Session; erzeugt Ereignis über den Core; nie bestätigbar; kein Check'), () => {
  const { cap } = make();
  const w = cap.createWarningDraft(A).draft;
  assert.equal(w.kind, WARNING_DRAFT_KIND); assert.equal(w.purpose, null); assert.equal(w.boundAction, null); assert.equal(w.sessionId, null);
  assert.equal(w.bindable, false); assert.equal('profileId' in w, false);
  let d = w;
  for (const f of WF) { const r = cap.answerCheckField(d, f, f === 'emergencySigns' ? 'yes' : 'unknown', A); assert.equal(r.ok, true); d = r.draft; }
  assert.equal(d.answers.urgentSigns, 'unknown');
  const ev = cap.warningEventOf(d);
  assert.equal(ev.state.route, 'EMERGENCY_NOW'); assert.deepEqual(ev.fields, ['emergencySigns']);
  assert.equal(ev.source.check.purpose, undefined); assert.equal(ev.source.check.boundAction, undefined);
  const c = cap.confirmCheckDraft(d, { ...A, currentProfile: profileFor(cap) });
  assert.equal(c.ok, false); assert.deepEqual(c.errors, [K.WARNING_DRAFT_NOT_CONFIRMABLE]); assert.equal(c.check, undefined); assert.equal(c.warningEvent.state.route, 'EMERGENCY_NOW');
  const x = cap.cancelCheckDraft(d, A);
  assert.equal(x.ok, true); assert.equal(x.warningEvent.state.route, 'EMERGENCY_NOW');
  assert.equal(cap.setCheckWellness(w, 'sleep', 'good').ok, false);
  assert.ok(cap.checkDraftStatus(w, A).reasons.includes(K.DRAFT_INVALID));
});

test(pn(24, '§12 unknown/declined bleiben unverändert und erzeugen keine Meldung; kein Auflösungs-/Freigabe-/Sessionstart-Pfad in der API'), () => {
  const { cap } = make();
  let d = cap.createWarningDraft(A).draft;
  for (const v of ['unknown', 'declined']) {
    if (!contracts.ANSWER_VALUES.includes(v)) continue;
    const r = cap.answerCheckField(d, 'urgentSigns', v, A);
    assert.equal(r.ok, true); assert.equal(r.draft.answers.urgentSigns, v); assert.equal(r.warningEvent, null); d = r.draft;
  }
  const names = Object.keys(cap).join(' ');
  for (const w of ['resolve', 'clear', 'release', 'approve', 'startSession', 'delete']) assert.equal(names.toLowerCase().includes(w.toLowerCase()), false, w);
  assert.equal(CAPTURE_VERSION, 'azm-safety-capture-p0.1c.2.2');
});

test(pn(25, 'Bündel-Parität: gleiche Ergebnisse mit js/core und dem Browser-Bündel (B8–B13-Pfade)'), () => {
  const run = (core) => {
    const { cap, clock } = make(core);
    const P = profileFor(cap);
    const d = checkDraft(cap, P);
    clock.t = NaN;
    const a = cap.answerCheckField(d, 'emergencySigns', 'yes', A);
    clock.t = T0;
    return [a.warningEvent, cap.answerCheckField(d, 'urgentSigns', 'yes', B).errors, cap.retainWarningEvent([], a.warningEvent, A).list.map((x) => x.reasonCodes)];
  };
  assert.deepEqual(run(BUNDLE), run(CORE));
});
