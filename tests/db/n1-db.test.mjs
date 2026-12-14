// N1 – Datenbanktests (C-161 Bereinigung hängengebliebener Reservierungen, verbindliche Planvalidierung in plan_commit,
// Serverkatalog) gegen ein LOKALES, isoliertes Postgres. Aktiv nur mit AZM_PG=<socketdir>:<port> (z. B. /tmp/pg:54329).
// Legt eine eigene Wegwerf-Datenbank an. Niemals gegen eine produktive Datenbank richten.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as TE from '../../js/training-engine/index.js';
import { simulatedDb } from '../../js/p6-preview/sim-catalog.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CFG = process.env.AZM_PG || '';
const skip = CFG ? false : 'AZM_PG nicht gesetzt (lokales Test-Postgres nötig)';
const [HOST, PORT] = CFG.split(':');
const DB = 'azm_n1_test';
const base = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', HOST, '-p', PORT, '-U', 'postgres'];
export const N1_FILES = ['tests/db/supabase-shim.sql', 'supabase/setup.sql', 'supabase/buddies.sql', 'supabase/photos.sql', 'supabase/nutrition.sql',
  'supabase/update-security-backup.sql', 'supabase/migrations/20261213_p02_data_integrity.sql', 'supabase/migrations/20261214_p7_integration.sql',
  'supabase/migrations/20261215_n1_server.sql', 'supabase/migrations/20261215_n1_server.sql', 'supabase/catalog/azm-exercise-catalog.generated.sql',
  'supabase/catalog/azm-exercise-catalog.generated.sql'];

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
function newUser() {
  const id = randomUUID();
  psql(`insert into public.invites(code) values ('T-${id}'); insert into auth.users(id, email, raw_user_meta_data) values ('${id}', 'u@test.invalid', '{"invite":"T-${id}"}');`);
  return id;
}
const reserve = (u, key) => `select public.ai_quota_reserve_key('${u}', '${key}', current_date, 30, 100, false)`;
const usage = (u) => Number(psql(`select coalesce((select count from public.ai_usage where user_id='${u}' and day=current_date), 0)`));
const state = (u, k) => psql(`select state || '|' || coalesce(outcome, '') from public.ai_requests where user_id='${u}' and request_key='${k}'`);
const age = (u, k, iv) => psql(`update public.ai_requests set updated_at = now() - interval '${iv}' where user_id='${u}' and request_key='${k}'`);
const cleanup = (iv = '10 minutes', max = 1000) => svc(`select public.ai_quota_cleanup_stale(interval '${iv}', ${max})`);
const commitPlan = (u, baseV, dec, kind, plan, rev) => as(u, `select public.plan_commit(${baseV}, '${dec}', '${kind}', ${q(plan)}, ${rev})`);
const setFlag = (on) => psql(on ? `insert into public.azm_server_flags(flag, enabled) values ('plan_commit_allow_simulated_catalog', true) on conflict (flag) do update set enabled = true`
  : `delete from public.azm_server_flags`);

// Testkatalog-Freigabe: echte Einträge sind Entwurf (allowed=false). Für Positivtests werden einzelne Zeilen in der
// Wegwerf-DB als „geprüft“ markiert (simuliert eine künftige Katalogfreigabe).
const OK_IDS = ['goblet_squat', 'leg_press', 'bench_press_dumbbell', 'cable_row_seated'];
const ex = (id, o = {}) => ({ exerciseId: id, sets: 3, repRange: [8, 12], rirRange: [2, 3], targetRir: 2, restSec: 120, load: { mode: 'calibrate', value: null, unit: 'kg' }, alternatives: [], ...o });
const plan = (o = {}, exercises = [ex('goblet_squat'), ex('bench_press_dumbbell', { alternatives: ['leg_press'] })]) => ({ sessions: [{ index: 0, type: 'full_a', exercises }], ...o });

