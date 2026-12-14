// P6: asynchroner KI-Adapter (nur simulierte Antworten), Übungstausch mit Neuberechnung, C-147 Leistungssignal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as TE from '../js/training-engine/index.js';
import { simulatedDb } from './fixtures/training-engine/sim-db.mjs';

const SIM = simulatedDb();
const REQ = { accountRef: 'sim', goal: 'hypertrophy', experience: 'intermediate', daysPerWeek: 3, sessionMinutes: 60, trainingDays: [0, 2, 4], equipment: { location: 'gym', home: [] }, exclusions: { exerciseIds: [], familyIds: [], unresolved: [] }, safety: { decisionRef: 'sim', released: true } };
const WEEK = TE.buildWeekPlan(REQ, SIM);
const BIND = { accountId: 'acc-1', safetyRevision: 's-1', planVersion: 'plan-1' };
const space = () => { const e = WEEK.sessions[0].exercises[0]; return { ok: true, byPattern: { [e.pattern]: e.alternatives.slice() } }; };
const gateOk = () => ({ enabled: true, accountId: 'acc-1', safetyRevision: 's-1', planVersion: 'plan-1', safetyBlocked: false });
const mk = (script, o = {}) => {
  const quota = o.quota || TE.createSimulatedQuota({ limit: 30 });
  const transport = o.transport || TE.createSimulatedTransport(script, o.hooks);
  let g = 0;
  const adapter = TE.createAiAdapter({ transport, quota, readGate: async () => (o.gates ? o.gates[Math.min(g++, o.gates.length - 1)] : gateOk()), deadlineMs: o.deadlineMs || 200 });
  return { adapter, quota, transport };
};
const run = (a, task = 'exercise_selection', input = { candidateSpace: space() }) => a.run(task, input, BIND);

test('P6-01 Erfolgreicher Aufruf: ein Versuch verbucht, Prompt datensparsam, Engine-Neuvalidierung verlangt', async () => {
  const { adapter, quota, transport } = mk(['auto']);
  const r = await run(adapter);
  assert.equal(r.code, 'OK'); assert.equal(r.used, true); assert.equal(r.attemptsCounted, 1); assert.equal(quota.used, 1); assert.equal(r.requiresEngineRevalidation, true);
  assert.equal(transport.sent.length, 1);
  const p = TE.buildPrompt(TE.buildAiContext('exercise_selection', { candidateSpace: space() }, BIND));
  const json = JSON.stringify(p);
  for (const bad of ['released', 'pain', 'symptom', 'acc-1', 'kg']) assert.equal(json.includes(bad), false, bad);
  assert.deepEqual(r.attempts.map((x) => Object.keys(x).includes('prompt')), [false]); // keine Rohpayloads im Protokoll
});

test('P6-02 Höchstens ein Repair; beide Versuche zählen; danach Engine-Ergebnis', async () => {
  const a = mk(['invalid', 'auto']); const r = await run(a.adapter);
  assert.equal(r.code, 'OK'); assert.equal(r.attemptsCounted, 2); assert.equal(a.quota.used, 2); assert.equal(a.transport.sent[1].repair, true);
  const b = mk(['invented_id', 'numbers', 'auto']); const r2 = await run(b.adapter);
  assert.equal(r2.code, 'AI_REJECTED_AFTER_REPAIR'); assert.equal(r2.engineResultStands, true); assert.equal(r2.attemptsCounted, 2); assert.equal(b.transport.sent.length, 2); // kein dritter Aufruf
  for (const s of ['not_json', 'oversize']) { const c = mk([s, s]); const rr = await run(c.adapter); assert.equal(rr.code, 'AI_REJECTED_AFTER_REPAIR'); assert.equal(c.quota.used, 2); }
});

