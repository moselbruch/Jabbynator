// N2 – Datenbanktests: vollständige Migrationskette (Altskripte + alle Migrationen + Katalog) auf frischer DB, Idempotenz,
// Rechte-/RLS-Matrix für anon/authenticated/service_role, vollständige Löschung (inkl. Buddy-Daten und Storage-Fotos) und
// vollständiger Export. Gegen ein LOKALES, isoliertes Postgres; aktiv nur mit AZM_PG=<socketdir>:<port> (z. B. /tmp/pg:54329).
// Legt eigene Wegwerf-Datenbanken an. Niemals gegen eine produktive Datenbank richten.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CFG = process.env.AZM_PG || '';
const skip = CFG ? false : 'AZM_PG nicht gesetzt (lokales Test-Postgres nötig)';
const [HOST, PORT] = CFG.split(':');
const DB = 'azm_n2_test';
const base = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', HOST, '-p', PORT, '-U', 'postgres'];

// Verbindliche Rollout-Reihenfolge (Runbook audit/AZM_N2_ROLLOUT_RUNBOOK.md). Altskripte in der Reihenfolge aus supabase/README.md;
// photos.sql vor update-security-backup.sql (das die Foto-Policies verschärft); reminders.sql vor update-security-backup.sql.
const LEGACY = ['supabase/setup.sql', 'supabase/buddies.sql', 'supabase/photos.sql', 'supabase/nutrition.sql', 'supabase/reminders.sql',
  'supabase/update-security-backup.sql'];
const EXPECTED_MIGRATIONS = ['20261213_p02_data_integrity.sql', '20261214_p7_integration.sql', '20261215_n1_server.sql', '20261216_n2_privacy.sql',
  '20261217_release.sql', '20261218_beta.sql'];
