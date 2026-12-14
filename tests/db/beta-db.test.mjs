// Beta – Datenbanktests E-K3 (verbindliche serverseitige KI-Kostenbegrenzung, vorbereitet): Kostenprotokoll nur für
// service_role, Monatssumme je Kalendermonat (UTC), Budgetprüfung mit einmaliger Warnung je Monat, Admin-Monatssumme nur für
// Admins, Kontolöschung anonymisiert die Einträge, Selbstprüfung. Gegen ein LOKALES, isoliertes Postgres; aktiv nur mit
// AZM_PG=<socketdir>:<port>. Legt eine eigene Wegwerf-Datenbank an. Niemals gegen eine produktive Datenbank richten.
import { test, before, after } from 'node:test';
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
const DB = 'azm_beta_test';
const base = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', HOST, '-p', PORT, '-U', 'postgres'];
const LEGACY = ['supabase/setup.sql', 'supabase/buddies.sql', 'supabase/photos.sql', 'supabase/nutrition.sql', 'supabase/reminders.sql', 'supabase/update-security-backup.sql'];
const MIGRATIONS = readdirSync(path.join(ROOT, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort().map((f) => `supabase/migrations/${f}`);
const CHAIN = [...LEGACY, ...MIGRATIONS, 'supabase/catalog/azm-exercise-catalog.generated.sql'];

function psql(sql, db = DB) { return execFileSync('psql', [...base, '-d', db], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
function localSql(rel) {
  const src = readFileSync(path.join(ROOT, rel), 'utf8');
  return rel === 'supabase/reminders.sql' ? src.replace(/^create extension if not exists pg_(cron|net);\n/gm, '') : src;
}
const asRole = (role, uid, sql) => `begin; set local role ${role}; ${uid ? `select set_config('request.jwt.claim.sub', '${uid}', true);` : ''} ${sql}; commit;`;
const lastJson = (out) => { const l = out.split('\n').filter(Boolean); return l.length ? JSON.parse(l[l.length - 1]) : null; };
const as = (uid, sql) => lastJson(psql(asRole('authenticated', uid, sql)));
const svc = (sql) => lastJson(psql(asRole('service_role', null, sql)));
function tryAs(uid, sql, role = 'authenticated') { try { return { ok: true, v: psql(asRole(role, uid, sql)) }; } catch (e) { return { ok: false, err: String(/** @type {any} */ (e).stderr || e) }; } }
function newUser() {
  const id = randomUUID();
  psql(`insert into public.invites(code) values ('T-${id}'); insert into auth.users(id, email, raw_user_meta_data) values ('${id}', 'u@test.invalid', '{"invite":"T-${id}","name":"B"}');`);
  return id;
}
const record = (u, usd, purpose = 'food') => svc(`select public.ai_cost_record(${u ? `'${u}'` : 'null'}, '${purpose}', 'claude-sonnet-5-5', 1000, 200, ${usd})`);
let ADMIN = '';

before(() => {
  if (skip) return;
  psql(`drop database if exists ${DB}`, 'postgres'); psql(`create database ${DB}`, 'postgres');
  psql(readFileSync(path.join(ROOT, 'tests/db/supabase-shim.sql'), 'utf8'));
  for (const f of CHAIN) psql(localSql(f));
  ADMIN = newUser(); // erstes Konto = Admin
});
after(() => { if (!skip) psql(`drop database if exists ${DB}`, 'postgres'); });

test('BETA-DB-01 Kostenprotokoll: nur service_role, RLS an, nur Metadaten, Eingaben geprüft', { skip }, () => {
  const u = newUser();
  // Clients: weder Tabelle noch Funktionen
  for (const role of ['authenticated', 'anon']) {
    for (const sql of ['select count(*) from public.ai_cost_log', 'select count(*) from public.ai_budget_month',
      `select public.ai_cost_record('${u}', 'food', 'claude-sonnet-5-5', 1, 1, 0.01)`, 'select public.ai_month_cost(null)', 'select public.ai_budget_check(20, 0.5)']) {
      assert.match(tryAs(u, sql, role).err, /permission denied/, `${role}: ${sql}`);
    }
  }
  assert.equal(psql(`select relrowsecurity from pg_class where oid = 'public.ai_cost_log'::regclass`), 't');
  assert.equal(psql(`select count(*) from pg_policies where tablename in ('ai_cost_log', 'ai_budget_month')`), '0');
  // Spalten: keine Inhalte (kein Prompt, keine Antwort, kein Anfrage-Schlüssel)
  assert.deepEqual(psql(`select string_agg(attname, ',' order by attnum) from pg_attribute where attrelid = 'public.ai_cost_log'::regclass and attnum > 0 and not attisdropped`).split(','),
    ['id', 'user_id', 'created_at', 'purpose', 'model', 'input_tokens', 'output_tokens', 'est_usd']);
  const r = record(u, 0.0123456789);
  assert.equal(r.ok, true);
  assert.equal(psql(`select est_usd::text || '|' || user_id from public.ai_cost_log where id = ${r.id}`), `0.012346|${u}`);
  for (const bad of [`'${u}', 'nix', 'm', 1, 1, 0.1`, `'${u}', 'food', '', 1, 1, 0.1`, `'${u}', 'food', 'm', -1, 1, 0.1`, `'${u}', 'food', 'm', 1, 1, -0.1`, `'${u}', 'food', 'm', 1, 1, null`]) {
    assert.deepEqual(svc(`select public.ai_cost_record(${bad})`), { ok: false, code: 'INVALID' }, bad);
  }
  // unbekannter Nutzer → Eintrag ohne user_id (Betrag zählt)
  const x = record(randomUUID(), 0.5);
  assert.equal(x.ok, true); assert.equal(psql(`select user_id is null from public.ai_cost_log where id = ${x.id}`), 't');
});

test('BETA-DB-02 Monatssumme je Kalendermonat (UTC); Budgetprüfung: erschöpft ab Budget, Warnung genau einmal je Monat', { skip }, () => {
  psql('truncate public.ai_cost_log, public.ai_budget_month');
  const u = newUser();
  // Grenzen des Kalendermonats in UTC: letzte Mikrosekunde des Vormonats zählt nicht, erste des Folgemonats auch nicht
  psql(`insert into public.ai_cost_log(user_id, created_at, purpose, model, est_usd) values
    ('${u}', date_trunc('month', now() at time zone 'UTC') at time zone 'UTC' - interval '1 microsecond', 'food', 'm', 100),
    ('${u}', (date_trunc('month', now() at time zone 'UTC') + interval '1 month') at time zone 'UTC', 'food', 'm', 100),
    ('${u}', date_trunc('month', now() at time zone 'UTC') at time zone 'UTC', 'food', 'm', 1)`);
  const m = svc('select public.ai_month_cost(null)');
  assert.equal(m.spentUsd, 1); assert.equal(m.calls, 1);
  assert.equal(m.month, psql(`select to_char(now() at time zone 'UTC', 'YYYY-MM')`));
  const prev = psql(`select to_char((date_trunc('month', now() at time zone 'UTC') - interval '1 day')::date, 'YYYY-MM-DD')`);
  assert.equal(svc(`select public.ai_month_cost('${prev}'::date)`).spentUsd, 100, 'Vormonat getrennt');
  // ungültige Eingaben
  for (const a of ['0, 0.5', '-1, 0.5', '20, 0', '20, 1.5', 'null, 0.5', '20, null']) assert.deepEqual(svc(`select public.ai_budget_check(${a})`), { ok: false, code: 'INVALID' }, a);
  // unter Warnschwelle (1 von 20 bei 0,5)
  let c = svc('select public.ai_budget_check(20, 0.5)');
  assert.deepEqual([c.ok, c.spentUsd, c.budgetUsd, c.exhausted, c.warn, c.warnFirst], [true, 1, 20, false, false, false]);
  // Warnschwelle erreicht: warnFirst genau einmal
  record(u, 9);
  c = svc('select public.ai_budget_check(20, 0.5)');
  assert.deepEqual([c.spentUsd, c.exhausted, c.warn, c.warnFirst], [10, false, true, true]);
  c = svc('select public.ai_budget_check(20, 0.5)');
  assert.deepEqual([c.warn, c.warnFirst], [true, false], 'zweite Prüfung im selben Monat warnt nicht erneut');
  // Budget erreicht (>=) → exhausted
  record(u, 10);
  c = svc('select public.ai_budget_check(20, 0.5)');
  assert.deepEqual([c.spentUsd, c.exhausted, c.warnFirst], [20, true, false]);
  assert.equal(psql(`select (warned_at is not null and exhausted_at is not null)::text || '|' || budget_usd from public.ai_budget_month where month = public.azm_ai_month(now())`), 'true|20.00');
  // höheres Budget → wieder frei (Merker bleiben)
  assert.equal(svc('select public.ai_budget_check(50, 0.5)').exhausted, false);
  // neuer Monat (Merker des Vormonats simuliert): Warnung im laufenden Monat bleibt einmalig
  psql(`insert into public.ai_budget_month(month, warned_at) values ('${prev.slice(0, 8)}01', now()) on conflict do nothing`);
  assert.equal(svc('select public.ai_budget_check(50, 0.5)').warnFirst, false);
});

test('BETA-DB-03 Admin-Monatssumme nur für Admins; Export enthält aiCosts; Löschung/Kontolöschung anonymisieren, Betrag bleibt', { skip }, () => {
  const u = newUser();
  record(u, 0.25, 'plan_training');
  const before = svc('select public.ai_month_cost(null)').spentUsd;
  const a = as(ADMIN, 'select public.admin_ai_month_cost()');
  assert.equal(a.ok, true); assert.equal(a.spentUsd, before); assert.ok('budgetUsd' in a); assert.ok(!('user_id' in a));
  assert.match(tryAs(u, 'select public.admin_ai_month_cost()').err, /Nur für Admins/);
  assert.match(tryAs(null, 'select public.admin_ai_month_cost()', 'anon').err, /permission denied/);
  // Export: eigene Einträge, nur Metadaten
  const e = as(u, 'select public.export_my_data()');
  assert.equal(e.aiCosts.length, 1);
  assert.deepEqual(Object.keys(e.aiCosts[0]).sort(), ['createdAt', 'estUsd', 'inputTokens', 'model', 'outputTokens', 'purpose']);
  assert.ok(e.notes.some((n) => n.startsWith('aiCosts: ')));
  assert.deepEqual(as(ADMIN, 'select public.export_my_data()').aiCosts, [], 'keine fremden Einträge');
  // delete_my_data('training') lässt das Protokoll, 'all' anonymisiert es (Betrag bleibt für den Budgetschutz)
  assert.equal(as(u, `select public.delete_my_data('training')`).ok, true);
  assert.equal(psql(`select count(*) from public.ai_cost_log where user_id = '${u}'`), '1');
  const d = as(u, `select public.delete_my_data('all')`);
  assert.equal(d.ok, true); assert.equal(d.deleted.aiCostsAnonymized, 1);
  assert.equal(psql(`select count(*) from public.ai_cost_log where user_id = '${u}'`), '0');
  assert.equal(svc('select public.ai_month_cost(null)').spentUsd, before, 'Monatssumme unverändert');
  // Kontolöschung: ON DELETE SET NULL für Einträge, die nach der Löschung noch entstanden sind
  record(u, 0.5); const before2 = before + 0.5;
  assert.equal(svc(`select public.azm_account_delete_prepare('${u}')`).ok, true);
  psql(`delete from auth.users where id = '${u}'`);
  assert.equal(psql(`select count(*) from public.ai_cost_log where user_id = '${u}'`), '0');
  assert.equal(svc('select public.ai_month_cost(null)').spentUsd, before2, 'Monatssumme unverändert');
});

test('BETA-DB-04 Selbstprüfung grün inkl. Beta-Punkten; offene Client-Rechte würden erkannt', { skip }, () => {
  let rc = svc('select public.azm_rollout_check()');
  assert.equal(rc.ok, true, JSON.stringify(rc.checks.filter((c) => !c.ok)));
  for (const id of ['ai_cost_tables_service_only', 'ai_budget_check_present', 'admin_month_cost_admin_only']) assert.ok(rc.checks.find((c) => c.id === id)?.ok, id);
  psql('grant select on public.ai_cost_log to authenticated; grant execute on function public.ai_budget_check(numeric, numeric) to authenticated');
  rc = svc('select public.azm_rollout_check()');
  assert.deepEqual(rc.checks.filter((c) => !c.ok).map((c) => c.id).sort(), ['ai_cost_tables_service_only', 'service_functions_not_client_executable']);
  psql(localSql('supabase/migrations/20261218_beta.sql'));
  psql('revoke select on public.ai_cost_log from authenticated; revoke execute on function public.ai_budget_check(numeric, numeric) from authenticated');
  assert.equal(svc('select public.azm_rollout_check()').ok, true);
});

test('BETA-DB-05 release/staging-setup.sql: ohne Markierung/Bestätigung Abbruch ohne Änderung; mit Bestätigung markiert + Testkatalog-Schalter; Folgelauf ohne Bestätigung; falscher Name/viele Konten → Abbruch', { skip }, () => {
  const src = readFileSync(path.join(ROOT, 'release/staging-setup.sql'), 'utf8');
  const confirm = (name) => src.replace("set_config('azm.staging_bestaetigt', 'NEIN', true)", `set_config('azm.staging_bestaetigt', '${name}', true)`);
  const flag = () => psql(`select coalesce((select enabled::text from public.azm_server_flags where flag = 'plan_commit_allow_simulated_catalog'), 'keine')`);
  const fails = (sql, re) => { let err = ''; try { psql(sql); } catch (e) { err = String(/** @type {any} */ (e).stderr || e); } assert.match(err, re); };
  assert.equal(flag(), 'keine');
  fails(src, /nicht als Staging markiert/);
  assert.equal(flag(), 'keine'); assert.equal(psql(`select to_regclass('public.azm_environment') is null`), 't', 'Abbruch ändert nichts');
  psql(confirm('azm-staging'));
  assert.equal(flag(), 'true'); assert.equal(psql('select kind || \'/\' || name from public.azm_environment'), 'staging/azm-staging');
  psql('update public.azm_server_flags set enabled = false');
  psql(src); assert.equal(flag(), 'true', 'Folgelauf ohne Bestätigung');
  fails(confirm('azm-prod'), /passt nicht/);
  psql('update public.azm_server_flags set enabled = false');
  psql(`insert into public.invites(code) select 'T-bulk-' || g from generate_series(1, 60) g;
    insert into auth.users(id, email, raw_user_meta_data) select gen_random_uuid(), 'x' || g || '@test.invalid', jsonb_build_object('invite', 'T-bulk-' || g, 'name', 'B') from generate_series(1, 60) g`);
  fails(src, /sieht nach Produktion aus/);
  assert.equal(flag(), 'false', 'Abbruch ändert nichts');
});
