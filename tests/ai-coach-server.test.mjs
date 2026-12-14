// P7 – serverseitiger KI-Coach-Kern (js/ai-coach-server-core.js) gegen In-Memory-Attrappen.
// Keine Netzaufrufe, keine KI, keine Datenbank. Uhr und Timer sind injiziert (deterministisch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleCoachRequest, createSimulatedCoachTransport, validateCoachBody, COACH_LIMITS } from '../js/ai-coach-server-core.js';
import { buildBundle, OUT } from '../scripts/build-ai-coach.mjs';
import * as P from '../js/core/policy.js';
import * as SA from '../js/core/server-adapter.js';
import * as EXDB from '../js/exercise-db.js';

// N1 (C-165): gemeinsames Server-Gate. Safety Core (Quelle, gleiche Instanz für Policy und Kontext) und ein kleiner Testkatalog.
const CORE = { ...P, ...SA };
const SYN_POLICY = P.createSyntheticApprovedPolicy({ features: ['auto_substitution', 'auto_training_plan'] });
const synCtx = (action) => P.createTrustedContext({ authority: 'synthetic_test', syntheticRunId: 'synthetic-run-n1-coach', boundAction: action,
  currentRevisions: { profile: 1, safety: 3, exclusions: 0, plan: 2, policyVersion: SYN_POLICY.policyVersion, catalogVersion: SYN_POLICY.catalogVersion } });
const catEntry = (id, o = {}) => ({ exerciseId: id, category: 'resistance', movement: { primaryPattern: 'squat' }, provenance: { status: 'verified' }, ...o });
function testCatalog(entries = [catEntry('ex.goblet_squat'), catEntry('ex.leg_press'), catEntry('ex.bench', { movement: { primaryPattern: 'horizontal_push' } }),
  catEntry('ex.draft_lunge', { provenance: { status: 'draft' } }), catEntry('ex.bike', { category: 'cardio', movement: { primaryPattern: 'cardio' } })]) {
  const m = new Map(entries.map((e) => [e.exerciseId, e]));
  return { exercises: () => entries, byId: (id) => m.get(id) || null, recommendable: (e) => e.provenance.status === 'verified' };
}
const testGate = (o = {}) => ({ core: CORE, catalog: testCatalog(), policy: SYN_POLICY, trustedContextFor: synCtx, ...o });

// ---------- Attrappen ----------
function fakeClock(start = Date.UTC(2026, 11, 14, 9, 0, 0)) {
  let t = start; let seq = 0;
  /** @type {Map<number, {at:number, fn:() => void}>} */ const timers = new Map();
  const clock = {
    now: () => t,
    timer: { set: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id; }, clear: (id) => timers.delete(id) },
    advance(ms) {
      t += ms;
      for (const [id, x] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) if (x.at <= t) { timers.delete(id); x.fn(); }
    },
    pending: () => timers.size,
  };
  return clock;
}

/** Semantik wie die SQL-Funktionen aus 20261214_p7_integration.sql. */
function fakeDb() {
  const usage = new Map(); const rows = new Map(); const calls = [];
  const uk = (u, d) => `${u}|${d}`; const rk = (u, k) => `${u}|${k}`;
  const fns = {
    ai_quota_reserve_key({ p_user, p_key, p_day, p_limit, p_admin_limit, p_admin }) {
      if (p_admin_limit == null) return { ok: false, code: 'INVALID' };
      const lim = p_admin ? p_admin_limit : p_limit; const c = usage.get(uk(p_user, p_day)) || 0;
      const ex = rows.get(rk(p_user, p_key));
      if (ex) return { ok: ex.state !== 'released', state: ex.state, count: c, replay: true };
      if (c >= lim) return { ok: false, code: 'QUOTA_EXHAUSTED', state: null, count: c, replay: false };
      usage.set(uk(p_user, p_day), c + 1); rows.set(rk(p_user, p_key), { state: 'reserved', day: p_day, outcome: null });
      return { ok: true, state: 'reserved', count: c + 1, replay: false };
    },
    ai_quota_mark_sent({ p_user, p_key }) {
      const ex = rows.get(rk(p_user, p_key)); if (!ex) return { ok: false, code: 'NOT_FOUND' };
      if (ex.state === 'reserved') { ex.state = 'sent'; return { ok: true, state: 'sent', replay: false }; }
      return { ok: false, code: ex.state === 'released' ? 'KEY_RELEASED' : 'ALREADY_SENT', state: ex.state, replay: true };
    },
    ai_quota_commit({ p_user, p_key, p_outcome }) {
      const ex = rows.get(rk(p_user, p_key)); if (!ex) return { ok: false, code: 'NOT_FOUND' };
      if (ex.state === 'committed') return { ok: true, state: 'committed', outcome: ex.outcome, replay: true };
      if (ex.state === 'released') return { ok: false, code: 'KEY_RELEASED' };
      ex.state = 'committed'; ex.outcome = p_outcome; return { ok: true, state: 'committed', outcome: p_outcome, replay: false };
    },
    ai_quota_release_key({ p_user, p_key }) {
      const ex = rows.get(rk(p_user, p_key)); if (!ex) return { ok: false, code: 'NOT_FOUND' };
      if (ex.state === 'released') return { ok: true, state: 'released', replay: true };
      if (ex.state !== 'reserved') return { ok: false, code: 'ALREADY_SENT', state: ex.state };
      ex.state = 'released'; const k = uk(p_user, ex.day); usage.set(k, Math.max(0, (usage.get(k) || 0) - 1));
      return { ok: true, state: 'released', count: usage.get(k), replay: false };
    },
  };
  return {
    usage, rows, calls, hooks: {},
    count: (u = 'u1', d = '2026-12-14') => usage.get(uk(u, d)) || 0,
    row: (k, u = 'u1') => rows.get(rk(u, k)),
    async rpc(name, args) {
      calls.push(name);
      const h = this.hooks[name];
      if (h) return h(() => fns[name](args), args);
      return fns[name](args);
    },
  };
}