before(() => {
  if (skip) return;
  psql(`drop database if exists ${DB}`, 'postgres'); psql(`create database ${DB}`, 'postgres');
  for (const f of N1_FILES) execFileSync('psql', [...base, '-d', DB, '-f', path.join(ROOT, f)], { stdio: ['ignore', 'ignore', 'pipe'] });
  newUser(); // erstes Konto = Admin
  psql(`update public.azm_exercise_catalog set allowed = true where exercise_id in (${OK_IDS.map((x) => `'${x}'`).join(',')})`);
});

test('N1-DB-01 Migration idempotent, Rechte: Bereinigung/Katalog/Validierung nur service_role, kein Cron ohne Opt-in', { skip }, () => {
  const u = newUser();
  for (const sql of [`select public.ai_quota_cleanup_stale(interval '10 minutes')`, `select public.azm_exercise_catalog_sync('x', '[]'::jsonb)`,
    `select public.azm_plan_validate('generate', '{}'::jsonb)`, 'select count(*) from public.azm_exercise_catalog', 'select count(*) from public.azm_server_flags',
    `insert into public.azm_server_flags(flag, enabled) values ('plan_commit_allow_simulated_catalog', true)`, `select public.azm_training_plans_validate_trg()`]) {
    const r = tryAs(u, sql); assert.equal(r.ok, false, sql); assert.match(r.err, /permission denied/, sql);
    const a = tryAs(null, sql, 'anon'); assert.equal(a.ok, false, sql);
  }
  assert.equal(svc(`select public.ai_quota_cleanup_stale(interval '10 minutes')`).ok, true);
  assert.equal(Number(psql(`select count(*) from pg_proc where proname in ('ai_quota_cleanup_stale','plan_commit','azm_plan_validate','azm_exercise_catalog_sync')`)), 4, 'keine Überladungen');
  assert.equal(Number(psql(`select count(*) from cron.job where jobname = 'azm-ai-quota-cleanup-stale'`)), 0, 'Zeitplan nur mit pg_cron und Opt-in');
  assert.equal(Number(psql(`select count(*) from pg_trigger where tgname = 'azm_training_plans_validate'`)), 1);
  assert.deepEqual(psql(`select count(*) || '|' || count(*) filter (where allowed) from public.azm_exercise_catalog`).split('|').map(Number), [140, OK_IDS.length]);
  assert.match(psql(`select string_agg(distinct catalog_version, ',') from public.azm_exercise_catalog`), /^exdb-/);
});

test('N1-DB-02 C-161 Bereinigung: nur alte reserved → released, Zählung genau einmal zurück, sent/committed unberührt, idempotent', { skip }, () => {
  const u = newUser();
  for (const k of ['old-r1', 'old-r2', 'old-sent', 'old-done', 'old-rel', 'new-r']) assert.equal(svc(reserve(u, k)).ok, true);
  svc(`select public.ai_quota_mark_sent('${u}', 'old-sent')`);
  svc(`select public.ai_quota_mark_sent('${u}', 'old-done')`); svc(`select public.ai_quota_commit('${u}', 'old-done', 'OK')`);
  svc(`select public.ai_quota_release_key('${u}', 'old-rel')`);
  assert.equal(usage(u), 5);
  for (const k of ['old-r1', 'old-r2', 'old-sent', 'old-done', 'old-rel']) age(u, k, '2 hours');
  age(u, 'new-r', '2 minutes');
  const r = cleanup('10 minutes');
  assert.equal(r.ok, true); assert.ok(r.released >= 2, JSON.stringify(r)); assert.equal(r.skippedLocked, 0);
  assert.equal(state(u, 'old-r1'), 'released|STALE_RELEASED'); assert.equal(state(u, 'old-r2'), 'released|STALE_RELEASED');
  assert.equal(state(u, 'old-sent'), 'sent|'); assert.equal(state(u, 'old-done'), 'committed|OK'); assert.equal(state(u, 'old-rel'), 'released|');
  assert.equal(state(u, 'new-r'), 'reserved|', 'jünger als Schwelle bleibt');
  assert.equal(usage(u), 3, 'genau zwei Rückbuchungen (sent/committed zählen weiter)');
  // idempotent: zweiter Lauf ändert nichts
  const again = cleanup('10 minutes');
  assert.equal(again.ok, true); assert.equal(usage(u), 3); assert.equal(state(u, 'old-r1'), 'released|STALE_RELEASED');
  // bereinigter Schlüssel: nie senden, nie neu zählen
  assert.equal(svc(`select public.ai_quota_mark_sent('${u}', 'old-r1')`).code, 'KEY_RELEASED');
  assert.equal(svc(reserve(u, 'old-r1')).code, 'KEY_RELEASED'); assert.equal(usage(u), 3);
  assert.equal(svc(`select public.ai_quota_commit('${u}', 'old-r1', 'OK')`).code, 'KEY_RELEASED');
  assert.equal(svc(`select public.ai_quota_release_key('${u}', 'old-r1')`).replay, true); assert.equal(usage(u), 3);
  // ungültige Parameter
  for (const [iv, max] of [['30 seconds', 10], ['10 minutes', 0], ['10 minutes', 10001]]) assert.deepEqual(cleanup(iv, max), { ok: false, code: 'INVALID' });
  assert.deepEqual(svc('select public.ai_quota_cleanup_stale(null)'), { ok: false, code: 'INVALID' });
  // Stapelgröße: höchstens p_max je Lauf
  const v = newUser();
  for (let i = 0; i < 5; i++) { svc(reserve(v, `b-${i}`)); age(v, `b-${i}`, '1 hour'); }
  const one = cleanup('10 minutes', 2); assert.equal(one.released, 2);
  cleanup('10 minutes'); assert.equal(usage(v), 0);
  // Zähler fällt nie unter 0 (z. B. nach manueller Korrektur)
  const w = newUser(); svc(reserve(w, 'z-1')); age(w, 'z-1', '1 hour'); psql(`update public.ai_usage set count = 0 where user_id='${w}'`);
  cleanup(); assert.equal(usage(w), 0); assert.equal(state(w, 'z-1'), 'released|STALE_RELEASED');
});

