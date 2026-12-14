// Attrappe für @supabase/supabase-js: ein angemeldeter Testnutzer, Tageszähler im Speicher.
// P0.1b.1: usageReads zählt Lesezugriffe auf das Tageslimit (ai_usage), damit Tests „Quota unverändert“ belegen können.
// P0.2: rpc('ai_quota_reserve'|'ai_quota_release') bildet die atomaren Kontingentfunktionen nach (db.rpcs protokolliert,
// Kontingent-Schreibzugriffe zusätzlich als upserts der Tabelle ai_usage, damit „Quota unverändert“-Prüfungen greifen).
const db = (globalThis.__supabase ??= { usage: 0, upserts: [], admin: false, blocked: false, usageReads: 0, rpcs: [], rpcFail: false });
db.rpcs ??= [];
// Beta (E-K3): Monatsbudget (ai_budget_check) und Kostenprotokoll (ai_cost_record) – eigenes Protokoll db.budget.calls, damit
// die Kontingent-Prüfungen (db.rpcs) unverändert bleiben. fail: 'error' | 'throw' | 'shape' simuliert Lesefehler.
db.budget ??= { spentUsd: 0, warned: false, fail: null, calls: [], records: [] };
export function resetBudget() { Object.assign(db.budget, { spentUsd: 0, warned: false, fail: null }); db.budget.calls.length = 0; db.budget.records.length = 0; }
function budgetRpc(name, args) {
  const b = db.budget;
  b.calls.push({ name, args });
  if (name === 'ai_budget_check') {
    if (b.fail === 'throw') throw new Error('netz');
    if (b.fail === 'error') return { data: null, error: { message: 'function ai_budget_check does not exist' } };
    if (b.fail === 'shape') return { data: { ok: true }, error: null };
    const warn = b.spentUsd >= args.p_budget_usd * args.p_warn_ratio;
    const warnFirst = warn && !b.warned; if (warn) b.warned = true;
    return { data: { ok: true, month: '2026-12', spentUsd: b.spentUsd, budgetUsd: args.p_budget_usd, warnRatio: args.p_warn_ratio, exhausted: b.spentUsd >= args.p_budget_usd, warn, warnFirst }, error: null };
  }
  b.records.push(args); b.spentUsd += args.p_est_usd;
  return { data: { ok: true, id: b.records.length }, error: null };
}
async function rpc(name, args) {
  if (name === 'ai_budget_check' || name === 'ai_cost_record') return budgetRpc(name, args);
  db.rpcs.push({ name, args });
  if (db.rpcFail) return { data: null, error: { message: 'rpc unavailable' } };
  if (name === 'ai_quota_reserve') {
    if (!args.p_admin && db.usage >= args.p_limit) return { data: { ok: false, count: db.usage }, error: null };
    db.usage++; db.upserts.push({ table: 'ai_usage', rpc: name, row: { count: db.usage } });
    return { data: { ok: true, count: db.usage }, error: null };
  }
  if (name === 'ai_quota_release') {
    db.usage = Math.max(0, db.usage - 1); db.upserts.push({ table: 'ai_usage', rpc: name, row: { count: db.usage } });
    return { data: { ok: true, count: db.usage }, error: null };
  }
  return { data: null, error: { message: 'unknown rpc ' + name } };
}
function query(table) {
  const q = {
    select: () => q, eq: () => q,
    maybeSingle: async () => (table === 'ai_usage' && db.usageReads++, table === 'profiles' ? { data: { is_admin: db.admin, blocked: db.blocked } } : table === 'ai_usage' ? { data: db.usage ? { count: db.usage } : null } : { data: null }),
    upsert: async (row) => { db.upserts.push({ table, row }); if (table === 'ai_usage') db.usage = row.count; return { error: null }; },
  };
  return q;
}
export function createClient() {
  return {
    auth: { getUser: async (token) => (token === 'test-token' ? { data: { user: { id: 'test-user' } }, error: null } : { data: { user: null }, error: { message: 'invalid' } }) },
    from: query,
    rpc,
  };
}