test('P6-03 Timeout, Netzwerk unsicher, nicht gesendet (MASTER-T24)', async () => {
  const t = mk(['timeout'], { deadlineMs: 30 }); const r = await run(t.adapter);
  assert.equal(r.code, 'AI_TIMEOUT'); assert.equal(r.attemptsCounted, 1); assert.equal(t.quota.used, 1); assert.equal(t.transport.sent.length, 1); // kein Neuversuch
  const n = mk(['network']); const r2 = await run(n.adapter);
  assert.equal(r2.code, 'AI_NETWORK_UNCERTAIN'); assert.equal(n.quota.used, 1); assert.equal(n.transport.sent.length, 1);
  const s = mk(['not_sent']); const r3 = await run(s.adapter);
  assert.equal(r3.code, 'NETWORK_NOT_SENT'); assert.equal(s.quota.used, 0); assert.equal(r3.quota.released, 1); // nur hier storniert
});

test('P6-04 Kontingent: atomar, kein Aufruf ohne Reservierung, kein Repair ohne Budget (MASTER-T23)', async () => {
  const q = TE.createSimulatedQuota({ limit: 30, used: 29 });
  const t = TE.createSimulatedTransport(['auto', 'auto']);
  const ad = () => TE.createAiAdapter({ transport: t, quota: q, readGate: async () => gateOk() });
  const [x, y] = await Promise.all([ad().run('exercise_selection', { candidateSpace: space() }, BIND), ad().run('exercise_selection', { candidateSpace: space() }, BIND)]);
  assert.deepEqual([x.code, y.code].sort(), ['OK', 'QUOTA_EXHAUSTED']); assert.equal(q.used, 30); assert.equal(t.sent.length, 1);
  const q2 = TE.createSimulatedQuota({ limit: 1 }); const t2 = TE.createSimulatedTransport(['invalid', 'auto']);
  const r = await TE.createAiAdapter({ transport: t2, quota: q2, readGate: async () => gateOk() }).run('exercise_selection', { candidateSpace: space() }, BIND);
  assert.equal(r.code, 'QUOTA_EXHAUSTED_NO_REPAIR'); assert.equal(t2.sent.length, 1);
  assert.equal((await q2.reserve('x')).ok, false);
  const q3 = TE.createSimulatedQuota({ limit: 5 }); const k1 = await q3.reserve('k'); const k2 = await q3.reserve('k');
  assert.equal(k1.reservationId, k2.reservationId); assert.equal(q3.used, 1); // idempotent, keine Doppelbuchung
});

test('P6-05 Gate vor jedem Aufruf und vor Übernahme (MASTER-T22, T03)', async () => {
  const blocked = mk(['auto'], { gates: [{ ...gateOk(), safetyBlocked: true }] }); const r = await run(blocked.adapter);
  assert.equal(r.code, 'SAFETY_BLOCK_NO_AI'); assert.equal(blocked.transport.sent.length, 0); assert.equal(blocked.quota.used, 0);
  const unknown = mk(['auto'], { gates: [{ ...gateOk(), safetyBlocked: undefined }] }); assert.equal((await run(unknown.adapter)).code, 'SAFETY_BLOCK_NO_AI'); // unbekannt = blockiert
  const off = mk(['auto'], { gates: [{ ...gateOk(), enabled: false }] }); assert.equal((await run(off.adapter)).code, 'AI_NOT_ENABLED');
  const acct = mk(['auto'], { gates: [{ ...gateOk(), accountId: 'acc-2' }] }); assert.equal((await run(acct.adapter)).code, 'ACCOUNT_CHANGED');
  const during = mk(['auto'], { gates: [gateOk(), { ...gateOk(), safetyRevision: 's-2' }] }); const r2 = await run(during.adapter);
  assert.equal(r2.code, 'BINDING_CHANGED_DISCARD'); assert.equal(r2.attemptsCounted, 1); assert.equal(r2.used, false); // Versuch gezählt, nicht übernommen
  const beforeRepair = mk(['invalid', 'auto'], { gates: [gateOk(), { ...gateOk(), planVersion: 'plan-2' }] }); const r3 = await run(beforeRepair.adapter);
  assert.equal(r3.code, 'BINDING_CHANGED_DISCARD'); assert.equal(beforeRepair.transport.sent.length, 1); // Repair erneut gegatet
});

