// P7 – Integration: serverseitiger KI-Coach-Kern (handleCoachRequest) mit echten Kontingent-/Gate-Funktionen im LOKALEN,
// isolierten Postgres (deps.rpc als service_role über psql). Transport simuliert, keine KI, kein Netz.
// Aktiv nur mit AZM_PG=<socketdir>:<port> (z. B. /tmp/pg:54329). Niemals gegen eine produktive Datenbank richten.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { handleCoachRequest, createSimulatedCoachTransport } from '../../js/ai-coach-server-core.js';
import * as P from '../../js/core/policy.js';
import * as SA from '../../js/core/server-adapter.js';
import * as EXDB from '../../js/exercise-db.js';

// GEÄNDERT in N1 (C-165): Der Kern verlangt das gemeinsame Server-Gate (Safety Core + Katalog). Für diese DB-Tests: synthetisch
// freigegebene Policy mit synthetischem Testkontext (Quelle, nie im Server-Bündel) und der echte Katalog.
const SYN_POLICY = P.createSyntheticApprovedPolicy({ features: ['auto_substitution', 'auto_training_plan'] });
const serverGate = { core: { ...P, ...SA }, catalog: EXDB, policy: SYN_POLICY,
  trustedContextFor: (action) => P.createTrustedContext({ authority: 'synthetic_test', syntheticRunId: 'synthetic-run-n1-pg', boundAction: action,
    currentRevisions: { profile: 1, safety: 0, exclusions: 0, plan: 0, policyVersion: SYN_POLICY.policyVersion, catalogVersion: SYN_POLICY.catalogVersion } }) };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CFG = process.env.AZM_PG || '';
const skip = CFG ? false : 'AZM_PG nicht gesetzt (lokales Test-Postgres nötig)';
const [HOST, PORT] = CFG.split(':');
const DB = 'azm_p7_ai_test';
const base = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', HOST, '-p', PORT, '-U', 'postgres'];
const FILES = ['tests/db/supabase-shim.sql', 'supabase/setup.sql', 'supabase/buddies.sql', 'supabase/photos.sql', 'supabase/nutrition.sql',
  'supabase/update-security-backup.sql', 'supabase/migrations/20261213_p02_data_integrity.sql', 'supabase/migrations/20261214_p7_integration.sql'];