const KEY = 'req-0001-abcdef';
const explainBody = (o = {}) => ({ task: 'explanation', requestKey: KEY, binding: { safetyRevision: 3, planVersion: 2 },
  input: { decision: 'LOAD_INCREASE', codes: ['TOP_OF_RANGE_HIT'], numbers: [] }, ...o });
const selectBody = (o = {}) => ({ task: 'exercise_selection', requestKey: KEY, binding: { safetyRevision: '3', planVersion: '2' },
  input: { candidateSpace: { ok: true, byPattern: { squat: ['ex.goblet_squat', 'ex.leg_press'] } } }, ...o });

/** Standard-Harness: Server-Stand (Konto aktiv, Safety-Revision 3, Planversion 2), simulierter Transport. */
function setup({ script = [], server = {}, limits = {}, deadlineMs = 20000 } = {}) {
  const clock = fakeClock(); const db = fakeDb();
  const state = { active: true, revision: 3, openWarnings: 0, blocked: false, version: 2, ...server };
  const reads = { account: 0, safety: 0, plan: 0 };
  const transport = createSimulatedCoachTransport(script);
  const logs = [];
  const deps = {
    rpc: (n, a) => db.rpc(n, a),
    readAccount: async () => { reads.account++; return typeof state.active === 'function' ? { active: state.active(reads.account) } : { active: state.active }; },
    readSafety: async () => {
      reads.safety++;
      if (state.safetyThrows) throw new Error('db down');
      const rev = typeof state.revision === 'function' ? state.revision(reads.safety) : state.revision;
      return { revision: rev, openWarnings: state.openWarnings, blocked: state.blocked };
    },
    readPlanHead: async () => { reads.plan++; return { version: typeof state.version === 'function' ? state.version(reads.plan) : state.version }; },
    transport, now: clock.now, timer: clock.timer, deadlineMs, limits, log: (e) => logs.push(e), serverGate: testGate(),
  };
  return { clock, db, state, reads, transport, deps, logs, run: (body, req = {}) => handleCoachRequest({ userId: 'u1', isAdmin: false, body, ...req }, deps) };
}

const quotaCalls = (db) => db.calls.filter((c) => c.startsWith('ai_quota'));

// ---------- Tests ----------
test('P7-AI-01 Erfolgsfall Erklärung: reserviert → gesendet → verbucht, eine Zählung', async () => {
  const h = setup();
  const r = await h.run(explainBody());
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.code, 'OK'); assert.equal(r.engineResultStands, false);
  assert.equal(r.attemptsCounted, 1); assert.equal(h.db.count(), 1);
  assert.deepEqual(h.db.row(KEY), { state: 'committed', day: '2026-12-14', outcome: 'OK' });
  assert.deepEqual(quotaCalls(h.db), ['ai_quota_reserve_key', 'ai_quota_mark_sent', 'ai_quota_commit']);
  assert.equal(h.transport.sent.length, 1); assert.equal(r.result.referencedCodes[0], 'TOP_OF_RANGE_HIT');
  // GEÄNDERT in N1: zusätzlich das Gate unmittelbar vor dem Senden (nach mark_sent).
  assert.equal(h.reads.safety, 4, 'Gate vor Reservierung, nach Reservierung, vor dem Senden und vor Rückgabe');
  assert.equal(h.clock.pending(), 0, 'keine offenen Timer');
});

test('P7-AI-02 Übungsauswahl: nur IDs aus dem Kandidatenraum, Engine-Neuvalidierung nötig', async () => {
  const h = setup();
  const r = await h.run(selectBody());
  assert.equal(r.ok, true); assert.deepEqual(r.result.selectedIds, { squat: ['ex.goblet_squat'] }); assert.equal(r.requiresEngineRevalidation, true);
  assert.deepEqual(r.binding, { safetyRevision: '3', planVersion: '2' });
});

