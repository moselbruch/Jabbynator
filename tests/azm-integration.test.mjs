// AZM 2.0 P7 – Integrationsschicht (Client): Planversionierung, Idempotenz, Offline, Safety, KI-Coach-Bindung, Engine-Zustand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntegration, emptyEngineState, explanationForDisplay, CLIENT_LIMITS } from '../js/azm-integration.js';
import { normalizeEngineState, mergeEngineState } from '../js/store.js';

/** Fake-Server: plan_get/plan_commit/safety_my_state mit CAS und Idempotenz wie die SQL-Funktionen. */
function fakeServer() {
  const s = { version: 0, plan: null, revision: 3, warnings: [], decisions: new Map(), calls: [], down: false, hang: false };
  s.rpc = async (name, a) => {
    s.calls.push(name);
    if (s.hang) return new Promise(() => {});
    if (s.down) return { data: null, error: { message: 'down' } };
    if (name === 'safety_my_state') return { data: { revision: s.revision, warnings: s.warnings, overflow: false }, error: null };
    if (name === 'plan_get') return { data: { version: s.version, plan: s.plan, safetyRevision: s.revision }, error: null };
    if (name === 'plan_commit') {
      if (s.warnings.some((w) => w.state !== 'resolved')) return { data: { ok: false, code: 'SAFETY_BLOCK' }, error: null };
      const prev = s.decisions.get(a.p_decision_id);
      if (prev) return { data: { ok: true, version: prev, replay: true, safetyRevision: s.revision }, error: null };
      if (a.p_safety_revision !== s.revision) return { data: { ok: false, code: 'SAFETY_CHANGED' }, error: null };
      if (a.p_base_version !== s.version) return { data: { ok: false, code: 'PLAN_VERSION_CONFLICT', current: s.version }, error: null };
      s.version += 1; s.plan = a.p_plan; s.decisions.set(a.p_decision_id, s.version);
      return { data: { ok: true, version: s.version, replay: false, safetyRevision: s.revision }, error: null };
    }
    return { data: null, error: { message: 'unknown' } };
  };
  return s;
}

function fakeTimer() {
  const q = []; let id = 0;
  return { set: (fn, ms) => { q.push({ id: ++id, fn, ms }); return id; }, clear: (h) => { const i = q.findIndex((x) => x.id === h); if (i >= 0) q.splice(i, 1); }, fire: () => { const x = q.shift(); if (x) x.fn(); return x; }, q };
}

function setup({ serverEnabled = true, coachEnabled = false, invoke, online = true, server = fakeServer(), timer } = {}) {
  let state = emptyEngineState(); let n = 0; let acct = 'acc-1'; let on = online;
  const integ = createIntegration({ rpc: server.rpc, invoke, getEngineState: () => state, setEngineState: (x) => { state = normalizeEngineState(x); },
    accountId: () => acct, online: () => on, serverEnabled, coachEnabled, newId: () => `id-${++n}-abcdefgh`, now: () => 1000, timer });
  return { integ, server, get state() { return state; }, setAccount: (a) => { acct = a; }, setOnline: (v) => { on = v; } };
}
const plan = (x = 1) => ({ weeks: [{ sessions: [{ id: `s${x}` }] }] });

test('P7-INT-01 Server: bestätigter Vorschlag → neue Planversion, lokal gespiegelt; Doppelübernahme abgewiesen', async () => {
  const h = setup();
  const g = await h.integ.gateState();
  assert.equal(g.code, 'OK'); assert.equal(g.blocked, false); assert.equal(g.planVersion, 0);
  const p = h.integ.propose('swap', plan(), g);
  const r = await h.integ.commitPlan(p);
  assert.equal(r.applied, true); assert.equal(r.code, 'APPLIED'); assert.equal(r.version, 1);
  assert.equal(h.state.planVersion, 1); assert.deepEqual(h.state.plan, plan()); assert.ok(h.state.appliedDecisionIds.includes(p.decisionId));
  const again = await h.integ.commitPlan(p);
  assert.equal(again.applied, false); assert.equal(again.code, 'PROPOSAL_ALREADY_APPLIED');
  assert.equal(h.server.version, 1);
});

test('P7-INT-02 Veralteter Vorschlag (Basisversion) und geänderte Safety-Revision werden abgewiesen', async () => {
  const h = setup();
  const g = await h.integ.gateState();
  const p1 = h.integ.propose('swap', plan(1), g); const p2 = h.integ.propose('swap', plan(2), g);
  assert.equal((await h.integ.commitPlan(p1)).applied, true);
  const r2 = await h.integ.commitPlan(p2);
  assert.equal(r2.applied, false); assert.equal(r2.code, 'PLAN_VERSION_CONFLICT'); assert.equal(r2.current, 1);
  const g2 = await h.integ.gateState(); h.server.revision = 4;
  const r3 = await h.integ.commitPlan(h.integ.propose('deload', plan(3), g2));
  assert.equal(r3.applied, false); assert.equal(r3.code, 'SAFETY_CHANGED'); assert.equal(h.state.planVersion, 1);
});