test('P6-06 Echte Aufrufe gesperrt, Doppelanfrage, HIIT-/Zahlentext, Erklärung mit Fallback', async () => {
  const real = TE.createAiAdapter({ transport: { kind: 'anthropic', send: async () => ({}) }, quota: TE.createSimulatedQuota({ limit: 5 }), readGate: async () => gateOk() });
  assert.equal((await run(real)).code, 'REAL_CALLS_DISABLED'); assert.equal(TE.AI_CALLS_ENABLED, false);
  let release; const slow = TE.createSimulatedTransport([() => new Promise((res) => { release = res; })]);
  const ad = TE.createAiAdapter({ transport: slow, quota: TE.createSimulatedQuota({ limit: 5 }), readGate: async () => gateOk(), deadlineMs: 1000 });
  const p1 = run(ad); await new Promise((r) => setTimeout(r, 5));
  assert.equal((await run(ad)).code, 'DUPLICATE_REQUEST_RUNNING'); release({ selectedIds: { [Object.keys(space().byPattern)[0]]: [space().byPattern[Object.keys(space().byPattern)[0]][0]] } }); assert.equal((await p1).code, 'OK');
  const dec = { decision: 'PROPOSE_LOAD_INCREASE', codes: ['TWO_QUALIFIED_EXPOSURES'], numbers: [60, 62.5], engineText: ['Engine-Text.'] };
  const ok = await TE.coachExplain(mk(['auto']).adapter, dec, BIND); assert.equal(ok.source, 'ai_phrased'); assert.match(ok.label, /Entscheidung und Zahlen stammen aus der Trainingsengine/);
  for (const s of [['hiit_text', 'hiit_text'], ['numbers', 'numbers']]) { const f = await TE.coachExplain(mk(s).adapter, dec, BIND); assert.equal(f.source, 'engine'); assert.equal(f.text, 'Engine-Text.'); assert.equal(f.ai.code, 'AI_REJECTED_AFTER_REPAIR'); }
  assert.equal((await TE.coachExplain(null, dec, BIND)).source, 'engine');
  const rd = await TE.coachExplain(mk(['auto']).adapter, { decision: 'SAFETY_BLOCK', codes: [], engineText: ['x'] }, BIND); assert.match(rd.text, /Sicherheit/); // Bereitschaftstext, Entscheidung unverändert
  assert.equal(rd.decision, 'SAFETY_BLOCK');
});

test('P6-07 Übungstausch: Engine rechnet Verordnung, Warm-up, Last, Zeit und Volumen neu', () => {
  const e = WEEK.sessions[0].exercises[0];
  const r = TE.swapExercise(WEEK, REQ, { sessionIndex: 0, exerciseId: e.exerciseId, toId: e.alternatives[0] }, SIM);
  assert.equal(r.code, 'SWAP_RECOMPUTED'); assert.equal(r.requiresUserConfirmation, true); assert.equal(r.applied, false);
  const n = r.plan.sessions[0].exercises.find((x) => x.exerciseId === e.alternatives[0]);
  assert.equal(n.load.mode, 'calibrate'); assert.ok(n.warmup.class); assert.notEqual(n.comparisonKey, e.comparisonKey); assert.ok(n.alternatives.includes(e.exerciseId));
  assert.equal(r.plan.sessions[0].timeline.seconds.typical, TE.planSessionTimeline(r.plan.sessions[0].exercises).totals.typical);
  assert.ok(r.plan.volume.byGroup); assert.equal(WEEK.sessions[0].exercises[0].exerciseId, e.exerciseId); // Eingabe unverändert
  assert.equal(TE.swapExercise(WEEK, REQ, { sessionIndex: 0, exerciseId: e.exerciseId, toId: 'sim.leg_extension_machine' }, SIM).code, 'NOT_A_LISTED_ALTERNATIVE');
  assert.equal(TE.swapExercise(WEEK, { ...REQ, exclusions: { ...REQ.exclusions, exerciseIds: [e.alternatives[0]] } }, { sessionIndex: 0, exerciseId: e.exerciseId, toId: e.alternatives[0] }, SIM).code, 'ALTERNATIVE_NO_LONGER_ELIGIBLE');
  assert.equal(TE.swapExercise(WEEK, { ...REQ, safety: { released: false } }, { sessionIndex: 0, exerciseId: e.exerciseId, toId: e.alternatives[0] }, SIM).ok, false);
  const tight = { ...WEEK, sessions: WEEK.sessions.map((s) => ({ ...s, budget: { ...s.budget, budgetSec: 600 } })) };
  assert.equal(TE.swapExercise(tight, REQ, { sessionIndex: 0, exerciseId: e.exerciseId, toId: e.alternatives[0] }, SIM).code, 'SWAP_TIME_CONFLICT');
});

