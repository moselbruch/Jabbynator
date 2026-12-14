// N2 – vorbereiteter Anthropic-Transport der Edge Function ai-coach (supabase/functions/ai-coach/anthropic-transport.ts).
// Nur mit gefälschtem fetch: kein Netz, kein Schlüssel, keine echten KI-Aufrufe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ANTHROPIC_URL, ANTHROPIC_VERSION, ANTHROPIC_TRANSPORT_LIMITS, realTransportGate, buildAnthropicRequest, extractAnthropicText,
  createAnthropicCoachTransport, selectCoachTransport,
} from '../supabase/functions/ai-coach/anthropic-transport.ts';
import { AI_PURPOSES, readAiConfig } from '../supabase/functions/_shared/ai-config.ts';
import { buildCoachPrompt, handleCoachRequest, createSimulatedCoachTransport } from '../js/ai-coach-server-core.js';
import { AI_CALLS_ENABLED, buildAiContext, validateAiResponse } from '../js/training-engine/ai-interface.js';
import * as P from '../js/core/policy.js';
import * as SA from '../js/core/server-adapter.js';

const KEY = 'test-key-not-real';
const env = (o = {}) => { const m = { AI_COACH_REAL_TRANSPORT: 'true', ANTHROPIC_API_KEY: KEY, AZM_AI_MODEL: 'claude-opus-5-5', ...o }; return { get: (k) => m[k] }; };
function fakeFetch(respond = () => okMsg('{"text":"x","referencedCodes":[]}')) {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return respond(url, init); };
  f.calls = calls;
  return f;
}
const okMsg = (text, o = {}) => new Response(JSON.stringify({ id: 'msg_x', type: 'message', role: 'assistant', model: 'claude-opus-5-5',
  content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }], stop_reason: 'end_turn', ...o }), { status: 200, headers: { 'content-type': 'application/json' } });
const explainCtx = () => buildAiContext('explanation', { decision: 'LOAD_INCREASE', codes: ['TOP_OF_RANGE_HIT'], numbers: [] }, { safetyRevision: '3', planVersion: '2', locale: 'de' });
const sig = () => new AbortController().signal;

