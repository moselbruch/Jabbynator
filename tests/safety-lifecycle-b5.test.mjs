// P0.1b.5 – gezielte Abschlusskorrekturen B18–B20 (Store/Adapter/API). Synthetische Daten, keine realen
// Gesundheitsdaten, keine echten KI-Aufrufe, kein Netz, keine Supabase. Abdeckung im Namen: {APP} App-Module in Node
// (DOM-Attrappe), {ADAPTER} Client-/Server-Adapter, {API} echte Edge Function mit Attrappen. {SYNTH} = nur mit
// synthetischen Gettern/Proxys auslösbar (über JSON/HTTP nicht erreichbar). Oberflächenabläufe (B18, B19, B21, B22):
// tests/ui/app-b5.ui.mjs (Chromium).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import './setup/dom.mjs';
import { call, reset, anthropic, supa } from './setup/edge.mjs';
import * as A from '../js/core/server-adapter.js';
import * as CA from '../js/core/client-adapter.js';

if (typeof globalThis.Node === 'undefined') globalThis.Node = class {};
const S = await import('../js/store.js');
const SG = await import('../js/safety-gate.js');

const pn = (nr, text, cov) => `[P01B5-${String(nr).padStart(2, '0')}] ${text} {${cov}}`;
const counters = () => ({ ai: anthropic.calls.length, quotaReads: supa.usageReads, quotaWrites: supa.upserts.filter((u) => u.table === 'ai_usage').length });
const ZERO = { ai: 0, quotaReads: 0, quotaWrites: 0 };

