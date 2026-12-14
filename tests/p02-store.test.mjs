// P0.2 – Speicherintegrität im Browser-Store: Merge (Warnungen/Absonderungen), Positionszuordnung, Alles-oder-nichts-
// Normalisierung, Begrenzung, Übersicht/Export, Serverwarnungen. Synthetische Daten.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import './setup/dom.mjs';

if (typeof globalThis.Node === 'undefined') globalThis.Node = class {};
const S = await import('../js/store.js');

const EXS = { bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90 } };
const clean = (over = {}) => ({ version: 1, setupDone: true, profile: { name: '' }, exercises: structuredClone(EXS), days: [], sessions: [], active: null,
  bodyweight: [], measures: [], supps: [], suppLog: {}, settings: {}, ...over });
const rec = (o = {}) => ({ id: 'a1', dayId: null, dayName: 'Aufzeichnung', start: 1, entries: [], supps: {}, mode: 'neutral', ...o });
const W = (id, codes = ['ACUTE_STOP']) => ({ kind: 'local_unverified_warning', authoritative: false, medicalClearance: false, source: 'active.safetyCheck', checkId: id, capturedAt: '2026-12-13T09:00:00Z', reasonCodes: codes, retainedAt: '2026-12-13T09:00:00Z' });
function fresh(over = {}) { S.useAccount(null); S.replaceState(clean(over)); for (const k of ['safetyCheck', 'safetyWarnings', 'quarantinedSessions']) if (!(k in over)) delete S.state[k]; }
beforeEach(() => fresh());

test('P02-ST01 merge vereinigt Warnungen beider Stände, unabhängig davon, welcher neuer ist (P2-02)', () => {
  const a = clean({ updatedAt: 10, safetyWarnings: [W('a')] }), b = clean({ updatedAt: 20, safetyWarnings: [W('b', ['SAFETY_CHANGED'])] });
  for (const m of [S.merge(a, b), S.merge(b, a)]) assert.deepEqual(m.safetyWarnings.map((x) => x.checkId).sort(), ['a', 'b']);
  assert.equal(S.merge(S.merge(a, b), b).safetyWarnings.length, 2, 'idempotent');
  assert.equal(S.merge(clean({ updatedAt: 5 }), clean({ updatedAt: 9 })).safetyWarnings, undefined, 'kein Feld erfunden');
});

test('P02-ST02 merge: abgesonderte Sessions vereinigt; laufende Session des älteren Stands geht nicht verloren (P2-04)', () => {
  const q1 = { reason: 'DISCARDED', parkedAt: 1, session: { id: 'q1' } }, q2 = { reason: 'DISCARDED', parkedAt: 2, session: { id: 'q2' } };
  const act = rec({ id: 'run', entries: [{ id: 'e', exId: 'bp', targets: [], sets: [{ w: 50, r: 5, done: true }] }] });
  const older = clean({ updatedAt: 10, quarantinedSessions: [q1], active: act }), newer = clean({ updatedAt: 20, quarantinedSessions: [q1, q2], active: null });
  const m = S.merge(older, newer);
  assert.equal(m.active, null);
  assert.deepEqual(m.quarantinedSessions.map((x) => x.reason), ['DISCARDED', 'DISCARDED', 'MERGE_SUPERSEDED_ACTIVE']);
  assert.equal(m.quarantinedSessions[2].session.entries[0].sets[0].w, 50);
  assert.equal(m.sessions.length, 0, 'nie als Training gezählt');
  // wiederholte Merges mit weiterlaufender Session: je Session-ID nur ein (jüngster) Abzug
  const act2 = structuredClone(act); act2.entries[0].sets.push({ w: 55, r: 5, done: true });
  const m2 = S.merge(clean({ updatedAt: 15, active: act2 }), m);
  assert.equal(m2.quarantinedSessions.filter((x) => x.reason === 'MERGE_SUPERSEDED_ACTIVE').length, 1);
  assert.equal(m2.quarantinedSessions.find((x) => x.reason === 'MERGE_SUPERSEDED_ACTIVE').session.entries[0].sets.length, 2);
  // abgeschlossene Session (im Verlauf) wird nicht zusätzlich abgesondert
  const fin = clean({ updatedAt: 30, sessions: [{ ...act, end: 2 }] });
  assert.equal(S.merge(older, fin).quarantinedSessions.filter((x) => x.reason === 'MERGE_SUPERSEDED_ACTIVE').length, 0);
});

