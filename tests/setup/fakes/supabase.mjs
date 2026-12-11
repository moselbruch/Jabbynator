// Attrappe für @supabase/supabase-js: ein angemeldeter Testnutzer, Tageszähler im Speicher.
// P0.1b.1: usageReads zählt Lesezugriffe auf das Tageslimit (ai_usage), damit Tests „Quota unverändert“ belegen können.
const db = (globalThis.__supabase ??= { usage: 0, upserts: [], admin: false, blocked: false, usageReads: 0 });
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
  };
}