const chk = (o = {}) => ({ schemaVersion: 3, checkId: 'fx-check', emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no', ...o });
const EM = (o = {}) => chk({ checkId: 'fx-emergency', emergencySigns: 'yes', ...o });
const UR = (o = {}) => chk({ checkId: 'fx-urgent', urgentSigns: 'yes', ...o });
const ST = (o = {}) => chk({ checkId: 'fx-stop', newPainOrAcuteIllness: 'yes', ...o });

const EXS = { bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90 }, kb: { id: 'kb', name: 'Klimmzug', type: 'reps', step: 2.5, rest: 90 },
  cx: { id: 'cx', name: 'Crosstrainer', type: 'cardio' }, nt: { id: 'nt', name: 'Ohne Typ' }, yo: { id: 'yo', name: 'Unbekannter Typ', type: 'yoga' } };
const clean = (over = {}) => ({ version: 1, setupDone: true, profile: { name: '' }, exercises: structuredClone(EXS), days: [], sessions: [], active: null,
  bodyweight: [], measures: [], supps: [], suppLog: {}, settings: {}, ...over });
const rec = (o = {}) => ({ id: 'a1', dayId: null, dayName: 'Aufzeichnung', start: 1, entries: [], supps: {}, mode: 'neutral', ...o });
const ent = (exId, sets, o = {}) => ({ id: `e-${exId}`, exId, targets: [], sets, ...o });
function fresh(over = {}) {
  S.useAccount(null);
  S.replaceState(clean(over));
  for (const k of ['safetyCheck', 'safetyWarnings', 'quarantinedSessions']) if (!(k in over)) delete S.state[k];
}
const reload = () => S.useAccount(null);
const boom = () => new Proxy({}, { get() { throw new Error('boom'); }, has() { throw new Error('boom'); }, ownKeys() { throw new Error('boom'); },
  getOwnPropertyDescriptor() { throw new Error('boom'); }, getPrototypeOf() { throw new Error('boom'); } });
/** Objekt mit einem beim Lesen werfenden Feld (nur synthetisch). */
const throwing = (base, key) => { const o = { ...base }; Object.defineProperty(o, key, { enumerable: true, get() { throw new Error('boom'); } }); return o; };
const acute = (r) => r.reasonCodes.filter((c) => ['EMERGENCY_REPORTED', 'URGENT_REPORTED', 'ACUTE_STOP'].includes(c));
const counted = () => S.state.sessions.flatMap((s) => s.entries.map((e) => ({ ex: e.exId, done: e.sets.filter((x) => x.done).map((x) => [x.w, x.r]), cardio: e.cardio ? e.cardio.done : null })));

beforeEach(() => { reset(); fresh(); });

// =================================================================================================================
// B18 Vollständiger Erhalt aller Sicherungsfelder
// =================================================================================================================
test(pn(1, 'B18: Verwerfen übernimmt alle legacy-/Quarantänefelder einschließlich …More (Session, Eintrag, Satz)', 'APP'), () => {
  S.state.active = rec({ mode: 'auto', light: 'deload', entries: [ent('bp', [{ w: 40, r: 8, up: true, done: false }, null], { targets: [8], sets: [{ w: 40, r: 8, up: true, done: false }, null] })] });
  S.normalizeActiveSession(S.state);
  const a = S.state.active; const e = a.entries[0];
  a.mode = 'auto2'; a.light = 'ready'; e.targets = [9]; e.sets[0].w = 41; e.sets[0].r = 7; e.sets.push('kaputt');
  S.normalizeActiveSession(S.state);
  for (const k of ['legacyModeMore', 'legacyLightMore']) assert.ok(a[k], k);
  for (const k of ['legacyTargetsMore', 'quarantinedSets']) assert.ok(e[k], k);
  assert.ok(e.sets[0].legacyPrefillMore);
  assert.equal(S.discardSession(a), true);
  const q = S.state.quarantinedSessions.at(-1).session;
  assert.deepEqual([q.legacyMode, q.legacyModeMore, q.legacyLight, q.legacyLightMore], ['auto', ['auto2'], 'deload', ['ready']]);
  const qe = q.entries[0];
  assert.deepEqual([qe.index, qe.legacyTargets, qe.legacyTargetsMore], [0, [8], [[9]]]);
  assert.deepEqual(qe.quarantinedSets.map((x) => x.value), [null, 'kaputt']);
  // GEÄNDERT in P0.2 (P2-05): Absonderungen/Sicherungen nennen zusätzlich die ursprüngliche Position (origIndex) und Eintrags-ID.
  assert.deepEqual(qe.sets, [{ index: 0, origIndex: 0, warm: false, legacyPrefill: { w: 40, r: 8, up: true }, legacyPrefillMore: [{ w: 41, r: 7, up: false }] }]);
});

test(pn(2, 'B18: Satzsicherungen behalten den ursprünglichen Satzindex (auch bei Aufwärmsätzen und Lücken)', 'APP'), () => {
  S.state.active = rec({ entries: [ent('bp', [{ w: 20, r: 12, warm: true, done: true, ts: 1 }, { w: null, r: null, done: false }, { w: 60, r: 6, done: false }, { w: 62, r: 5, done: false }])] });
  S.normalizeActiveSession(S.state);
  S.discardSession(S.state.active);
  assert.deepEqual(S.state.quarantinedSessions[0].session.entries[0].sets.map((x) => [x.index, x.legacyPrefill.w]), [[2, 60], [3, 62]]);
});

test(pn(3, 'B18: Direktes Verwerfen einer NICHT normalisierten Session sichert Vorgaben/Altwerte, übernimmt keine regulären Ist-Werte', 'APP'), () => {
  S.state.active = rec({ mode: 'auto', light: 'deload', entries: [ent('bp', [{ w: 77.5, r: 12, up: true, done: false }, { w: 33, r: 3, done: true, ts: 5, manual: { w: true, r: true } }, { w: 34, r: 4, done: false, manual: { w: true, r: true } }], { targets: [12, 10] })] });
  assert.equal(S.discardSession(S.state.active), true);
  const q = S.state.quarantinedSessions[0];
  assert.equal(q.reason, 'DISCARDED');
  const j = JSON.stringify(q);
  assert.deepEqual([q.session.legacyMode, q.session.legacyLight, q.session.entries[0].legacyTargets], ['auto', 'deload', [12, 10]]);
  // GEÄNDERT in P0.2 (P2-05): Absonderungen/Sicherungen nennen zusätzlich die ursprüngliche Position (origIndex) und Eintrags-ID.
  assert.deepEqual(q.session.entries[0].sets, [{ index: 0, origIndex: 0, warm: false, legacyPrefill: { w: 77.5, r: 12, up: true } }]);
  assert.equal(j.includes('"w":33') || j.includes('"w":34'), false, 'verworfene reguläre Ist-Werte nicht übernommen');
});

test(pn(4, 'B18: Vorhandene beschädigte Container (quarantinedSessions, parkedEntries, quarantined*) werden nicht stillschweigend verworfen', 'APP'), () => {
  S.state.quarantinedSessions = { alt: 'fx-alt-container' };
  S.state.active = rec({ parkedEntries: 'fx-alt-parked', quarantinedEntries: 'fx-alt-qe', entries: [null, ent('bp', [{ w: 40, r: 8, done: false }], { quarantinedSets: 'fx-alt-qs' })] });
  S.normalizeActiveSession(S.state);
  assert.deepEqual(S.state.active.quarantinedEntries[0], 'fx-alt-qe');
  S.discardSession(S.state.active);
  const j = JSON.stringify(S.state.quarantinedSessions);
  for (const t of ['fx-alt-container', 'fx-alt-parked', 'fx-alt-qe', 'fx-alt-qs']) assert.ok(j.includes(t), t);
  assert.equal(Array.isArray(S.state.quarantinedSessions), true);
  // Beenden: vorhandenes beschädigtes parkedEntries bleibt
  S.state.active = rec({ id: 'a2', parkedEntries: 'fx-alt-parked2', entries: [ent('bp', [{ w: 50, r: 5, done: true, ts: 1, manual: { w: true, r: true } }]), ent('kb', [{ w: null, r: 9, done: false }], { id: 'k2' })] });
  S.finishSession(S.state.active);
  assert.deepEqual(S.state.sessions.at(-1).parkedEntries[0], 'fx-alt-parked2');
});

test(pn(5, 'B18: Mehrfaches Normalisieren und mehrfaches Laden erzeugen keine Duplikate; Sicherungen werden nie überschrieben', 'APP'), () => {
  S.state.active = rec({ mode: 'auto', entries: [ent('bp', [{ w: 40, r: 8, done: false }, 'x'], { targets: [8] })] });
  S.normalizeActiveSession(S.state);
  const once = JSON.stringify(S.state.active);
  for (let i = 0; i < 3; i++) assert.equal(S.normalizeActiveSession(S.state), false);
  S.save({ silent: true }); reload(); reload();
  assert.equal(JSON.stringify(S.state.active), once);
  // gleicher Wert erneut → keine …More-Duplikate
  S.state.active.entries[0].sets[0].w = 40; S.state.active.entries[0].sets[0].r = 8; S.normalizeActiveSession(S.state);
  assert.equal(S.state.active.entries[0].sets[0].legacyPrefillMore, undefined);
});

test(pn(6, 'B18: Datenerhalt nach Verwerfen + Speichern + Neuladen (inkl. …More)', 'APP'), () => {
  S.state.active = rec({ entries: [ent('bp', [{ w: 40, r: 8, done: false }], { targets: [8] })] });
  S.normalizeActiveSession(S.state);
  const e = S.state.active.entries[0]; e.sets[0].w = 44; e.sets[0].r = 4; e.targets = [6];
  S.normalizeActiveSession(S.state);
  S.discardSession(S.state.active); S.save({ silent: true }); reload();
  const qe = S.state.quarantinedSessions[0].session.entries[0];
  assert.deepEqual([qe.sets[0].legacyPrefill.w, qe.sets[0].legacyPrefillMore[0].w, qe.legacyTargets, qe.legacyTargetsMore], [40, 44, [8], [[6]]]);
  assert.equal(S.state.sessions.length, 0, 'nichts als Training gezählt');
});

test(pn(7, 'B18: Gesicherte Vorgaben werden nie reaktiviert (kein Rückfluss in aktive Session, Verlauf oder Plan)', 'APP'), () => {
  S.state.active = rec({ entries: [ent('bp', [{ w: 99, r: 9, done: false }], { targets: [9] })] });
  S.discardSession(S.state.active);
  const s = S.startRecording();
  s.entries.push(S.newEntry('bp', [12]));
  assert.deepEqual(s.entries[0].sets.map((x) => x.w), s.entries[0].sets.map(() => null));
  assert.equal(JSON.stringify(S.state.sessions).includes('99'), false);
  assert.equal(JSON.stringify(S.history('bp')).includes('99'), false);
});

test(pn(8, 'B18: Verwerfen mit unlesbarer Sicherung parkt die Session vollständig statt zu verlieren {SYNTH}', 'APP'), () => {
  const e = ent('bp', [{ w: 40, r: 8, done: false }], { targets: [8] });
  S.state.active = rec({ entries: [e] });
  S.normalizeActiveSession(S.state);
  // nicht aufzählbar: JSON.stringify (Speichern) überspringt es, das Lesen der Sicherungen wirft
  Object.defineProperty(e, 'legacyTargets', { enumerable: false, configurable: true, get() { throw new Error('boom'); } });
  assert.equal(S.discardSession(S.state.active), true);
  assert.equal(S.state.quarantinedSessions.at(-1).reason, 'DISCARDED_UNREADABLE');
  assert.equal(S.state.quarantinedSessions.at(-1).session.id, 'a1');
});

// =================================================================================================================
// B19 Gültige bestätigte Ist-Werte
// =================================================================================================================
const finishWith = (entries) => { S.state.active = rec({ entries }); return S.finishSession(S.state.active); };
/** Einzig verbliebener (geparkter) Eintrag einer Session ohne gültige Einträge. */
const parked = () => S.state.quarantinedSessions[0].session.parkedEntries[0];

test(pn(9, 'B19: Gewichtssatz done:true mit w:null, r:null → abgesondert, nicht gezählt, vollständig gesichert', 'APP'), () => {
  finishWith([ent('bp', [{ w: null, r: null, done: true, ts: 3 }])]);
  assert.deepEqual(counted(), []);
  const q = parked().quarantinedSets[0];
  // GEÄNDERT in P0.2 (P2-05): Absonderungen/Sicherungen nennen zusätzlich die ursprüngliche Position (origIndex) und Eintrags-ID.
  assert.deepEqual(q, { index: 0, origIndex: 0, entryId: 'e-bp', reason: 'SET_DONE_INCOMPLETE', value: { w: null, r: null, done: true, ts: 3 } });
});

test(pn(10, 'B19: Gewichtssatz done:true ohne Gewicht (Feld fehlt) bzw. ohne Wdh. → abgesondert', 'APP'), () => {
  finishWith([ent('bp', [{ r: 8, done: true }, { w: 50, done: true }])]);
  assert.deepEqual(counted(), []);
  assert.deepEqual(parked().quarantinedSets.map((x) => x.value), [{ w: 50, done: true }, { r: 8, done: true }]);
});

test(pn(11, 'B19: Wiederholungssatz done:true ohne Wdh. → abgesondert; mit Wdh. und ohne Gewicht gültig', 'APP'), () => {
  finishWith([ent('kb', [{ w: null, done: true }, { w: null, r: 10, done: true, ts: 1 }])]);
  assert.deepEqual(counted(), [{ ex: 'kb', done: [[null, 10]], cardio: null }]);
  assert.deepEqual(S.state.sessions[0].entries[0].quarantinedSets[0].reason, 'SET_DONE_INCOMPLETE');
});

test(pn(12, 'B19: Cardio done:true mit min:null bzw. ohne Minuten → abgesondert, neutrales Cardio, nicht gezählt; Puls bleibt optional', 'APP'), () => {
  finishWith([ent('cx', [], { cardio: { min: null, device: 'Rad', hr: 120, done: true } }), ent('cx', [], { id: 'c2', cardio: { device: 'Rad', done: true } })]);
  assert.deepEqual(counted(), []);
  fresh();
  finishWith([ent('cx', [], { cardio: { min: 30, device: 'Rad', hr: null, done: true } })]);
  assert.deepEqual(counted(), [{ ex: 'cx', done: [], cardio: true }]);
});

test(pn(13, 'B19: Cardio-Daten an einer Nicht-Cardio-Übung → abgesondert, zählen nie als Training', 'APP'), () => {
  finishWith([ent('bp', [], { cardio: { min: 20, device: 'Rad', hr: null, done: true } })]);
  assert.deepEqual(counted(), []);
  assert.deepEqual(parked().quarantinedCardio, [{ min: 20, device: 'Rad', hr: null, done: true }]);
});

test(pn(14, 'B19: Übungsdefinition ohne bzw. mit unbekanntem Typ → Eintrag abgesondert (kein erfundener Typ)', 'APP'), () => {
  finishWith([ent('nt', [{ w: 10, r: 10, done: true }]), ent('yo', [{ w: 10, r: 10, done: true }], { id: 'y' })]);
  assert.deepEqual(counted(), []);
  const q = S.state.quarantinedSessions[0].session.quarantinedEntries;
  assert.deepEqual(q.map((x) => x.reason), ['EXERCISE_TYPE_INVALID', 'EXERCISE_TYPE_INVALID']);
  assert.equal(S.state.exercises.nt.type, undefined, 'Definition unverändert');
});

test(pn(15, 'B19: Gültige und beschädigte bestätigte Sätze in derselben Session – gültige (auch 0 kg) byte-identisch erhalten', 'APP'), () => {
  const good0 = { w: 0, r: 12, done: true, ts: 1, manual: { w: true, r: true } };
  const good60 = { w: 60, r: 5, done: true, ts: 2 };
  finishWith([ent('bp', [structuredClone(good0), { w: null, r: 8, done: true }, structuredClone(good60)])]);
  assert.deepEqual(S.state.sessions[0].entries[0].sets, [good0, good60]);
  assert.equal(S.state.sessions[0].entries[0].quarantinedSets.length, 1);
});

test(pn(16, 'B19: Offene Eingaben dürfen unvollständig sein (keine Absonderung, keine Ersatzwerte)', 'APP'), () => {
  S.state.active = rec({ entries: [ent('bp', [{ w: 40, r: null, done: false, manual: { w: true } }, { w: null, r: 8, done: false, manual: { r: true } }]), ent('cx', [], { id: 'c', cardio: { min: null, device: 'Rad', hr: null, done: false } })] });
  S.normalizeActiveSession(S.state);
  assert.deepEqual(S.state.active.entries[0].sets.map((x) => [x.w, x.r]), [[40, null], [null, 8]]);
  assert.equal(S.state.active.entries[0].quarantinedSets, undefined);
  assert.equal(S.state.active.entries[1].quarantinedCardio, undefined);
});

test(pn(17, 'B19: Prüfung unmittelbar vor dem Abschluss – unabhängig von vorherigem Rendering (direkter Aufruf ohne Anzeige)', 'APP'), () => {
  S.state.active = rec({ entries: [ent('bp', [{ w: 50, r: 5, done: true, ts: 1 }])] });
  S.normalizeActiveSession(S.state); // wie nach einer Anzeige
  S.state.active.entries[0].sets.push({ w: null, r: null, done: true }); // danach eingetroffen, nie angezeigt
  S.finishSession(S.state.active);
  assert.deepEqual(counted(), [{ ex: 'bp', done: [[50, 5]], cardio: null }]);
});

test(pn(18, 'B19: Scheitert die Prüfung vor dem Abschluss, wird nicht ausgewertet – Session bleibt aktiv, nichts gezählt {SYNTH}', 'APP'), () => {
  S.state.active = rec({ entries: [ent('bp', [{ w: 50, r: 5, done: true, ts: 1 }])] });
  const e = S.state.active.entries[0];
  Object.defineProperty(e, 'neutral', { configurable: true, get() { return false; }, set() { throw new Error('boom'); } });
  const s = S.state.active;
  assert.equal(S.finishSession(s), null);
  assert.equal(S.state.active, s); assert.equal(S.state.sessions.length, 0);
});

// =================================================================================================================
// B20 Warnquellen unabhängig und fehlertolerant auswerten
// =================================================================================================================
const ev = (p) => CA.evaluateClientAction(p);
const base = { entryPoint: 'store.prefill', nowMs: Date.UTC(2026, 11, 11) };

test(pn(19, 'B20: Lesbarer Notfall in check, Ausnahme bei warningSources → Notfall {SYNTH}', 'ADAPTER'), () => {
  const r = ev(throwing({ ...base, check: EM() }, 'warningSources'));
  assert.equal(r.route, 'EMERGENCY_NOW'); assert.equal(r.display.kind, 'EMERGENCY_NOW'); assert.ok(r.reasonCodes.includes('CORE_INTERNAL_ERROR')); assert.equal(r.allowed, false);
});

test(pn(20, 'B20: Lesbarer Notfall in warningSources, Ausnahme bei retainedWarnings → Notfall (vorher verloren) {SYNTH}', 'ADAPTER'), () => {
  const r = ev(throwing({ ...base, warningSources: [EM()] }, 'retainedWarnings'));
  assert.equal(r.route, 'EMERGENCY_NOW'); assert.deepEqual(acute(r), ['EMERGENCY_REPORTED']); assert.ok(r.detailCodes.includes('LOCAL_WARNING_SOURCE_UNREADABLE'));
  // Einzelne Quelle in warningSources beim Lesen werfend (Index-Getter), vor bzw. nach der lesbaren Notfallquelle:
  // bereits gelesene Codes bleiben, der Fehler wird technisch vermerkt.
  const after = [EM()]; Object.defineProperty(after, 1, { enumerable: true, configurable: true, get() { throw new Error('boom'); } });
  const before = []; Object.defineProperty(before, 0, { enumerable: true, configurable: true, writable: true, value: null });
  Object.defineProperty(before, 0, { get() { throw new Error('boom'); } }); before[1] = EM();
  for (const ws of [after, before]) {
    const r2 = ev({ ...base, warningSources: ws });
    assert.equal(r2.route, 'EMERGENCY_NOW'); assert.deepEqual(acute(r2), ['EMERGENCY_REPORTED']); assert.equal(r2.allowed, false);
    assert.ok(r2.reasonCodes.includes('CORE_INTERNAL_ERROR')); assert.ok(r2.detailCodes.includes('LOCAL_WARNING_SOURCE_UNREADABLE'));
    assert.deepEqual(CA.combinedWarningCodes(ws), ['EMERGENCY_REPORTED']);
  }
});

test(pn(21, 'B20: Lesbarer Notfall in retainedWarnings, Ausnahme bei check → Notfall (vorher technische Anzeige) {SYNTH}', 'ADAPTER'), () => {
  const r = ev(throwing({ ...base, retainedWarnings: [{ reasonCodes: ['EMERGENCY_REPORTED'] }] }, 'check'));
  assert.equal(r.route, 'EMERGENCY_NOW'); assert.equal(r.display.kind, 'EMERGENCY_NOW');
});

test(pn(22, 'B20: Lesbare Warnung, Ausnahme beim Lesen von entryPoint bzw. weiteren Metadaten → Warnung hat Vorrang {SYNTH}', 'ADAPTER'), () => {
  for (const key of ['entryPoint', 'nowMs', 'profile', 'sessionId']) {
    const r = ev(throwing({ ...base, check: UR() }, key));
    assert.equal(r.route, 'URGENT_MEDICAL', key); assert.equal(r.allowed, false); assert.ok(r.reasonCodes.includes('CORE_INTERNAL_ERROR'), key);
  }
  // Gesamtes Eingabeobjekt unlesbar: technische Sperre (kein erfundener Notfall)
  const r = ev(boom());
  assert.equal(r.display.kind, 'TECHNICAL'); assert.deepEqual(acute(r), []); assert.equal(r.emergency, null);
});

test(pn(23, 'B20: Mehrere Warnstufen + technischer Fehler → höchste lesbare Stufe; keine Stufe geht verloren {SYNTH}', 'ADAPTER'), () => {
  const r = ev(throwing({ ...base, check: ST(), warningSources: [UR()] }, 'retainedWarnings'));
  assert.equal(r.route, 'URGENT_MEDICAL'); assert.deepEqual(acute(r).sort(), ['ACUTE_STOP', 'URGENT_REPORTED']);
  const r2 = ev({ ...base, check: ST(), warningSources: [throwing(chk(), 'emergencySigns'), EM()], retainedWarnings: [{ reasonCodes: ['URGENT_REPORTED'] }] });
  assert.equal(r2.route, 'EMERGENCY_NOW'); assert.deepEqual(acute(r2).sort(), ['ACUTE_STOP', 'EMERGENCY_REPORTED', 'URGENT_REPORTED']);
});

test(pn(24, 'B20: Technischer Fehler ohne lesbare akute Meldung → technische Sperre (kein Notfall erfunden, nicht „nein“)', 'ADAPTER'), () => {
  const synth = ev(throwing({ ...base, check: chk() }, 'warningSources'));
  assert.equal(synth.display.kind, 'TECHNICAL'); assert.equal(synth.emergency, null); assert.ok(synth.reasonCodes.includes('CORE_INTERNAL_ERROR'));
  // per JSON möglich: beschädigter Aufbewahrungseintrag (keine Code-Liste) ist kein bestätigtes „nein“
  for (const bad of [['kaputt'], [{ reasonCodes: 'x' }], { kein: 'array' }]) {
    const r = ev({ ...base, check: chk(), retainedWarnings: bad });
    assert.equal(r.display.kind, 'TECHNICAL', JSON.stringify(bad)); assert.ok(r.detailCodes.includes('LOCAL_WARNING_SOURCE_UNREADABLE'));
  }
  // einzelne Quelle, deren Auswertung wirft (Quelle insgesamt unlesbar), ohne lesbare akute Meldung
  const src = ev({ ...base, check: chk(), warningSources: [boom()] });
  assert.equal(src.display.kind, 'TECHNICAL'); assert.ok(src.detailCodes.includes('LOCAL_WARNING_SOURCE_UNREADABLE'));
  // einzelnes unlesbares Warnfeld eines sonst lesbaren Checks: Core-Semantik „unklar“ (CHECK_WARNING_UNCLEAR →
  // Klärungsbedarf), nie „nein“ und nie ein erfundener Notfall
  const fld = ev({ ...base, check: throwing(chk(), 'emergencySigns') });
  assert.ok(fld.reasonCodes.includes('CHECK_WARNING_UNCLEAR')); assert.equal(fld.route, 'NEEDS_CLARIFICATION'); assert.equal(fld.reasonCodes.includes('EMERGENCY_REPORTED'), false);
  // Kontrolle: lesbare, leere Quellen bleiben ohne technischen Fehler
  const ok = ev({ ...base, check: chk(), warningSources: [], retainedWarnings: [] });
  assert.equal(ok.reasonCodes.includes('CORE_INTERNAL_ERROR'), false);
});

test(pn(25, 'B20: gate() meldet unlesbare Zustandsquellen als technischen Fehler; lesbare Notfallquelle bleibt {SYNTH}', 'APP'), () => {
  S.state.active = rec();
  Object.defineProperty(S.state.active, 'safetyCheck', { configurable: true, get() { throw new Error('boom'); } });
  let g = SG.gate(S.state, 'store.prefill');
  assert.equal(g.display.kind, 'TECHNICAL'); assert.ok(g.reasonCodes.includes('CORE_INTERNAL_ERROR')); assert.equal(SG.released(g), false);
  S.state.safetyCheck = EM();
  g = SG.gate(S.state, 'store.prefill');
  assert.equal(g.route, 'EMERGENCY_NOW');
  assert.equal(SG.currentNotice(S.state).kind, 'EMERGENCY_NOW');
  delete S.state.active;
});

test(pn(26, 'B20: Fehler beim Zusammenführen zweier Warnlisten verliert keine lesbaren Einträge {SYNTH}', 'ADAPTER'), () => {
  const prev = [{ kind: 'local_unverified_warning', source: 'global', checkId: 'p', reasonCodes: ['EMERGENCY_REPORTED'] }];
  const cur = [{ kind: 'local_unverified_warning', source: 'active', checkId: 'c', reasonCodes: ['URGENT_REPORTED'] }];
  const badCur = new Proxy([], { get(t, k) { if (k === 'length') throw new Error('boom'); return t[k]; } });
  assert.deepEqual(CA.retainedWarningCodes(SG.mergeRetainedWarnings(prev, badCur, 1)), ['EMERGENCY_REPORTED']);
  assert.deepEqual(CA.retainedWarningCodes(SG.mergeRetainedWarnings(badCur, cur, 1)), ['URGENT_REPORTED']);
  // unlesbare Liste bleibt als Platzhalter (technischer Fehler) statt still zu verschwinden
  const m = CA.mergeRetainedWarnings(new Proxy([], { getPrototypeOf() { throw new Error('boom'); }, get() { throw new Error('boom'); } }), cur, 1);
  assert.ok(m.some((x) => x && x.unreadable === true)); assert.deepEqual(CA.retainedWarningCodes(m), ['URGENT_REPORTED']);
  assert.equal(ev({ ...base, check: chk(), retainedWarnings: m }).route, 'URGENT_MEDICAL');
  // vollständig unlesbare Liste (widerrufener Proxy: schon Array.isArray wirft)
  const rv = Proxy.revocable([], {}); rv.revoke();
  const m2 = CA.mergeRetainedWarnings(rv.proxy, cur, 1);
  assert.ok(m2.some((x) => x && x.unreadable === true)); assert.deepEqual(CA.retainedWarningCodes(m2), ['URGENT_REPORTED']);
});

test(pn(27, 'B20: Wiederholte Übernahme einer bereits komprimierten Liste: stabil, alle Codes, keine Auflösung', 'ADAPTER'), () => {
  const mk = (i, c) => ({ kind: 'local_unverified_warning', authoritative: false, medicalClearance: false, source: 'global', checkId: `p${i}`, capturedAt: null, reasonCodes: [c], retainedAt: null });
  let l = CA.mergeRetainedWarnings([mk(0, 'EMERGENCY_REPORTED'), ...Array.from({ length: 70 }, (_, i) => mk(i + 1, 'ACUTE_STOP'))], [], 1);
  const first = JSON.stringify(l);
  for (let k = 0; k < 4; k++) l = CA.mergeRetainedWarnings(l, structuredClone(l), 2 + k);
  assert.equal(l.length, CA.RETAINED_WARNINGS_MAX); assert.equal(JSON.stringify(l), first);
  assert.deepEqual(CA.retainedWarningCodes([...l, { reasonCodes: ['EMERGENCY_REPORTED'], resolved: true }]), ['EMERGENCY_REPORTED', 'ACUTE_STOP'].sort((a, b) => (a === 'EMERGENCY_REPORTED' ? -1 : 1)));
});

test(pn(28, 'B20 Server: lesbare Warnung auf oberster Ebene bei beschädigtem check → 422 mit technischem Vermerk {SYNTH}', 'ADAPTER'), () => {
  const r = A.acuteWarningBlock(throwing({ emergencySigns: 'yes' }, 'check'), 'nutrition', 'nutrition_meal', []);
  assert.equal(r.status, 422); assert.equal(r.response.code, 'EMERGENCY_REPORTED'); assert.ok(r.response.safety.detailCodes.includes('WARNING_CHECK_EXCEPTION'));
  assert.deepEqual(A.blockViolations(r.status, r.response), []);
});

test(pn(29, 'B20 Server: lesbarer check bei beschädigtem Warnfeld der obersten Ebene → Warnung des checks hat Vorrang {SYNTH}', 'ADAPTER'), () => {
  const r = A.acuteWarningBlock(throwing({ check: UR() }, 'emergencySigns'), 'nutrition', 'nutrition_meal', []);
  assert.equal(r.status, 422); assert.equal(r.response.code, 'URGENT_REPORTED'); assert.deepEqual(A.blockViolations(r.status, r.response), []);
  // weitere Felder der obersten Ebene werden trotz eines werfenden Feldes gelesen
  const r2 = A.acuteWarningBlock(throwing({ urgentSigns: 'yes' }, 'emergencySigns'), 'nutrition', 'nutrition_meal', []);
  assert.equal(r2.response.code, 'URGENT_REPORTED');
});

test(pn(30, 'B20 Server: nur Ausnahme, keine lesbare akute Meldung → technische Sperre 503 (vorher null = weiter zu Tageslimit/KI) {SYNTH}', 'ADAPTER'), () => {
  for (const body of [throwing({ kind: 'meal' }, 'check'), { kind: 'meal', check: boom() }, throwing({ kind: 'meal' }, 'newPainOrAcuteIllness')]) {
    for (const g of [A.nutritionWarningBlock(body, 'meal'), A.nutritionWarningBlock(body, 'recipe'), A.acuteWarningBlock(body, 'unknown', 'unknown_kind', [])]) {
      assert.equal(g.status, 503); assert.equal(g.allowed, false); assert.equal(g.response.code, 'CORE_INTERNAL_ERROR'); assert.equal(g.response.safety.emergency, null);
      assert.deepEqual(A.blockViolations(g.status, g.response), []);
    }
  }
  assert.deepEqual(A.knownCurrentWarnings({ check: boom() }), []);
});

test(pn(31, 'B20 API (JSON/HTTP erreichbar): Warnungen auf oberster Ebene und im check gemeinsam, höchste hat Vorrang; null KI, null Tageslimit', 'API'), async () => {
  const meal = () => ({ kind: 'meal', version: 2, profile: { sex: 'm', age: 30, height: 180, weight: 80, activity: 'sitting', sessions: 3, goal: 'keep' },
    safety: { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true }, foodAllergy: false, answers: { mealsPerDay: 3 } });
  const cases = [[{ ...meal(), urgentSigns: 'yes', check: ST() }, 'URGENT_REPORTED'], [{ ...meal(), newPainOrAcuteIllness: 'yes', check: EM() }, 'EMERGENCY_REPORTED'],
    [{ kind: 'recipe', items: [{ name: 'Reis', grams: 100 }], emergencySigns: 'yes', check: 'kaputt' }, 'EMERGENCY_REPORTED'], [{ kind: 'quatsch', check: UR(), newPainOrAcuteIllness: 'yes' }, 'URGENT_REPORTED']];
  for (const [body, code] of cases) {
    reset();
    const r = await call(body);
    assert.equal(r.status, 422, code); assert.equal(r.json.code, code); assert.deepEqual(counters(), ZERO, code);
  }
});

test(pn(32, 'B20 API: Trainingsanfrage mit akuter Warnung und beschädigten Feldern (JSON) → Sperre vor Tageslimit, null KI', 'API'), async () => {
  for (const body of [{ version: 3, check: EM(), profile: 'kaputt' }, { version: 3, check: { ...UR(), emergencySigns: { a: 1 } } }, { check: ST(), profile: null }]) {
    reset();
    const r = await call({ kind: 'training', ...body });
    assert.equal(r.json.safety.blocked, true); assert.ok(r.status >= 400); assert.deepEqual(counters(), ZERO, JSON.stringify(body));
    assert.deepEqual(A.blockViolations(r.status, r.json), []);
  }
});

test(pn(33, 'B20/S40b: Lesbare Notfallquelle in warningSources, DANACH eine Quelle als werfender Proxy → Notfall bleibt, technischer Fehler vermerkt, keine Freigabe {SYNTH}', 'ADAPTER'), () => {
  // P0.1c.1: schließt die in P0.1b.5 dokumentierte synthetische Lücke S40b (Quelle selbst unlesbar, nicht ihr Index).
  for (const ws of [[EM(), boom()], [EM(), boom(), boom()], [boom(), EM(), boom()]]) {
    const r = ev({ ...base, warningSources: ws });
    assert.equal(r.allowed, false);
    assert.equal(r.route, 'EMERGENCY_NOW'); assert.equal(r.display.kind, 'EMERGENCY_NOW');
    assert.deepEqual(acute(r), ['EMERGENCY_REPORTED']);
    assert.ok(r.reasonCodes.includes('CORE_INTERNAL_ERROR')); assert.ok(r.detailCodes.includes('LOCAL_WARNING_SOURCE_UNREADABLE'));
    assert.deepEqual(CA.combinedWarningCodes(ws), ['EMERGENCY_REPORTED']);
  }
});
