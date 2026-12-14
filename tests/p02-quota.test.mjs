// P0.2 – atomares KI-Tageskontingent in den Edge Functions (Reservierung vor dem KI-Aufruf, Freigabe bei Fehlschlag).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { call, reset, anthropic, supa, mod } from './setup/edge.mjs';
import { meal, adult } from './fixtures.mjs';

const genHandler = globalThis.__handler;
await import('../supabase/functions/analyze-food/index.ts');
const foodHandler = globalThis.__handler;
globalThis.__handler = genHandler;
const food = async (body) => { const r = await foodHandler(new Request('http://localhost.invalid/analyze-food', { method: 'POST', headers: { Authorization: 'Bearer test-token' }, body: JSON.stringify(body) })); return { status: r.status, json: await r.json() }; };
const names = () => supa.rpcs.map((r) => r.name);

beforeEach(reset);

test('P02-Q01 Erfolg: genau eine Reservierung, nichts freigegeben, kein Überschreiben des Zählers', async () => {
  supa.usage = 4;
  const r = await call(meal());
  assert.equal(r.status, 200);
  assert.deepEqual(names(), ['ai_quota_reserve']);
  assert.equal(supa.usage, 5);
  assert.equal(supa.upserts.filter((u) => u.table === 'ai_usage' && !u.rpc).length, 0, 'kein absolutes upsert mehr');
  assert.deepEqual(supa.rpcs[0].args, { p_user: 'test-user', p_day: new Date().toISOString().slice(0, 10), p_limit: 30, p_admin: false });
});

test('P02-Q02 KI-Fehler: Reservierung wird zurückgegeben (Fehlversuche zählen nicht)', async () => {
  const { default: Anthropic } = await import('npm:@anthropic-ai/sdk');
  for (const next of [new Anthropic.RateLimitError(429, 'busy'), { stop_reason: 'refusal', content: [] }, { stop_reason: 'end_turn', content: [{ type: 'text', text: 'kein json' }] }, new Error('x')]) {
    reset(); supa.usage = 7; anthropic.next = next;
    const r = await call(meal());
    assert.ok(r.status >= 400);
    assert.deepEqual(names(), ['ai_quota_reserve', 'ai_quota_release']);
    assert.equal(supa.usage, 7);
  }
});

test('P02-Q03 Limit wird bei der Reservierung erzwungen (Wettlauf nach dem Vorab-Lesen) → 429 ohne KI', async () => {
  const orig = supa.rpcs.push.bind(supa.rpcs);
  supa.usage = 29;
  // simuliert: zwischen Vorab-Lesen (29) und Reservierung hat eine parallele Anfrage den letzten Platz belegt
  supa.rpcs.push = (x) => { if (x.name === 'ai_quota_reserve') supa.usage = 30; return orig(x); };
  const r = await call(meal());
  supa.rpcs.push = orig;
  assert.equal(r.status, 429); assert.equal(r.json.code, 'DAILY_LIMIT');
  assert.equal(anthropic.calls.length, 0); assert.equal(supa.usage, 30);
});

test('P02-Q04 Kontingent nicht prüfbar (RPC fehlt/fehlerhaft) → 503, keine KI (fail-closed)', async () => {
  supa.rpcFail = true;
  const r = await call(meal());
  assert.equal(r.status, 503); assert.equal(r.json.code, 'QUOTA_UNAVAILABLE');
  assert.equal(anthropic.calls.length, 0);
  const f = await food({ text: 'Apfel' });
  assert.equal(f.status, 503); assert.equal(anthropic.calls.length, 0);
});

test('P02-Q05 Safety-gesperrte Anfrage berührt das Kontingent nicht', async () => {
  const r = await call(adult());
  assert.ok(r.status >= 400); assert.equal(supa.rpcs.length, 0); assert.equal(supa.usage, 0);
});

test('P02-Q06 Korrekturschritt reserviert eigenen Platz; ohne Platz keine Korrektur', async () => {
  const input = mod.validateTrainingRequest(adult()).input;
  const bad = { days: [] };
  let asked = 0;
  const ask = async () => { asked++; return { ok: true, result: bad }; };
  const base = { ask, prompt: 'p', result: bad, input, isAdmin: false, used: 0, started: Date.now(), repairGate: () => true };
  let out = await mod.runTrainingRepairStep({ ...base, reserve: async () => false });
  assert.equal(out.extraCalls, 0); assert.equal(asked, 0);
  out = await mod.runTrainingRepairStep({ ...base, reserve: async () => { throw new Error('rpc'); } });
  assert.equal(out.extraCalls, 0); assert.equal(asked, 0);
  let reserved = 0;
  out = await mod.runTrainingRepairStep({ ...base, reserve: async () => (reserved++, true) });
  assert.equal(out.extraCalls, 1); assert.equal(asked, 1); assert.equal(reserved, 1);
  reserved = 0;
  out = await mod.runTrainingRepairStep({ ...base, repairGate: () => false, reserve: async () => (reserved++, true) });
  assert.equal(reserved, 0, 'keine Reservierung, wenn das Gate die Korrektur sperrt');
});

test('P02-Q07 analyze-food: ungültige Anfrage liest/reserviert kein Kontingent; Erfolg zählt 1; Fehler gibt frei', async () => {
  let r = await food({});
  assert.equal(r.status, 400); assert.equal(supa.rpcs.length, 0); assert.equal(supa.usageReads, 0);
  anthropic.next = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"items":[]}' }] };
  r = await food({ text: 'Apfel' });
  assert.equal(r.status, 200); assert.deepEqual(names(), ['ai_quota_reserve']); assert.equal(supa.usage, 1);
  reset(); supa.usage = 3; anthropic.next = { stop_reason: 'refusal', content: [] };
  r = await food({ text: 'Apfel' });
  assert.equal(r.status, 422); assert.deepEqual(names(), ['ai_quota_reserve', 'ai_quota_release']); assert.equal(supa.usage, 3);
  reset(); supa.usage = 30;
  r = await food({ text: 'Apfel' });
  assert.equal(r.status, 429); assert.equal(anthropic.calls.length, 0);
  reset(); supa.usage = 30; supa.admin = true; anthropic.next = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }] };
  r = await food({ text: 'Apfel' });
  assert.equal(r.status, 200, 'Admin ohne Limit');
});