test('P7-AI-03 ungültige Eingaben: keine Reservierung, kein Aufruf', async () => {
  const cases = [
    [null, 'INVALID_INPUT'], [explainBody({ task: 'plan_everything' }), 'AI_TASK_UNKNOWN'],
    [explainBody({ requestKey: undefined }), 'REQUEST_KEY_INVALID'], [explainBody({ requestKey: 'k'.repeat(81) }), 'REQUEST_KEY_INVALID'],
    [explainBody({ requestKey: 'kurz' }), 'REQUEST_KEY_INVALID'], [explainBody({ requestKey: 'abc12345:r1' }), 'REQUEST_KEY_INVALID'],
    [explainBody({ binding: { safetyRevision: 3 } }), 'AI_BINDING_MISSING'], [explainBody({ binding: { safetyRevision: -1, planVersion: 0 } }), 'AI_BINDING_MISSING'],
    [explainBody({ binding: { safetyRevision: '3x', planVersion: 0 } }), 'AI_BINDING_MISSING'],
    [explainBody({ input: { decision: 'X', codes: ['A'], pad: 'x'.repeat(COACH_LIMITS.maxBodyBytes) } }), 'PAYLOAD_TOO_LARGE'],
    [selectBody({ input: { candidateSpace: { ok: false } } }), 'NO_CANDIDATE_SPACE'], [explainBody({ input: {} }), 'DECISION_MISSING'],
  ];
  for (const [body, code] of cases) {
    const h = setup();
    const r = await h.run(body);
    assert.equal(r.code, code, JSON.stringify(body)?.slice(0, 80)); assert.equal(r.ok, false); assert.equal(r.engineResultStands, true);
    assert.equal(h.db.calls.length, 0); assert.equal(h.transport.sent.length, 0);
  }
  assert.equal(validateCoachBody(explainBody({ requestKey: 'k'.repeat(80) })).ok, true);
  const h = setup(); assert.equal((await handleCoachRequest({ userId: '', body: explainBody() }, h.deps)).code, 'AUTH_REQUIRED');
});

test('P7-AI-04 echter Transport abgewiesen (AI_CALLS_ENABLED=false)', async () => {
  const h = setup();
  let called = false;
  h.deps.transport = { kind: 'anthropic', send: async () => { called = true; return {}; } };
  const r = await h.run(explainBody());
  assert.equal(r.code, 'REAL_CALLS_DISABLED'); assert.equal(called, false); assert.equal(h.db.calls.length, 0);
  const m = setup(); delete m.deps.readAccount;
  assert.equal((await m.run(explainBody())).code, 'SERVER_MISCONFIGURED');
});

test('P7-AI-05 Server-Gate vor Reservierung: Safety gesperrt/unbekannt, Bindung veraltet, Konto inaktiv', async () => {
  const cases = [[{ openWarnings: 1 }, 'SAFETY_BLOCK_NO_AI'], [{ blocked: true }, 'SAFETY_BLOCK_NO_AI'], [{ safetyThrows: true }, 'SAFETY_UNKNOWN'],
    [{ revision: null }, 'SAFETY_UNKNOWN'], [{ revision: 4 }, 'SAFETY_REVISION_CHANGED'], [{ version: 3 }, 'PLAN_VERSION_CHANGED'],
    [{ version: undefined }, 'PLAN_UNKNOWN'], [{ active: false }, 'ACCOUNT_INACTIVE']];
  for (const [server, code] of cases) {
    const h = setup({ server });
    const r = await h.run(explainBody());
    assert.equal(r.code, code, JSON.stringify(server)); assert.equal(h.db.calls.length, 0, 'keine Reservierung'); assert.equal(h.transport.sent.length, 0);
    assert.equal(r.attemptsCounted, 0);
  }
});

test('P7-AI-06 Abweichung direkt nach Reservierung → Storno (nichts gesendet), Zählung zurück', async () => {
  for (const [server, code] of [[{ revision: (n) => (n === 1 ? 3 : 4) }, 'SAFETY_REVISION_CHANGED'], [{ version: (n) => (n === 1 ? 2 : 3) }, 'PLAN_VERSION_CHANGED'],
    [{ active: (n) => n === 1 }, 'ACCOUNT_INACTIVE']]) {
    const h = setup({ server });
    const r = await h.run(explainBody());
    assert.equal(r.code, code); assert.equal(h.transport.sent.length, 0); assert.equal(h.db.count(), 0);
    assert.equal(h.db.row(KEY).state, 'released'); assert.equal(r.attemptsCounted, 0);
    assert.deepEqual(quotaCalls(h.db), ['ai_quota_reserve_key', 'ai_quota_release_key']);
  }
});

