// P7 – Datenbanktests (KI-Ledger, versionierte Pläne, Löschung/Export) gegen ein LOKALES, isoliertes Postgres.
// Aktiv nur mit AZM_PG=<socketdir>:<port> (z. B. /tmp/pg:54329). Legt eine eigene Wegwerf-Datenbank an.
// Niemals gegen eine produktive Datenbank richten.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CFG = process.env.AZM_PG || '';
const skip = CFG ? false : 'AZM_PG nicht gesetzt (lokales Test-Postgres nötig)';
const [HOST, PORT] = CFG.split(':');
const DB = 'azm_p7_test';
const base = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', HOST, '-p', PORT, '-U', 'postgres'];
export const P7_FILES = ['tests/db/supabase-shim.sql', 'supabase/setup.sql', 'supabase/buddies.sql', 'supabase/photos.sql', 'supabase/nutrition.sql',
  'supabase/update-security-backup.sql', 'supabase/migrations/20261213_p02_data_integrity.sql',
  'supabase/migrations/20261214_p7_integration.sql', 'supabase/migrations/20261214_p7_integration.sql'];

function psql(sql, db = DB) {
  return execFileSync('psql', [...base, '-d', db], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
function asRole(role, uid, sql) {
  const claim = uid ? `select set_config('request.jwt.claim.sub', '${uid}', true);` : '';
  return `begin; set local role ${role}; ${claim} ${sql}; commit;`;
}
const lastJson = (out) => { const l = out.split('\n').filter(Boolean); return l.length ? JSON.parse(l[l.length - 1]) : null; };
function as(uid, sql) { return lastJson(psql(asRole('authenticated', uid, sql))); }
function tryAs(uid, sql, role = 'authenticated') { try { return { ok: true, v: lastJson(psql(asRole(role, uid, sql))) }; } catch (e) { return { ok: false, err: String(e.stderr || e.message) }; } }
const svc = (sql) => lastJson(psql(asRole('service_role', null, sql)));
function asyncPsql(sql) {
  return new Promise((res) => {
    const p = spawn('psql', [...base, '-d', DB]); let out = '', err = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => res({ code, out: out.trim(), err })); p.stdin.end(sql);
  });
}
const asyncSvc = async (sql) => { const r = await asyncPsql(asRole('service_role', null, sql)); assert.equal(r.code, 0, r.err); return lastJson(r.out); };
const asyncAs = async (uid, sql) => { const r = await asyncPsql(asRole('authenticated', uid, sql)); assert.equal(r.code, 0, r.err); return lastJson(r.out); };
const q = (v) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
function newUser({ blocked = false, admin = false } = {}) {
  const id = randomUUID();
  psql(`insert into public.invites(code) values ('T-${id}'); insert into auth.users(id, email, raw_user_meta_data) values ('${id}', 'u@test.invalid', '{"invite":"T-${id}"}');`);
  if (blocked || admin) psql(`update public.profiles set blocked=${blocked}, is_admin=${admin} where id='${id}';`);
  return id;
}
const reserve = (u, key, { limit = 30, adminLimit = 100, admin = false, day = 'current_date' } = {}) =>
  `select public.ai_quota_reserve_key('${u}', '${key}', ${day}, ${limit}, ${adminLimit === null ? 'null' : adminLimit}, ${admin})`;
const usage = (u) => Number(psql(`select coalesce((select count from public.ai_usage where user_id='${u}' and day=current_date), 0)`));
const commitPlan = (u, baseV, dec, kind, plan, rev) => as(u, `select public.plan_commit(${baseV}, '${dec}', '${kind}', ${q(plan)}, ${rev})`);

before(() => {
  if (skip) return;
  psql(`drop database if exists ${DB}`, 'postgres'); psql(`create database ${DB}`, 'postgres');
  for (const f of P7_FILES) execFileSync('psql', [...base, '-d', DB, '-f', path.join(ROOT, f)], { stdio: ['ignore', 'ignore', 'pipe'] });
  newUser(); // erstes Konto = Admin, danach normale Konten
});

test('P7-DB-01 Migration idempotent, Rechte: Kontingent nur service_role, Pläne nur per RPC', { skip }, () => {
  const u = newUser();
  for (const sql of [reserve(u, 'k1'), `select public.ai_quota_mark_sent('${u}', 'k1')`, `select public.ai_quota_commit('${u}', 'k1', 'OK')`,
    `select public.ai_quota_release_key('${u}', 'k1')`, `select public.ai_coach_gate_state('${u}')`, 'select count(*) from public.ai_requests',
    `insert into public.ai_requests(user_id, request_key, day) values ('${u}', 'x', current_date)`,
    `insert into public.training_plans(user_id, plan_version, decision_id, kind, plan, safety_revision) values ('${u}', 1, gen_random_uuid(), 'generate', '{}', 0)`,
    `update public.training_plan_head set current_version = 9`, `delete from public.training_plans`]) {
    const r = tryAs(u, sql); assert.equal(r.ok, false, sql); assert.match(r.err, /permission denied/, sql);
  }
  for (const sql of ['select public.plan_get()', `select public.plan_commit(0, gen_random_uuid(), 'generate', '{}'::jsonb, 0)`]) {
    const r = tryAs(null, sql, 'anon'); assert.equal(r.ok, false); assert.match(r.err, /permission denied/);
  }
  assert.equal(svc(reserve(u, 'svc-1')).ok, true, 'service_role darf reservieren');
  assert.equal(Number(psql(`select count(*) from pg_proc where proname in ('ai_quota_reserve_key','plan_commit','plan_get')`)), 3, 'keine Überladungen nach doppeltem Einspielen');
});

test('P7-DB-02 Ledger: gleicher Schlüssel → gleiches Ergebnis, keine zweite Zählung; Zustandsfolge', { skip }, () => {
  const u = newUser();
  const r1 = svc(reserve(u, 'a1'));
  assert.deepEqual(r1, { ok: true, state: 'reserved', count: 1, replay: false });
  assert.deepEqual(svc(reserve(u, 'a1')), { ok: true, state: 'reserved', count: 1, replay: true });
  assert.equal(usage(u), 1);
  assert.deepEqual(svc(`select public.ai_quota_mark_sent('${u}', 'a1')`), { ok: true, state: 'sent', replay: false });
  assert.equal(svc(`select public.ai_quota_mark_sent('${u}', 'a1')`).code, 'ALREADY_SENT', 'nur ein Übergang reserved → sent');
  const rep = svc(reserve(u, 'a1')); assert.equal(rep.state, 'sent'); assert.equal(rep.replay, true);
  // Storno nach dem Senden verboten
  assert.deepEqual(svc(`select public.ai_quota_release_key('${u}', 'a1')`), { ok: false, code: 'ALREADY_SENT', state: 'sent' });
  assert.equal(usage(u), 1);
  assert.equal(svc(`select public.ai_quota_commit('${u}', 'a1', 'TIMEOUT')`).outcome, 'TIMEOUT');
  const c2 = svc(`select public.ai_quota_commit('${u}', 'a1', 'OK')`); assert.equal(c2.replay, true); assert.equal(c2.outcome, 'TIMEOUT', 'erstes Ergebnis bleibt');
  assert.equal(svc(`select public.ai_quota_commit('${u}', 'a1', 'kein code!')`).code, 'INVALID');
  assert.equal(svc(`select public.ai_quota_release_key('${u}', 'a1')`).code, 'ALREADY_SENT');
  assert.equal(usage(u), 1);
  // Storno aus reserved: genau eine Rückbuchung, Wiederholung idempotent, Schlüssel bleibt verbraucht
  svc(reserve(u, 'a2')); assert.equal(usage(u), 2);
  assert.equal(svc(`select public.ai_quota_release_key('${u}', 'a2')`).count, 1);
  assert.equal(svc(`select public.ai_quota_release_key('${u}', 'a2')`).replay, true);
  assert.equal(usage(u), 1);
  const rr = svc(reserve(u, 'a2')); assert.equal(rr.ok, false); assert.equal(rr.code, 'KEY_RELEASED'); assert.equal(usage(u), 1);
  assert.equal(svc(`select public.ai_quota_mark_sent('${u}', 'a2')`).code, 'KEY_RELEASED', 'storniert → nie senden');
  assert.equal(svc(`select public.ai_quota_commit('${u}', 'a2', 'OK')`).code, 'KEY_RELEASED');
  assert.equal(svc(`select public.ai_quota_mark_sent('${u}', 'nope')`).code, 'NOT_FOUND');
  assert.equal(svc(`select public.ai_quota_release_key('${u}', 'nope')`).code, 'NOT_FOUND');
  assert.equal(svc(reserve(u, 'k'.repeat(121))).code, 'INVALID');
  // kompatibel mit dem alten Zähler ai_quota_reserve (gleiche Tabelle ai_usage)
  svc(`select public.ai_quota_reserve('${u}', current_date, 30, false)`); assert.equal(usage(u), 2);
  assert.equal(svc(reserve(u, 'a3')).count, 3);
});

test('P7-DB-03 parallele Reservierungen: bei 29/30 nur eine von zwei; 40 parallel → genau 30; gleicher Schlüssel → eine Zeile', { skip }, async () => {
  for (let round = 0; round < 5; round++) {
    const u = newUser();
    psql(`insert into public.ai_usage(user_id, day, count) values ('${u}', current_date, 29)`);
    const rs = await Promise.all([asyncSvc(reserve(u, 'p-a')), asyncSvc(reserve(u, 'p-b'))]);
    assert.equal(rs.filter((r) => r.ok).length, 1, JSON.stringify(rs)); assert.equal(usage(u), 30);
    assert.equal(rs.find((r) => !r.ok).code, 'QUOTA_EXHAUSTED');
  }
  const v = newUser();
  const all = await Promise.all(Array.from({ length: 40 }, (_, i) => asyncSvc(reserve(v, `k-${i}`))));
  assert.equal(all.filter((r) => r.ok).length, 30); assert.equal(usage(v), 30);
  assert.equal(Number(psql(`select count(*) from public.ai_requests where user_id='${v}'`)), 30);
  const w = newUser();
  const same = await Promise.all(Array.from({ length: 10 }, () => asyncSvc(reserve(w, 'same-key'))));
  assert.ok(same.every((r) => r.ok)); assert.equal(same.filter((r) => !r.replay).length, 1); assert.equal(usage(w), 1);
  const marks = await Promise.all(Array.from({ length: 6 }, () => asyncSvc(`select public.ai_quota_mark_sent('${w}', 'same-key')`)));
  assert.equal(marks.filter((r) => r.ok).length, 1, 'genau ein Versand je Schlüssel');
});

test('P7-DB-04 Admin: ausdrücklich endliches Limit, kein unendlicher Pfad', { skip }, () => {
  const a = newUser({ admin: true });
  for (let i = 0; i < 3; i++) assert.equal(svc(reserve(a, `ad-${i}`, { admin: true, adminLimit: 3, limit: 1 })).ok, true);
  const r = svc(reserve(a, 'ad-x', { admin: true, adminLimit: 3, limit: 1 }));
  assert.equal(r.ok, false); assert.equal(r.code, 'QUOTA_EXHAUSTED'); assert.equal(usage(a), 3);
  assert.equal(svc(reserve(a, 'ad-y', { admin: true, adminLimit: null })).code, 'INVALID', 'ohne Admin-Limit keine Reservierung');
  assert.equal(svc(reserve(a, 'ad-z', { admin: false, limit: 30 })).ok, true, 'Admin-Flag false → normales Limit');
});

test('P7-DB-05 plan_commit: CAS, idempotente Wiederholung, Validierung, plan_get', { skip }, () => {
  const u = newUser();
  assert.deepEqual(as(u, 'select public.plan_get()'), { version: 0, plan: null, safetyRevision: null });
  const d1 = randomUUID(), d2 = randomUUID();
  const c1 = commitPlan(u, 0, d1, 'generate', { weeks: 1 }, 0);
  assert.deepEqual(c1, { ok: true, version: 1, replay: false, safetyRevision: 0 });
  assert.deepEqual(commitPlan(u, 0, d1, 'generate', { weeks: 1 }, 0), { ok: true, version: 1, replay: true, safetyRevision: 0 });
  assert.deepEqual(commitPlan(u, 0, d2, 'swap', { weeks: 2 }, 0), { ok: false, code: 'PLAN_VERSION_CONFLICT', current: 1 });
  assert.equal(commitPlan(u, 1, d1, 'generate', { weeks: 99 }, 0).code, 'DECISION_ID_CONFLICT');
  assert.equal(commitPlan(u, 1, d2, 'swap', { weeks: 2 }, 0).version, 2);
  for (const [k, p] of [['erfunden', {}], ['generate', [1]], ['generate', 'null']]) assert.equal(commitPlan(u, 2, randomUUID(), k, p, 0).code, 'INVALID', k);
  assert.equal(as(u, `select public.plan_commit(-1, gen_random_uuid(), 'swap', '{}'::jsonb, 0)`).code, 'INVALID');
  assert.equal(as(u, `select public.plan_commit(2, gen_random_uuid(), 'swap', jsonb_build_object('x', repeat('a', 262144)), 0)`).code, 'PLAN_TOO_LARGE');
  const g = as(u, 'select public.plan_get()');
  assert.equal(g.version, 2); assert.deepEqual(g.plan, { weeks: 2 }); assert.equal(g.kind, 'swap'); assert.equal(g.decisionId, d2); assert.equal(g.safetyRevision, 0);
  assert.equal(as(u, 'select count(*) from public.training_plans'), 2, 'alte Versionen bleiben lesbar (append-only)');
  for (const k of ['deload', 'reentry', 'frequency', 'cardio', 'progression']) assert.equal(commitPlan(u, as(u, 'select public.plan_get()').version, randomUUID(), k, { k }, 0).ok, true, k);
});

test('P7-DB-06 MASTER-T21: parallele Übernahme mit gleicher decision_id → eine Zeile, gleiche Version, replay', { skip }, async () => {
  for (let round = 0; round < 3; round++) {
    const u = newUser(); const d = randomUUID();
    const rs = await Promise.all(Array.from({ length: 8 }, () => asyncAs(u, `select public.plan_commit(0, '${d}', 'generate', '{"p":1}'::jsonb, 0)`)));
    assert.ok(rs.every((r) => r.ok && r.version === 1), JSON.stringify(rs));
    assert.equal(rs.filter((r) => r.replay === false).length, 1); assert.equal(rs.filter((r) => r.replay === true).length, 7);
    assert.equal(as(u, 'select count(*) from public.training_plans'), 1);
    // verschiedene Entscheidungen auf derselben Basis → genau eine gewinnt
    const ds = await Promise.all(Array.from({ length: 6 }, (_, i) => asyncAs(u, `select public.plan_commit(1, gen_random_uuid(), 'swap', '{"s":${i}}'::jsonb, 0)`)));
    assert.equal(ds.filter((r) => r.ok).length, 1); assert.ok(ds.filter((r) => !r.ok).every((r) => r.code === 'PLAN_VERSION_CONFLICT' && r.current === 2));
  }
});

test('P7-DB-07 Safety-Nachprüfung in der Transaktion: Revision geändert, offene Warnung sperrt', { skip }, () => {
  const u = newUser();
  assert.equal(commitPlan(u, 0, randomUUID(), 'generate', { a: 1 }, 0).ok, true);
  as(u, `select public.safety_confirm_profile(0, 1, null)`); // Revision 0 → 1, keine Warnung
  const r = commitPlan(u, 1, randomUUID(), 'swap', { a: 2 }, 0);
  assert.deepEqual(r, { ok: false, code: 'SAFETY_CHANGED', safetyRevision: 1 });
  assert.equal(commitPlan(u, 1, randomUUID(), 'swap', { a: 2 }, 1).version, 2);
  const w = as(u, `select public.safety_report_warning(gen_random_uuid(), '{ACUTE_STOP}', 'training_check', now())`);
  const b = commitPlan(u, 2, randomUUID(), 'deload', { a: 3 }, w.serverRevision);
  assert.deepEqual(b, { ok: false, code: 'SAFETY_BLOCK', safetyRevision: w.serverRevision }, 'auch mit aktueller Revision');
  assert.equal(as(u, 'select public.plan_get()').version, 2);
  assert.equal(commitPlan(u, 2, randomUUID(), 'deload', { a: 3 }, 0).code, 'SAFETY_BLOCK');
  const gs = svc(`select public.ai_coach_gate_state('${u}')`);
  assert.deepEqual(gs, { active: true, safetyRevision: w.serverRevision, openWarnings: 1, planVersion: 2 });
});

test('P7-DB-08 Kontotrennung und gesperrtes Konto', { skip }, () => {
  const a = newUser(), b = newUser();
  const d = randomUUID();
  commitPlan(a, 0, d, 'generate', { owner: 'A' }, 0);
  assert.equal(as(b, 'select public.plan_get()').version, 0);
  assert.equal(as(b, 'select count(*) from public.training_plans'), 0);
  assert.equal(as(b, 'select count(*) from public.training_plan_head'), 0);
  // gleiche decision_id in fremdem Konto: eigene Zeile, keine Übernahme/kein Replay fremder Daten
  const rb = commitPlan(b, 0, d, 'generate', { owner: 'B' }, 0);
  assert.equal(rb.ok, true); assert.equal(rb.replay, false);
  assert.deepEqual(as(a, 'select public.plan_get()').plan, { owner: 'A' });
  assert.deepEqual(as(b, 'select public.plan_get()').plan, { owner: 'B' });
  psql(`update public.profiles set blocked=true where id='${a}'`);
  for (const sql of ['select public.plan_get()', `select public.plan_commit(1, gen_random_uuid(), 'swap', '{}'::jsonb, 0)`]) {
    const r = tryAs(a, sql); assert.equal(r.ok, false); assert.match(r.err, /NOT_ACTIVE/);
  }
  assert.equal(as(a, 'select count(*) from public.training_plans'), 0, 'RLS: gesperrt sieht nichts');
  assert.equal(svc(`select public.ai_coach_gate_state('${a}')`).active, false);
});

test('P7-DB-09 Löschung: training → Pläne/Kopf, all → zusätzlich KI-Ledger; P0.2-Verhalten unverändert', { skip }, () => {
  const u = newUser();
  as(u, `select public.sync_put(0, 0, '{"x":1}'::jsonb, 'test')`);
  commitPlan(u, 0, randomUUID(), 'generate', { a: 1 }, 0);
  svc(reserve(u, 'del-1'));
  as(u, `select public.safety_report_warning(gen_random_uuid(), '{ACUTE_STOP}', 'voluntary', now())`);
  assert.deepEqual(as(u, `select public.delete_my_data('training')`), { ok: true, epoch: 1 });
  assert.equal(as(u, 'select public.plan_get()').version, 0);
  assert.equal(Number(psql(`select count(*) from public.training_plans where user_id='${u}'`)), 0);
  assert.equal(Number(psql(`select count(*) from public.training_plan_head where user_id='${u}'`)), 0);
  assert.equal(Number(psql(`select count(*) from public.ai_requests where user_id='${u}'`)), 1, 'training löscht Ledger nicht');
  assert.equal(as(u, 'select public.safety_my_state()').warnings.length, 1, 'training löscht Safety nicht (P0.2)');
  assert.equal(as(u, 'select public.sync_get()').exists, false);
  assert.deepEqual(as(u, `select public.delete_my_data('all')`), { ok: true, epoch: 2 });
  assert.equal(Number(psql(`select count(*) from public.ai_requests where user_id='${u}'`)), 0);
  assert.equal(as(u, 'select public.safety_my_state()').warnings.length, 0);
  assert.equal(usage(u), 1, 'Tageszähler bleibt (Missbrauchsschutz)');
  // nach Löschung: Neubeginn bei Version 1 mit Safety-Revision 0
  assert.equal(commitPlan(u, 0, randomUUID(), 'generate', { neu: 1 }, 0).version, 1);
  assert.equal(as(u, `select public.delete_my_data('x')`).code, 'INVALID');
});

test('P7-DB-10 Export enthält Pläne, Planzeiger und KI-Ledger (nur Codes)', { skip }, () => {
  const u = newUser();
  const d = randomUUID();
  commitPlan(u, 0, d, 'generate', { a: 1 }, 0); commitPlan(u, 1, randomUUID(), 'cardio', { a: 2 }, 0);
  svc(reserve(u, 'ex-1')); svc(`select public.ai_quota_mark_sent('${u}', 'ex-1')`); svc(`select public.ai_quota_commit('${u}', 'ex-1', 'OK')`);
  const ex = as(u, 'select public.export_my_data()');
  assert.equal(ex.format, 'azm-export-1');
  assert.equal(ex.plans.length, 2); assert.equal(ex.plans[0].decisionId, d); assert.deepEqual(ex.plans[1].plan, { a: 2 }); assert.equal(ex.plans[1].kind, 'cardio');
  assert.equal(ex.planHead.version, 2);
  assert.equal(ex.aiRequests.length, 1); assert.equal(ex.aiRequests[0].state, 'committed'); assert.equal(ex.aiRequests[0].outcome, 'OK');
  assert.ok(Array.isArray(ex.backups) && Array.isArray(ex.deletions) && ex.safety);
  const other = newUser();
  const eo = as(other, 'select public.export_my_data()'); assert.deepEqual(eo.plans, []); assert.deepEqual(eo.aiRequests, []); assert.equal(eo.planHead, null);
});