test('N1-DB-03 C-161 Nebenläufigkeit: gesperrte Zeilen werden übersprungen (kein Warten), parallele Läufe buchen genau einmal zurück', { skip }, async () => {
  const u = newUser();
  for (const k of ['l-1', 'l-2']) { svc(reserve(u, k)); age(u, k, '1 hour'); }
  // Zeile l-1 in einer anderen Transaktion gesperrt (wie ein laufendes mark_sent/Storno)
  const holder = asyncPsql(`begin; select 1 from public.ai_requests where user_id='${u}' and request_key='l-1' for update; select pg_sleep(1.5); commit;`);
  await new Promise((r) => setTimeout(r, 300));
  const t0 = Date.now();
  const r = cleanup('10 minutes');
  assert.ok(Date.now() - t0 < 1200, 'Bereinigung wartet nicht auf Sperren');
  assert.ok(r.skippedLocked >= 1, JSON.stringify(r));
  assert.equal(state(u, 'l-1'), 'reserved|'); assert.equal(state(u, 'l-2'), 'released|STALE_RELEASED'); assert.equal(usage(u), 1);
  await holder;
  cleanup('10 minutes'); assert.equal(state(u, 'l-1'), 'released|STALE_RELEASED'); assert.equal(usage(u), 0);
  // Tageszeile gesperrt (laufende Reservierung) → übersprungen
  const x = newUser(); svc(reserve(x, 'd-1')); age(x, 'd-1', '1 hour');
  const h2 = asyncPsql(`begin; select 1 from public.ai_usage where user_id='${x}' for update; select pg_sleep(1.2); commit;`);
  await new Promise((r2) => setTimeout(r2, 300));
  cleanup('10 minutes'); assert.equal(state(x, 'd-1'), 'reserved|'); await h2;
  // 4 parallele Bereinigungen über 3 Konten × 10 Zeilen: jede Zeile genau einmal, jede Zählung genau einmal
  const users = [newUser(), newUser(), newUser()];
  for (const v of users) for (let i = 0; i < 10; i++) { svc(reserve(v, `p-${i}`)); age(v, `p-${i}`, '1 hour'); }
  const rs = await Promise.all(Array.from({ length: 4 }, () => asyncSvc(`select public.ai_quota_cleanup_stale(interval '10 minutes')`)));
  assert.ok(rs.every((x2) => x2.ok));
  cleanup('10 minutes');
  for (const v of users) {
    assert.equal(usage(v), 0, 'keine doppelte Rückbuchung (nie negativ, genau 10)');
    assert.equal(Number(psql(`select count(*) from public.ai_requests where user_id='${v}' and state='released'`)), 10);
  }
  // parallel zu mark_sent: entweder gesendet (zählt) oder bereinigt (nie gesendet) – nie beides
  for (let round = 0; round < 5; round++) {
    const z = newUser(); svc(reserve(z, 'race')); age(z, 'race', '1 hour');
    const [m] = await Promise.all([asyncSvc(`select public.ai_quota_mark_sent('${z}', 'race')`), asyncSvc(`select public.ai_quota_cleanup_stale(interval '10 minutes')`)]);
    const st = state(z, 'race');
    if (m.ok) { assert.equal(st, 'sent|'); assert.equal(usage(z), 1); } else { assert.equal(m.code, 'KEY_RELEASED'); assert.equal(st, 'released|STALE_RELEASED'); assert.equal(usage(z), 0); }
  }
});