test('P6-08 Coach-Alternative: KI wählt nur aus Engine-Raum, Übernahme prüft Konto/Safety/Version erneut', async () => {
  const e = WEEK.sessions[0].exercises[0];
  const p = await TE.coachAlternative(mk(['auto']).adapter, WEEK, REQ, SIM, { sessionIndex: 0, exerciseId: e.exerciseId }, BIND);
  assert.equal(p.code, 'ALTERNATIVE_PROPOSAL'); assert.equal(p.requiresUserConfirmation, true); assert.ok(e.alternatives.includes(p.proposal.swap.toId));
  const fb = await TE.coachAlternative(mk(['invented_id', 'invented_id']).adapter, WEEK, REQ, SIM, { sessionIndex: 0, exerciseId: e.exerciseId }, BIND);
  assert.equal(fb.source, 'engine'); assert.equal(fb.ai.code, 'AI_REJECTED_AFTER_REPAIR');
  const cur = { ...BIND, safetyBlocked: false, plan: WEEK, req: REQ, db: SIM };
  const ok = TE.applyCoachSwap(p.proposal, cur, 'accept'); assert.equal(ok.code, 'APPLIED'); assert.equal(ok.newPlanVersionRequired, true);
  assert.equal(TE.applyCoachSwap(p.proposal, { ...cur, safetyRevision: 's-2' }, 'accept').code, 'PROPOSAL_STALE');
  assert.equal(TE.applyCoachSwap(p.proposal, { ...cur, accountId: 'x' }, 'accept').code, 'ACCOUNT_CHANGED');
  assert.equal(TE.applyCoachSwap(p.proposal, { ...cur, safetyBlocked: true }, 'accept').code, 'SAFETY_BLOCK');
  assert.equal(TE.applyCoachSwap(p.proposal, cur, 'reject').code, 'REJECTED_BY_USER');
});

// ── C-147 ──
const PR = { exerciseId: 'sim.bench_press_barbell', variantVersion: 1, equipmentInstance: 'studio-stange-1', loadSemantics: 'total_external', unit: 'kg', sideContext: 'bilateral',
  protocolVersion: 'proto-1', sets: 3, targetKind: 'reps', repMin: 8, repMax: 12, targetRir: 2, rirMin: 2, restSec: 120, orderSlot: 'hpush' };
let n = 0;
const ex = (sid, date, reps, load = 60, rir = 2, o = {}, proto = PR) => ({ exposureId: `x-${++n}`, sessionId: sid, performedOn: date, kind: 'regular', status: 'completed', revision: 1, protocol: proto,
  sets: reps.map((r, i) => ({ kind: 'work', reps: r, load, rir, rirConfidence: 'medium', technique: 'confirmed', pain: 'none_confirmed', restSec: i === 0 ? null : proto.restSec, failure: false })), ...o });
const ASOF = '2026-12-13';