test('P7-AI-07 Reservierung: technischer Fehler → fail closed; Limit erreicht → kein Aufruf', async () => {
  const h = setup();
  h.db.hooks.ai_quota_reserve_key = async () => { throw new Error('connection refused'); };
  const r = await h.run(explainBody());
  assert.equal(r.code, 'QUOTA_UNAVAILABLE'); assert.equal(h.transport.sent.length, 0); assert.deepEqual(h.logs, [{ code: 'RESERVE_FAILED', attempt: 0 }]);
  const x = setup({ limits: { dailyLimit: 0 } });
  const r2 = await x.run(explainBody());
  assert.equal(r2.code, 'QUOTA_EXHAUSTED'); assert.equal(x.transport.sent.length, 0); assert.equal(x.db.count(), 0);
  // Admin: ausdrücklich endliches Limit wird übergeben
  const a = setup({ limits: { adminLimit: 1 } }); let args = null;
  a.db.hooks.ai_quota_reserve_key = async (fn, ar) => { args = ar; return fn(); };
  assert.equal((await a.run(explainBody(), { isAdmin: true })).ok, true);
  assert.equal(args.p_admin, true); assert.equal(args.p_admin_limit, 1); assert.equal(args.p_limit, 30);
  assert.equal((await a.run(explainBody({ requestKey: 'req-0002-abcdef' }), { isAdmin: true })).code, 'QUOTA_EXHAUSTED');
});

test('P7-AI-08 mark_sent-Fehler → nicht senden, Storno, nur Code protokolliert', async () => {
  const h = setup();
  h.db.hooks.ai_quota_mark_sent = async () => { throw new Error('timeout talking to db with secret payload'); };
  const r = await h.run(explainBody());
  assert.equal(r.code, 'QUOTA_UNAVAILABLE'); assert.equal(h.transport.sent.length, 0);
  assert.equal(h.db.row(KEY).state, 'released'); assert.equal(h.db.count(), 0); assert.equal(r.attemptsCounted, 0);
  assert.deepEqual(h.logs, [{ code: 'MARK_SENT_FAILED', attempt: 0 }]);
  // mark_sent hat in der DB gegriffen, Antwort ging verloren → Storno verweigert, Versuch zählt (nicht gesendet, aber konservativ).
  const g = setup();
  g.db.hooks.ai_quota_mark_sent = async (fn) => { fn(); throw new Error('lost'); };
  const r2 = await g.run(explainBody());
  assert.equal(r2.code, 'QUOTA_UNAVAILABLE'); assert.equal(g.transport.sent.length, 0); assert.equal(g.db.count(), 1);
  assert.equal(r2.attemptsCounted, 1); assert.equal(r2.accountingPending, true);
});

test('P7-AI-09 commit-Fehler nach dem Senden → Zählung bleibt, accountingPending, nie neu senden', async () => {
  const h = setup({ script: ['invalid'] });
  h.db.hooks.ai_quota_commit = async () => { throw new Error('db'); };
  const r = await h.run(explainBody());
  assert.equal(r.code, 'QUOTA_COMMIT_FAILED'); assert.equal(r.accountingPending, true); assert.equal(r.attemptsCounted, 1);
  assert.equal(h.transport.sent.length, 1, 'kein Repair/Neuversuch'); assert.equal(h.db.count(), 1); assert.equal(h.db.row(KEY).state, 'sent');
});

test('P7-AI-10 Gesamtdeadline über alle Schritte: langsames RPC vor mark_sent → Storno', async () => {
  const h = setup({ deadlineMs: 1000 });
  h.db.hooks.ai_quota_mark_sent = async (fn) => { h.clock.advance(1500); return fn(); }; // RPC kommt zurück, aber nach der Frist
  const r = await h.run(explainBody());
  assert.equal(r.code, 'DEADLINE_EXCEEDED'); assert.equal(h.transport.sent.length, 0);
  assert.equal(h.db.row(KEY).state, 'sent', 'DB hat markiert → Storno verweigert, Zählung bleibt');
  assert.equal(r.attemptsCounted, 1); assert.equal(h.db.count(), 1);
  // hängende Reservierung: Timer der Gesamtfrist bricht ab, Reservierung wird storniert
  const g = setup({ deadlineMs: 1000 });
  g.db.hooks.ai_quota_reserve_key = (fn) => { fn(); setImmediate(() => g.clock.advance(1001)); return new Promise(() => {}); };
  const r2 = await g.run(explainBody());
  assert.equal(r2.code, 'DEADLINE_EXCEEDED'); assert.equal(g.transport.sent.length, 0); assert.equal(g.db.row(KEY).state, 'released'); assert.equal(g.db.count(), 0);
  // Zeit verbraucht im Gate nach der Reservierung → Storno
  const k = setup({ deadlineMs: 1000, server: { revision: (n) => { if (n === 2) k.clock.advance(2000); return 3; } } });
  const r3 = await k.run(explainBody());
  assert.equal(r3.code, 'DEADLINE_EXCEEDED'); assert.equal(k.db.row(KEY).state, 'released'); assert.equal(k.transport.sent.length, 0);
});