test('P7-INT-03 Offene Warnung (geräteübergreifend) blockiert Gate und Speicherung', async () => {
  const h = setup(); h.server.warnings = [{ state: 'open' }];
  const g = await h.integ.gateState();
  assert.equal(g.blocked, true); assert.equal(g.code, 'SAFETY_BLOCK'); assert.equal(g.openWarnings, 1);
  const r = await h.integ.commitPlan(h.integ.propose('swap', plan(), { ...g, safetyRevision: '3' }));
  assert.equal(r.applied, false); assert.equal(r.code, 'SAFETY_BLOCK');
});

test('P7-INT-04 Offline / Server unklar / Frist: nichts angewendet, Gate blockiert', async () => {
  const h = setup({ online: false });
  assert.equal((await h.integ.gateState()).blocked, true);
  const p = h.integ.propose('swap', plan(), { planVersion: 0, safetyRevision: '3', accountId: 'acc-1' });
  assert.equal((await h.integ.commitPlan(p)).code, 'OFFLINE_NOT_APPLIED');
  h.setOnline(true); h.server.down = true;
  assert.equal((await h.integ.gateState()).code, 'SAFETY_UNKNOWN');
  assert.equal((await h.integ.commitPlan(p)).code, 'SERVER_UNAVAILABLE_NOT_APPLIED');
  assert.equal(h.state.planVersion, 0);
  // Frist: hängender Server → RPC_DEADLINE → nicht angewendet; danach ist dieselbe Entscheidung erneut möglich (idempotent am Server).
  const timer = fakeTimer(); const srv = fakeServer(); srv.hang = true;
  const k = setup({ server: srv, timer });
  const pending = k.integ.commitPlan(p);
  await new Promise((r) => setImmediate(r));
  assert.equal(timer.q[0].ms, CLIENT_LIMITS.rpcDeadlineMs); timer.fire();
  assert.equal((await pending).code, 'SERVER_UNAVAILABLE_NOT_APPLIED');
  srv.hang = false;
  assert.equal((await k.integ.commitPlan(p)).code, 'APPLIED');
});

test('P7-INT-05 Wiederholung nach verlorener Antwort ist idempotent (Replay ohne zweite Version)', async () => {
  const h = setup(); const g = await h.integ.gateState();
  const p = h.integ.propose('swap', plan(), g);
  await h.server.rpc('plan_commit', { p_base_version: 0, p_decision_id: p.decisionId, p_kind: 'swap', p_plan: plan(), p_safety_revision: 3 });
  const r = await h.integ.commitPlan(p);
  assert.equal(r.code, 'APPLIED_REPLAY'); assert.equal(r.version, 1); assert.equal(h.server.version, 1); assert.equal(h.state.planVersion, 1);
});

test('P7-INT-06 Gleichzeitige Übernahme derselben Entscheidung: zweite läuft nicht parallel', async () => {
  const h = setup(); const g = await h.integ.gateState(); const p = h.integ.propose('swap', plan(), g);
  const [a, b] = await Promise.all([h.integ.commitPlan(p), h.integ.commitPlan(p)]);
  assert.deepEqual([a.code, b.code].sort(), ['APPLIED', 'APPLY_RUNNING']); assert.equal(h.server.version, 1);
});

test('P7-INT-07 Kontowechsel während Speicherung → nicht lokal übernommen', async () => {
  const srv = fakeServer(); let acct = 'acc-1';
  const rpc = async (n, a) => { const r = await srv.rpc(n, a); if (n === 'plan_commit') acct = 'acc-2'; return r; };
  const integ = createIntegration({ rpc, getEngineState: () => emptyEngineState(), setEngineState: () => assert.fail('darf nicht schreiben'), accountId: () => acct, online: () => true, serverEnabled: true, newId: () => 'x-12345678' });
  const r = await integ.commitPlan({ decisionId: 'd-1', kind: 'swap', baseVersion: 0, safetyRevision: '3', plan: plan() });
  assert.equal(r.applied, false); assert.equal(r.code, 'ACCOUNT_CHANGED');
});

test('P7-INT-08 Lokaler Testbetrieb ohne Server: gleiche Regeln, ausdrücklich ohne Serverautorität, Gate blockiert', async () => {
  const h = setup({ serverEnabled: false });
  const g = await h.integ.gateState();
  assert.equal(g.blocked, true); assert.equal(g.code, 'SERVER_AUTHORITY_UNAVAILABLE');
  const p = h.integ.propose('generate', plan(), g);
  const r = await h.integ.commitPlan(p);
  assert.equal(r.code, 'APPLIED_LOCAL_ONLY'); assert.equal(r.serverAuthority, false);
  assert.equal((await h.integ.commitPlan(h.integ.propose('swap', plan(2), g))).code, 'PLAN_VERSION_CONFLICT');
  assert.equal(h.server.calls.length, 0);
});

