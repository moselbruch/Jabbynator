#!/usr/bin/env node
// AZM Release 2.0 – Stufe B: Datenbank-Schritte im PRODUKTIV-Projekt über die Supabase Management API.
// Läuft NUR im GitHub-Workflow .github/workflows/prod-ops.yml (Secret SUPABASE_ACCESS_TOKEN, nie im Chat/Repo).
// Auftrag kommt aus release/ops/request.json: { "id": "...", "ref": "cfhonrfvwswotgcniots", "step": "...", "files": [...] }
//   inspect  – nur lesend: Altskripte (Runbook §4.3), Migrationsstand, Zeilenzahlen. Keine Inhalte.
//   backup   – Kopie ALLER Tabellen aus public in ein eigenes Schema azm_backup_<datum> (ohne API-Zugriff), danach Zeilenzahlen.
//   migrate  – SQL-Dateien aus "files" strikt in der angegebenen Reihenfolge; nach jeder Datei azm_rollout_check() (falls vorhanden).
//   verify   – azm_rollout_check().
//   functions – nur im Workflow (Supabase CLI): Secrets setzen + Functions deployen; hier nichts zu tun.
// Ausgabe (öffentliches Workflow-Log!): nur Strukturdaten und Zahlen, nie Tabelleninhalte.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROD_REF = 'cfhonrfvwswotgcniots';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ALLOWED_FILES = Object.freeze([
  'supabase/migrations/20261213_p02_data_integrity.sql',
  'supabase/migrations/20261214_p7_integration.sql',
  'supabase/migrations/20261215_n1_server.sql',
  'supabase/catalog/azm-exercise-catalog.generated.sql',
  'supabase/migrations/20261216_n2_privacy.sql',
  'supabase/migrations/20261217_release.sql',
  'supabase/migrations/20261218_beta.sql',
]);

/** Einzelabfragen (jede für sich; fehlende Erweiterung/Tabelle → Fehlertext statt Abbruch). */
export const INSPECT_QUERIES = Object.freeze({
  tables: `select jsonb_object_agg(t, to_regclass('public.' || t) is not null) as result from unnest(array['user_data','user_data_backups','buddy_attempts','reminder_log','app_secrets','push_subscriptions','training_plans','ai_requests','ai_cost_log','azm_exercise_catalog','azm_server_flags']) t`,
  functions: `select jsonb_object_agg(f, exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = f)) as result from unnest(array['is_active','weekly_backup','sync_put','sync_get','ai_quota_reserve','plan_commit','delete_my_data','azm_rollout_check','ai_budget_check']) f`,
  weeklyBackupHasEpoch: `select coalesce((select prosrc ilike '%epoch%' from pg_proc where proname = 'weekly_backup' limit 1), false) as result`,
  cronJobs: `select coalesce(jsonb_agg(jobname order by jobname), '[]'::jsonb) as result from cron.job`,
  buckets: `select coalesce(jsonb_agg(jsonb_build_object('id', id, 'public', public) order by id), '[]'::jsonb) as result from storage.buckets`,
  users: `select count(*) as result from auth.users`,
  userDataRows: `select count(*) as result from public.user_data`,
  backupSchemas: `select coalesce(jsonb_agg(nspname), '[]'::jsonb) as result from pg_namespace where nspname like 'azm_backup_%'`,
});

/** @param {string} schema */
export function backupSql(schema) {
  if (!/^azm_backup_\d{8}_\d{4}$/.test(schema)) throw new Error('Backup-Schema ungültig');
  return `create schema ${schema};
revoke all on schema ${schema} from public, anon, authenticated;
do $$ declare t text; begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1 loop
    execute format('create table %I.%I as table public.%I', '${schema}', t, t);
  end loop;
end $$;
select jsonb_build_object('schema', '${schema}', 'counts', (select coalesce(jsonb_object_agg(c.relname,
    (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint), '{}'::jsonb)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = '${schema}' and c.relkind = 'r')) as result;`;
}

const CHECK_SQL = `select case when to_regprocedure('public.azm_rollout_check()') is null then '"azm_rollout_check fehlt"'::jsonb
  else ((xpath('/row/r/text()', query_to_xml('select public.azm_rollout_check()::text as r', false, true, '')))[1]::text)::jsonb end as result;`;

/** @param {string} ref @param {string} token @param {string} query */
async function q(ref, token, query) {
  const r = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`SQL-Fehler (HTTP ${r.status}): ${text.slice(0, 600)}`);
  return JSON.parse(text);
}

/** @param {any} req */
export function validateRequest(req) {
  if (!req || typeof req !== 'object') throw new Error('request.json fehlt');
  if (req.ref !== PROD_REF) throw new Error(`Zielprojekt ${req.ref} ist nicht das Produktivprojekt ${PROD_REF}`);
  if (!['inspect', 'backup', 'migrate', 'verify', 'functions'].includes(req.step)) throw new Error(`Unbekannter Schritt ${req.step}`);
  if (req.step === 'migrate') {
    if (!Array.isArray(req.files) || !req.files.length) throw new Error('migrate braucht files');
    let last = -1;
    for (const f of req.files) {
      const i = ALLOWED_FILES.indexOf(f);
      if (i < 0) throw new Error(`Datei nicht freigegeben: ${f}`);
      if (i <= last) throw new Error(`Reihenfolge falsch bei ${f} (Runbook: M1, M2, M3, K, M4, M5, Beta)`);
      last = i;
    }
  }
  return req;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  try {
    if (!token) throw new Error('SUPABASE_ACCESS_TOKEN fehlt');
    const req = validateRequest(JSON.parse(readFileSync(join(ROOT, 'release/ops/request.json'), 'utf8')));
    console.log(`Auftrag ${req.id}: ${req.step} auf ${req.ref}`);
    if (req.step === 'inspect') {
      for (const [k, sql] of Object.entries(INSPECT_QUERIES)) {
        try { console.log(`${k}: ${JSON.stringify((await q(req.ref, token, sql))[0]?.result)}`); } catch (e) { console.log(`${k}: FEHLER ${/** @type {Error} */ (e).message.slice(0, 200)}`); }
      }
    }
    if (req.step === 'backup') {
      const d = new Date(); const p = (/** @type {number} */ n) => String(n).padStart(2, '0');
      const schema = `azm_backup_${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}_${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
      console.log(JSON.stringify(await q(req.ref, token, backupSql(schema)), null, 1));
      console.log(`functions: ${JSON.stringify((await q(req.ref, token, INSPECT_QUERIES.functions))[0]?.result)}`);
    }
    if (req.step === 'migrate') {
      for (const f of req.files) {
        console.log(`→ ${f}`);
        await q(req.ref, token, readFileSync(join(ROOT, f), 'utf8'));
        console.log(`  ok; Prüfung: ${JSON.stringify(await q(req.ref, token, CHECK_SQL))}`);
      }
    }
    if (req.step === 'verify') console.log(JSON.stringify(await q(req.ref, token, CHECK_SQL), null, 1));
  } catch (e) { console.error(`ABBRUCH: ${/** @type {Error} */ (e).message}`); process.exit(1); }
}