test('P6-09 C-147: Leistungssignal aus vergleichbaren Expositionen', () => {
  const base = ex('s0', '2026-12-01', [10, 10, 9]);
  assert.equal(TE.sessionPerformanceSignal('s1', [base, ex('s1', '2026-12-05', [9, 8, 8])], ASOF).signal, 'comparable_performance_drop');
  assert.equal(TE.sessionPerformanceSignal('s1', [base, ex('s1', '2026-12-05', [9, 8, 8], 60, 3)], ASOF).signal, 'no_drop'); // mehr Reserve = Kompensation
  assert.equal(TE.sessionPerformanceSignal('s1', [base, ex('s1', '2026-12-05', [9, 8, 8], 62.5)], ASOF).signal, 'no_drop'); // Laststeigerung ist kein Rückgang
  assert.equal(TE.sessionPerformanceSignal('s1', [base, ex('s1', '2026-12-05', [10, 10, 9], 60, 1)], ASOF).signal, 'reserve_below_target');
  assert.equal(TE.sessionPerformanceSignal('s1', [ex('s1', '2026-12-05', [9, 8, 8])], ASOF).signal, 'not_comparable'); // keine Vorgänger-Exposition
  assert.equal(TE.sessionPerformanceSignal('s1', [ex('s0', '2026-11-01', [10, 10, 9]), ex('s1', '2026-12-05', [9, 8, 8])], ASOF).signal, 'not_comparable'); // > 28 Tage
  assert.equal(TE.sessionPerformanceSignal('s1', [base, ex('s1', '2026-12-05', [9, 8, 8], 60, 2, {}, { ...PR, restSec: 90 })], ASOF).signal, 'not_comparable'); // anderes Protokoll
  const low = ex('s1', '2026-12-05', [9, 8, 8]); low.sets[1].rirConfidence = 'low';
  assert.equal(TE.sessionPerformanceSignal('s1', [base, low], ASOF).signal, 'not_comparable'); // unsichere RIR zählt nicht
  const pain = ex('s1', '2026-12-05', [9, 8, 8]); pain.sets[0].pain = 'present';
  assert.equal(TE.sessionPerformanceSignal('s1', [base, pain], ASOF).signal, 'not_comparable');
  const row = { ...PR, exerciseId: 'sim.cable_row_seated', orderSlot: 'hpull' };
  const mixed = [base, ex('s0', '2026-12-01', [10, 10, 10], 50, 2, {}, row), ex('s1', '2026-12-05', [9, 8, 8]), ex('s1', '2026-12-05', [12, 11, 11], 50, 2, {}, row)];
  assert.equal(TE.sessionPerformanceSignal('s1', mixed, ASOF).signal, 'mixed'); // gemischte Signale zählen nicht
});

test('P6-10 C-147: Detektor nutzt abgeleitete Signale statt Client-Angabe', () => {
  const sess = (id, d) => ({ sessionId: id, domain: 'strength', localDate: d, startedAt: d + 'T17:00:00Z', endedAt: d + 'T18:00:00Z', mode: 'regular', status: 'completed', performanceSignal: 'comparable_performance_drop', painOrSafetyEvent: false });
  const post = (id, d) => ({ checkinId: 'p-' + id, sessionId: id, phase: 'post', recordedAt: d + 'T20:00:00Z', recoveryConcern: 'unusual_fatigue', affectsTraining: true, alternativeExplanation: 'none_reported', scope: 'general' });
  const S = [sess('a', '2026-12-05'), sess('b', '2026-12-10')]; const C = [post('a', '2026-12-05'), post('b', '2026-12-10')];
  const drops = [ex('z', '2026-12-01', [10, 10, 9]), ex('a', '2026-12-05', [9, 9, 8]), ex('b', '2026-12-10', [8, 8, 8])];
  const r = TE.deloadCandidate(S, C, ASOF, { exposures: drops });
  assert.equal(r.candidate, true); assert.deepEqual(r.derivedSignals.map((d) => d.signal), ['comparable_performance_drop', 'comparable_performance_drop']);
  const stable = [ex('z', '2026-12-01', [10, 10, 9]), ex('a', '2026-12-05', [10, 10, 9]), ex('b', '2026-12-10', [10, 10, 10])];
  const r2 = TE.deloadCandidate(S, C, ASOF, { exposures: stable });
  assert.equal(r2.candidate, false); // Client behauptete Abfall, Daten zeigen keinen
  const r3 = TE.deloadCandidate(S, C, ASOF, { exposures: [] });
  assert.equal(r3.candidate, false); assert.ok(r3.review.some((x) => x.code === 'PERFORMANCE_SIGNAL_UNKNOWN'));
});
