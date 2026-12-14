// Deno-Harness (N2): Attrappe für @supabase/supabase-js. Für generate-plan identisch zur Node-Attrappe (tests/setup/fakes/
// supabase.mjs, wiederverwendet), zusätzlich die service_role-RPCs des KI-Coach (Gate-Zustand, Ledger). Kein Netz.
import { createClient as baseClient } from '../../setup/fakes/supabase.mjs';
const db = globalThis.__supabase;
db.coach ??= { gate: { active: true, safetyRevision: 3, openWarnings: 0, planVersion: 2 }, rpcs: [] };
export function createClient(...a) {
  const c = baseClient(...a);
  const rpc = c.rpc;
  return { ...c, rpc: (name, args) => {
    if (name === 'ai_coach_gate_state') { db.coach.rpcs.push(name); return Promise.resolve({ data: { ...db.coach.gate }, error: null }); }
    if (/^ai_quota_(reserve_key|mark_sent|commit|release_key)$/.test(name)) { db.coach.rpcs.push(name); return Promise.resolve({ data: null, error: { message: 'im Harness nicht erwartet' } }); }
    return rpc(name, args);
  } };
}