function psql(sql, db = DB) {
  return execFileSync('psql', [...base, '-d', db], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
const asRole = (role, uid, sql) => `begin; set local role ${role}; ${uid ? `select set_config('request.jwt.claim.sub', '${uid}', true);` : ''} ${sql}; commit;`;
const lastJson = (out) => { const l = out.split('\n').filter(Boolean); return l.length ? JSON.parse(l[l.length - 1]) : null; };
const as = (uid, sql) => lastJson(psql(asRole('authenticated', uid, sql)));
function asyncPsql(sql) {
  return new Promise((res) => {
    const p = spawn('psql', [...base, '-d', DB]); let out = '', err = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => res({ code, out: out.trim(), err })); p.stdin.end(sql);
  });
}
const lit = (v) => (v === null || v === undefined ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const ALLOWED = new Set(['ai_quota_reserve_key', 'ai_quota_mark_sent', 'ai_quota_commit', 'ai_quota_release_key', 'ai_coach_gate_state']);
/** deps.rpc wie supabase-js admin.rpc: service_role, benannte Argumente; Fehler → throw. */
async function rpc(name, args) {
  if (!ALLOWED.has(name)) throw new Error('RPC nicht erlaubt');
  const call = `select public.${name}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}${k === 'p_day' ? '::date' : k === 'p_user' ? '::uuid' : ''}`).join(', ')})`;
  const r = await asyncPsql(asRole('service_role', null, call));
  if (r.code !== 0) throw Object.assign(new Error('RPC'), { code: 'RPC_ERROR' });
  return lastJson(r.out);
}
function newUser() {
  const id = randomUUID();
  psql(`insert into public.invites(code) values ('T-${id}'); insert into auth.users(id, email, raw_user_meta_data) values ('${id}', 'u@test.invalid', '{"invite":"T-${id}"}');`);
  return id;
}
const day = () => psql('select current_date::text');
const usage = (u) => Number(psql(`select coalesce((select count from public.ai_usage where user_id='${u}' and day=current_date), 0)`));
const ledger = (u) => psql(`select coalesce(string_agg(request_key || '=' || state || ':' || coalesce(outcome, '-'), ',' order by request_key), '') from public.ai_requests where user_id='${u}'`);

/** Abhängigkeiten wie in der Edge Function: Gate-Zustand frisch aus der Datenbank, Uhr = Serverdatum (UTC-Mittag). */
function deps(u, { script = [], hookSafety = null } = {}) {
  let n = 0;
  const gate = () => rpc('ai_coach_gate_state', { p_user: u });
  const transport = createSimulatedCoachTransport(script);
  const now0 = Date.parse(`${day()}T12:00:00Z`); let t = now0;
  return {
    transport,
    d: {
      rpc, transport, now: () => (t += 1), deadlineMs: 60000, serverGate,
      readAccount: async () => ({ active: (await gate()).active === true }),
      readSafety: async () => { n++; if (hookSafety) await hookSafety(n); const s = await gate(); return { revision: s.safetyRevision, openWarnings: Number(s.openWarnings), blocked: Number(s.openWarnings) > 0 }; },
      readPlanHead: async () => ({ version: (await gate()).planVersion }),
    },
  };
}
const body = (key, o = {}) => ({ task: 'explanation', requestKey: key, binding: { safetyRevision: 0, planVersion: 0 },
  input: { decision: 'LOAD_INCREASE', codes: ['TOP_OF_RANGE_HIT'], numbers: [] }, ...o });

before(() => {
  if (skip) return;
  psql(`drop database if exists ${DB}`, 'postgres'); psql(`create database ${DB}`, 'postgres');
  for (const f of FILES) execFileSync('psql', [...base, '-d', DB, '-f', path.join(ROOT, f)], { stdio: ['ignore', 'ignore', 'pipe'] });
  newUser(); // erstes Konto = Admin
});

test('P7-PG-01 Erfolgsfall gegen echte DB: reserviert → gesendet → verbucht', { skip }, async () => {
  const u = newUser(); const x = deps(u);
  const r = await handleCoachRequest({ userId: u, body: body('pg-key-0001') }, x.d);
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.attemptsCounted, 1);
  assert.equal(usage(u), 1); assert.equal(ledger(u), 'pg-key-0001=committed:OK');
  const again = await handleCoachRequest({ userId: u, body: body('pg-key-0001') }, x.d);
  assert.equal(again.code, 'DUPLICATE_REQUEST'); assert.equal(x.transport.sent.length, 1); assert.equal(usage(u), 1);
});

test('P7-PG-02 Repair mit zweitem Schlüssel; zweimal ungültig → beide gezählt', { skip }, async () => {
  const u = newUser();
  const a = deps(u, { script: ['invalid', 'auto'] });
  assert.equal((await handleCoachRequest({ userId: u, body: body('pg-rep-0001') }, a.d)).ok, true);
  assert.equal(ledger(u), 'pg-rep-0001=committed:INVALID_RESPONSE,pg-rep-0001:r1=committed:OK');
  const b = deps(u, { script: ['numbers', 'not_json'] });
  const r = await handleCoachRequest({ userId: u, body: body('pg-rep-0002') }, b.d);
  assert.equal(r.code, 'AI_REJECTED_AFTER_REPAIR'); assert.equal(r.attemptsCounted, 2); assert.equal(usage(u), 4);
});

test('P7-PG-03 Warnung zwischen Reservierung und Versand → Storno in der DB, nichts gesendet', { skip }, async () => {
  const u = newUser();
  const x = deps(u, { hookSafety: async (n) => { if (n === 2) as(u, `select public.safety_report_warning(gen_random_uuid(), '{ACUTE_STOP}', 'training_check', now())`); } });
  const r = await handleCoachRequest({ userId: u, body: body('pg-mis-0001') }, x.d);
  assert.equal(r.code, 'SAFETY_BLOCK_NO_AI'); assert.equal(x.transport.sent.length, 0);
  assert.equal(usage(u), 0); assert.equal(ledger(u), 'pg-mis-0001=released:-');
  // danach: Sperre vor jeder Reservierung
  const y = deps(u);
  const r2 = await handleCoachRequest({ userId: u, body: body('pg-mis-0002', { binding: { safetyRevision: 1, planVersion: 0 } }) }, y.d);
  assert.equal(r2.code, 'SAFETY_BLOCK_NO_AI'); assert.equal(ledger(u), 'pg-mis-0001=released:-');
});

test('P7-PG-04 Bindung an Planversion (plan_commit) und Tageslimit 30', { skip }, async () => {
  const u = newUser();
  as(u, `select public.plan_commit(0, gen_random_uuid(), 'generate', '{"w":1}'::jsonb, 0)`);
  const stale = await handleCoachRequest({ userId: u, body: body('pg-pv-0001') }, deps(u).d);
  assert.equal(stale.code, 'PLAN_VERSION_CHANGED'); assert.equal(ledger(u), '');
  const okr = await handleCoachRequest({ userId: u, body: body('pg-pv-0002', { binding: { safetyRevision: 0, planVersion: 1 } }) }, deps(u).d);
  assert.equal(okr.ok, true);
  psql(`update public.ai_usage set count = 30 where user_id='${u}' and day=current_date`);
  const x = deps(u);
  const full = await handleCoachRequest({ userId: u, body: body('pg-pv-0003', { binding: { safetyRevision: 0, planVersion: 1 } }) }, x.d);
  assert.equal(full.code, 'QUOTA_EXHAUSTED'); assert.equal(x.transport.sent.length, 0); assert.equal(usage(u), 30);
});

test('P7-PG-05 parallele Anfragen bei 29/30: genau eine wird gesendet', { skip }, async () => {
  const u = newUser();
  psql(`insert into public.ai_usage(user_id, day, count) values ('${u}', current_date, 29)`);
  const a = deps(u), b = deps(u);
  const [ra, rb] = await Promise.all([handleCoachRequest({ userId: u, body: body('pg-par-000a') }, a.d), handleCoachRequest({ userId: u, body: body('pg-par-000b') }, b.d)]);
  assert.deepEqual([ra.ok, rb.ok].sort(), [false, true]);
  assert.equal(a.transport.sent.length + b.transport.sent.length, 1); assert.equal(usage(u), 30);
  assert.equal([ra, rb].find((r) => !r.ok).code, 'QUOTA_EXHAUSTED');
});

test('N1-PG-01 Gate unmittelbar vor dem Senden (nach mark_sent): Warnung → nicht gesendet, Storno von der DB verweigert, als NOT_SENT_GATE_CHANGED verbucht', { skip }, async () => {
  const u = newUser();
  const x = deps(u, { hookSafety: async (n) => { if (n === 3) as(u, `select public.safety_report_warning(gen_random_uuid(), '{ACUTE_STOP}', 'training_check', now())`); } });
  const r = await handleCoachRequest({ userId: u, body: body('pg-pre-0001') }, x.d);
  assert.equal(r.code, 'SAFETY_BLOCK_NO_AI'); assert.equal(r.notSent, true); assert.equal(x.transport.sent.length, 0);
  assert.equal(r.attemptsCounted, 1); assert.equal(usage(u), 1); assert.equal(ledger(u), 'pg-pre-0001=committed:NOT_SENT_GATE_CHANGED');
  // Produktionsnah (Entwurfs-Policy, Serverkontext aus dem Auth-Pfad): vor jedem Datenbankzugriff gesperrt
  const v = newUser(); const y = deps(v);
  const blocked = await handleCoachRequest({ userId: v, body: body('pg-pol-0001') }, { ...y.d, serverGate: { core: { ...P, ...SA }, catalog: EXDB, trustedContextFor: (a) => SA.serverTrustedContext(a, { userId: v }) } });
  assert.equal(blocked.code, 'AI_POLICY_BLOCKED'); assert.equal(ledger(v), ''); assert.equal(usage(v), 0);
});
