// Release – Datenbanktests: C-192 (Export/Löschung für gesperrte Konten), Art. 17 Kontolöschung (vorbereitet, nur service_role,
// Schutz des letzten Admins), C-162 (Abschluss hängengebliebener 'sent'-Zeilen). Gegen ein LOKALES, isoliertes Postgres;
// aktiv nur mit AZM_PG=<socketdir>:<port>. Legt eine eigene Wegwerf-Datenbank an. Niemals gegen eine produktive Datenbank richten.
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
const DB = 'azm_release_test';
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
  psql(`insert into public.invites(code) values ('T-${id}'); insert into auth.users(id, email, raw_user_meta_data) values ('${id}', 'u@test.invalid', '{"invite":"T-${id}","name":"R"}');`);
  return id;
}
/** Konto mit Daten in den wichtigsten Bereichen (Sync, Sicherung, Safety, KI, Buddy beider Richtungen, Push, Fotos). */
function fullUser(buddyOf) {
  const u = newUser();
  assert.equal(as(u, `select public.sync_put(0, 0, '{"marker":"M-${u}"}'::jsonb)`).ok, true);
  psql(`insert into public.user_data_backups(user_id, week, data, epoch, revision) values ('${u}', current_date - 7, '{"old":true}', 0, 1)`);
  assert.equal(as(u, `select public.safety_report_warning(gen_random_uuid(), '{ACUTE_STOP}', 'voluntary', now())`).ok, true);
  svc(`select public.ai_quota_reserve_key('${u}', 'req-${u.slice(0, 8)}', current_date, 30, 100, false)`);
  as(u, 'select to_jsonb(public.my_buddy_code(false))');
  if (buddyOf) {
    const code = psql(`select code from public.buddy_codes where owner = '${buddyOf}'`);
    as(u, `select to_jsonb(public.accept_buddy('${code}'))`);
    psql(asRole('authenticated', u, `insert into public.buddy_messages(from_id, to_id, kind) values ('${u}', '${buddyOf}', 'cheer')`));
    psql(asRole('authenticated', buddyOf, `insert into public.buddy_messages(from_id, to_id, kind) values ('${buddyOf}', '${u}', 'nudge')`));
  }
  psql(asRole('authenticated', u, `insert into public.push_subscriptions(endpoint, user_id, sub) values ('https://push.invalid/${u}', '${u}', '{}')`));
  psql(`insert into public.reminder_log(user_id, day, kind) values ('${u}', current_date, 'supp');
    insert into storage.objects(bucket_id, name, owner) values ('progress-photos', '${u}/2026-11.jpg', '${u}'), ('progress-photos', '${u}/2026-12.jpg', '${u}');`);
  return u;
}
/** Zeilen je Fremdschlüssel auf auth.users, die auf uid zeigen (generisch), plus Storage-Fotos. */
function refsTo(uid) {
  const cols = psql(`select c.conrelid::regclass::text || '|' || a.attname from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.contype = 'f' and c.confrelid = 'auth.users'::regclass order by 1`).split('\n');
  /** @type {Record<string, number>} */
  const out = {};
  for (const l of cols) {
    const [t0, col] = l.split('|'); const t = t0.includes('.') ? t0 : `public.${t0}`;
    const n = Number(psql(`select count(*) from ${t} where ${col} = '${uid}'`));
    if (n) out[`${t}.${col}`] = n;
  }
  const ph = Number(psql(`select count(*) from storage.objects where bucket_id = 'progress-photos' and name like '${uid}/%'`));
  if (ph) out['storage.objects(progress-photos)'] = ph;
  return out;
}
let ADMIN = '';

before(() => {
  if (skip) return;
  psql(`drop database if exists ${DB}`, 'postgres'); psql(`create database ${DB}`, 'postgres');
  psql(readFileSync(path.join(ROOT, 'tests/db/supabase-shim.sql'), 'utf8'));
  for (const f of CHAIN) psql(localSql(f));
  ADMIN = newUser(); // erstes Konto = Admin
});