test('P7-AI-11 Gesamtdeadline beim Senden: Abbruch per AbortSignal, Versuch zählt als TIMEOUT', async () => {
  let aborted = false;
  const h = setup({ deadlineMs: 5000 });
  h.deps.transport = createSimulatedCoachTransport([(prompt, signal) => {
    const p = new Promise((_, rej) => signal.addEventListener('abort', () => { aborted = true; rej(Object.assign(new Error('a'), { code: 'TIMEOUT' })); }));
    h.clock.advance(4000); setImmediate(() => h.clock.advance(1500)); return p;
  }]);
  const r = await h.run(explainBody());
  assert.equal(aborted, true); assert.equal(r.code, 'DEADLINE_EXCEEDED'); assert.equal(r.attemptsCounted, 1);
  assert.equal(h.db.row(KEY).outcome, 'TIMEOUT'); assert.equal(h.db.count(), 1);
  assert.equal(r.telemetry[0].outcome, 'TIMEOUT');
  // Antwort trifft erst nach der Frist ein → verworfen, TIMEOUT
  const g = setup({ deadlineMs: 1000 });
  g.deps.transport = createSimulatedCoachTransport([(prompt) => { g.clock.advance(1200); return { text: 'Spät.', referencedCodes: [] }; }]);
  const r2 = await g.run(explainBody());
  assert.equal(r2.code, 'DEADLINE_EXCEEDED'); assert.equal(g.db.row(KEY).outcome, 'TIMEOUT'); assert.equal(r2.result, undefined);
});

test('P7-AI-12 Netzwerkfehler = verbrauchter Versuch, kein automatischer Neuversuch', async () => {
  for (const step of ['network', 'not_sent']) {
    const h = setup({ script: [step] });
    const r = await h.run(explainBody());
    assert.equal(r.code, 'AI_NETWORK_UNCERTAIN'); assert.equal(r.attemptsCounted, 1); assert.equal(h.transport.sent.length, 1); assert.equal(h.db.count(), 1);
    assert.equal(h.db.row(KEY).state, 'committed');
  }
});

test('P7-AI-13 Repair: höchstens einer, neuer Schlüssel, neu gegatet und neu reserviert', async () => {
  for (const first of ['invalid', 'not_json', 'oversize', 'numbers']) {
    const h = setup({ script: [first, 'auto'] });
    const r = await h.run(explainBody());
    assert.equal(r.ok, true, first); assert.equal(r.attemptsCounted, 2); assert.equal(h.db.count(), 2);
    assert.deepEqual(h.transport.sent.map((s) => [s.requestKey, s.repair]), [[KEY, false], [KEY + ':r1', true]]);
    assert.equal(h.db.row(KEY + ':r1').outcome, 'OK'); assert.notEqual(h.db.row(KEY).outcome, 'OK');
    assert.deepEqual(quotaCalls(h.db), ['ai_quota_reserve_key', 'ai_quota_mark_sent', 'ai_quota_commit', 'ai_quota_reserve_key', 'ai_quota_mark_sent', 'ai_quota_commit']);
    assert.equal(h.reads.safety, 7, 'Gate: 3 je Versuch (N1: zusätzlich vor dem Senden) + 1 vor Rückgabe');
  }
  // Safety ändert sich zwischen Versuch und Repair → kein Repair, keine zweite Reservierung
  const g = setup({ script: ['invalid'], server: { revision: (n) => (n <= 3 ? 3 : 9) } });
  const r = await g.run(explainBody());
  assert.equal(r.code, 'BINDING_CHANGED_DISCARD'); assert.equal(r.gate, 'SAFETY_REVISION_CHANGED'); assert.equal(g.transport.sent.length, 1); assert.equal(g.db.count(), 1);
  // Kontingent für den Repair erschöpft
  const q = setup({ script: ['invalid'], limits: { dailyLimit: 1 } });
  const r2 = await q.run(explainBody());
  assert.equal(r2.code, 'QUOTA_EXHAUSTED_NO_REPAIR'); assert.equal(r2.lastError, 'AI_RESPONSE_SCHEMA_INVALID'); assert.equal(q.transport.sent.length, 1);
});

test('P7-AI-14 zweimal ungültige Antwort → abgelehnt, beide gezählt, Engine-Ergebnis bleibt', async () => {
  const h = setup({ script: ['invented_id', 'numbers'] });
  const r = await h.run(selectBody());
  assert.equal(r.code, 'AI_REJECTED_AFTER_REPAIR'); assert.equal(r.engineResultStands, true); assert.equal(r.attemptsCounted, 2);
  assert.equal(r.lastError, 'AI_NUMERIC_OR_RULE_OVERRIDE_REJECTED'); assert.equal(h.transport.sent.length, 2); assert.equal(h.db.count(), 2);
  assert.deepEqual(r.telemetry.map((t) => t.outcome), ['INVALID_RESPONSE', 'INVALID_RESPONSE']);
});

