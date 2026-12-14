// Release – Rollback-Test aller Migrationen seit P0.2 (supabase/rollback/*.down.sql). Gegen ein LOKALES, isoliertes Postgres;
// aktiv nur mit AZM_PG=<socketdir>:<port>. Legt eigene Wegwerf-Datenbanken an. Niemals gegen eine produktive Datenbank richten.
//   1. Referenzstände: Altskripte + erste k Migrationen (+ Katalog ab N1) für k = 0 … n
//   2. volle Kette mit Nutzerdaten → Rollbacks in umgekehrter Reihenfolge; nach JEDEM Schritt Schema = Referenzstand k-1
//      (Tabellen, Spalten, Funktionen inkl. Quelltext-Hash/Rechte, Policies, Constraints, Trigger, Cron, Buckets).
//      Tabellen-/Spaltenrechte werden getrennt geprüft: die Härtung aus 20261216 bleibt bewusst bestehen (siehe Rollback-Kopf).
//   3. Bestandsdaten (Altskript-Tabellen) überstehen den vollständigen Rückweg; Reihenfolgeschutz; Idempotenz
//   4. erneut vorwärts: Schema identisch zur frischen Kette (inkl. Rechte), Selbstprüfung grün, Daten weiter nutzbar
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CFG = process.env.AZM_PG || '';
const skip = CFG ? false : 'AZM_PG nicht gesetzt (lokales Test-Postgres nötig)';
const [HOST, PORT] = CFG.split(':');
const DB = 'azm_rb_main';
const base = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', HOST, '-p', PORT, '-U', 'postgres'];
const LEGACY = ['supabase/setup.sql', 'supabase/buddies.sql', 'supabase/photos.sql', 'supabase/nutrition.sql', 'supabase/reminders.sql', 'supabase/update-security-backup.sql'];
const MIGRATIONS = readdirSync(path.join(ROOT, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
const CATALOG = 'supabase/catalog/azm-exercise-catalog.generated.sql';
const CATALOG_FROM = MIGRATIONS.indexOf('20261215_n1_server.sql'); // Katalog setzt die N1-Tabelle voraus
const down = (m) => `supabase/rollback/${m.replace(/\.sql$/, '.down.sql')}`;

function psql(sql, db = DB) { return execFileSync('psql', [...base, '-d', db], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
function localSql(rel) {
  const src = readFileSync(path.join(ROOT, rel), 'utf8');
  return rel === 'supabase/reminders.sql' ? src.replace(/^create extension if not exists pg_(cron|net);\n/gm, '') : src;
}
const apply = (rel, db = DB) => psql(localSql(rel), db);
const asRole = (role, uid, sql) => `begin; set local role ${role}; ${uid ? `select set_config('request.jwt.claim.sub', '${uid}', true);` : ''} ${sql}; commit;`;
const lastJson = (out) => { const l = out.split('\n').filter(Boolean); return l.length ? JSON.parse(l[l.length - 1]) : null; };
function freshDb(name) {
  psql(`drop database if exists ${name}`, 'postgres'); psql(`create database ${name}`, 'postgres');
  psql(readFileSync(path.join(ROOT, 'tests/db/supabase-shim.sql'), 'utf8'), name);
}
/** Stand k: Altskripte + erste k Migrationen (+ Katalog, sobald N1 enthalten ist). */
function chainFor(k) {
  const c = [...LEGACY, ...MIGRATIONS.slice(0, k).map((m) => `supabase/migrations/${m}`)];
  if (k > CATALOG_FROM) c.push(CATALOG);
  return c;
}

// Schema-Fingerabdruck (wie tests/db/n2-db.test.mjs), Rechte von Tabellen/Spalten aber als eigene Zeilen „A …“.
const FINGERPRINT = `select coalesce(string_agg(x, E'\\n' order by x), '') from (
  select 'T ' || c.oid::regclass::text || ' ' || c.relkind::text || ' rls=' || c.relrowsecurity
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'storage') and c.relkind in ('r', 'i', 'S', 'v')
  union all select 'A ' || c.oid::regclass::text || ' ' || coalesce(array_to_string(c.relacl, ','), '')
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'storage') and c.relkind in ('r', 'i', 'S', 'v')
  union all select 'C ' || a.attrelid::regclass::text || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' nn=' || a.attnotnull
      || ' ' || coalesce(pg_get_expr(d.adbin, d.adrelid), '')
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where n.nspname = 'public' and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
  union all select 'A ' || a.attrelid::regclass::text || '.' || a.attname || ' ' || array_to_string(a.attacl, ',')
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped and a.attacl is not null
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
const fingerprint = (db) => psql(FINGERPRINT, db).split('\n');
const noAcl = (fp) => fp.filter((l) => !l.startsWith('A '));
function diff(a, b) { const sa = new Set(a), sb = new Set(b); return { onlyExpected: a.filter((x) => !sb.has(x)), onlyActual: b.filter((x) => !sa.has(x)) }; }

/** @type {string[][]} */
const REF = [];
const REF_DBS = [];
let U = '';
let FULL_EXACT = [];

before(() => {
  if (skip) return;
  for (let k = 0; k <= MIGRATIONS.length; k++) {
    const name = `azm_rb_ref_${k}`;
    freshDb(name); for (const f of chainFor(k)) apply(f, name);
    REF[k] = fingerprint(name); REF_DBS.push(name);
  }
  FULL_EXACT = REF[MIGRATIONS.length];
  freshDb(DB); for (const f of chainFor(MIGRATIONS.length)) apply(f);
  // Erstes Konto (Admin) mit Bestandsdaten (Altskript-Tabellen) und Daten in neuen Tabellen.
  U = randomUUID();
  psql(`insert into auth.users(id, email, raw_user_meta_data) values ('${U}', 'a@test.invalid', '{"name":"RB"}')`);
  const r = lastJson(psql(asRole('authenticated', U, `select public.sync_put(0, 0, '{"marker":"BESTAND"}'::jsonb)`)));
  assert.equal(r.ok, true);
  psql(`insert into public.user_data_backups(user_id, week, data) values ('${U}', current_date - 7, '{"backup":"BESTAND"}');
    insert into public.ai_usage(user_id, day, count) values ('${U}', current_date - 1, 3);
    insert into public.reminder_log(user_id, day, kind) values ('${U}', current_date, 'supp');
    insert into storage.objects(bucket_id, name, owner) values ('progress-photos', '${U}/2026-12.jpg', '${U}');
    insert into public.invites(code, created_by) values ('RB-INV', '${U}');`);
  assert.equal(lastJson(psql(asRole('authenticated', U, `select public.safety_report_warning(gen_random_uuid(), '{ACUTE_STOP}', 'voluntary', now())`))).ok, true);
});

after(() => {
  if (skip) return;
  for (const n of [...REF_DBS, DB]) psql(`drop database if exists ${n}`, 'postgres');
});

test('REL-RB-01 je Migration ein Rollback-Skript; Kopf nennt Datenverlust bzw. „KEINE Löschung“', { skip }, () => {
  const p0 = MIGRATIONS.indexOf('20261213_p02_data_integrity.sql');
  assert.ok(p0 >= 0);
  for (const m of MIGRATIONS.slice(p0)) {
    assert.ok(existsSync(path.join(ROOT, down(m))), `Rollback fehlt: ${down(m)}`);
    const head = readFileSync(path.join(ROOT, down(m)), 'utf8').split('\n').filter((l) => l.startsWith('--')).join('\n');
    assert.match(head, /DATENVERLUST|KEINE Löschung/, m);
  }
});

test('REL-RB-02 Reihenfolgeschutz: ein älteres Rollback vor dem jüngeren bricht ab, ohne etwas zu ändern', { skip }, () => {
  const before = fingerprint(DB);
  for (const m of MIGRATIONS.slice(0, -1)) {
    assert.throws(() => apply(down(m)), /ROLLBACK_ORDER/, m);
  }
  assert.deepEqual(diff(before, fingerprint(DB)), { onlyExpected: [], onlyActual: [] });
});

test('REL-RB-03 Rückweg: nach jedem Rollback Schema = Referenzstand davor (Rechte getrennt), idempotent, Bestandsdaten bleiben', { skip }, () => {
  for (let k = MIGRATIONS.length; k >= 1; k--) {
    const m = MIGRATIONS[k - 1];
    apply(down(m));
    assert.deepEqual(diff(noAcl(REF[k - 1]), noAcl(fingerprint(DB))), { onlyExpected: [], onlyActual: [] }, `nach ${down(m)}`);
    apply(down(m)); // idempotent
    assert.deepEqual(diff(noAcl(REF[k - 1]), noAcl(fingerprint(DB))), { onlyExpected: [], onlyActual: [] }, `zweimal ${down(m)}`);
    // Funktionsrechte exakt wie im Referenzstand (F-Zeilen enthalten proacl)
  }
  // Altstand erreicht: Bestandsdaten vollständig erhalten
  assert.equal(psql(`select data->>'marker' from public.user_data where user_id = '${U}'`), 'BESTAND');
  assert.equal(psql(`select data->>'backup' from public.user_data_backups where user_id = '${U}' and week = current_date - 7`), 'BESTAND');
  assert.equal(psql(`select count from public.ai_usage where user_id = '${U}' and day = current_date - 1`), '3');
  assert.equal(psql(`select count(*) from public.reminder_log where user_id = '${U}'`), '1');
  assert.equal(psql(`select count(*) from storage.objects where name = '${U}/2026-12.jpg'`), '1');
  assert.equal(psql(`select is_admin::text from public.profiles where id = '${U}'`), 'true');
  assert.equal(psql(`select count(*) from public.invites where code = 'RB-INV'`), '1');
  // Altstand-Client funktioniert wieder (direktes Schreiben der eigenen Zeile), gehärtete Rechte bleiben bestehen
  psql(asRole('authenticated', U, `update public.user_data set data = '{"marker":"ALT-CLIENT"}'::jsonb where user_id = '${U}'`));
  assert.equal(psql(`select data->>'marker' from public.user_data where user_id = '${U}'`), 'ALT-CLIENT');
  const anonAny = psql(`select count(*) from pg_class c cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) p(priv)
    where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and has_table_privilege('anon', c.oid, p.priv)`);
  assert.equal(anonAny, '0', 'anon ohne Tabellenrechte (Härtung bleibt)');
  assert.equal(psql(`select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and has_table_privilege('authenticated', c.oid, 'TRUNCATE')`), '0');
  // einzige Rechte-Abweichung zum Altstand: Härtung (nur Entzug, nie zusätzliche Rechte)
  const accRef = REF[0].filter((l) => l.startsWith('A ')), accNow = fingerprint(DB).filter((l) => l.startsWith('A '));
  const d = diff(accRef, accNow);
  for (const l of d.onlyActual) {
    const [, obj, acl] = l.split(' ');
    const refLine = accRef.find((x) => x.split(' ')[1] === obj);
    const refAcl = new Set((refLine ? refLine.split(' ')[2] || '' : '').split(','));
    for (const item of (acl || '').split(',').filter(Boolean)) {
      const [who, rest] = item.split('=');
      const privs = rest.split('/')[0];
      const refItem = [...refAcl].find((x) => x.split('=')[0] === who);
      const refPrivs = refItem ? refItem.split('=')[1].split('/')[0] : '';
      for (const ch of privs) assert.ok(refPrivs.includes(ch), `${obj}: ${who} hat zusätzlich ${ch}`);
    }
  }
});

test('REL-RB-04 erneut vorwärts: Schema identisch zur frischen Kette (inkl. Rechte), Selbstprüfung grün, Daten nutzbar', { skip }, () => {
  for (const f of [...MIGRATIONS.map((m) => `supabase/migrations/${m}`), CATALOG]) apply(f);
  assert.deepEqual(diff(FULL_EXACT, fingerprint(DB)), { onlyExpected: [], onlyActual: [] });
  const rc = lastJson(psql(asRole('service_role', null, 'select public.azm_rollout_check()')));
  assert.equal(rc.ok, true, JSON.stringify(rc.checks.filter((c) => !c.ok)));
  const e = lastJson(psql(asRole('authenticated', U, 'select public.export_my_data()')));
  assert.equal(e.userData.data.marker, 'ALT-CLIENT'); assert.equal(e.userData.revision, 0); assert.equal(e.backups[0].data.backup, 'BESTAND');
  // Sync nach Rückweg: Revision/Epoche beginnen neu bei 0 (dokumentierter Metadatenverlust), Schreiben klappt
  assert.equal(lastJson(psql(asRole('authenticated', U, `select public.sync_put(0, 0, '{"marker":"NEU"}'::jsonb)`))).ok, true);
});