test('P02-ST03 ursprüngliche Position bleibt über mehrere Absonderungsläufe nachvollziehbar (P2-05)', () => {
  S.state.active = rec({ entries: [{ id: 'e', exId: 'bp', targets: [], sets: [{ w: 1, r: 1, done: false }, null, { w: 2, r: 2, done: false }, { w: 3, r: 3, done: false }] }] });
  S.normalizeActiveSession(S.state);
  const e = S.state.active.entries[0];
  assert.deepEqual(e.quarantinedSets.map((x) => [x.index, x.origIndex]), [[1, 1]]);
  e.sets[2] = 'später kaputt'; // ursprünglich Position 3, jetzt Position 2
  S.normalizeActiveSession(S.state);
  assert.deepEqual(e.quarantinedSets.map((x) => [x.index, x.origIndex]), [[1, 1], [2, 3]]);
  assert.ok(e.sets.every((x) => x.origIndex === undefined), 'Sätze selbst bleiben unverändert');
  // Altdaten ohne origIndex: index galt damals
  S.state.active = rec({ quarantinedEntries: [{ index: 0, reason: 'ENTRY_INVALID', value: null }], entries: [{ id: 'k', exId: 'bp', targets: [], sets: [] }, 7] });
  S.normalizeActiveSession(S.state);
  assert.deepEqual(S.state.active.quarantinedEntries.map((x) => x.origIndex), [undefined, 2]);
});

test('P02-ST04 Normalisierung alles oder nichts: Fehler mittendrin → Session unverändert, Identität bleibt (P2-07)', () => {
  const s = rec({ mode: 'auto', light: 'x', entries: [{ id: 'e', exId: 'bp', targets: [5], sets: [{ w: 9, r: 9, done: false }] }] });
  // zweiter Satz wirft beim Lesen von w (synthetisch) – erst nachdem mode/light/targets schon behandelt wären
  const bad = { r: 1, done: false }; Object.defineProperty(bad, 'w', { enumerable: true, get() { throw new Error('boom'); } });
  S.state.active = s;
  const before = JSON.stringify({ ...s, entries: [{ ...s.entries[0], sets: [{ w: 9, r: 9, done: false }] }] });
  s.entries[0].sets.push(bad);
  assert.throws(() => S.normalizeActiveSession(S.state));
  assert.equal(S.state.active, s, 'gleiches Objekt');
  assert.equal(s.mode, 'auto'); assert.equal(s.light, 'x'); assert.deepEqual(s.entries[0].targets, [5]);
  assert.equal(JSON.stringify({ ...s, entries: [{ ...s.entries[0], sets: [s.entries[0].sets[0]] }] }), before);
  assert.equal(S.finishSession(), null, 'Abschluss bricht ab, Session bleibt aktiv'); assert.equal(S.state.active, s);
});

test('P02-ST04b Abbild gelingt, Fehler erst mitten in der Behandlung → Rücksetzung auf das Abbild', () => {
  const s = rec({ mode: 'auto', light: 'deload', entries: [{ id: 'e', exId: 'boom', targets: [5], sets: [] }] });
  const exs = structuredClone(EXS); Object.defineProperty(exs, 'boom', { enumerable: true, get() { throw new Error('boom'); } });
  S.state.exercises = exs; S.state.active = s;
  const before = JSON.stringify(s);
  assert.throws(() => S.normalizeActiveSession(S.state), /boom/);
  assert.equal(S.state.active, s); assert.equal(JSON.stringify(s), before, 'mode/light/targets unverändert');
});

test('P02-ST05 Begrenzung abgesonderter Sessions mit Sammeleintrag, Warnungen unberührt (P2-08)', () => {
  const many = Array.from({ length: S.QUARANTINE_MAX + 5 }, (_, i) => ({ reason: i % 2 ? 'DISCARDED' : 'FINISHED_WITHOUT_ENTRIES', parkedAt: 1000 + i, session: { id: `s${i}` } }));
  const c = S.capQuarantine(many);
  assert.equal(c.length, S.QUARANTINE_MAX);
  assert.deepEqual([c[0].reason, c[0].count, c[0].reasons, c[0].from, c[0].to], ['COLLAPSED', 6, ['DISCARDED', 'FINISHED_WITHOUT_ENTRIES'], 1000, 1005]);
  const c2 = S.capQuarantine([...c, { reason: 'DISCARDED', parkedAt: 5000, session: {} }]);
  assert.equal(c2.length, S.QUARANTINE_MAX); assert.equal(c2[0].count, 7, 'Sammeleintrag wird fortgeschrieben');
  assert.equal(S.capQuarantine([1, 2]).length, 2);
  fresh({ quarantinedSessions: c, safetyWarnings: [W('x')] });
  S.state.active = rec({ entries: [{ id: 'e', exId: 'bp', targets: [7], sets: [] }] });
  S.discardSession();
  assert.equal(S.state.quarantinedSessions.length, S.QUARANTINE_MAX); assert.equal(S.state.safetyWarnings.length, 1);
});

