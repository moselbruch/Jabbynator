// Beta (E-K3) – verbindliche serverseitige KI-Kostenbegrenzung: ../supabase/functions/_shared/ai-budget.ts und ihre
// Verdrahtung in generate-plan, analyze-food und ai-coach (echter Transportpfad). Nur Attrappen: kein Netz, keine KI.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { call, reset, anthropic, supa } from './setup/edge.mjs';
import { meal } from './fixtures.mjs';
import { readAiBudgetConfig, aiBudgetGate, recordAiCost, AI_BUDGET_ENV_VARS, AI_BUDGET_DEFAULT_USD, AI_BUDGET_DEFAULT_WARN_RATIO } from '../supabase/functions/_shared/ai-budget.ts';
import { createAnthropicCoachTransport } from '../supabase/functions/ai-coach/anthropic-transport.ts';
import { buildCoachPrompt } from '../js/ai-coach-server-core.js';
import { buildAiContext } from '../js/training-engine/ai-interface.js';

const genHandler = globalThis.__handler;
await import('../supabase/functions/analyze-food/index.ts');
const foodHandler = globalThis.__handler;
globalThis.__handler = genHandler;
const food = async (body) => { const r = await foodHandler(new Request('http://localhost.invalid/analyze-food', { method: 'POST', headers: { Authorization: 'Bearer test-token' }, body: JSON.stringify(body) })); return { status: r.status, json: await r.json() }; };
const names = () => supa.rpcs.map((r) => r.name);
const B = supa.budget;
const env = (o) => ({ get: (k) => o[k] });
/** Umgebung der Attrappe vorübergehend ändern. */
async function withEnv(over, fn) {
  const orig = globalThis.Deno.env.get;
  globalThis.Deno.env.get = (k) => (k in over ? over[k] : orig(k));
  try { return await fn(); } finally { globalThis.Deno.env.get = orig; }
}
/** console.warn/error mitschneiden. */
async function capture(fn) {
  const lines = []; const w = console.warn, e = console.error;
  console.warn = (...a) => lines.push(a.join(' ')); console.error = (...a) => lines.push(a.join(' '));
  try { await fn(); } finally { console.warn = w; console.error = e; }
  return lines;
}
beforeEach(reset);

test('BETA-AB-01 Konfiguration: Standard 20 USD / 0,5; ungültige Werte → AI_BUDGET_CONFIG_INVALID (fail closed, keine Abfrage)', async () => {
  assert.deepEqual(AI_BUDGET_ENV_VARS, ['AZM_AI_MONTHLY_BUDGET_USD', 'AZM_AI_BUDGET_WARN_RATIO']);
  assert.deepEqual([AI_BUDGET_DEFAULT_USD, AI_BUDGET_DEFAULT_WARN_RATIO], [20, 0.5]);
  assert.deepEqual(readAiBudgetConfig(env({})), { ok: true, budgetUsd: 20, warnRatio: 0.5 });
  assert.deepEqual(readAiBudgetConfig(env({ AZM_AI_MONTHLY_BUDGET_USD: ' 7.5 ', AZM_AI_BUDGET_WARN_RATIO: '0.8' })), { ok: true, budgetUsd: 7.5, warnRatio: 0.8 });
  for (const o of [{ AZM_AI_MONTHLY_BUDGET_USD: 'x' }, { AZM_AI_MONTHLY_BUDGET_USD: '0' }, { AZM_AI_MONTHLY_BUDGET_USD: '-1' }, { AZM_AI_BUDGET_WARN_RATIO: '0' }, { AZM_AI_BUDGET_WARN_RATIO: '1.5' }, { AZM_AI_BUDGET_WARN_RATIO: 'halb' }]) {
    assert.deepEqual(readAiBudgetConfig(env(o)), { ok: false, code: 'AI_BUDGET_CONFIG_INVALID' }, JSON.stringify(o));
  }
  const client = { rpc: async () => { throw new Error('darf nicht gerufen werden'); } };
  await capture(async () => assert.deepEqual(await aiBudgetGate(client, env({ AZM_AI_MONTHLY_BUDGET_USD: 'x' }), { fn: 't' }), { ok: false, code: 'AI_BUDGET_CONFIG_INVALID' }));
});