const MIGRATIONS = readdirSync(path.join(ROOT, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
const CATALOG = 'supabase/catalog/azm-exercise-catalog.generated.sql';
const CHAIN = [...LEGACY, ...MIGRATIONS.map((f) => `supabase/migrations/${f}`), CATALOG];

function psql(sql, db = DB) {
  return execFileSync('psql', [...base, '-d', db], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
/** Lokale Anpassung: pg_cron/pg_net gibt es im Test-Postgres nicht (Supabase: vorhanden). Nur diese beiden Zeilen werden entfernt. */
function localSql(rel) {
  const src = readFileSync(path.join(ROOT, rel), 'utf8');
  if (rel !== 'supabase/reminders.sql') return src;
  const out = src.replace(/^create extension if not exists pg_cron;\n/m, '').replace(/^create extension if not exists pg_net;\n/m, '');
  assert.equal(src.length - out.length, 'create extension if not exists pg_cron;\ncreate extension if not exists pg_net;\n'.length, 'reminders.sql: Erweiterungszeilen unverändert erwartet');
  return out;
}
const apply = (rel, db = DB) => psql(localSql(rel), db);
function asRole(role, uid, sql) {
  const claim = uid ? `select set_config('request.jwt.claim.sub', '${uid}', true);` : '';
  return `begin; set local role ${role}; ${claim} ${sql}; commit;`;
}
const lastJson = (out) => { const l = out.split('\n').filter(Boolean); return l.length ? JSON.parse(l[l.length - 1]) : null; };
const as = (uid, sql) => lastJson(psql(asRole('authenticated', uid, sql)));
function tryAs(uid, sql, role = 'authenticated') { try { return { ok: true, v: psql(asRole(role, uid, sql)) }; } catch (e) { return { ok: false, err: String(/** @type {any} */ (e).stderr || e) }; } }
const svc = (sql) => lastJson(psql(asRole('service_role', null, sql)));
const q = (v) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
function newUser() {
  const id = randomUUID();
  psql(`insert into public.invites(code) values ('T-${id}'); insert into auth.users(id, email, raw_user_meta_data) values ('${id}', 'u@test.invalid', '{"invite":"T-${id}","name":"N2"}');`);
  return id;
}

// Schema-Fingerabdruck: Tabellen/Spalten/Rechte/RLS, Funktionen (Quelltext-Hash, Rechte, definer, search_path), Policies,
// Constraints, Trigger, Cron-Jobs, Buckets. Zeilenweise, damit ein Unterschied lesbar ist.
const FINGERPRINT = `select coalesce(string_agg(x, E'\\n' order by x), '') from (
  select 'T ' || c.oid::regclass::text || ' ' || c.relkind::text || ' rls=' || c.relrowsecurity || ' ' || coalesce(array_to_string(c.relacl, ','), '')
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'storage') and c.relkind in ('r', 'i', 'S', 'v')
  union all select 'C ' || a.attrelid::regclass::text || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' nn=' || a.attnotnull
      || ' ' || coalesce(pg_get_expr(d.adbin, d.adrelid), '') || ' ' || coalesce(array_to_string(a.attacl, ','), '')
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where n.nspname = 'public' and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
  union all select 'F ' || p.oid::regprocedure::text || ' ' || md5(p.prosrc) || ' def=' || p.prosecdef || ' ' || coalesce(array_to_string(p.proconfig, ','), '')
      || ' ' || coalesce(array_to_string(p.proacl, ','), '')
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
  union all select 'P ' || schemaname || '.' || tablename || '.' || policyname || ' ' || cmd || ' ' || array_to_string(roles, ',') || ' '
      || coalesce(qual, '') || ' | ' || coalesce(with_check, '') from pg_policies where schemaname in ('public', 'storage')
  union all select 'K ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) || ' valid=' || convalidated
    from pg_constraint where connamespace = 'public'::regnamespace
  union all select 'R ' || tgrelid::regclass::text || ' ' || tgname || ' ' || tgenabled::text from pg_trigger where not tgisinternal
  union all select 'J ' || jobname || ' ' || schedule || ' ' || md5(command) from cron.job
  union all select 'B ' || id || ' public=' || coalesce(public::text, 'null') from storage.buckets
) s(x)`;
const fingerprint = (db = DB) => psql(FINGERPRINT, db).split('\n');
function diff(a, b) { const sa = new Set(a), sb = new Set(b); return { onlyBefore: a.filter((x) => !sb.has(x)), onlyAfter: b.filter((x) => !sa.has(x)) }; }

const OK_IDS = ['goblet_squat', 'leg_press', 'bench_press_dumbbell'];
const PLAN = { sessions: [{ index: 0, type: 'full_a', exercises: [{ exerciseId: 'goblet_squat', sets: 3, repRange: [8, 12], alternatives: ['leg_press'] }] }] };
let FP1 = [];

before(() => {
  if (skip) return;
  psql(`drop database if exists ${DB}`, 'postgres'); psql(`create database ${DB}`, 'postgres');
  psql(readFileSync(path.join(ROOT, 'tests/db/supabase-shim.sql'), 'utf8'));
  for (const f of CHAIN) apply(f);
  FP1 = fingerprint();
  newUser(); // erstes Konto = Admin
  psql(`update public.azm_exercise_catalog set allowed = true where exercise_id in (${OK_IDS.map((x) => `'${x}'`).join(',')})`);
});

test('N2-DB-01 Kette: alle Migrationen in Repo-Reihenfolge auf frischer DB, bekannte Liste, Selbstprüfung grün', { skip }, () => {
  assert.deepEqual(MIGRATIONS, EXPECTED_MIGRATIONS, 'neue Migration? Runbook und EXPECTED_MIGRATIONS ergänzen');
  const rc = svc('select public.azm_rollout_check()');
  assert.equal(rc.ok, true, JSON.stringify(rc.checks.filter((c) => !c.ok)));
  // Katalog: alle Zeilen geladen, keine freigegeben (C-177) – vor der Testfreigabe im before-Block gemessen über FP1 nicht nötig:
  assert.equal(Number(psql('select count(*) from public.azm_exercise_catalog')), 140);
  assert.deepEqual(psql(`select jobname from cron.job order by jobname`).split('\n'), ['jabby-backup', 'jabby-reminders'], 'kein Quota-Cron ohne Opt-in');
  assert.equal(Number(psql(`select count(*) from pg_proc where proname in ('delete_my_data', 'export_my_data', 'plan_commit', 'weekly_backup')`)), 4, 'keine Überladungen');
});

test('N2-DB-02 Idempotenz: ganze Kette erneut und nur Migrationen+Katalog erneut → identisches Schema', { skip }, () => {
  const db2 = 'azm_n2_idem';
  psql(`drop database if exists ${db2}`, 'postgres'); psql(`create database ${db2}`, 'postgres');
  psql(readFileSync(path.join(ROOT, 'tests/db/supabase-shim.sql'), 'utf8'), db2);
  for (const f of CHAIN) apply(f, db2);
  const a = fingerprint(db2);
  assert.deepEqual(diff(FP1, a), { onlyBefore: [], onlyAfter: [] }, 'frische Kette deterministisch');
  for (const f of CHAIN) apply(f, db2);
  assert.deepEqual(diff(a, fingerprint(db2)), { onlyBefore: [], onlyAfter: [] }, 'ganze Kette zweimal');
  for (const f of [...MIGRATIONS.map((m) => `supabase/migrations/${m}`), CATALOG]) apply(f, db2);
  assert.deepEqual(diff(a, fingerprint(db2)), { onlyBefore: [], onlyAfter: [] }, 'Migrationen + Katalog erneut');
  // Jede Migration einzeln erneut (Wiederholung nach abgebrochenem Schritt)
  for (const m of MIGRATIONS) { apply(`supabase/migrations/${m}`, db2); }
  assert.deepEqual(diff(a, fingerprint(db2)), { onlyBefore: [], onlyAfter: [] }, 'einzelne Wiederholung');
  psql(`drop database if exists ${db2}`, 'postgres');
});

test('N2-DB-03 Gefahr: Altskript NACH den Migrationen dreht Schutz zurück → Selbstprüfung erkennt es, Migrationen heilen', { skip }, () => {
  const db3 = 'azm_n2_legacy';
  psql(`drop database if exists ${db3}`, 'postgres'); psql(`create database ${db3}`, 'postgres');
  psql(readFileSync(path.join(ROOT, 'tests/db/supabase-shim.sql'), 'utf8'), db3);
  for (const f of CHAIN) apply(f, db3);
  const check = () => lastJson(psql(asRole('service_role', null, 'select public.azm_rollout_check()'), db3));
  const failed = () => check().checks.filter((c) => !c.ok).map((c) => c.id).sort();
  assert.deepEqual(failed(), []);
  apply('supabase/setup.sql', db3);
  assert.deepEqual(failed(), ['rpc_only_tables_without_write_policy', 'table_privileges_minimal', 'user_data_no_client_write'], 'setup.sql gibt direktes Schreiben wieder frei');
  apply('supabase/update-security-backup.sql', db3);
  assert.deepEqual(failed(), ['rpc_only_tables_without_write_policy', 'table_privileges_minimal', 'user_data_no_client_write', 'weekly_backup_has_epoch'], 'Altskript überschreibt weekly_backup ohne Epoche');
  for (const m of MIGRATIONS) apply(`supabase/migrations/${m}`, db3);
  assert.deepEqual(failed(), [], 'erneutes Einspielen aller Migrationen heilt');
  psql(`drop database if exists ${db3}`, 'postgres');
});

// Erlaubte Schreib-Policies (alles andere ist Nur-RPC oder Nur-Server).
const WRITE_POLICY_ALLOW = ['buddy_messages:INSERT', 'buddy_messages:UPDATE', 'buddy_shares:INSERT', 'buddy_shares:UPDATE', 'push_subscriptions:ALL'];
// Client-RPCs (authenticated, nie anon).
const CLIENT_RPC = ['accept_buddy(text)', 'admin_ai_month_cost()', 'admin_ai_usage()', 'create_invite()', 'delete_my_data(text)', 'export_my_data()', 'list_users()',
  'my_buddies()', 'my_buddy_code(boolean)', 'my_buddy_messages()', 'plan_commit(integer,uuid,text,jsonb,bigint)', 'plan_get()', 'remove_buddy(uuid)',
  'restore_backup(date,bigint)', 'safety_confirm_profile(bigint,integer,text)', 'safety_my_state()', 'safety_report_warning(uuid,text[],text,timestamp with time zone)',
  'set_blocked(uuid,boolean)', 'sync_get()', 'sync_put(bigint,integer,jsonb,text)'];
// Für anon ausführbar, aber harmlos (keine Daten, kein Schreiben; Trigger-Funktion nur als Trigger wirksam). Bewusst dokumentiert.
const ANON_HARMLESS = ['azm_keep_warnings(jsonb,jsonb)', 'azm_union_warnings(jsonb,jsonb)', 'handle_new_user()', 'is_active()'];

test('N2-DB-04 Rechte-Matrix: RLS überall, keine Schreib-Policy außer Freigabeliste, Funktionsrechte je Rolle', { skip }, () => {
  assert.equal(psql(`select coalesce(string_agg(relname, ','), '') from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity`), '', 'RLS fehlt');
  const writes = psql(`select coalesce(string_agg(tablename || ':' || cmd, ',' order by tablename, cmd), '') from pg_policies where schemaname = 'public' and cmd <> 'SELECT'`).split(',').filter(Boolean);
  assert.deepEqual(writes, WRITE_POLICY_ALLOW);
  // Neue Tabellen (P0.2/P7/N1) ohne jede Tabellenrechte für anon, und ohne Schreibrecht für authenticated
  const NEW = ['ai_requests', 'azm_exercise_catalog', 'azm_server_flags', 'deletion_log', 'safety_state', 'safety_warning_overflow', 'safety_warnings',
    'training_plan_head', 'training_plans', 'user_data'];
  for (const t of NEW) {
    for (const p of ['INSERT', 'UPDATE', 'DELETE']) assert.equal(psql(`select has_table_privilege('authenticated', 'public.${t}', '${p}')`), 'f', `${t} ${p}`);
  }
  for (const t of ['ai_requests', 'azm_exercise_catalog', 'azm_server_flags', 'training_plans', 'training_plan_head']) {
    for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) assert.equal(psql(`select has_table_privilege('anon', 'public.${t}', '${p}')`), 'f', `anon ${t} ${p}`);
  }
  // Funktionen
  const fx = psql(`select p.oid::regprocedure::text || '|' || has_function_privilege('anon', p.oid, 'EXECUTE') || '|' || has_function_privilege('authenticated', p.oid, 'EXECUTE')
    || '|' || has_function_privilege('service_role', p.oid, 'EXECUTE') from pg_proc p where p.pronamespace = 'public'::regnamespace
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`).split('\n') // ohne Erweiterungsfunktionen (pgcrypto der Attrappe)
    .map((l) => { const [f, a, u, s] = l.split('|'); return { f: f.replace(/^public\./, '').replace(/, /g, ','), anon: a === 'true', auth: u === 'true', svc: s === 'true' }; });
  const anonExec = fx.filter((x) => x.anon).map((x) => x.f).sort();
  assert.deepEqual(anonExec, ANON_HARMLESS, 'anon darf nur harmlose Hilfsfunktionen ausführen');
  for (const f of CLIENT_RPC) { const r = fx.find((x) => x.f === f); assert.ok(r, f); assert.equal(r.auth, true, f); }
  const authExtra = fx.filter((x) => x.auth && !CLIENT_RPC.includes(x.f) && !ANON_HARMLESS.includes(x.f)).map((x) => x.f).sort();
  assert.deepEqual(authExtra, [], 'authenticated darf keine Server-/Hilfsfunktion ausführen');
  for (const f of ['ai_quota_reserve_key(uuid,text,date,integer,integer,boolean)', 'ai_quota_cleanup_stale(interval,integer)', 'azm_exercise_catalog_sync(text,jsonb)',
    'azm_plan_validate(text,jsonb)', 'ai_coach_gate_state(uuid)', 'azm_rollout_check()']) {
    assert.equal(fx.find((x) => x.f === f)?.svc, true, `service_role ${f}`);
  }
  // Storage-Policies der Fotos nur für authenticated, alle an den eigenen Ordner gebunden
  const sp = psql(`select string_agg(policyname || ':' || cmd || ':' || array_to_string(roles, ','), ',' order by policyname) from pg_policies where schemaname = 'storage' and tablename = 'objects'`);
  assert.equal(sp, 'progress photos delete own:DELETE:authenticated,progress photos insert own:INSERT:authenticated,progress photos read own:SELECT:authenticated,progress photos update own:UPDATE:authenticated');
  assert.equal(Number(psql(`select count(*) from pg_policies where schemaname = 'storage' and coalesce(qual, with_check) !~ 'auth.uid'`)), 0);
});

/** Konto mit Daten in jeder nutzerbezogenen Tabelle (inkl. Storage und Buddy beider Richtungen). */
function fullUser(buddyOf) {
  const u = newUser();
  assert.equal(as(u, `select public.sync_put(0, 0, ${q({ nutritionEngine: { log: [1] }, coach: { notes: ['x'] }, marker: `M-${u}` })})`).ok, true);
  psql(`insert into public.user_data_backups(user_id, week, data, epoch, revision) values ('${u}', current_date - 7, '{"old":true}', 0, 1)`);
  assert.equal(as(u, `select public.plan_commit(0, gen_random_uuid(), 'generate', ${q(PLAN)}, 0)`).ok, true);
  assert.equal(as(u, `select public.safety_report_warning(gen_random_uuid(), '{ACUTE_STOP}', 'voluntary', now())`).ok, true);
  svc(`select public.ai_quota_reserve_key('${u}', 'req-${u.slice(0, 8)}', current_date, 30, 100, false)`);
  psql(`insert into public.ai_usage(user_id, day, count) values ('${u}', current_date - 3, 2)`);
  as(u, 'select to_jsonb(public.my_buddy_code(false))');
  if (buddyOf) {
    const code = psql(`select code from public.buddy_codes where owner = '${buddyOf}'`);
    as(u, `select to_jsonb(public.accept_buddy('${code}'))`);
    psql(asRole('authenticated', u, `insert into public.buddy_messages(from_id, to_id, kind) values ('${u}', '${buddyOf}', 'cheer')`));
    psql(asRole('authenticated', buddyOf, `insert into public.buddy_messages(from_id, to_id, kind) values ('${buddyOf}', '${u}', 'nudge')`));
  }
  psql(asRole('authenticated', u, `insert into public.buddy_shares(user_id, data) values ('${u}', '{"streak":3}')`));
  psql(asRole('authenticated', u, `insert into public.push_subscriptions(endpoint, user_id, sub) values ('https://push.invalid/${u}', '${u}', '{"keys":{"p256dh":"K","auth":"A"}}')`));
  psql(`insert into public.reminder_log(user_id, day, kind) values ('${u}', current_date, 'supp');
    insert into public.buddy_attempts(user_id, at) values ('${u}', now() - interval '2 hours'), ('${u}', now());
    insert into storage.objects(bucket_id, name, owner, metadata) values ('progress-photos', '${u}/2026-11.jpg', '${u}', '{"size":1234,"mimetype":"image/jpeg"}'),
      ('progress-photos', '${u}/2026-12.jpg', '${u}', '{"size":2345,"mimetype":"image/jpeg"}'), ('other-bucket', '${u}/x.jpg', '${u}', null);`);
  return u;
}
/** Zeilen je Tabelle mit Fremdschlüssel auf auth.users, die auf uid zeigen (generisch: neue Tabellen fallen auf). */
function refsTo(uid) {
  const cols = psql(`select c.conrelid::regclass::text || '|' || a.attname from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.contype = 'f' and c.confrelid = 'auth.users'::regclass order by 1`).split('\n');
  /** @type {Record<string, number>} */
  const out = {};
  for (const l of cols) {
    const [t0, col] = l.split('|');
    const t = t0.includes('.') ? t0 : `public.${t0}`;
    const n = Number(psql(`select count(*) from ${t} where ${col} = '${uid}'`));
    if (n) out[`${t}.${col}`] = n;
  }
  const ph = Number(psql(`select count(*) from storage.objects where bucket_id = 'progress-photos' and name like '${uid}/%'`));
  if (ph) out['storage.objects(progress-photos)'] = ph;
  return out;
}

test('N2-DB-05 delete_my_data(all): alle Nutzerdaten inkl. Buddy, Push, Fotos weg; Missbrauchsschutz und Konto bleiben; andere unberührt', { skip }, () => {
  const b = fullUser(null);
  const a = fullUser(b);
  const c = fullUser(b); // dritter Nutzer, ebenfalls Buddy von b
  const bBefore = refsTo(b);
  // vorher: a hat Daten in allen Bereichen
  const ra = refsTo(a);
  for (const k of ['public.user_data.user_id', 'public.user_data_backups.user_id', 'public.training_plans.user_id', 'public.training_plan_head.user_id',
    'public.safety_warnings.user_id', 'public.safety_state.user_id', 'public.ai_requests.user_id', 'public.ai_usage.user_id', 'public.buddies.user_id',
    'public.buddies.buddy_id', 'public.buddy_shares.user_id', 'public.buddy_codes.owner', 'public.buddy_messages.from_id', 'public.buddy_messages.to_id',
    'public.push_subscriptions.user_id', 'public.reminder_log.user_id', 'public.buddy_attempts.user_id', 'storage.objects(progress-photos)']) assert.ok(ra[k], k);

  const r = as(a, `select public.delete_my_data('all')`);
  assert.equal(r.ok, true); assert.equal(r.scope, 'all');
  assert.deepEqual(r.photos, { found: 2, deleted: 2, pending: [], storageApiRequired: false });
  assert.equal(r.deleted.buddyLinks, 2, 'beide Richtungen'); assert.equal(r.deleted.buddyMessages, 2);
  // nachher: nur Konto, Einladung, Löschprotokoll und Missbrauchsschutz (heutiger KI-Zähler, Fehlversuche < 1 h)
  assert.deepEqual(refsTo(a), { 'public.ai_usage.user_id': 1, 'public.buddy_attempts.user_id': 1, 'public.deletion_log.user_id': 1,
    'public.invites.used_by': 1, 'public.profiles.id': 1 });
  assert.equal(psql(`select day = current_date from public.ai_usage where user_id = '${a}'`), 't');
  assert.equal(Number(psql(`select count(*) from storage.objects where name like '${a}/%' and bucket_id = 'other-bucket'`)), 1, 'nur der Foto-Bucket');
  // b: verliert nur die Verbindung zu a und die Nachrichten mit a; c bleibt Buddy von b
  const bAfter = refsTo(b);
  assert.equal(bAfter['public.buddies.user_id'], bBefore['public.buddies.user_id'] - 1);
  assert.equal(bAfter['public.buddy_messages.to_id'], bBefore['public.buddy_messages.to_id'] - 1);
  assert.equal(bAfter['public.user_data.user_id'], 1); assert.equal(bAfter['storage.objects(progress-photos)'], 2);
  assert.deepEqual(as(b, 'select jsonb_agg(id) from public.my_buddies()'), [c]);
  // Konto nutzbar, neue Epoche, Sync mit alter Epoche abgewiesen
  assert.equal(as(a, `select public.sync_put(1, 0, '{}'::jsonb)`).code, 'EPOCH_MISMATCH');
  assert.equal(as(a, `select public.sync_put(0, ${r.epoch}, '{}'::jsonb)`).ok, true);
});

test('N2-DB-06 delete_my_data(training): Fotos und Buddy-Daten bleiben; Storage-Sperre → Rest gelöscht, offene Pfade gemeldet', { skip }, () => {
  const b = fullUser(null);
  const a = fullUser(b);
  const r = as(a, `select public.delete_my_data('training')`);
  assert.equal(r.ok, true); assert.equal(r.photos.found, 0);
  const ra = refsTo(a);
  assert.equal(ra['storage.objects(progress-photos)'], 2); assert.equal(ra['public.buddies.user_id'], 1); assert.equal(ra['public.safety_warnings.user_id'], 1);
  assert.equal(ra['public.user_data.user_id'], undefined); assert.equal(ra['public.training_plans.user_id'], undefined);
  // Supabase kann direkte DELETEs auf storage.objects sperren (Storage-API-Pflicht). Nachbildung per Trigger nur in diesem Test.
  psql(`create or replace function storage.n2_protect_delete() returns trigger language plpgsql as $$
      begin raise exception 'Direct deletion from storage tables is not allowed. Use the Storage API instead.' using errcode = '42501'; end $$;
    create trigger n2_protect before delete on storage.objects for each statement execute function storage.n2_protect_delete();`);
  try {
    const r2 = as(a, `select public.delete_my_data('all')`);
    assert.equal(r2.ok, true);
    assert.deepEqual(r2.photos, { found: 2, deleted: 0, pending: [`${a}/2026-11.jpg`, `${a}/2026-12.jpg`], storageApiRequired: true, errorCode: '42501' });
    const left = refsTo(a);
    assert.equal(left['storage.objects(progress-photos)'], 2);
    assert.equal(left['public.buddies.user_id'], undefined); assert.equal(left['public.safety_warnings.user_id'], undefined, 'übrige Löschung gültig');
  } finally { psql('drop trigger n2_protect on storage.objects; drop function storage.n2_protect_delete();'); }
  // Fremder Nutzer kann fremde Fotos nicht über die Client-Policy löschen; eigener Client-Weg (Storage-API) bleibt möglich
  const n = psql(asRole('authenticated', b, `with d as (delete from storage.objects where name like '${a}/%' returning 1) select count(*) from d`)).split('\n').pop();
  assert.equal(n, '0');
  const own = psql(asRole('authenticated', a, `with d as (delete from storage.objects where bucket_id = 'progress-photos' and name like '${a}/%' returning 1) select count(*) from d`)).split('\n').pop();
  assert.equal(own, '2');
});

// Zuordnung Tabelle → Exportpfad (jede Tabelle mit Nutzerbezug muss abgedeckt oder begründet ausgenommen sein).
const EXPORT_MAP = {
  'public.profiles.id': 'profile', 'public.user_data.user_id': 'userData', 'public.user_data_backups.user_id': 'backups', 'public.deletion_log.user_id': 'deletions',
  'public.safety_state.user_id': 'safety', 'public.safety_warnings.user_id': 'safety.warnings', 'public.safety_warning_overflow.user_id': 'safety.overflow',
  'public.training_plans.user_id': 'plans', 'public.training_plan_head.user_id': 'planHead', 'public.ai_requests.user_id': 'aiRequests', 'public.ai_usage.user_id': 'aiUsage',
  'public.buddy_codes.owner': 'buddy.code', 'public.buddies.user_id': 'buddy.links', 'public.buddies.buddy_id': 'buddy.links (Gegenrichtung = Verbindung des anderen)',
  'public.buddy_shares.user_id': 'buddy.share', 'public.buddy_messages.from_id': 'buddy.messagesSent', 'public.buddy_messages.to_id': 'buddy.messagesReceived',
  'public.buddy_attempts.user_id': 'buddy.failedCodeAttempts', 'public.push_subscriptions.user_id': 'pushSubscriptions', 'public.reminder_log.user_id': 'reminderLog',
  'public.invites.created_by': 'invites.created', 'public.invites.used_by': 'invites.redeemedAt', 'public.ai_cost_log.user_id': 'aiCosts',
};

test('N2-DB-07 export_my_data: vollständig (jede Nutzer-Tabelle abgebildet), maschinenlesbar, ohne Fremddaten und ohne Schlüssel', { skip }, () => {
  const fks = psql(`select c.conrelid::regclass::text || '.' || a.attname from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.contype = 'f' and c.confrelid = 'auth.users'::regclass order by 1`).split('\n').map((k) => (k.split('.').length === 2 ? `public.${k}` : k));
  assert.deepEqual(fks.filter((k) => !(k in EXPORT_MAP)), [], 'neue Nutzer-Tabelle ohne Exportabbildung');
  const b = fullUser(null);
  const a = fullUser(b);
  const x = newUser();
  const e = as(a, 'select public.export_my_data()');
  assert.equal(e.format, 'azm-export-2');
  for (const k of ['exportedAt', 'profile', 'userData', 'backups', 'safety', 'deletions', 'planHead', 'plans', 'aiRequests', 'aiUsage', 'buddy', 'pushSubscriptions',
    'reminderLog', 'photos', 'invites', 'notIncluded', 'openDecisions']) assert.ok(k in e, k);
  assert.equal(e.profile.id, a); assert.equal(e.userData.data.marker, `M-${a}`); assert.deepEqual(e.userData.data.nutritionEngine, { log: [1] });
  assert.equal(e.backups.length, 1); assert.deepEqual(e.backups[0].data, { old: true }, 'Sicherungen mit Inhalt');
  assert.equal(e.plans.length, 1); assert.equal(e.plans[0].planValidator, 'azm_plan_validate-1'); assert.equal(e.planHead.version, 1);
  assert.equal(e.safety.warnings.length, 1);
  assert.equal(e.aiRequests.length, 1); assert.deepEqual(Object.keys(e.aiRequests[0]).sort(), ['createdAt', 'day', 'outcome', 'state'], 'C-166: nur Metadaten');
  assert.equal(e.aiUsage.length, 2);
  assert.match(e.buddy.code, /^[0-9A-F]{8}$/); assert.deepEqual(e.buddy.links.map((l) => l.buddyId), [b]);
  assert.deepEqual(e.buddy.share.data, { streak: 3 }); assert.equal(e.buddy.messagesSent.length, 1); assert.equal(e.buddy.messagesReceived.length, 1);
  assert.equal(e.buddy.failedCodeAttempts, 2);
  assert.deepEqual(e.pushSubscriptions.map((p) => Object.keys(p).sort()), [['createdAt', 'endpoint']], 'ohne Schlüsselmaterial');
  assert.equal(JSON.stringify(e).includes('p256dh'), false);
  assert.equal(e.reminderLog.length, 1);
  assert.deepEqual(e.photos.map((p) => [p.path, p.size, p.mimetype]), [[`${a}/2026-11.jpg`, 1234, 'image/jpeg'], [`${a}/2026-12.jpg`, 2345, 'image/jpeg']]);
  assert.equal(e.invites.redeemedAt !== null, true); assert.deepEqual(e.openDecisions, [], 'Release (C-166): keine internen Registerkennungen');
  assert.match(e.notes[0], /^aiRequests: .*Inhalte von Anfragen und Antworten werden nicht gespeichert\.$/);
  // abwärtskompatibel zu azm-export-1 (alle alten Schlüssel vorhanden)
  for (const k of ['userData', 'backups', 'safety', 'deletions', 'planHead', 'plans', 'aiRequests']) assert.ok(k in e);
  // Kontotrennung: ein unbeteiligter Nutzer sieht nichts von a
  const ex = as(x, 'select public.export_my_data()');
  assert.equal(JSON.stringify(ex).includes(a), false);
  assert.deepEqual([ex.userData, ex.plans, ex.photos, ex.buddy.links, ex.pushSubscriptions], [null, [], [], [], []]);
  // b sieht a nur als eigene Verbindung, nie a's Inhalte
  const eb = JSON.stringify(as(b, 'select public.export_my_data()'));
  assert.equal(eb.includes(`M-${a}`), false); assert.equal(eb.includes(`${a}/2026-11.jpg`), false);
  // nach Löschung: Export leer bis auf Konto/Protokoll
  as(a, `select public.delete_my_data('all')`);
  const ea = as(a, 'select public.export_my_data()');
  assert.deepEqual([ea.userData, ea.backups, ea.plans, ea.photos, ea.buddy.links, ea.buddy.share, ea.pushSubscriptions, ea.reminderLog, ea.safety.warnings],
    [null, [], [], [], [], null, [], [], []]);
  assert.equal(ea.deletions.length, 1);
  // anon / gesperrt
  assert.equal(tryAs(null, 'select public.export_my_data()', 'anon').ok, false);
  assert.equal(tryAs(null, `select public.delete_my_data('all')`, 'anon').ok, false);
  // Release (C-192): gesperrte Konten dürfen exportieren (und löschen, siehe tests/db/release-db.test.mjs), sonst nichts.
  psql(`update public.profiles set blocked = true where id = '${x}'`);
  assert.equal(as(x, 'select public.export_my_data()').profile.blocked, true);
  assert.match(tryAs(x, 'select public.sync_get()').err, /NOT_ACTIVE/);
});