test('REL-DB-01 C-192: gesperrtes Konto kann eigene Daten exportieren und löschen – sonst keinerlei Zugriff', { skip }, () => {
  const b = fullUser(null);
  const a = fullUser(b);
  psql(`update public.profiles set blocked = true where id = '${a}'`);
  // sonst gesperrt: RPCs, RLS-Lesen
  for (const sql of ['select public.sync_get()', 'select public.safety_my_state()', 'select public.plan_get()', `select public.sync_put(1, 0, '{}'::jsonb)`]) {
    assert.match(tryAs(a, sql).err, /NOT_ACTIVE/, sql);
  }
  assert.equal(psql(asRole('authenticated', a, 'select count(*) from public.user_data')).split('\n').pop(), '0', 'RLS: gesperrt liest nichts');
  // Export: vollständig, inkl. Safety (ohne safety_my_state)
  const e = as(a, 'select public.export_my_data()');
  assert.equal(e.profile.blocked, true); assert.equal(e.userData.data.marker, `M-${a}`); assert.equal(e.safety.warnings.length, 1);
  assert.equal(e.buddy.links.length, 1); assert.equal(e.photos.length, 2);
  // Löschung 'all': gleiche Semantik wie für aktive Konten (Buddy beider Richtungen, Nachrichten beider Richtungen)
  const r = as(a, `select public.delete_my_data('all')`);
  assert.equal(r.ok, true); assert.equal(r.deleted.buddyLinks, 2); assert.equal(r.deleted.buddyMessages, 2);
  assert.deepEqual(r.photos, { found: 2, deleted: 2, pending: [], storageApiRequired: false });
  assert.deepEqual(Object.keys(refsTo(a)).sort(), ['public.ai_usage.user_id', 'public.deletion_log.user_id', 'public.invites.used_by', 'public.profiles.id']);
  assert.equal(psql(`select blocked from public.profiles where id = '${a}'`), 't', 'Sperre bleibt');
  // ohne Anmeldung / ohne Konto: nichts
  assert.equal(tryAs(null, 'select public.export_my_data()', 'anon').ok, false);
  assert.match(tryAs(randomUUID(), `select public.delete_my_data('all')`).err, /NOT_ACTIVE/);
  assert.equal(as(a, `select public.delete_my_data('x')`).code, 'INVALID');
});

test('REL-DB-02 Art. 17: Kontolöschung nur über service_role, letzter Admin geschützt, danach keinerlei Restdaten', { skip }, () => {
  // nie für Clients
  for (const role of ['authenticated', 'anon']) assert.match(tryAs(ADMIN, `select public.azm_account_delete_prepare('${ADMIN}')`, role).err, /permission denied/);
  for (const f of ['azm_delete_user_data(uuid, text)', 'azm_has_account()']) {
    assert.equal(psql(`select has_function_privilege('authenticated', 'public.${f}', 'EXECUTE') or has_function_privilege('anon', 'public.${f}', 'EXECUTE')`), 'f', f);
  }
  assert.deepEqual(svc(`select public.azm_account_delete_prepare('${randomUUID()}')`), { ok: false, code: 'NOT_FOUND' });
  // letzter Admin
  assert.deepEqual(svc(`select public.azm_account_delete_prepare('${ADMIN}')`), { ok: false, code: 'LAST_ADMIN' });
  // normales Konto mit Buddy
  const b = fullUser(null);
  const a = fullUser(b);
  const bBefore = refsTo(b);
  const r = svc(`select public.azm_account_delete_prepare('${a}')`);
  assert.equal(r.ok, true); assert.equal(r.scope, 'all');
  psql(`delete from auth.users where id = '${a}'`); // entspricht auth.admin.deleteUser (Edge Function delete-account)
  assert.deepEqual(refsTo(a), {}, 'keine Restdaten (auch kein Löschprotokoll, kein Tageszähler, kein Profil)');
  assert.equal(Number(psql(`select count(*) from public.invites where code = 'T-${a}' and used_by is null and used_at is not null`)), 1, 'Einladung bleibt (eingelöst, ohne Personenbezug)');
  const bAfter = refsTo(b);
  assert.equal(bAfter['public.buddies.user_id'] ?? 0, bBefore['public.buddies.user_id'] - 1); assert.equal(bAfter['public.user_data.user_id'], 1);
  // zweiter Admin vorhanden → erster Admin löschbar; danach ist der zweite der letzte
  const c = newUser(); psql(`update public.profiles set is_admin = true where id = '${c}'`);
  assert.equal(svc(`select public.azm_account_delete_prepare('${ADMIN}')`).ok, true);
  psql(`delete from auth.users where id = '${ADMIN}'`);
  assert.deepEqual(svc(`select public.azm_account_delete_prepare('${c}')`), { ok: false, code: 'LAST_ADMIN' });
  // ein bestehendes Profil verhindert, dass eine Registrierung ohne Einladung Admin wird
  assert.throws(() => psql(`insert into auth.users(id, email, raw_user_meta_data) values ('${randomUUID()}', 'x@test.invalid', '{}')`), /Einladung/);
  ADMIN = c;
});