test('BETA-AB-02 Prüfung: frei/erschöpft, Warnzeile genau einmal je Monat, Lesefehler → AI_BUDGET_UNAVAILABLE', async () => {
  const mk = (data, error = null) => ({ calls: [], async rpc(n, a) { this.calls.push([n, a]); if (data instanceof Error) throw data; return { data, error }; } });
  const warn = [];
  let c = mk({ ok: true, month: '2026-12', spentUsd: 3, exhausted: false, warn: false, warnFirst: false });
  assert.deepEqual(await aiBudgetGate(c, env({}), { fn: 't', log: (l) => warn.push(l) }), { ok: true, spentUsd: 3, budgetUsd: 20, warn: false, month: '2026-12' });
  assert.deepEqual(c.calls, [['ai_budget_check', { p_budget_usd: 20, p_warn_ratio: 0.5 }]]);
  c = mk({ ok: true, month: '2026-12', spentUsd: 12.345, exhausted: false, warn: true, warnFirst: true });
  assert.equal((await aiBudgetGate(c, env({}), { fn: 't', log: (l) => warn.push(l) })).ok, true);
  assert.deepEqual(warn, ['KI-Budget: Warnschwelle erreicht – 12.35 von 20.00 USD im Monat 2026-12 (Schwelle 50 %).']);
  c = mk({ ok: true, month: '2026-12', spentUsd: 15, exhausted: false, warn: true, warnFirst: false });
  await aiBudgetGate(c, env({}), { fn: 't', log: (l) => warn.push(l) });
  assert.equal(warn.length, 1, 'keine zweite Warnung');
  await capture(async () => {
    c = mk({ ok: true, month: '2026-12', spentUsd: 20, exhausted: true, warn: true, warnFirst: false });
    assert.deepEqual(await aiBudgetGate(c, env({}), { fn: 't' }), { ok: false, code: 'AI_BUDGET_EXHAUSTED', spentUsd: 20, budgetUsd: 20 });
    // eigene Rechnung greift auch, wenn die Datenbank exhausted=false meldet (z. B. kleineres Budget als beim Merker)
    c = mk({ ok: true, month: '2026-12', spentUsd: 6, exhausted: false, warn: true, warnFirst: false });
    assert.equal((await aiBudgetGate(c, env({ AZM_AI_MONTHLY_BUDGET_USD: '5' }), { fn: 't' })).code, 'AI_BUDGET_EXHAUSTED');
    for (const bad of [mk(null, { message: 'function ai_budget_check does not exist' }), mk(new Error('netz')), mk({ ok: true }), mk({ ok: false, code: 'INVALID' }), mk(null),
      mk({ ok: true, spentUsd: 'viel', exhausted: false })]) {
      assert.deepEqual(await aiBudgetGate(bad, env({}), { fn: 't' }), { ok: false, code: 'AI_BUDGET_UNAVAILABLE' });
    }
  });
  // Kosteneintrag: nur Metadaten, gerundete Tokenzahlen; Fehler → false (nur Log)
  c = mk({ ok: true, id: 1 });
  assert.equal(await recordAiCost(c, 'u1', { fn: 't', purpose: 'food', model: 'claude-sonnet-5-5', inputTokens: 10.4, outputTokens: 2, estUsd: 0.01, code: 'OK', ms: 5 }), true);
  assert.deepEqual(c.calls[0], ['ai_cost_record', { p_user: 'u1', p_purpose: 'food', p_model: 'claude-sonnet-5-5', p_input_tokens: 10, p_output_tokens: 2, p_est_usd: 0.01 }]);
  await capture(async () => assert.equal(await recordAiCost(mk(null, { message: 'x' }), 'u1', { fn: 't', purpose: 'food', model: 'm', inputTokens: 0, outputTokens: 0, estUsd: 0 }), false));
});

test('BETA-AB-03 generate-plan/analyze-food: Budget erschöpft bzw. nicht lesbar → kein KI-Aufruf, Code, Kontingent zurückgegeben', async () => {
  for (const [setup, code] of [[() => { B.spentUsd = 20; }, 'AI_BUDGET_EXHAUSTED'], [() => { B.fail = 'error'; }, 'AI_BUDGET_UNAVAILABLE'], [() => { B.fail = 'throw'; }, 'AI_BUDGET_UNAVAILABLE'], [() => { B.fail = 'shape'; }, 'AI_BUDGET_UNAVAILABLE']]) {
    await capture(async () => {
      reset(); supa.usage = 4; setup();
      const r = await call(meal());
      assert.equal(r.status, 503); assert.equal(r.json.code, code);
      assert.equal(anthropic.calls.length, 0, 'kein KI-Aufruf');
      assert.deepEqual(names(), ['ai_quota_reserve', 'ai_quota_release']); assert.equal(supa.usage, 4, 'Kontingent zurückgegeben');
      assert.equal(B.records.length, 0);
      reset(); supa.usage = 4; setup();
      const f = await food({ text: 'Apfel' });
      assert.equal(f.status, 503); assert.equal(f.json.code, code);
      assert.equal(anthropic.calls.length, 0);
      assert.deepEqual(names(), ['ai_quota_reserve', 'ai_quota_release']); assert.equal(supa.usage, 4);
    });
  }
  // ungültige Umgebung: ebenfalls kein Aufruf
  await capture(() => withEnv({ AZM_AI_MONTHLY_BUDGET_USD: 'abc' }, async () => {
    reset();
    const r = await call(meal());
    assert.equal(r.json.code, 'AI_BUDGET_CONFIG_INVALID'); assert.equal(anthropic.calls.length, 0); assert.equal(supa.usage, 0);
  }));
});