test('P7-INT-09 Pull: Serverplan gewinnt', async () => {
  const h = setup(); h.server.version = 5; h.server.plan = plan(9);
  const r = await h.integ.pullPlan();
  assert.equal(r.version, 5); assert.equal(h.state.planVersion, 5); assert.deepEqual(h.state.plan, plan(9)); assert.equal(h.state.safetyRevision, '3');
});

const explainInput = { decision: 'LOAD_INCREASE', codes: ['TOP_OF_RANGE_HIT'], numbers: [] };
const okCoach = (text = 'Du hast das obere Ende des Wiederholungsbereichs erreicht. Deshalb schlägt die Engine eine Steigerung vor.') =>
  async () => ({ data: { ok: true, code: 'OK', attemptsCounted: 1, result: { ok: true, code: 'OK', text, referencedCodes: ['TOP_OF_RANGE_HIT'] } }, error: null });

test('P7-INT-10 Coach: ohne Freigabe kein Aufruf, Engine-Ergebnis bleibt', async () => {
  let called = 0;
  const h = setup({ coachEnabled: false, invoke: async () => { called++; return { data: null, error: null }; } });
  const r = await h.integ.coach('explanation', explainInput, { safetyRevision: '3', planVersion: 0, accountId: 'acc-1' });
  assert.equal(r.used, false); assert.equal(r.code, 'AI_NOT_ENABLED'); assert.equal(r.engineResultStands, true); assert.equal(called, 0);
});

test('P7-INT-11 Coach: Erfolg nur bei unveränderter Bindung; erneute Clientprüfung; Engine-Text bleibt verbindlich', async () => {
  const h = setup({ coachEnabled: true, invoke: okCoach() });
  const b = { safetyRevision: '3', planVersion: 0, accountId: 'acc-1' };
  const r = await h.integ.coach('explanation', explainInput, b);
  assert.equal(r.used, true, JSON.stringify(r)); assert.equal(r.requiresEngineRevalidation, false);
  const d = explanationForDisplay({ engineText: ['Last steigt um eine Stufe.'] }, r);
  assert.equal(d.bindingText, 'Last steigt um eine Stufe.'); assert.ok(d.aiText); assert.match(d.note, /Verbindlich ist der Text von AZM/);
  assert.equal(explanationForDisplay({ engineText: ['A.'] }, { used: false }).aiText, null);
  // Bindung ändert sich während des Aufrufs → verworfen.
  h.server.revision = 4;
  const r2 = await h.integ.coach('explanation', explainInput, b);
  assert.equal(r2.code, 'BINDING_CHANGED_DISCARD'); assert.equal(r2.engineResultStands, true);
});

test('P7-INT-12 Coach: manipuliertes Serverergebnis (Zahlen) wird clientseitig abgewiesen', async () => {
  const bad = async () => ({ data: { ok: true, attemptsCounted: 1, result: { ok: true, text: 'Steigere auf 100 kg.', referencedCodes: ['TOP_OF_RANGE_HIT'], load: 100 } }, error: null });
  const h = setup({ coachEnabled: true, invoke: bad });
  const r = await h.integ.coach('explanation', explainInput, { safetyRevision: '3', planVersion: 0, accountId: 'acc-1' });
  assert.equal(r.used, false); assert.equal(r.code, 'CLIENT_REVALIDATION_FAILED');
});

test('P7-INT-13 Coach: Client-Gesamtfrist, Netzfehler, Serverablehnung', async () => {
  const timer = fakeTimer();
  const h = setup({ coachEnabled: true, invoke: () => new Promise(() => {}), timer });
  const b = { safetyRevision: '3', planVersion: 0, accountId: 'acc-1' };
  const p = h.integ.coach('explanation', explainInput, b);
  await new Promise((r) => setImmediate(r));
  assert.equal(timer.q[0].ms, CLIENT_LIMITS.coachDeadlineMs); timer.fire();
  const r = await p; assert.equal(r.code, 'CLIENT_DEADLINE'); assert.equal(r.mayHaveCounted, true);
  const n = setup({ coachEnabled: true, invoke: async () => { throw new Error('net'); } });
  assert.equal((await n.integ.coach('explanation', explainInput, b)).code, 'NETWORK_ERROR');
  const q = setup({ coachEnabled: true, invoke: async () => ({ data: { ok: false, code: 'QUOTA_EXCEEDED', attemptsCounted: 0 }, error: null }) });
  const rq = await q.integ.coach('explanation', explainInput, b);
  assert.equal(rq.code, 'QUOTA_EXCEEDED'); assert.equal(rq.engineResultStands, true);
});

