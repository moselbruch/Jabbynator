// Lädt die echte Edge Function generate-plan mit einer Deno-Attrappe und gibt den Request-Handler zurück.
globalThis.Deno = {
  serve: (fn) => { globalThis.__handler = fn; },
  env: { get: (k) => ({ SUPABASE_URL: 'http://localhost.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-service-role', ANTHROPIC_API_KEY: 'test-key-not-real', AZM_AI_MODEL: 'claude-opus-5-5' })[k] },
};
import { resetBudget } from './fakes/supabase.mjs';
export const mod = await import('../../supabase/functions/generate-plan/index.ts');
export const anthropic = globalThis.__anthropic;
export const supa = globalThis.__supabase;
export function reset() { resetBudget(); anthropic.calls.length = 0; anthropic.next = null; anthropic.queue.length = 0; supa.usage = 0; supa.upserts.length = 0; supa.admin = false; supa.blocked = false; supa.usageReads = 0; supa.rpcs.length = 0; supa.rpcFail = false; }
export async function call(body, { token = 'test-token', raw = false, method = 'POST' } = {}) {
  const res = await globalThis.__handler(new Request('http://localhost.invalid/generate-plan', {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: method === 'POST' ? (raw ? body : JSON.stringify(body)) : undefined,
  }));
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* kein JSON */ }
  return { status: res.status, json, headers: res.headers };
}