test('N1-DB-04 Planvalidierung: Schema, Plausibilität, Größe, Katalog (existiert, erlaubt) – vor jeder Übernahme', { skip }, () => {
  const u = newUser();
  const bad = [
    [{}, 'PLAN_SCHEMA_INVALID', 'sessions'], [{ sessions: [] }, 'PLAN_SCHEMA_INVALID', 'sessions'],
    [{ sessions: Array.from({ length: 8 }, () => ({ exercises: [ex('goblet_squat')] })) }, 'PLAN_SCHEMA_INVALID', 'sessions'],
    [{ sessions: [{ exercises: [] }] }, 'PLAN_SCHEMA_INVALID', 'sessions'],
    [{ sessions: [{ exercises: Array.from({ length: 21 }, () => ex('goblet_squat')) }] }, 'PLAN_SCHEMA_INVALID', 'sessions[0].exercises'],
    [plan({}, [{ sets: 3 }]), 'PLAN_SCHEMA_INVALID', 'sessions[0].exercises[0].exerciseId'],
    [plan({}, [ex('Goblet Squat')]), 'PLAN_SCHEMA_INVALID', 'sessions[0].exercises[0].exerciseId'],
    [plan({}, [ex('goblet_squat', { sets: 0 })]), 'PLAN_VALUE_IMPLAUSIBLE', 'sessions[0].exercises[0].sets'],
    [plan({}, [ex('goblet_squat', { sets: 11 })]), 'PLAN_VALUE_IMPLAUSIBLE', 'sessions[0].exercises[0].sets'],
    [plan({}, [ex('goblet_squat', { sets: 2.5 })]), 'PLAN_VALUE_IMPLAUSIBLE', 'sessions[0].exercises[0].sets'],
    [plan({}, [ex('goblet_squat', { sets: '3' })]), 'PLAN_VALUE_IMPLAUSIBLE', 'sessions[0].exercises[0].sets'],
    [plan({}, [ex('goblet_squat', { repRange: [12, 8] })]), 'PLAN_VALUE_IMPLAUSIBLE', 'sessions[0].exercises[0].repRange'],
    [plan({}, [ex('goblet_squat', { repRange: [0, 500] })]), 'PLAN_VALUE_IMPLAUSIBLE', 'sessions[0].exercises[0].repRange'],
    [plan({}, [ex('goblet_squat', { rirRange: [-1, 3] })]), 'PLAN_VALUE_IMPLAUSIBLE', 'sessions[0].exercises[0].rirRange'],
    [plan({}, [ex('goblet_squat', { targetRir: 11 })]), 'PLAN_VALUE_IMPLAUSIBLE', 'sessions[0].exercises[0].targetRir'],
    [plan({}, [ex('goblet_squat', { restSec: 3600 })]), 'PLAN_VALUE_IMPLAUSIBLE', 'sessions[0].exercises[0].restSec'],
    [plan({}, [ex('goblet_squat', { load: { mode: 'absolute', value: 5000, unit: 'kg' } })]), 'PLAN_VALUE_IMPLAUSIBLE', 'sessions[0].exercises[0].load.value'],
    [plan({}, [ex('goblet_squat', { load: { mode: 'rocket', value: null, unit: 'kg' } })]), 'PLAN_VALUE_IMPLAUSIBLE', 'sessions[0].exercises[0].load'],
    [plan({}, [ex('goblet_squat', { load: { mode: 'absolute', value: 20, unit: 'stone' } })]), 'PLAN_VALUE_IMPLAUSIBLE', 'sessions[0].exercises[0].load'],
    [plan({}, [ex('goblet_squat', { alternatives: 'leg_press' })]), 'PLAN_SCHEMA_INVALID', 'sessions[0].exercises[0].alternatives'],
    [plan({}, [ex('goblet_squat', { alternatives: ['LEG PRESS'] })]), 'PLAN_SCHEMA_INVALID', 'sessions[0].exercises[0].alternatives[0]'],
    [plan({}, [ex('erfundene_uebung')]), 'PLAN_EXERCISE_UNKNOWN', 'sessions[0].exercises[0].exerciseId'],
    [plan({}, [ex('goblet_squat', { alternatives: ['erfunden'] })]), 'PLAN_EXERCISE_UNKNOWN', 'sessions[0].exercises[0].alternatives[0]'],
    [plan({}, [ex('pec_deck_fly')]), 'PLAN_EXERCISE_NOT_ALLOWED', 'sessions[0].exercises[0].exerciseId'],
    [plan({}, [ex('goblet_squat', { alternatives: ['pec_deck_fly'] })]), 'PLAN_EXERCISE_NOT_ALLOWED', 'sessions[0].exercises[0].alternatives[0]'],
    [plan({}, [ex('sim.goblet_squat')]), 'PLAN_EXERCISE_UNKNOWN', 'sessions[0].exercises[0].exerciseId'],
    [plan({ cardio: { mainMinutes: 999 } }), 'PLAN_VALUE_IMPLAUSIBLE', 'cardio.mainMinutes'],
    [plan({ cardio: 'viel' }), 'PLAN_SCHEMA_INVALID', 'cardio'],
  ];
  for (const [p, code, at] of bad) {
    const r = commitPlan(u, 0, randomUUID(), 'generate', p, 0);
    assert.deepEqual(r, { ok: false, code, path: at }, JSON.stringify(p).slice(0, 120));
  }
  assert.deepEqual(commitPlan(u, 0, randomUUID(), 'cardio', plan(), 0), { ok: false, code: 'PLAN_SCHEMA_INVALID', path: 'cardio' }, 'Cardio-Änderung braucht cardio');
  assert.equal(as(u, 'select public.plan_get()').version, 0, 'nichts übernommen');
  // gültig: Grenzwerte und optionale Felder
  const ok = plan({ cardio: { preference: 'included', mainMinutes: 20, intent: 'moderate', budget: 90 } },
    [ex('goblet_squat', { sets: 10, repRange: null, rirRange: null, targetRir: null, restSec: null, load: null, alternatives: null }),
      ex('leg_press', { sets: 1, repRange: [1, 100], load: { mode: 'absolute', value: 2000, unit: 'lb' }, repTimeSec: 600 })]);
  const c = commitPlan(u, 0, randomUUID(), 'cardio', ok, 0);
  assert.equal(c.ok, true, JSON.stringify(c)); assert.equal(c.version, 1);
  assert.equal(psql(`select plan_validator from public.training_plans where user_id='${u}'`), 'azm_plan_validate-1');
  // Größe weiterhin begrenzt; ungültige Grundform weiterhin INVALID (P7)
  assert.equal(as(u, `select public.plan_commit(1, gen_random_uuid(), 'swap', jsonb_build_object('x', repeat('a', 262144)), 0)`).code, 'PLAN_TOO_LARGE');
  assert.equal(commitPlan(u, 1, randomUUID(), 'erfunden', plan(), 0).code, 'INVALID');
});

