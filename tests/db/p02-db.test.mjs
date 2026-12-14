// P0.2 – Datenbanktests (Transaktionen, RLS, Kontotrennung, Konflikte) gegen ein LOKALES, isoliertes Postgres.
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
const DB = 'azm_p02_test';
const base = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', HOST, '-p', PORT, '-U', 'postgres'];

function psql(sql, db = DB) {
  return execFileSync('psql', [...base, '-d', db], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
function asRole(role, uid, sql) {
  const claim = uid ? `select set_config('request.jwt.claim.sub', '${uid}', true);` : '';
  return `begin; set local role ${role}; ${claim} ${sql}; commit;`;
}
/** führt SQL als angemeldeter Nutzer aus; gibt letzte Ergebniszeile (JSON) zurück oder wirft */
function as(uid, sql) { const out = psql(asRole('authenticated', uid, sql)).split('\n').filter(Boolean); return out.length ? JSON.parse(out[out.length - 1]) : null; }
function tryAs(uid, sql) { try { return { ok: true, v: as(uid, sql) }; } catch (e) { return { ok: false, err: String(e.stderr || e.message) }; } }
function asyncPsql(sql) {
  return new Promise((res) => {
    const p = spawn('psql', [...base, '-d', DB]); let out = '', err = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => res({ code, out: out.trim(), err })); p.stdin.end(sql);
  });
}
const q = (v) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
function newUser({ blocked = false, admin = false } = {}) {
  const id = randomUUID();
  psql(`insert into auth.users(id, email, raw_user_meta_data) values ('${id}', 'u@test.invalid', '{"invite":"T-${id}"}');`.replace(
    'insert', `insert into public.invites(code) values ('T-${id}'); insert`));
  if (blocked || admin) psql(`update public.profiles set blocked=${blocked}, is_admin=${admin} where id='${id}';`);
  return id;
}
const put = (uid, rev, epoch, data) => as(uid, `select public.sync_put(${rev}, ${epoch}, ${q(data)}, 'test')`);

before(() => {
  if (skip) return;
  psql(`drop database if exists ${DB}`, 'postgres'); psql(`create database ${DB}`, 'postgres');
  const files = ['tests/db/supabase-shim.sql', 'supabase/setup.sql', 'supabase/buddies.sql', 'supabase/photos.sql', 'supabase/nutrition.sql',
    'supabase/update-security-backup.sql', 'supabase/migrations/20261213_p02_data_integrity.sql', 'supabase/migrations/20261213_p02_data_integrity.sql'];
  for (const f of files) execFileSync('psql', [...base, '-d', DB, '-f', path.join(ROOT, f)], { stdio: ['ignore', 'ignore', 'pipe'] });
  newUser(); // erstes Konto = Admin, danach normale Konten
});

test('P02-DB-01 Migration idempotent, direkte Schreibrechte entzogen', { skip }, () => {
  const u = newUser();
  for (const sql of [`insert into public.user_data(user_id, data) values ('${u}', '{}')`, `update public.user_data set data='{}' where user_id='${u}'`,
    `delete from public.user_data where user_id='${u}'`, `insert into public.safety_warnings(id,user_id,reason_codes,source,reported_at,server_revision) values (gen_random_uuid(),'${u}','{ACUTE_STOP}','voluntary',now(),1)`,
    `update public.safety_state set confirmed_at=now()`, `select public.ai_quota_reserve('${u}', current_date, 30, true)`, `select public.azm_bump_safety('${u}')`]) {
    const r = tryAs(u, sql); assert.equal(r.ok, false, sql); assert.match(r.err, /permission denied/);
  }
  const anon = (() => { try { psql(asRole('anon', null, 'select public.sync_get()')); return 'ok'; } catch (e) { return String(e.stderr); } })();
  assert.match(anon, /permission denied/);
});

test('P02-DB-02 Kontotrennung: nur eigene Zeilen über RLS und RPC', { skip }, () => {
  const a = newUser(), b = newUser();
  assert.equal(put(a, 0, 0, { who: 'A' }).ok, true);
  assert.equal(put(b, 0, 0, { who: 'B' }).ok, true);
  assert.deepEqual(as(a, 'select public.sync_get()').data, { who: 'A' });
  assert.deepEqual(as(b, 'select public.sync_get()').data, { who: 'B' });
  assert.equal(as(a, `select count(*) from public.user_data where user_id='${b}'`), 0);
  as(b, `select public.safety_report_warning('${randomUUID()}', '{ACUTE_STOP}', 'training_check', now())`);
  assert.equal(as(a, `select count(*) from public.safety_warnings`), 0);
  assert.equal(as(a, 'select public.safety_my_state()').warnings.length, 0);
  // fremde Ereignis-ID: Konflikt statt Übernahme
  const id = randomUUID(); as(b, `select public.safety_report_warning('${id}', '{ACUTE_STOP}', 'training_check', now())`);
  assert.equal(as(a, `select public.safety_report_warning('${id}', '{ACUTE_STOP}', 'training_check', now())`).code, 'ID_CONFLICT');
  assert.equal(as(b, 'select public.safety_my_state()').warnings.length, 2);
});

test('P02-DB-03 gesperrtes Konto: weder lesen noch schreiben', { skip }, () => {
  const u = newUser(); put(u, 0, 0, { x: 1 });
  psql(`update public.profiles set blocked=true where id='${u}'`);
  for (const sql of ['select public.sync_get()', `select public.sync_put(1, 0, '{}'::jsonb)`, 'select public.safety_my_state()', 'select public.export_my_data()',
    `select public.delete_my_data('all')`, `select public.safety_report_warning(gen_random_uuid(), '{ACUTE_STOP}', 'voluntary', now())`]) {
    const r = tryAs(u, sql); assert.equal(r.ok, false, sql); assert.match(r.err, /NOT_ACTIVE/);
  }
  assert.equal(as(u, 'select count(*) from public.user_data'), 0);
});

test('P02-DB-04 Compare-and-Swap: veraltete Revision → CONFLICT mit Serverstand', { skip }, () => {
  const u = newUser();
  assert.deepEqual(put(u, 0, 0, { v: 1 }), { ok: true, revision: 1, epoch: 0 });
  assert.equal(put(u, 1, 0, { v: 2 }).revision, 2);
  const c = put(u, 1, 0, { v: 'alt' });
  assert.equal(c.code, 'CONFLICT'); assert.equal(c.revision, 2); assert.deepEqual(c.data, { v: 2 });
  assert.equal(put(u, 0, 0, { v: 'neu' }).code, 'CONFLICT');
  assert.equal(put(u, 2, 7, { v: 3 }).code, 'EPOCH_MISMATCH');
  assert.equal(as(u, `select public.sync_put(2, 0, '[1]'::jsonb)`).code, 'DATA_INVALID');
  assert.equal(as(u, `select public.sync_put(2, 0, jsonb_build_object('x', repeat('a', 4000001)))`).code, 'DATA_TOO_LARGE');
  assert.deepEqual(as(u, 'select public.sync_get()').data, { v: 2 });
});

test('P02-DB-05 parallele Schreibvorgänge: genau einer gewinnt je Revision', { skip }, async () => {
  const u = newUser();
  const first = await Promise.all(Array.from({ length: 8 }, (_, i) => asyncPsql(asRole('authenticated', u, `select public.sync_put(0, 0, '{"d":${i}}'::jsonb)`))));
  const r1 = first.map((r) => JSON.parse(r.out.split('\n').pop()));
  assert.equal(r1.filter((r) => r.ok).length, 1, JSON.stringify(r1));
  assert.ok(r1.filter((r) => !r.ok).every((r) => r.code === 'CONFLICT'));
  const next = await Promise.all(Array.from({ length: 10 }, (_, i) => asyncPsql(asRole('authenticated', u, `select public.sync_put(1, 0, '{"e":${i}}'::jsonb)`))));
  const r2 = next.map((r) => JSON.parse(r.out.split('\n').pop()));
  assert.equal(r2.filter((r) => r.ok).length, 1);
  assert.equal(as(u, 'select public.sync_get()').revision, 2);
});

test('P02-DB-06 Alt-Warnungen gehen beim Überschreiben nie verloren (P2-02)', { skip }, () => {
  const u = newUser(); const w1 = { id: 'w1', reasonCodes: ['ACUTE_STOP'] }, w2 = { id: 'w2', reasonCodes: ['SAFETY_CHANGED'] };
  put(u, 0, 0, { safetyWarnings: [w1] });
  put(u, 1, 0, { safetyWarnings: [w2], other: 1 });
  put(u, 2, 0, { other: 2 });
  const d = as(u, 'select public.sync_get()').data;
  assert.deepEqual(d.safetyWarnings, [w1, w2]); assert.equal(d.other, 2);
  put(u, 3, 0, { safetyWarnings: [w2, w1] });
  assert.equal(as(u, 'select public.sync_get()').data.safetyWarnings.length, 2);
});

test('P02-DB-07 Löschung: neue Epoche, veraltete Geräte können nicht wiederbeleben (P2-03)', { skip }, () => {
  const u = newUser(); put(u, 0, 0, { secret: 1 });
  psql('select public.weekly_backup()');
  assert.deepEqual(as(u, `select public.delete_my_data('training')`), { ok: true, epoch: 1 });
  assert.equal(as(u, 'select public.sync_get()').exists, false);
  assert.equal(as(u, 'select public.sync_get()').epoch, 1);
  assert.equal(put(u, 1, 0, { secret: 1 }).code, 'EPOCH_MISMATCH');       // altes Gerät
  assert.equal(put(u, 0, 0, { secret: 1 }).code, 'EPOCH_MISMATCH');
  assert.equal(as(u, 'select count(*) from public.user_data_backups'), 0);
  assert.equal(put(u, 0, 1, { fresh: 1 }).ok, true);
  assert.equal(as(u, `select public.delete_my_data('x')`).code, 'INVALID');
  const ex = as(u, 'select public.export_my_data()');
  assert.equal(ex.format, 'azm-export-1'); assert.deepEqual(ex.userData.data, { fresh: 1 }); assert.equal(ex.deletions.length, 1);
});

test('P02-DB-08 Wiederherstellung: nur gleiche Epoche, CAS, Warnungen bleiben (P2-12)', { skip }, () => {
  const u = newUser(); put(u, 0, 0, { v: 'alt' });
  psql(`select public.weekly_backup(); update public.user_data_backups set week = current_date - 7 where user_id='${u}'`);
  const w = { id: 'neu', reasonCodes: ['EMERGENCY_REPORTED'] };
  put(u, 1, 0, { v: 'neu', safetyWarnings: [w] });
  const wk = `(current_date - 7)`;
  assert.equal(as(u, `select public.restore_backup(${wk}, 1)`).code, 'CONFLICT');
  assert.equal(as(u, `select public.restore_backup(${wk}, 2)`).ok, true);
  const d = as(u, 'select public.sync_get()').data;
  assert.equal(d.v, 'alt'); assert.deepEqual(d.safetyWarnings, [w]);
  // Safety-Tabellen werden nie zurückgesetzt
  as(u, `select public.safety_report_warning(gen_random_uuid(), '{ACUTE_STOP}', 'voluntary', now())`);
  as(u, `select public.restore_backup(${wk}, 3)`);
  assert.equal(as(u, 'select public.safety_my_state()').warnings.length, 1);
  // Sicherung vor Löschung
  psql(`insert into public.user_data_backups(user_id, week, data, epoch) values ('${u}', current_date - 14, '{"v":"vorher"}', 0)`);
  as(u, `select public.delete_my_data('training')`); put(u, 0, 1, { v: 'x' });
  psql(`insert into public.user_data_backups(user_id, week, data, epoch) values ('${u}', current_date - 14, '{"v":"vorher"}', 0)`);
  assert.equal(as(u, `select public.restore_backup(current_date - 14, 1)`).code, 'BACKUP_PREDATES_DELETION');
  assert.equal(as(u, `select public.restore_backup(current_date - 21, 1)`).code, 'NOT_FOUND');
});

test('P02-DB-09 Warnungen: idempotent, nur gültige Codes, keine Auflösung', { skip }, () => {
  const u = newUser(), id = randomUUID();
  const r1 = as(u, `select public.safety_report_warning('${id}', '{URGENT_REPORTED,ACUTE_STOP,ACUTE_STOP}', 'training_check', now())`);
  assert.equal(r1.ok, true); assert.equal(r1.duplicate, false);
  const r2 = as(u, `select public.safety_report_warning('${id}', '{ACUTE_STOP,URGENT_REPORTED}', 'training_check', now())`);
  assert.equal(r2.duplicate, true); assert.equal(r2.serverRevision, r1.serverRevision);
  assert.equal(as(u, 'select public.safety_my_state()').revision, r1.serverRevision, 'Duplikat erhöht Revision nicht');
  assert.equal(as(u, `select public.safety_report_warning('${id}', '{ACUTE_STOP}', 'training_check', now())`).code, 'ID_CONFLICT');
  for (const [codes, src, at] of [['{}', 'voluntary', 'now()'], ['{RESOLVED}', 'voluntary', 'now()'], ['{ACUTE_STOP}', 'ki', 'now()'],
    ['{ACUTE_STOP}', 'voluntary', `now() + interval '1 hour'`], ['{ACUTE_STOP}', 'voluntary', 'null']])
    assert.equal(as(u, `select public.safety_report_warning(gen_random_uuid(), '${codes}', '${src}', ${at})`).code, 'INVALID', codes + src + at);
  const st = as(u, 'select public.safety_my_state()');
  assert.equal(st.warnings.length, 1); assert.deepEqual(st.warnings[0].reasonCodes, ['ACUTE_STOP', 'URGENT_REPORTED']);
  assert.equal(st.warnings[0].state, 'unresolved');
  assert.throws(() => psql(`update public.safety_warnings set state='resolved' where id='${id}'`), /check/);
});

test('P02-DB-10 Warnungsüberlauf ab 500: zusammengefasst, nie verworfen (P2-08)', { skip }, () => {
  const u = newUser();
  psql(`insert into public.safety_state(user_id, revision) values ('${u}', 1);
    insert into public.safety_warnings(id,user_id,reason_codes,source,reported_at,server_revision) select gen_random_uuid(),'${u}','{ACUTE_STOP}','voluntary',now(),1 from generate_series(1,500)`);
  const r = as(u, `select public.safety_report_warning(gen_random_uuid(), '{EMERGENCY_REPORTED}', 'voluntary', now())`);
  assert.equal(r.collapsed, true);
  as(u, `select public.safety_report_warning(gen_random_uuid(), '{SAFETY_CHANGED}', 'voluntary', now())`);
  const st = as(u, 'select public.safety_my_state()');
  assert.equal(st.warnings.length, 500); assert.equal(st.overflow.count, 2);
  assert.deepEqual(st.overflow.reasonCodes, ['EMERGENCY_REPORTED', 'SAFETY_CHANGED']);
});

test('P02-DB-11 Profilbestätigung: Serverzeit, CAS, neue Warnung erzwingt Neubestätigung (P2-10)', { skip }, () => {
  const u = newUser(), dg = 'a'.repeat(64);
  assert.equal(as(u, `select public.safety_confirm_profile(0, 1, 'nicht-hex')`).code, 'INVALID');
  assert.equal(as(u, `select public.safety_confirm_profile(0, 0, null)`).code, 'INVALID');
  const v = newUser(); const n = as(v, `select public.safety_confirm_profile(0, 3, null)`);
  assert.equal(n.ok, true, 'ohne Fingerabdruck (Standard)'); assert.equal(as(v, 'select public.safety_my_state()').profileDigest, null);
  const c1 = as(u, `select public.safety_confirm_profile(0, 1, '${dg}')`);
  assert.equal(c1.ok, true); assert.equal(c1.revision, 1);
  assert.equal(as(u, `select public.safety_confirm_profile(0, 2, '${dg}')`).code, 'CONFLICT');
  as(u, `select public.safety_report_warning(gen_random_uuid(), '{SAFETY_CHANGED}', 'nutrition_check', now())`);
  const c2 = as(u, `select public.safety_confirm_profile(1, 2, '${dg}')`);
  assert.equal(c2.code, 'CONFLICT'); assert.equal(c2.revision, 2);
  const st = as(u, 'select public.safety_my_state()');
  assert.equal(st.profileRevision, 1); assert.equal(st.profileDigest, dg); assert.ok(st.confirmedAt);
  // Löschung „all“ entfernt Safety-Daten des Kontos (Recht auf Löschung), „training“ nicht
  as(u, `select public.delete_my_data('training')`); assert.equal(as(u, 'select public.safety_my_state()').warnings.length, 1);
  as(u, `select public.delete_my_data('all')`); assert.equal(as(u, 'select public.safety_my_state()').warnings.length, 0);
});

test('P02-DB-12 KI-Kontingent atomar: 40 parallele Reservierungen bei Limit 30 → genau 30', { skip }, async () => {
  const u = newUser();
  const svc = (sql) => asyncPsql(`begin; set local role service_role; ${sql}; commit;`);
  const rs = await Promise.all(Array.from({ length: 40 }, () => svc(`select public.ai_quota_reserve('${u}', current_date, 30, false)`)));
  const res = rs.map((r) => JSON.parse(r.out.split('\n').pop()));
  assert.equal(res.filter((r) => r.ok).length, 30);
  assert.equal(Number(psql(`select count from public.ai_usage where user_id='${u}'`)), 30);
  await svc(`select public.ai_quota_release('${u}', current_date)`);
  assert.equal(Number(psql(`select count from public.ai_usage where user_id='${u}'`)), 29);
  for (let i = 0; i < 3; i++) await svc(`select public.ai_quota_reserve('${u}', current_date, 30, true)`);
  assert.equal(Number(psql(`select count from public.ai_usage where user_id='${u}'`)), 32, 'Admin ohne Limit');
  const v = newUser(); const z = JSON.parse((await svc(`select public.ai_quota_reserve('${v}', current_date, 0, false)`)).out.split('\n').pop());
  assert.equal(z.ok, false); assert.equal(Number(psql(`select count from public.ai_usage where user_id='${v}'`)), 0);
  const w = newUser(); const rel = (await svc(`select public.ai_quota_release('${w}', current_date)`)); assert.equal(rel.code, 0);
});

test('P02-DB-13 Löschung und paralleles Erstanlegen sind serialisiert (keine Wiederbelebung)', { skip }, async () => {
  for (let round = 0; round < 5; round++) {
    const u = newUser();
    const [d, p] = await Promise.all([asyncPsql(asRole('authenticated', u, `select public.delete_my_data('training')`)),
      asyncPsql(asRole('authenticated', u, `select public.sync_put(0, 0, '{"old":1}'::jsonb)`))]);
    assert.equal(d.code, 0); assert.equal(p.code, 0);
    const row = psql(`select coalesce((select epoch from public.user_data where user_id='${u}')::text, 'none')`);
    assert.ok(row === 'none' || row === '0' && Number(psql(`select count(*) from public.deletion_log where user_id='${u}'`)) === 1 &&
      JSON.parse(p.out.split('\n').pop()).ok === true && JSON.parse(d.out.split('\n').pop()).ok, row);
    // Wenn sync_put zuerst lief, hat delete die Zeile danach entfernt → none; sonst EPOCH_MISMATCH → none.
    assert.equal(row, 'none');
  }
});

test('P02-DB-14 Sync-Engine gegen echte Datenbank: zwei Geräte, Konflikt-Merge, Löschung', { skip }, async () => {
  const { createSyncEngine } = await import('../../js/sync-engine.js');
  const u = newUser();
  const rpc = async (name, a = {}) => {
    try {
      const sql = name === 'sync_get' ? 'select public.sync_get()'
        : `select public.sync_put(${a.p_base_revision}, ${a.p_epoch}, ${q(a.p_data)}, 'dev')`;
      return { data: as(u, sql), error: null };
    } catch (e) { return { data: null, error: e }; }
  };
  const dev = (items) => {
    const d = { state: { items }, meta: null };
    d.e = createSyncEngine({ rpc, getState: () => d.state, merge: (l, r) => ({ items: [...new Set([...(l?.items || []), ...(r?.items || [])])].sort() }),
      adopt: (n) => (d.state = n), context: () => 1, isCurrent: () => true, loadMeta: () => d.meta, saveMeta: (_, m) => (d.meta = m) });
    return d;
  };
  const d1 = dev(['a']), d2 = dev(['b']);
  assert.equal((await d1.e.sync()).ok, true); assert.equal((await d2.e.sync()).ok, true);
  d1.state = { items: [...d1.state.items, 'c'] };
  assert.equal((await d1.e.sync()).ok, true);
  d2.state = { items: [...d2.state.items, 'd'] };
  assert.equal((await d2.e.sync()).ok, true);
  assert.deepEqual(as(u, 'select public.sync_get()').data.items, ['a', 'b', 'c', 'd']);
  as(u, `select public.delete_my_data('training')`);
  assert.equal((await d1.e.sync()).code, 'DELETED_ELSEWHERE');
  assert.equal(as(u, 'select public.sync_get()').exists, false);
});