test('REL-DB-03 C-162: hängengebliebene sent-Zeilen → committed/COMMIT_MISSING, Zählung bleibt, frische unberührt, idempotent', { skip }, () => {
  const u = newUser();
  const reserve = (k) => svc(`select public.ai_quota_reserve_key('${u}', '${k}', current_date, 30, 100, false)`);
  const st = (k) => psql(`select state || '|' || coalesce(outcome, '') from public.ai_requests where user_id='${u}' and request_key='${k}'`);
  const age = (k) => psql(`update public.ai_requests set updated_at = now() - interval '2 hours' where user_id='${u}' and request_key='${k}'`);
  const usage = () => Number(psql(`select count from public.ai_usage where user_id='${u}' and day = current_date`));
  for (const k of ['s-old', 's-new', 'r-old']) reserve(k);
  svc(`select public.ai_quota_mark_sent('${u}', 's-old')`); svc(`select public.ai_quota_mark_sent('${u}', 's-new')`);
  age('s-old'); age('r-old');
  assert.equal(usage(), 3);
  const r = svc(`select public.ai_quota_cleanup_stale(interval '10 minutes')`);
  assert.deepEqual([r.ok, r.released >= 1, r.closedSent >= 1, r.skippedLocked], [true, true, true, 0]);
  assert.equal(st('s-old'), 'committed|COMMIT_MISSING'); assert.equal(st('s-new'), 'sent|'); assert.equal(st('r-old'), 'released|STALE_RELEASED');
  assert.equal(usage(), 2, 'nur die Reservierung wird zurückgebucht, der gesendete Aufruf zählt');
  // spätes Commit des Edge-Handlers: idempotent, erstes Ergebnis bleibt
  assert.deepEqual(svc(`select public.ai_quota_commit('${u}', 's-old', 'OK')`), { ok: true, state: 'committed', outcome: 'COMMIT_MISSING', replay: true });
  assert.equal(svc(`select public.ai_quota_cleanup_stale(interval '10 minutes')`).closedSent, 0, 'idempotent');
  assert.equal(usage(), 2);
});

test('REL-DB-04 Selbstprüfung grün inkl. Release-Punkten; Altfassung der Löschung würde erkannt', { skip }, () => {
  const rc = svc('select public.azm_rollout_check()');
  assert.equal(rc.ok, true, JSON.stringify(rc.checks.filter((c) => !c.ok)));
  for (const id of ['data_rights_for_blocked_accounts', 'cleanup_closes_sent', 'delete_covers_photos_buddies']) assert.ok(rc.checks.find((c) => c.id === id)?.ok, id);
  // eine Altfassung von delete_my_data (an is_active gebunden, ohne Löschkern) wird erkannt; Release-Migration heilt.
  // Hinweis: ein erneut eingespieltes 20261216 ersetzt auch azm_rollout_check durch die Altfassung → danach immer 20261217 einspielen.
  psql(`create or replace function public.delete_my_data(p_scope text) returns jsonb language plpgsql security definer set search_path = public as $$
    begin if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if; return jsonb_build_object('ok', false); end $$;`);
  const failed = svc('select public.azm_rollout_check()').checks.filter((c) => !c.ok).map((c) => c.id).sort();
  assert.deepEqual(failed, ['data_rights_for_blocked_accounts', 'delete_covers_photos_buddies']);
  psql(localSql('supabase/migrations/20261216_n2_privacy.sql'));
  psql(localSql('supabase/migrations/20261217_release.sql'));
  assert.equal(svc('select public.azm_rollout_check()').ok, true);
});