test('P02-ST06 DISCARDED_UNREADABLE ist gekennzeichnet; Übersicht und Export (P2-06/P2-09)', () => {
  fresh({ quarantinedSessions: [{ reason: 'COLLAPSED', count: 4, parkedAt: 1 }, 'kaputt'] });
  const act = rec({ entries: [{ id: 'e', exId: 'bp', targets: [], sets: [{ w: 1, r: 1, done: true }] }] });
  // synthetisch: Feld zunächst unlesbar (Abbild, Sicherungsprüfung, Sicherungsauszug), danach lesbar (Speichern)
  let reads = 0;
  Object.defineProperty(act, 'legacyMode', { enumerable: true, configurable: true, get() { if (++reads <= 3) throw new Error('boom'); return 'auto'; } });
  S.state.active = act;
  S.discardSession();
  const last = S.state.quarantinedSessions.at(-1);
  assert.equal(last.reason, 'DISCARDED_UNREADABLE'); assert.equal(last.containsDiscardedValues, true);
  const sum = S.quarantineSummary(S.state);
  assert.equal(sum.ok, true); assert.equal(sum.sessions, 6);
  assert.deepEqual(sum.items.map((x) => x.reason), ['COLLAPSED', 'UNREADABLE', 'DISCARDED_UNREADABLE']);
  assert.equal(sum.items[2].containsDiscardedValues, true);
  const ex = JSON.parse(S.quarantineExport(S.state));
  assert.equal(ex.format, 'azm-quarantine-1'); assert.equal(ex.quarantinedSessions.length, 3);
  assert.equal(S.quarantineSummary(null).sessions, 0);
});

test('P02-ST07 Serverwarnungen nur hinzufügen, idempotent, Speicherung', () => {
  fresh({ safetyWarnings: [W('lokal')] });
  const srv = [{ ...W('srv-1'), source: 'server', retainedAt: null }];
  assert.equal(S.addServerWarnings(srv), true);
  assert.equal(S.addServerWarnings(srv), false, 'idempotent');
  assert.equal(S.addServerWarnings([]), false);
  const ids = S.state.safetyWarnings.map((x) => x.checkId);
  assert.ok(ids.includes('lokal') && ids.includes('srv-1')); assert.equal(ids.filter((x) => x === 'srv-1').length, 1);
  assert.ok(localStorage.getItem('jabbynator.v1').includes('srv-1'));
});

test('P02-ST08 Backup-Import setzt neuere Sicherheitsangaben nicht zurück (P2-12)', () => {
  fresh({ aiPlanAnswers: { sex: 'f', pains: ['knee'], goal: 'muskel' }, nutrition: { profile: { age: 40, at: 2000, safety: { pregnancy: 'pregnant' }, weight: 70 }, log: [{ id: 'l1', ts: 1 }], favorites: [] },
    mealPlanAnswers: { foodAllergy: 'yes', foodAllergyAt: 2000 }, healthHistory: [{ topic: 'bariatric', source: 'x', at: 1 }], safetyCheck: { checkId: 'cur' } });
  const backup = clean({ aiPlanAnswers: { sex: 'f', pains: [], goal: 'ausdauer' }, nutrition: { profile: { age: 39, at: 1000, safety: { pregnancy: 'no' }, weight: 72 }, log: [{ id: 'old', ts: 0 }], favorites: [] },
    mealPlanAnswers: { foodAllergy: 'no', foodAllergyAt: 1000 }, healthHistory: [{ topic: 'other', source: 'y', at: 0 }], sessions: [{ id: 'bk', start: 1, entries: [] }] });
  assert.deepEqual(S.replaceStateFromBackup(backup), { ok: true });
  assert.deepEqual(S.state.aiPlanAnswers.pains, ['knee']); assert.equal(S.state.aiPlanAnswers.goal, 'ausdauer');
  assert.equal(S.state.nutrition.profile.safety.pregnancy, 'pregnant'); assert.equal(S.state.nutrition.profile.at, 2000); assert.equal(S.state.nutrition.profile.weight, 72);
  assert.equal(S.state.nutrition.log[0].id, 'old', 'übrige Daten aus dem Backup');
  assert.equal(S.state.mealPlanAnswers.foodAllergy, 'yes');
  assert.deepEqual(S.state.healthHistory.map((x) => x.topic).sort(), ['bariatric', 'other']);
  assert.equal(S.state.safetyCheck.checkId, 'cur'); assert.equal(S.state.sessions[0].id, 'bk');
  // nachweislich neuer bestätigter Importstand gilt
  const newer = clean({ nutrition: { profile: { age: 41, at: 3000, safety: { pregnancy: 'no' } }, log: [], favorites: [] }, mealPlanAnswers: { foodAllergy: 'no', foodAllergyAt: 3000 } });
  S.replaceStateFromBackup(newer);
  assert.equal(S.state.nutrition.profile.at, 3000); assert.equal(S.state.mealPlanAnswers.foodAllergyAt, 3000);
  assert.equal(S.replaceStateFromBackup(null).ok, false);
  // unlesbarer aktueller Stand → nichts übernommen
  S.state.aiPlanAnswers = 'kaputt';
  assert.deepEqual(S.replaceStateFromBackup(clean()), { ok: false, error: 'CURRENT_UNREADABLE' });
  assert.equal(S.state.aiPlanAnswers, 'kaputt');
});