test('BETA-AB-04 Erfolg: Prüfung vor dem Aufruf mit Env-Werten, Kosteneintrag aus der Kostenschätzung, Warnzeile einmalig', async () => {
  await withEnv({ AZM_AI_MONTHLY_BUDGET_USD: '1', AZM_AI_BUDGET_WARN_RATIO: '0.01' }, async () => {
    anthropic.next = { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ is_food: true, title: 'Apfel', items: [], note: '', micros: {} }) }],
      usage: { input_tokens: 1000, output_tokens: 500 } };
    const lines = await capture(async () => {
      const f = await food({ text: 'Apfel' });
      assert.equal(f.status, 200); assert.equal(anthropic.calls.length, 1);
      // Reihenfolge: Budgetprüfung vor dem Aufruf, Eintrag danach
      assert.deepEqual(B.calls.map((c) => c.name), ['ai_budget_check', 'ai_cost_record']);
      assert.deepEqual(B.calls[0].args, { p_budget_usd: 1, p_warn_ratio: 0.01 });
      // claude-opus-5-5 (Attrappen-Umgebung): 1000 × 4 + 500 × 20 USD je 1 Mio. Token = 0,014 USD
      assert.deepEqual(B.records[0], { p_user: 'test-user', p_purpose: 'food', p_model: 'claude-opus-5-5', p_input_tokens: 1000, p_output_tokens: 500, p_est_usd: 0.014 });
      assert.ok(!JSON.stringify(B.records).includes('Apfel'), 'keine Inhalte im Kostenprotokoll');
      // zweiter Aufruf: Schwelle (0,01 USD) überschritten → genau eine Warnzeile
      await food({ text: 'Birne' }); await food({ text: 'Kiwi' });
      assert.equal(B.records.length, 3);
    });
    assert.equal(lines.filter((l) => l.startsWith('KI-Budget: Warnschwelle erreicht')).length, 1, lines.join('\n'));
    anthropic.next = null;
    reset();
    const r = await call(meal());
    assert.equal(r.status, 200);
    assert.equal(B.records.length, 1); assert.equal(B.records[0].p_purpose, 'plan_meal'); assert.equal(B.records[0].p_model, 'claude-opus-5-5');
    assert.deepEqual(B.calls.map((c) => c.name), ['ai_budget_check', 'ai_cost_record']);
  });
});

test('BETA-AB-05 ai-coach echter Transport: Budget vor jedem Versand (fail closed → NOT_SENT, kein fetch), Kosteneintrag; index.ts prüft vor der Reservierung', async () => {
  const m = { AI_COACH_REAL_TRANSPORT: 'true', ANTHROPIC_API_KEY: 'test-key-not-real', AZM_AI_MODEL: 'claude-opus-5-5' };
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push(url); return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"text":"x","referencedCodes":[]}' }], stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 100 } }), { status: 200 }); };
  const prompt = buildCoachPrompt(buildAiContext('explanation', { decision: 'LOAD_INCREASE', codes: ['TOP_OF_RANGE_HIT'], numbers: [] }, { safetyRevision: '3', planVersion: '2', locale: 'de' }));
  const records = [];
  for (const gate of [async () => false, async () => { throw new Error('db'); }]) {
    const t = createAnthropicCoachTransport({ env: env(m), aiCallsEnabled: true, fetchImpl, budget: { gate, record: async (e) => records.push(e) } }).transport;
    await assert.rejects(t.send({ requestKey: 'k-12345678', prompt, signal: new AbortController().signal }), (e) => e.code === 'NOT_SENT');
  }
  assert.equal(calls.length, 0, 'kein fetch bei gesperrtem Budget'); assert.equal(records.length, 0);
  const t = createAnthropicCoachTransport({ env: env(m), aiCallsEnabled: true, fetchImpl, now: () => 0,
    budget: { gate: async () => true, record: async (e) => { records.push(e); throw new Error('Eintrag scheitert – Versand bleibt gültig'); } } }).transport;
  assert.equal(await t.send({ requestKey: 'k-12345678', prompt, signal: new AbortController().signal }), '{"text":"x","referencedCodes":[]}');
  assert.equal(calls.length, 1);
  assert.deepEqual(records, [{ fn: 'ai-coach', purpose: 'coach', model: 'claude-opus-5-5', code: 'OK', ms: 0, inputTokens: 2000, outputTokens: 100, estUsd: 0.01 }]);
  // Verdrahtung in index.ts: Prüfung nur auf dem echten Pfad, vor handleCoachRequest (= vor jeder Reservierung)
  const idx = readFileSync(new URL('../supabase/functions/ai-coach/index.ts', import.meta.url), 'utf8');
  const pre = idx.indexOf('if (deps.transport.kind !== "simulated") {'), core = idx.indexOf('await COACH.handleCoachRequest(');
  assert.ok(pre > 0 && pre < core, 'Budgetprüfung vor dem Kern');
  assert.match(idx.slice(pre, core), /aiBudgetGate\(admin, Deno\.env, \{ fn: "ai-coach" \}\)[\s\S]*AI_BUDGET_STATUS\[b\.code\]/);
  assert.match(idx, /budget: \{ gate: async \(\) => \(await aiBudgetGate\(admin, Deno\.env, \{ fn: "ai-coach" \}\)\)\.ok, record: \(e\) => recordAiCost\(admin, userId, e\) \}/);
});