test('P7-AI-15 erneutes Gate vor Rückgabe: Planversion geändert → Antwort verworfen (gezählt)', async () => {
  const h = setup({ server: { version: (n) => (n <= 3 ? 2 : 3) } });
  const r = await h.run(explainBody());
  assert.equal(r.code, 'BINDING_CHANGED_DISCARD'); assert.equal(r.gate, 'PLAN_VERSION_CHANGED'); assert.equal(r.result, undefined);
  assert.equal(r.attemptsCounted, 1); assert.equal(h.db.row(KEY).state, 'committed');
});

test('P7-AI-16 idempotenter Schlüssel: Wiederholung bucht nicht doppelt und sendet nie erneut', async () => {
  const h = setup();
  assert.equal((await h.run(explainBody())).ok, true);
  const r = await h.run(explainBody());
  assert.equal(r.code, 'DUPLICATE_REQUEST'); assert.equal(h.transport.sent.length, 1); assert.equal(h.db.count(), 1); assert.equal(r.attemptsCounted, 0);
  // parallel: derselbe Schlüssel zweimal gleichzeitig → genau ein Versand
  const p = setup();
  const [a, b] = await Promise.all([p.run(explainBody()), p.run(explainBody())]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]); assert.equal(p.transport.sent.length, 1); assert.equal(p.db.count(), 1);
  assert.equal([a, b].find((x) => !x.ok).code, 'DUPLICATE_REQUEST');
});

test('P7-AI-17 Telemetrie ohne Payload: nur Versuch, Ergebnis, Zeit, Bytezahlen', async () => {
  const h = setup({ script: ['invalid', 'auto'] });
  const r = await h.run(selectBody());
  assert.equal(r.telemetry.length, 2);
  for (const t of r.telemetry) {
    assert.deepEqual(Object.keys(t).sort(), ['attempt', 'ms', 'outcome', 'promptBytes', 'responseBytes']);
    assert.equal(typeof t.promptBytes, 'number'); assert.ok(t.promptBytes > 0);
  }
  const s = JSON.stringify(r.telemetry) + JSON.stringify(h.logs);
  for (const needle of ['ex.goblet_squat', 'squat', 'Formulierungs', 'foo', 'bar', 'system', 'payload', KEY]) assert.equal(s.includes(needle), false, needle);
});

test('P7-AI-18 Bündel: aktuell und lauffähig (gleicher Ablauf wie die Quelle)', async () => {
  assert.equal(readFileSync(new URL('../' + OUT, import.meta.url), 'utf8'), buildBundle(), 'node scripts/build-ai-coach.mjs ausführen');
  const B = await import('../' + OUT);
  const h = setup();
  h.deps.transport = B.createSimulatedCoachTransport();
  const r = await B.handleCoachRequest({ userId: 'u1', body: explainBody() }, h.deps);
  assert.equal(r.ok, true); assert.equal(r.attemptsCounted, 1); assert.equal(B.AI_CALLS_ENABLED, false);
  const x = await B.handleCoachRequest({ userId: 'u1', body: explainBody({ requestKey: 'req-0003-abcdef' }) }, { ...h.deps, transport: { kind: 'real', send: async () => ({}) } });
  assert.equal(x.code, 'REAL_CALLS_DISABLED');
});

// ───────────────────────── N1: gemeinsames Server-Gate, Gate vor dem Senden ─────────────────────────