test('N1-DB-05 alte RPC-Semantik bleibt: CAS, idempotente Wiederholung, DECISION_ID_CONFLICT, Safety-Nachprüfung', { skip }, async () => {
  const u = newUser();
  const d1 = randomUUID(); const d2 = randomUUID();
  assert.deepEqual(commitPlan(u, 0, d1, 'generate', plan(), 0), { ok: true, version: 1, replay: false, safetyRevision: 0 });
  assert.deepEqual(commitPlan(u, 0, d1, 'generate', plan(), 0), { ok: true, version: 1, replay: true, safetyRevision: 0 });
  assert.deepEqual(commitPlan(u, 0, d2, 'swap', plan({ v: 2 }), 0), { ok: false, code: 'PLAN_VERSION_CONFLICT', current: 1 });
  assert.equal(commitPlan(u, 1, d1, 'generate', plan({ v: 9 }), 0).code, 'DECISION_ID_CONFLICT');
  assert.equal(commitPlan(u, 1, d1, 'generate', { kaputt: true }, 0).code, 'DECISION_ID_CONFLICT', 'Wiederholung vor Validierung');
  assert.equal(commitPlan(u, 1, d2, 'swap', plan({ v: 2 }), 0).version, 2);
  // ungültiger Plan mit veralteter Basis: nichts übernommen
  assert.equal(commitPlan(u, 0, randomUUID(), 'swap', { sessions: [] }, 0).ok, false);
  as(u, 'select public.safety_confirm_profile(0, 1, null)');
  assert.deepEqual(commitPlan(u, 2, randomUUID(), 'deload', plan({ v: 3 }), 0), { ok: false, code: 'SAFETY_CHANGED', safetyRevision: 1 });
  const w = as(u, `select public.safety_report_warning(gen_random_uuid(), '{ACUTE_STOP}', 'training_check', now())`);
  assert.deepEqual(commitPlan(u, 2, randomUUID(), 'deload', plan({ v: 3 }), w.serverRevision), { ok: false, code: 'SAFETY_BLOCK', safetyRevision: w.serverRevision });
  assert.equal(as(u, 'select public.plan_get()').version, 2);
  // parallel: gleiche decision_id 6× → eine Version; verschiedene IDs auf derselben Basis → genau eine gewinnt
  const v = newUser(); const d = randomUUID();
  const rs = await Promise.all(Array.from({ length: 6 }, () => asyncAs(v, `select public.plan_commit(0, '${d}', 'generate', ${q(plan())}, 0)`)));
  assert.ok(rs.every((r) => r.ok && r.version === 1)); assert.equal(rs.filter((r) => !r.replay).length, 1);
  const ds = await Promise.all(Array.from({ length: 5 }, (_, i) => asyncAs(v, `select public.plan_commit(1, gen_random_uuid(), 'swap', ${q(plan({ i }))}, 0)`)));
  assert.equal(ds.filter((r) => r.ok).length, 1); assert.ok(ds.filter((r) => !r.ok).every((r) => r.code === 'PLAN_VERSION_CONFLICT'));
});