test('N2-TR-01 Sperren: Kern-Schalter, Umgebungs-Schalter und Schlüssel – jede einzeln schließt; Standard simuliert', async () => {
  assert.equal(AI_CALLS_ENABLED, false, 'Kern bleibt in dieser Phase gesperrt');
  assert.deepEqual(realTransportGate(env(), false), { ok: false, code: 'AI_CALLS_DISABLED' });
  for (const v of [undefined, '', 'TRUE', '1', 'yes', 'false']) {
    assert.deepEqual(realTransportGate(env({ AI_COACH_REAL_TRANSPORT: v }), true), { ok: false, code: 'REAL_TRANSPORT_NOT_ENABLED' }, String(v));
  }
  for (const v of [undefined, '', '   ']) assert.deepEqual(realTransportGate(env({ ANTHROPIC_API_KEY: v }), true), { ok: false, code: 'API_KEY_MISSING' });
  // E-K2: ohne AZM_AI_MODEL gilt das Standardmodell claude-sonnet-5-5; unbekannte Werte bleiben ein Fehler.
  for (const v of [undefined, '', '  ']) assert.equal(realTransportGate(env({ AZM_AI_MODEL: v }), true).cfg.model, 'claude-sonnet-5-5');
  for (const v of ['claude-erfunden', 'gpt-x', 'claude-opus-5-5-20260101']) assert.deepEqual(realTransportGate(env({ AZM_AI_MODEL: v }), true), { ok: false, code: 'AI_MODEL_NOT_ALLOWED' });
  assert.equal(realTransportGate(env(), true).ok, true);
  assert.equal(realTransportGate(env({ AZM_AI_MODEL: 'claude-haiku-5-5' }), true).cfg.model, 'claude-haiku-5-5');
  const f = fakeFetch();
  for (const [e, on] of [[env(), false], [env({ AI_COACH_REAL_TRANSPORT: undefined }), true], [env({ ANTHROPIC_API_KEY: undefined }), true], [env({ AZM_AI_MODEL: 'claude-erfunden' }), true]]) {
    assert.equal(createAnthropicCoachTransport({ env: e, aiCallsEnabled: on, fetchImpl: f }).ok, false);
    const t = selectCoachTransport({ env: e, aiCallsEnabled: on, simulated: () => createSimulatedCoachTransport(), fetchImpl: f });
    assert.equal(t.kind, 'simulated');
  }
  // Produktive Verdrahtung: index.ts reicht den Kern-Schalter durch (heute false) → immer simuliert
  const idx = readFileSync(new URL('../supabase/functions/ai-coach/index.ts', import.meta.url), 'utf8');
  assert.match(idx, /selectCoachTransport\(\{ env: Deno\.env, aiCallsEnabled: \(COACH\.AI_CALLS_ENABLED as boolean\) === true,/);
  assert.equal(selectCoachTransport({ env: env(), aiCallsEnabled: AI_CALLS_ENABLED, simulated: () => createSimulatedCoachTransport(), fetchImpl: f }).kind, 'simulated');
  assert.equal(f.calls.length, 0, 'nie ein Aufruf');
});

test('N2-TR-02 Anfrage: Messages API, Modell, Header, Systemprompt aus buildCoachPrompt, minimaler Body, Signal durchgereicht', async () => {
  const f = fakeFetch();
  const t = createAnthropicCoachTransport({ env: env(), aiCallsEnabled: true, fetchImpl: f });
  assert.equal(t.ok, true); assert.equal(t.transport.kind, 'anthropic');
  const prompt = buildCoachPrompt(explainCtx());
  const s = sig();
  const out = await t.transport.send({ requestKey: 'req-0001-abcdef', prompt, signal: s });
  assert.equal(out, '{"text":"x","referencedCodes":[]}');
  assert.equal(f.calls.length, 1);
  const c = f.calls[0];
  assert.equal(c.url, ANTHROPIC_URL); assert.equal(c.init.method, 'POST'); assert.ok(c.init.signal instanceof AbortSignal); assert.equal(c.init.signal.aborted, false);
  assert.deepEqual(c.init.headers, { 'content-type': 'application/json', 'x-api-key': KEY, 'anthropic-version': ANTHROPIC_VERSION });
  assert.deepEqual(Object.keys(c.body).sort(), ['max_tokens', 'messages', 'model', 'output_config', 'system']);
  assert.equal(c.body.model, 'claude-opus-5-5'); assert.equal(c.body.max_tokens, AI_PURPOSES.coach.maxTokens);
  assert.equal(c.body.system, prompt.system); assert.deepEqual(c.body.output_config, { effort: 'low' });
  assert.equal(c.body.messages.length, 1); assert.equal(c.body.messages[0].role, 'user');
  const user = JSON.parse(c.body.messages[0].content);
  assert.deepEqual(Object.keys(user).sort(), ['immutableRules', 'locale', 'outputContract', 'payload', 'repair', 'task']);
  assert.equal(user.task, 'explanation'); assert.equal('system' in user, false);
  assert.equal(c.init.body.includes(KEY), false, 'Schlüssel nie im Body');
  assert.deepEqual(buildAnthropicRequest(buildCoachPrompt(explainCtx(), 'AI_RESPONSE_SCHEMA_INVALID'), readAiConfig(env(), 'coach')).messages[0].content.includes('previousErrorCode'), true);
});

test('N2-TR-03 Antwort: Textblöcke, Codezaun, thinking ignoriert → Kern-Validator; Fehler nur als Codes', async () => {
  const ctx = explainCtx();
  const text = extractAnthropicText(JSON.parse(await okMsg('```json\n{"text":"Die Engine hat entschieden.","referencedCodes":["TOP_OF_RANGE_HIT"]}\n```').text()));
  assert.equal(validateAiResponse(ctx, JSON.parse(text)).ok, true, 'Ausgabe passt zum bestehenden Validator');
  assert.throws(() => extractAnthropicText({ content: [], stop_reason: 'refusal' }), (e) => e.code === 'REFUSAL');
  assert.throws(() => extractAnthropicText({ nope: 1 }), (e) => e.code === 'RESPONSE_SHAPE');
  const run = async (respond) => {
    const f = fakeFetch(respond);
    const t = createAnthropicCoachTransport({ env: env(), aiCallsEnabled: true, fetchImpl: f }).transport;
    try { return { v: await t.send({ requestKey: 'k-12345678', prompt: buildCoachPrompt(ctx), signal: sig() }) }; } catch (e) { return { code: e.code, msg: String(e.message) }; }
  };
  assert.deepEqual(await run(() => new Response('{"type":"error"}', { status: 429 })), { code: 'AI_RATE_LIMITED', msg: 'AI_RATE_LIMITED' });
  assert.deepEqual(await run(() => new Response('x', { status: 401 })), { code: 'AI_AUTH', msg: 'AI_AUTH' });
  for (const st of [500, 502, 503, 504, 529]) assert.equal((await run(() => new Response('x', { status: st }))).code, 'AI_UNAVAILABLE', String(st));
  assert.equal((await run(() => new Response('x', { status: 400 }))).code, 'AI_BAD_REQUEST');
  assert.equal((await run(() => { throw new TypeError(`fetch failed ${KEY}`); })).code, 'NETWORK');
  assert.equal((await run(() => new Response('kein json', { status: 200 }))).code, 'RESPONSE_SHAPE');
  assert.equal((await run(() => okMsg('', { stop_reason: 'refusal', content: [] }))).code, 'REFUSAL');
  assert.equal((await run(() => new Response('{}', { status: 200, headers: { 'content-length': String(10 ** 7) } }))).code, 'RESPONSE_TOO_LARGE');
  assert.equal((await run(() => new Response('"' + 'x'.repeat(ANTHROPIC_TRANSPORT_LIMITS.maxResponseBytes) + '"', { status: 200 }))).code, 'RESPONSE_TOO_LARGE');
  for (const r of [await run(() => { throw new Error(KEY); })]) assert.equal(JSON.stringify(r).includes(KEY), false, 'Schlüssel nie in Fehlern');
});

test('N2-TR-04 Deadline: abgebrochenes Signal → TIMEOUT bzw. NOT_SENT vor dem Versand; Umschalten zur Laufzeit → NOT_SENT', async () => {
  const ac = new AbortController();
  const f = fakeFetch((_, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')), { once: true })));
  const t = createAnthropicCoachTransport({ env: env(), aiCallsEnabled: true, fetchImpl: f }).transport;
  const p = t.send({ requestKey: 'k-12345678', prompt: buildCoachPrompt(explainCtx()), signal: ac.signal });
  ac.abort();
  await assert.rejects(p, (e) => e.code === 'TIMEOUT');
  await assert.rejects(t.send({ requestKey: 'k-12345678', prompt: buildCoachPrompt(explainCtx()), signal: ac.signal }), (e) => e.code === 'NOT_SENT');
  assert.equal(f.calls.length, 1);
  const m = { AI_COACH_REAL_TRANSPORT: 'true', ANTHROPIC_API_KEY: KEY, AZM_AI_MODEL: 'claude-opus-5-5' };
  const f2 = fakeFetch();
  const t2 = createAnthropicCoachTransport({ env: { get: (k) => m[k] }, aiCallsEnabled: true, fetchImpl: f2 }).transport;
  m.AI_COACH_REAL_TRANSPORT = 'false';
  await assert.rejects(t2.send({ requestKey: 'k-12345678', prompt: buildCoachPrompt(explainCtx()), signal: sig() }), (e) => e.code === 'NOT_SENT');
  assert.equal(f2.calls.length, 0, 'Sperre bei jedem Versand');
});

test('N2-TR-05 Kern weist den echten Transport ab (AI_CALLS_ENABLED=false): REAL_CALLS_DISABLED, keine Reservierung, kein fetch', async () => {
  const f = fakeFetch();
  const t = createAnthropicCoachTransport({ env: env(), aiCallsEnabled: true, fetchImpl: f }).transport; // Sperre absichtlich umgangen
  const rpcs = [];
  const catalog = { exercises: () => [], byId: () => null, recommendable: () => false };
  const r = await handleCoachRequest({ userId: 'u1', body: { task: 'explanation', requestKey: 'req-0001-abcdef', binding: { safetyRevision: 3, planVersion: 2 },
    input: { decision: 'LOAD_INCREASE', codes: ['TOP_OF_RANGE_HIT'], numbers: [] } } }, {
    rpc: async (n) => { rpcs.push(n); return {}; }, readAccount: async () => ({ active: true }), readSafety: async () => ({ revision: 3, openWarnings: 0, blocked: false }),
    readPlanHead: async () => ({ version: 2 }), transport: t, now: () => 0, serverGate: { core: { ...P, ...SA }, catalog },
  });
  assert.equal(r.code, 'REAL_CALLS_DISABLED'); assert.deepEqual(rpcs, []); assert.equal(f.calls.length, 0);
});

test('REL-AI-01 Zentrale KI-Konfiguration: Allowlist, Zweckgrenzen, Kostenschätzung, Fehlerabbildung, Protokoll ohne Inhalte', async () => {
  const { AI_MODEL_ALLOWLIST, estimateAiCost, mapAiError, aiErrorFromStatus, apiKeyFrom, AI_ENV_VARS } = await import('../supabase/functions/_shared/ai-config.ts');
  const e = (o) => ({ get: (k) => o[k] });
  // E-K2: fehlende/leere Variable → Standardmodell (Allowlist-Preis), unbekannter Wert → Fehler
  const { AI_DEFAULT_MODEL } = await import('../supabase/functions/_shared/ai-config.ts');
  assert.equal(AI_DEFAULT_MODEL, 'claude-sonnet-5-5'); assert.ok(AI_MODEL_ALLOWLIST[AI_DEFAULT_MODEL]);
  for (const o of [{}, { AZM_AI_MODEL: '' }, { AZM_AI_MODEL: '   ' }]) {
    const d = readAiConfig(e(o), 'food');
    assert.equal(d.ok, true); assert.equal(d.model, 'claude-sonnet-5-5'); assert.deepEqual(d.price, AI_MODEL_ALLOWLIST['claude-sonnet-5-5']);
  }
  assert.deepEqual(readAiConfig(e({ AZM_AI_MODEL: 'claude-erfunden' }), 'food'), { ok: false, code: 'AI_MODEL_NOT_ALLOWED' });
  assert.deepEqual(readAiConfig(e({ AZM_AI_MODEL: 'claude-opus-5-5' }), 'nix'), { ok: false, code: 'AI_PURPOSE_UNKNOWN' });
  assert.deepEqual(readAiConfig(e({ AZM_AI_MODEL: 'claude-opus-5-5', AZM_AI_PRICE_INPUT_USD_PER_MTOK: 'x' }), 'food'), { ok: false, code: 'AI_PRICE_INVALID' });
  const c = readAiConfig(e({ AZM_AI_MODEL: 'claude-opus-5-5' }), 'plan_training');
  assert.deepEqual(c, { ok: true, purpose: 'plan_training', model: 'claude-opus-5-5', maxTokens: 21000, timeoutMs: 70000, effort: 'medium', price: AI_MODEL_ALLOWLIST['claude-opus-5-5'] });
  assert.equal(readAiConfig(e({ AZM_AI_MODEL: 'claude-opus-5-5', AZM_AI_PRICE_OUTPUT_USD_PER_MTOK: '30' }), 'food').price.outputUsdPerMTok, 30);
  // 1 Mio. Eingabe + 100 000 Ausgabe bei 4/20 USD → 4 + 2 = 6 USD; Cache-Lesen 0,1×, Cache-Schreiben 1,25×
  assert.deepEqual(estimateAiCost({ input_tokens: 1_000_000, output_tokens: 100_000 }, c.price), { inputTokens: 1_000_000, outputTokens: 100_000, estUsd: 6 });
  assert.equal(estimateAiCost({ cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000 }, c.price).estUsd, 0.4 + 5);
  assert.deepEqual(estimateAiCost(null, c.price), { inputTokens: 0, outputTokens: 0, estUsd: 0 });
  assert.deepEqual([429, 529, 500, 401, 403, 400, 408].map(aiErrorFromStatus), ['AI_RATE_LIMITED', 'AI_UNAVAILABLE', 'AI_UNAVAILABLE', 'AI_AUTH', 'AI_AUTH', 'AI_BAD_REQUEST', 'AI_TIMEOUT']);
  assert.equal(mapAiError(Object.assign(new Error('x'), { status: 429 })), 'AI_RATE_LIMITED');
  assert.equal(mapAiError(Object.assign(new Error('x'), { name: 'APIConnectionTimeoutError' })), 'AI_TIMEOUT');
  assert.equal(mapAiError(new DOMException('a', 'AbortError')), 'AI_TIMEOUT');
  assert.equal(mapAiError(Object.assign(new Error('x'), { name: 'APIConnectionError' })), 'AI_NETWORK');
  assert.equal(mapAiError('kaputt'), 'AI_UNKNOWN');
  assert.equal(apiKeyFrom(e({ ANTHROPIC_API_KEY: 'Schlüssel: sk-ant-abc_1 Ende' })), 'sk-ant-abc_1');
  assert.ok(AI_ENV_VARS.includes('AZM_AI_MODEL'));
  // Transport protokolliert Tokens/Schätzung, nie Inhalte
  const logs = [];
  const f = fakeFetch(() => okMsg('{"text":"geheimer Inhalt","referencedCodes":[]}', { usage: { input_tokens: 1000, output_tokens: 200 } }));
  const t = createAnthropicCoachTransport({ env: env(), aiCallsEnabled: true, fetchImpl: f, log: (x) => logs.push(x), now: () => 0 }).transport;
  await t.send({ requestKey: 'k-12345678', prompt: buildCoachPrompt(explainCtx()), signal: sig() });
  assert.deepEqual(logs, [{ fn: 'ai-coach', purpose: 'coach', model: 'claude-opus-5-5', code: 'OK', ms: 0, inputTokens: 1000, outputTokens: 200, estUsd: 0.008 }]);
  assert.equal(JSON.stringify(logs).includes('geheim'), false);
});