test('N1-AI-01 Produktionsnah: Entwurfs-Policy des Core + Serverkontext aus dem Auth-Pfad → AI_POLICY_BLOCKED, kein Kontingent, kein Versand', async () => {
  for (const body of [explainBody(), selectBody()]) {
    const h = setup();
    h.deps.serverGate = { core: CORE, catalog: EXDB, trustedContextFor: (a) => SA.serverTrustedContext(a, { userId: 'u1', isAdmin: true }) };
    const r = await h.run(body, { isAdmin: true });
    assert.equal(r.code, 'AI_POLICY_BLOCKED'); assert.equal(r.engineResultStands, true);
    assert.ok(r.reasonCodes.includes('POLICY_NOT_APPROVED') && r.reasonCodes.includes('SERVER_AUTHORITY_MISSING'), JSON.stringify(r.reasonCodes));
    assert.equal(h.db.calls.length, 0); assert.equal(h.transport.sent.length, 0); assert.equal(h.reads.safety, 0, 'Policy vor jedem Datenbankzugriff');
  }
  // Policy aus dem Request ist wirkungslos (nur Server-Policy zählt)
  const x = setup(); x.deps.serverGate = { core: CORE, catalog: testCatalog(), trustedContextFor: synCtx };
  const r = await x.run(explainBody({ policy: SYN_POLICY, policyApproved: true }));
  assert.equal(r.code, 'AI_POLICY_BLOCKED'); assert.ok(r.reasonCodes.includes('POLICY_NOT_APPROVED'));
  // synthetische Policy ohne synthetischen Kontext → nicht vertrauenswürdig
  const y = setup(); y.deps.serverGate = testGate({ trustedContextFor: (a) => SA.serverTrustedContext(a, { userId: 'u1' }) });
  assert.equal((await y.run(explainBody())).code, 'AI_POLICY_BLOCKED');
  // Feature fehlt: Policy nur mit auto_training_plan → exercise_selection (auto_substitution) gesperrt, Erklärung erlaubt
  const pol = P.createSyntheticApprovedPolicy({ features: ['auto_training_plan'] });
  const ctx = (a) => P.createTrustedContext({ authority: 'synthetic_test', syntheticRunId: 'synthetic-run-n1-coach', boundAction: a,
    currentRevisions: { profile: 1, safety: 3, exclusions: 0, plan: 2, policyVersion: pol.policyVersion, catalogVersion: pol.catalogVersion } });
  const z = setup(); z.deps.serverGate = testGate({ policy: pol, trustedContextFor: ctx });
  const rz = await z.run(selectBody());
  assert.equal(rz.code, 'AI_POLICY_BLOCKED'); assert.ok(rz.reasonCodes.includes('FEATURE_NOT_RELEASED'));
  assert.equal((await z.run(explainBody({ requestKey: 'req-0009-abcdef' }))).ok, true);
});

test('N1-AI-02 Katalog-Gate (exercise_selection): IDs müssen im Serverkatalog existieren, erlaubt sein und zum Muster passen', async () => {
  const cases = [
    [{ squat: ['ex.goblet_squat', 'ex.erfunden'] }, 'CATALOG_ID_UNKNOWN'],
    [{ squat: ['ex.draft_lunge'] }, 'CATALOG_ID_NOT_ALLOWED'],
    [{ squat: ['ex.bench'] }, 'CATALOG_PATTERN_MISMATCH'],
    [{ squat: ['EX.Goblet'] }, 'CATALOG_IDS_INVALID'],
    [{ squat: [] }, 'CATALOG_IDS_INVALID'],
  ];
  for (const [byPattern, code] of cases) {
    const h = setup();
    const r = await h.run(selectBody({ input: { candidateSpace: { ok: true, byPattern } } }));
    assert.equal(r.code, code, JSON.stringify(byPattern)); assert.equal(h.db.calls.length, 0); assert.equal(h.transport.sent.length, 0);
  }
  // simulierte Einträge nur mit ausdrücklicher Erlaubnis
  const simCat = testCatalog([catEntry('sim.goblet_squat', { provenance: { status: 'verified', simulated: true } })]);
  const body = selectBody({ input: { candidateSpace: { ok: true, byPattern: { squat: ['sim.goblet_squat'] } } } });
  const a = setup(); a.deps.serverGate = testGate({ catalog: simCat });
  assert.equal((await a.run(body)).code, 'CATALOG_ID_NOT_ALLOWED');
  const b = setup(); b.deps.serverGate = testGate({ catalog: simCat, allowSimulated: true });
  assert.equal((await b.run(body)).ok, true);
  // Cardio-Modalitäten: Kategorie cardio Pflicht
  const c = setup();
  const cardio = (ids) => ({ task: 'cardio_modality_selection', requestKey: KEY, binding: { safetyRevision: 3, planVersion: 2 }, input: { allowedModalityIds: ids } });
  assert.equal((await c.run(cardio(['ex.goblet_squat']))).code, 'CATALOG_CATEGORY_MISMATCH');
  assert.equal((await c.run(cardio(['ex.bike']))).ok, true);
});

test('N1-AI-03 akute Warnmeldung im Request (Core) sperrt vor allem anderen; fehlendes Server-Gate → fail closed', async () => {
  const h = setup();
  const r = await h.run(explainBody({ check: { emergencySigns: 'yes' } }));
  assert.equal(r.code, 'SAFETY_WARNING_IN_REQUEST'); assert.ok(r.reasonCodes.length > 0); assert.equal(h.db.calls.length, 0); assert.equal(h.transport.sent.length, 0);
  for (const sg of [undefined, { core: CORE }, { catalog: testCatalog() }, { core: { policyGate: () => ({}) }, catalog: testCatalog() }, { core: CORE, catalog: { byId: () => null } }]) {
    const x = setup(); x.deps.serverGate = sg;
    assert.equal((await x.run(explainBody())).code, 'SERVER_MISCONFIGURED'); assert.equal(x.db.calls.length, 0);
  }
});