test('N1-DB-06 bindend für jeden Schreibweg: Trigger prüft auch service_role/direkte Inserts; Katalogabgleich', { skip }, () => {
  const u = newUser();
  const ins = (p) => `insert into public.training_plans(user_id, plan_version, decision_id, kind, plan, safety_revision) values ('${u}', 1, gen_random_uuid(), 'generate', ${q(p)}, 0)`;
  for (const p of [{ a: 1 }, plan({}, [ex('pec_deck_fly')]), plan({}, [ex('goblet_squat', { sets: 99 })])]) {
    const r = tryAs(null, ins(p), 'service_role'); assert.equal(r.ok, false); assert.match(r.err, /PLAN_(SCHEMA_INVALID|EXERCISE_NOT_ALLOWED|VALUE_IMPLAUSIBLE)/);
  }
  assert.throws(() => psql(ins({ weeks: 1 })), /PLAN_SCHEMA_INVALID/, 'auch als Eigentümer');
  assert.equal(tryAs(null, ins(plan()), 'service_role').ok, true, 'gültiger Plan darf geschrieben werden');
  const upd = tryAs(null, `update public.training_plans set plan = '{"x":1}'::jsonb where user_id='${u}'`, 'service_role');
  assert.equal(upd.ok, false); assert.match(upd.err, /PLAN_SCHEMA_INVALID/);
  // Katalogabgleich: Eingaben streng, simulierte IDs nie im Serverkatalog, ohne Katalog fail closed
  for (const rows of ['[]', '[{"id":"sim.x","allowed":true}]', '[{"id":"X Y","allowed":true}]', '[{"id":"a","allowed":"ja"}]', '{"id":"a"}']) {
    assert.equal(svc(`select public.azm_exercise_catalog_sync('v1', '${rows}'::jsonb)`).code, 'INVALID', rows);
  }
  psql('begin; delete from public.azm_exercise_catalog; commit;');
  assert.deepEqual(svc(`select public.azm_plan_validate('generate', ${q(plan())})`), { ok: false, code: 'PLAN_CATALOG_UNAVAILABLE', path: 'catalog' });
  execFileSync('psql', [...base, '-d', DB, '-f', path.join(ROOT, 'supabase/catalog/azm-exercise-catalog.generated.sql')], { stdio: ['ignore', 'ignore', 'pipe'] });
  assert.equal(Number(psql('select count(*) from public.azm_exercise_catalog where allowed')), 0, 'erzeugter Katalog: Entwurf, nichts erlaubt');
  psql(`update public.azm_exercise_catalog set allowed = true where exercise_id in (${OK_IDS.map((x) => `'${x}'`).join(',')})`);
  assert.deepEqual(svc(`select public.azm_plan_validate('generate', ${q(plan())})`), { ok: true, exercises: 2 });
});