test('P7-INT-14 Engine-Zustand: Normalisierung und geräteübergreifendes Zusammenführen', () => {
  const n = normalizeEngineState({ v: 9, planVersion: -3, plan: [1], appliedDecisionIds: ['a', 5, 'b'], exposures: [{ exposureId: 'e1' }, 'x'], junk: 1 });
  assert.equal(n.v, 1); assert.equal(n.planVersion, 0); assert.equal(n.plan, null); assert.deepEqual(n.appliedDecisionIds, ['a', 'b']);
  assert.deepEqual(n.exposures, [{ exposureId: 'e1' }]); assert.equal(n.junk, undefined);
  assert.deepEqual(normalizeEngineState(null), normalizeEngineState({}));
  const a = { ...emptyEngineState(), planVersion: 2, plan: plan(2), appliedDecisionIds: ['d1'], exposures: [{ exposureId: 'e1' }, { exposureId: 'e2' }] };
  const b = { ...emptyEngineState(), planVersion: 3, plan: plan(3), appliedDecisionIds: ['d2'], exposures: [{ exposureId: 'e2' }, { exposureId: 'e3' }], checkins: [{ checkinId: 'c1' }] };
  const m = mergeEngineState(a, b);
  assert.equal(m.planVersion, 3); assert.deepEqual(m.plan, plan(3));
  assert.deepEqual(m.exposures.map((x) => x.exposureId), ['e1', 'e2', 'e3']);
  assert.deepEqual([...m.appliedDecisionIds].sort(), ['d1', 'd2']); assert.equal(m.checkins.length, 1);
  assert.deepEqual(mergeEngineState(b, a), m, 'Zusammenführen ist reihenfolgeunabhängig');
});

test('N1-INT-01 Serverseitige Planvalidierung (plan_commit): Ablehnung wird unverändert durchgereicht, nichts lokal übernommen', async () => {
  const server = fakeServer();
  const orig = server.rpc; let reject = true;
  server.rpc = async (name, a) => (name === 'plan_commit' && reject ? { data: { ok: false, code: 'PLAN_EXERCISE_NOT_ALLOWED', path: 'sessions[0].exercises[0].exerciseId' }, error: null } : orig(name, a));
  const h = setup({ server });
  const g = await h.integ.gateState();
  const p = h.integ.propose('generate', plan(), g);
  const r = await h.integ.commitPlan(p);
  assert.deepEqual(r, { applied: false, code: 'PLAN_EXERCISE_NOT_ALLOWED', current: null });
  assert.equal(h.state.planVersion, 0); assert.equal(h.state.plan, null); assert.equal(h.state.appliedDecisionIds.includes(p.decisionId), false);
  // gleicher Vorschlag darf nach Korrektur erneut versucht werden (keine lokale Sperre durch die Ablehnung)
  reject = false;
  assert.equal((await h.integ.commitPlan(p)).code, 'APPLIED');
});

test('AZM20-INT-01 C-174: Phasenende als eigene Art „phase_end“ – lokal sichtbar, an den Server als „reentry“; Zuordnungen von Ausschlüssen bleiben erhalten', async () => {
  const server = fakeServer();
  const calls = [];
  const orig = server.rpc;
  server.rpc = async (name, a) => { if (name === 'plan_commit') calls.push(a.p_kind); return orig(name, a); };
  const h = setup({ server });
  const g = await h.integ.gateState();
  const r = await h.integ.commitPlan(h.integ.propose('phase_end', plan(), g));
  assert.equal(r.applied, true);
  assert.deepEqual(calls, ['reentry'], 'Server kennt die Art (noch) nicht – Migration offen');
  assert.equal(h.state.history.at(-1).kind, 'phase_end'); assert.equal(h.state.history.at(-1).serverKind, 'reentry');
  // Store: Zuordnungen nicht auflösbarer Ausschlussnamen überleben Normalisierung und Zusammenführung (jüngere gewinnt).
  const a = normalizeEngineState({ exclusionResolutions: { x: { exerciseId: 'a', at: 1 }, y: { notInCatalog: true, at: 5 }, bad: 3 } });
  assert.deepEqual(Object.keys(a.exclusionResolutions), ['x', 'y']);
  const m = mergeEngineState(a, { exclusionResolutions: { x: { exerciseId: 'b', at: 2 } } });
  assert.equal(m.exclusionResolutions.x.exerciseId, 'b'); assert.equal(m.exclusionResolutions.y.notInCatalog, true);
  assert.equal('exclusionResolutions' in normalizeEngineState({}), false);
});