test('N1-AI-04 Gate unmittelbar vor dem Senden (nach mark_sent): Abweichung → nicht gesendet, gezählt, als NOT_SENT_GATE_CHANGED verbucht', async () => {
  for (const [server, gateCode] of [[{ revision: (n) => (n <= 2 ? 3 : 4) }, 'SAFETY_REVISION_CHANGED'], [{ version: (n) => (n <= 2 ? 2 : 3) }, 'PLAN_VERSION_CHANGED'],
    [{ active: (n) => n <= 2 }, 'ACCOUNT_INACTIVE']]) {
    const h = setup({ server });
    const r = await h.run(explainBody());
    assert.equal(r.code, gateCode); assert.equal(r.notSent, true); assert.equal(h.transport.sent.length, 0, 'nichts gesendet');
    assert.equal(r.attemptsCounted, 1, 'Storno nach mark_sent ausgeschlossen → zählt'); assert.equal(h.db.count(), 1);
    assert.deepEqual(h.db.row(KEY), { state: 'committed', day: '2026-12-14', outcome: 'NOT_SENT_GATE_CHANGED' });
    assert.deepEqual(quotaCalls(h.db), ['ai_quota_reserve_key', 'ai_quota_mark_sent', 'ai_quota_commit']);
    assert.deepEqual(r.telemetry.map((t) => t.outcome), ['NOT_SENT_GATE_CHANGED']);
  }
  // Policy/Kontext ändert sich (gemeinsames Gate) erst beim Gate vor dem Senden → ebenfalls kein Versand
  let n = 0;
  const g = setup(); g.deps.serverGate = testGate({ trustedContextFor: (a) => { n++; if (n >= 3) throw new Error('ctx'); return synCtx(a); } });
  const rg = await g.run(explainBody());
  assert.equal(rg.code, 'SERVER_GATE_ERROR'); assert.equal(g.transport.sent.length, 0); assert.equal(g.db.row(KEY).outcome, 'NOT_SENT_GATE_CHANGED');
  // Verbuchung schlägt fehl → accountingPending, trotzdem kein Versand
  const c = setup({ server: { revision: (k) => (k <= 2 ? 3 : 4) } });
  c.db.hooks.ai_quota_commit = async () => { throw new Error('db'); };
  const rc = await c.run(explainBody());
  assert.equal(rc.code, 'SAFETY_REVISION_CHANGED'); assert.equal(rc.accountingPending, true); assert.equal(c.transport.sent.length, 0); assert.equal(c.db.row(KEY).state, 'sent');
  // Repair-Versuch: Abweichung vor dem Senden des Repairs → BINDING_CHANGED_DISCARD, Repair nicht gesendet
  const rp = setup({ script: ['invalid'], server: { revision: (k) => (k <= 5 ? 3 : 4) } });
  const rr = await rp.run(explainBody());
  assert.equal(rr.code, 'BINDING_CHANGED_DISCARD'); assert.equal(rr.gate, 'SAFETY_REVISION_CHANGED'); assert.equal(rp.transport.sent.length, 1);
  assert.equal(rp.db.row(KEY + ':r1').outcome, 'NOT_SENT_GATE_CHANGED'); assert.equal(rr.attemptsCounted, 2);
});

test('N1-AI-05 Gate nach Verbuchung vor Rückgabe: Safety geändert → Ergebnis verworfen (gezählt)', async () => {
  const h = setup({ server: { revision: (n) => (n <= 3 ? 3 : 5) } });
  const r = await h.run(selectBody());
  assert.equal(r.code, 'BINDING_CHANGED_DISCARD'); assert.equal(r.gate, 'SAFETY_REVISION_CHANGED'); assert.equal(r.result, undefined);
  assert.equal(h.transport.sent.length, 1); assert.equal(h.db.row(KEY).outcome, 'OK'); assert.equal(r.attemptsCounted, 1);
});

test('REL-AI-02 Anbieterfehler (429/5xx/Auth/Anfrage/Ablehnung) → definierter Code, Versuch verbucht, kein Repair/Neuversuch', async () => {
  const cases = { AI_RATE_LIMITED: 'AI_RATE_LIMITED', AI_UNAVAILABLE: 'AI_UNAVAILABLE', AI_AUTH: 'AI_AUTH', AI_BAD_REQUEST: 'AI_BAD_REQUEST', REFUSAL: 'AI_REFUSED' };
  for (const [code, expected] of Object.entries(cases)) {
    const h = setup({ script: [() => { throw Object.assign(new Error(code), { code }); }] });
    const r = await h.run(explainBody());
    assert.equal(r.code, expected, code); assert.equal(r.attemptsCounted, 1); assert.equal(h.transport.sent.length, 1);
    assert.equal(h.db.row(KEY).state, 'committed'); assert.equal(h.db.row(KEY).outcome, code); assert.equal(r.engineResultStands, true);
  }
  // unbekannter Code bleibt unsicher (Netzwerk)
  const h = setup({ script: [() => { throw Object.assign(new Error('x'), { code: 'HTTP_418' }); }] });
  assert.equal((await h.run(explainBody())).code, 'AI_NETWORK_UNCERTAIN');
});