test('N1-DB-07 echter Engine-Plan: simulierter Katalog nur mit Server-Schalter (Standard aus); echte Entwurfsübungen gesperrt', { skip }, () => {
  const req = { accountRef: 'a', goal: 'hypertrophy', experience: 'beginner', daysPerWeek: 3, sessionMinutes: 60, equipment: { location: 'gym', home: [] },
    safety: { decisionRef: 'd', released: true }, exclusions: { exerciseIds: [], familyIds: [], unresolved: [] } };
  const p = TE.buildWeekPlan(req, simulatedDb());
  assert.equal(p.ok, true);
  const u = newUser();
  setFlag(false);
  const off = commitPlan(u, 0, randomUUID(), 'generate', p, 0);
  assert.equal(off.code, 'PLAN_EXERCISE_UNKNOWN', 'sim.* ohne Schalter unbekannt');
  setFlag(true);
  try {
    const on = commitPlan(u, 0, randomUUID(), 'generate', p, 0);
    assert.equal(on.ok, true, JSON.stringify(on));
    // dieselben Übungen als echte IDs: Entwurf → nicht erlaubt (keine Freigabe durch den Testschalter)
    const real = JSON.parse(JSON.stringify(p).replace(/"sim\./g, '"'));
    const r = commitPlan(u, 1, randomUUID(), 'swap', real, 0);
    assert.equal(r.code, 'PLAN_EXERCISE_NOT_ALLOWED');
  } finally { setFlag(false); }
  // alle Planarten der Engine bestehen die Plausibilitätsgrenzen (Katalog simuliert freigegeben)
  const v = newUser();
  setFlag(true);
  try {
    let ver = 0;
    for (const goal of ['hypertrophy', 'max_strength', 'general_fitness']) for (const days of [1, 2, 4, 6]) for (const location of ['gym', 'home', 'bodyweight']) {
      const pl = TE.buildWeekPlan({ ...req, goal, daysPerWeek: days, equipment: { location, home: location === 'home' ? ['db', 'bench', 'band'] : [] } }, simulatedDb());
      if (!pl.ok) continue;
      const r = commitPlan(v, ver, randomUUID(), 'generate', pl, 0);
      assert.equal(r.ok, true, `${goal}/${days}/${location}: ${JSON.stringify(r)}`); ver = r.version;
    }
    assert.ok(ver >= 10, `genug Pläne geprüft (${ver})`);
  } finally { setFlag(false); }
});
