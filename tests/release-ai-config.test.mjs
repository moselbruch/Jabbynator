// Release (Aufgabe KI-Anbindung): generate-plan und analyze-food nutzen die zentrale KI-Konfiguration
// (supabase/functions/_shared/ai-config.ts). Nur Attrappen: kein Netz, keine echten KI-Aufrufe.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { call, reset, anthropic, supa } from './setup/edge.mjs';
import { meal } from './fixtures.mjs';

const genHandler = globalThis.__handler;
await import('../supabase/functions/analyze-food/index.ts');
const foodHandler = globalThis.__handler;
globalThis.__handler = genHandler;
const food = async (body) => { const r = await foodHandler(new Request('http://localhost.invalid/analyze-food', { method: 'POST', headers: { Authorization: 'Bearer test-token' }, body: JSON.stringify(body) })); return { status: r.status, json: await r.json() }; };
const names = () => supa.rpcs.map((r) => r.name);
/** Umgebung der Attrappe vorübergehend ändern. */
async function withEnv(over, fn) {
  const orig = globalThis.Deno.env.get;
  globalThis.Deno.env.get = (k) => (k in over ? over[k] : orig(k));
  try { return await fn(); } finally { globalThis.Deno.env.get = orig; }
}
beforeEach(reset);

test('REL-AI-03 unbekanntes Modell: kein KI-Aufruf, kein Kontingent, 503 mit Code; ohne AZM_AI_MODEL Standard claude-sonnet-5-5 (E-K2)', async () => {
  await withEnv({ AZM_AI_MODEL: undefined }, async () => {
    reset();
    const r = await call(meal());
    assert.equal(r.status, 200); assert.equal(anthropic.calls[0].model, 'claude-sonnet-5-5');
    const f = await food({ text: 'Apfel' });
    assert.equal(f.status, 200); assert.equal(anthropic.calls[1].model, 'claude-sonnet-5-5');
  });
  for (const [v, code] of [['claude-erfunden', 'AI_MODEL_NOT_ALLOWED']]) {
    await withEnv({ AZM_AI_MODEL: v }, async () => {
      reset();
      const r = await call(meal());
      assert.equal(r.status, 503); assert.equal(r.json.code, code);
      const f = await food({ text: 'Apfel' });
      assert.equal(f.status, 503); assert.equal(f.json.code, code);
      assert.equal(anthropic.calls.length, 0); assert.deepEqual(names(), []);
    });
  }
});

test('REL-AI-04 Modell/Max-Tokens/Effort aus der Konfiguration; Fehlerabbildung 429/529/Timeout; Kontingent freigegeben', async () => {
  await withEnv({ AZM_AI_MODEL: 'claude-sonnet-5-5' }, async () => {
    const r = await call(meal());
    assert.equal(r.status, 200);
    assert.equal(anthropic.calls[0].model, 'claude-sonnet-5-5'); assert.equal(anthropic.calls[0].max_tokens, 21000);
    assert.equal(anthropic.calls[0].output_config.effort, 'low');
    await food({ text: 'Apfel' });
    assert.equal(anthropic.calls[1].model, 'claude-sonnet-5-5'); assert.equal(anthropic.calls[1].max_tokens, 16000);
  });
  const timeout = Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' });
  const overloaded = Object.assign(new Error('overloaded'), { status: 529 });
  const limited = Object.assign(new Error('rate'), { status: 429 });
  for (const [err, status, code, foodCode] of [[limited, 429, 'AI_BUSY', 'AI_RATE_LIMITED'], [overloaded, 502, 'AI_UNAVAILABLE', 'AI_UNAVAILABLE'], [timeout, 504, 'AI_TIMEOUT', 'AI_TIMEOUT']]) {
    reset(); supa.usage = 5; anthropic.next = err;
    const r = await call(meal());
    assert.equal(r.status, status); assert.equal(r.json.code, code);
    assert.deepEqual(names(), ['ai_quota_reserve', 'ai_quota_release']); assert.equal(supa.usage, 5, 'Fehlversuch zählt nicht');
    reset(); supa.usage = 5; anthropic.next = err;
    const f = await food({ text: 'Apfel' });
    assert.equal(f.status, status); assert.equal(f.json.code, foodCode);
    assert.deepEqual(names(), ['ai_quota_reserve', 'ai_quota_release']); assert.equal(supa.usage, 5);
  }
});
