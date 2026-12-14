-- AZM 2.0 N2 – Datenschutz: vollständige Löschung und vollständiger Export, Rollout-Selbstprüfung (ENTWURF, nicht produktiv
-- ausgeführt). Rein additiv zu 20261215_n1_server.sql. Idempotent ausführbar (mehrfach einspielbar).
-- Voraussetzung: setup.sql, buddies.sql, photos.sql, reminders.sql, update-security-backup.sql, 20261213, 20261214, 20261215.
-- Runbook: audit/AZM_N2_ROLLOUT_RUNBOOK.md.
--
--  1) delete_my_data: Umfang 'training' unverändert (Nutzerdokument inkl. Ernährungs-/Coachdaten im Gesamtzustand, Sicherungen,
--     Pläne). Umfang 'all' zusätzlich (C-108): Buddy-Verbindungen (beide Richtungen, wie remove_buddy), eigene Freigabe,
--     Buddy-Code, gesendete und empfangene Buddy-Nachrichten, Push-Abos, Erinnerungsprotokoll, KI-Zähler vergangener Tage,
--     Fortschrittsfotos im Storage-Bucket „progress-photos“ (Ordner = eigene Nutzer-ID).
--     Missbrauchsschutz bleibt: KI-Zähler des laufenden Tages und Buddy-Fehlversuche der letzten Stunde werden nicht gelöscht
--     (beide verfallen von selbst: neuer Tag bzw. weekly_backup räumt Fehlversuche nach einem Tag ab).
--     Fotos: Löschung der Storage-Metadaten per SQL in einem eigenen Unterblock. Verweigert die Plattform das direkte Löschen
--     (Supabase kann direkte DELETEs auf storage.objects sperren; außerdem entfernt ein SQL-DELETE die Datei im Objektspeicher
--     nicht zwingend), bleibt der Rest der Löschung gültig und das Ergebnis nennt die offenen Pfade (photos.pending) –
--     verbindlicher Weg ist dann die Storage-API (Client remove() bzw. Edge Function), siehe Runbook. Nie stilles Scheitern.
--  2) export_my_data (Format azm-export-2): alle eigenen Daten maschinenlesbar, abwärtskompatibel (alle Schlüssel aus
--     azm-export-1 bleiben). Neu: Profil, Sicherungen MIT Inhalt, KI-Zähler, Buddy-Daten, Push-Abos (ohne Schlüsselmaterial),
--     Erinnerungsprotokoll, Foto-Metadaten (Dateien selbst über die Storage-API), Einladungen, Liste der Ausnahmen.
--     aiRequests (nur Metadaten, nie Inhalte) bleibt enthalten – offene Datenschutzentscheidung C-166.
--  3) azm_rollout_check(): Selbstprüfung für den Betreiber nach jedem Rollout-Schritt (nur service_role).

-- ---------------------------------------------------------------------------------------------------------------------
-- 0) Tabellenrechte härten (Verteidigung in der Tiefe)
-- ---------------------------------------------------------------------------------------------------------------------
-- Supabase vergibt per Standardrecht ALL auf neue Tabellen im Schema public an anon und authenticated; geschützt wurde bisher
-- nur über RLS (keine Schreib-Policy). Hier werden die Tabellenrechte zusätzlich auf das Nötige reduziert:
--  * anon: keinerlei Tabellenrechte im Schema public (die App braucht ohne Anmeldung keinen Tabellenzugriff).
--  * authenticated: nie TRUNCATE/REFERENCES/TRIGGER (TRUNCATE unterliegt nicht RLS); Schreibrechte nur dort, wo eine
--    Schreib-Policy existiert (buddy_shares insert/update, buddy_messages insert + update(read_at), push_subscriptions alles).
-- Lesen bleibt unverändert (RLS-Policies „own …“). service_role unverändert.
do $$
declare t text;
  client_write text[] := array['buddy_shares', 'buddy_messages', 'push_subscriptions'];
begin
  for t in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') loop
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke truncate, references, trigger on public.%I from authenticated', t);
    if not (t = any (client_write)) then
      execute format('revoke insert, update, delete on public.%I from authenticated', t);
    end if;
  end loop;
end $$;
revoke delete on public.buddy_shares, public.buddy_messages from authenticated;

-- Hilfsfunktion: Löschen in optionalen Tabellen (fehlt eine Tabelle, weil ein Altskript nicht eingespielt wurde → 0, kein Fehler).
create or replace function public.azm_delete_optional(p_table text, p_where text, p_uid uuid) returns int
language plpgsql security definer set search_path = public as $$
declare n int := 0;
begin
  if to_regclass(p_table) is null then return 0; end if;
  execute format('delete from %s where %s', p_table, p_where) using p_uid;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.azm_delete_optional(text, text, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 1) Löschung
-- ---------------------------------------------------------------------------------------------------------------------
-- Ergebnis: {ok:true, epoch, scope, deleted:{…}, photos:{found, deleted, pending:[pfade], storageApiRequired}} | {ok:false, code:'INVALID'}
-- Abwärtskompatibel: ok und epoch wie bisher (js/cloud.js liest nur diese beiden Felder).
create or replace function public.delete_my_data(p_scope text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid(); e int; d jsonb := '{}'::jsonb; n int;
  ph_found int := 0; ph_deleted int := 0; ph_pending jsonb := '[]'::jsonb; ph_err text := null;
begin
  if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  if p_scope is null or p_scope not in ('training', 'all') then return jsonb_build_object('ok', false, 'code', 'INVALID'); end if;
  perform public.azm_lock_account(uid);
  perform 1 from user_data where user_id = uid for update;
  e := greatest(coalesce((select epoch from user_data where user_id = uid), 0), coalesce((select max(epoch) from deletion_log where user_id = uid), 0)) + 1;
  -- Umfang 'training' (unverändert seit P7): Gesamtzustand (enthält auch Ernährungsengine- und Coachdaten), Sicherungen, Pläne.
  delete from user_data where user_id = uid;
  delete from user_data_backups where user_id = uid; get diagnostics n = row_count; d := d || jsonb_build_object('backups', n);
  delete from training_plan_head where user_id = uid;
  delete from training_plans where user_id = uid; get diagnostics n = row_count; d := d || jsonb_build_object('plans', n);
  if p_scope = 'all' then
    delete from safety_warnings where user_id = uid; get diagnostics n = row_count; d := d || jsonb_build_object('safetyWarnings', n);
    delete from safety_warning_overflow where user_id = uid;
    delete from safety_state where user_id = uid;
    delete from ai_requests where user_id = uid; get diagnostics n = row_count; d := d || jsonb_build_object('aiRequests', n);
    -- KI-Zähler: laufender Tag bleibt (Tageslimit, Missbrauchsschutz), vergangene Tage werden gelöscht.
    delete from ai_usage where user_id = uid and day < current_date; get diagnostics n = row_count; d := d || jsonb_build_object('aiUsageDays', n);
    -- Buddy-Daten (C-108). Verbindungen in BEIDEN Richtungen (gleiches Modell wie remove_buddy: einseitig auflösbar).
    d := d || jsonb_build_object(
      'buddyLinks', public.azm_delete_optional('public.buddies', 'user_id = $1 or buddy_id = $1', uid),
      'buddyShare', public.azm_delete_optional('public.buddy_shares', 'user_id = $1', uid),
      'buddyCodes', public.azm_delete_optional('public.buddy_codes', 'owner = $1', uid),
      'buddyMessages', public.azm_delete_optional('public.buddy_messages', 'from_id = $1 or to_id = $1', uid),
      'buddyAttempts', public.azm_delete_optional('public.buddy_attempts', 'user_id = $1 and at < now() - interval ''1 hour''', uid),
      'pushSubscriptions', public.azm_delete_optional('public.push_subscriptions', 'user_id = $1', uid),
      'reminderLog', public.azm_delete_optional('public.reminder_log', 'user_id = $1', uid));
    -- Fortschrittsfotos (Storage). Eigener Unterblock: ein Fehler hier macht die übrige Löschung nicht rückgängig.
    if to_regclass('storage.objects') is not null then
      select count(*)::int into ph_found from storage.objects
        where bucket_id = 'progress-photos' and (storage.foldername(name))[1] = uid::text;
      if ph_found > 0 then
        begin
          delete from storage.objects where bucket_id = 'progress-photos' and (storage.foldername(name))[1] = uid::text;
          get diagnostics ph_deleted = row_count;
        exception when others then
          ph_deleted := 0; ph_err := sqlstate;
        end;
        select coalesce(jsonb_agg(name order by name), '[]'::jsonb) into ph_pending from storage.objects
          where bucket_id = 'progress-photos' and (storage.foldername(name))[1] = uid::text;
      end if;
    end if;
  end if;
  insert into deletion_log (user_id, scope, epoch) values (uid, p_scope, e);
  return jsonb_build_object('ok', true, 'epoch', e, 'scope', p_scope, 'deleted', d,
    'photos', jsonb_build_object('found', ph_found, 'deleted', ph_deleted, 'pending', ph_pending,
      'storageApiRequired', jsonb_array_length(ph_pending) > 0)
      || case when ph_err is not null then jsonb_build_object('errorCode', ph_err) else '{}'::jsonb end);
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2) Export
-- ---------------------------------------------------------------------------------------------------------------------
-- Hilfsfunktion: Abfrage auf optionaler Tabelle als JSON (fehlt die Tabelle → Standardwert).
create or replace function public.azm_export_optional(p_table text, p_sql text, p_uid uuid, p_default jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  if to_regclass(p_table) is null then return p_default; end if;
  execute p_sql into r using p_uid;
  return coalesce(r, p_default);
end $$;
revoke execute on function public.azm_export_optional(text, text, uuid, jsonb) from public, anon, authenticated;

create or replace function public.export_my_data() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  return jsonb_build_object(
    'exportedAt', now(), 'format', 'azm-export-2',
    'profile', (select jsonb_build_object('id', id, 'name', name, 'email', email, 'isAdmin', is_admin, 'blocked', blocked, 'createdAt', created_at)
      from profiles where id = uid),
    'userData', (select jsonb_build_object('data', data, 'revision', revision, 'epoch', epoch, 'device', device, 'updatedAt', updated_at) from user_data where user_id = uid),
    'backups', coalesce((select jsonb_agg(jsonb_build_object('week', week, 'revision', revision, 'epoch', epoch, 'createdAt', created_at, 'data', data) order by week)
      from user_data_backups where user_id = uid), '[]'::jsonb),
    'safety', public.safety_my_state(),
    'deletions', coalesce((select jsonb_agg(jsonb_build_object('scope', scope, 'epoch', epoch, 'at', at) order by id) from deletion_log where user_id = uid), '[]'::jsonb),
    'planHead', (select jsonb_build_object('version', current_version, 'updatedAt', updated_at) from training_plan_head where user_id = uid),
    'plans', coalesce((select jsonb_agg(jsonb_build_object('version', plan_version, 'decisionId', decision_id, 'kind', kind, 'plan', plan,
      'safetyRevision', safety_revision, 'planValidator', plan_validator, 'createdAt', created_at) order by plan_version) from training_plans where user_id = uid), '[]'::jsonb),
    -- C-166 (offen): nur Metadaten (Tag, Zustand, Ergebniscode, Zeit) – nie Prompt/Antwort, nie der Anfrage-Schlüssel.
    'aiRequests', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'state', state, 'outcome', outcome, 'createdAt', created_at) order by created_at, request_key)
      from ai_requests where user_id = uid), '[]'::jsonb),
    'aiUsage', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'count', count) order by day) from ai_usage where user_id = uid), '[]'::jsonb),
    'buddy', jsonb_build_object(
      'code', public.azm_export_optional('public.buddy_codes', 'select to_jsonb(min(code)) from buddy_codes where owner = $1', uid, 'null'::jsonb),
      -- Verbindungen: nur IDs und Zeitpunkt (Name/Daten des Buddys sind dessen Daten).
      'links', public.azm_export_optional('public.buddies', 'select jsonb_agg(jsonb_build_object(''buddyId'', buddy_id, ''since'', created_at) order by created_at, buddy_id) from buddies where user_id = $1', uid, '[]'::jsonb),
      'share', public.azm_export_optional('public.buddy_shares', 'select jsonb_build_object(''data'', data, ''updatedAt'', updated_at) from buddy_shares where user_id = $1', uid, 'null'::jsonb),
      'messagesSent', public.azm_export_optional('public.buddy_messages', 'select jsonb_agg(jsonb_build_object(''id'', id, ''toId'', to_id, ''kind'', kind, ''createdAt'', created_at, ''readAt'', read_at) order by id) from buddy_messages where from_id = $1', uid, '[]'::jsonb),
      'messagesReceived', public.azm_export_optional('public.buddy_messages', 'select jsonb_agg(jsonb_build_object(''id'', id, ''fromId'', from_id, ''kind'', kind, ''createdAt'', created_at, ''readAt'', read_at) order by id) from buddy_messages where to_id = $1', uid, '[]'::jsonb),
      'failedCodeAttempts', public.azm_export_optional('public.buddy_attempts', 'select to_jsonb(count(*)) from buddy_attempts where user_id = $1', uid, '0'::jsonb)),
    -- Push-Abos: Endpunkt und Zeitpunkt; Schlüsselmaterial (p256dh/auth) bewusst nicht (technisches Geheimnis des Geräts).
    'pushSubscriptions', public.azm_export_optional('public.push_subscriptions', 'select jsonb_agg(jsonb_build_object(''endpoint'', endpoint, ''createdAt'', created_at) order by created_at) from push_subscriptions where user_id = $1', uid, '[]'::jsonb),
    'reminderLog', public.azm_export_optional('public.reminder_log', 'select jsonb_agg(jsonb_build_object(''day'', day, ''kind'', kind) order by day, kind) from reminder_log where user_id = $1', uid, '[]'::jsonb),
    -- Fotos: Metadaten; die Bilddateien selbst lädt der Client über die Storage-API (signierte URLs), nicht über SQL.
    'photos', public.azm_export_optional('storage.objects', 'select jsonb_agg(jsonb_build_object(''bucket'', bucket_id, ''path'', name, ''createdAt'', created_at, ''updatedAt'', updated_at, ''size'', metadata->''size'', ''mimetype'', metadata->''mimetype'') order by name) from storage.objects where bucket_id = ''progress-photos'' and (storage.foldername(name))[1] = $1::text', uid, '[]'::jsonb),
    'invites', jsonb_build_object(
      'created', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'createdAt', created_at, 'used', used_by is not null, 'usedAt', used_at) order by created_at) from invites where created_by = uid), '[]'::jsonb),
      'redeemedAt', (select to_jsonb(min(used_at)) from invites where used_by = uid)),
    'notIncluded', jsonb_build_array(
      'photoFiles: Bilddateien über die Storage-API (Pfade unter photos)',
      'pushKeys: Schlüsselmaterial der Push-Abos',
      'aiRequestKeys: Anfrage-Schlüssel des KI-Ledgers (technisch)',
      'buddyProfiles: Namen und Daten anderer Nutzer'),
    'openDecisions', jsonb_build_array('C-166'));
end $$;

revoke execute on function public.delete_my_data(text), public.export_my_data() from public, anon;
grant execute on function public.delete_my_data(text), public.export_my_data() to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3) Rollout-Selbstprüfung (nur service_role / Betreiber im SQL Editor)
-- ---------------------------------------------------------------------------------------------------------------------
-- {ok, checks:[{id, ok}]} – nur Strukturprüfungen (keine Nutzerdaten). Gedacht für die Nachkontrolle jedes Schritts im Runbook.
create or replace function public.azm_rollout_check() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  checks jsonb := '[]'::jsonb;
  rpc_only text[] := array['user_data', 'user_data_backups', 'deletion_log', 'safety_state', 'safety_warnings', 'safety_warning_overflow',
    'training_plans', 'training_plan_head', 'ai_requests', 'ai_usage', 'azm_exercise_catalog', 'azm_server_flags', 'app_secrets', 'invites',
    'profiles', 'buddy_attempts', 'reminder_log', 'buddy_codes', 'buddies'];
  t text; bad text[] := '{}';
begin
  -- a) RLS auf jeder Tabelle im Schema public
  select coalesce(array_agg(c.relname::text order by c.relname), '{}') into bad from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
  checks := checks || jsonb_build_object('id', 'rls_enabled_all_public_tables', 'ok', cardinality(bad) = 0, 'detail', to_jsonb(bad));
  -- b) Nur-RPC-Tabellen: keine Schreib-Policy (auch wenn Supabase per Standardrecht INSERT/UPDATE/DELETE vergibt, blockiert RLS)
  bad := '{}';
  foreach t in array rpc_only loop
    if exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')) then bad := bad || t; end if;
  end loop;
  checks := checks || jsonb_build_object('id', 'rpc_only_tables_without_write_policy', 'ok', cardinality(bad) = 0, 'detail', to_jsonb(bad));
  -- b2) Tabellenrechte: anon nichts; authenticated nie TRUNCATE, Schreibrecht nur auf der Freigabeliste
  select coalesce(array_agg(c.relname::text || ':' || p.priv order by c.relname, p.priv), '{}') into bad
    from pg_class c cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) p(priv)
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and (
      has_table_privilege('anon', c.oid, p.priv)
      or (p.priv = 'TRUNCATE' and has_table_privilege('authenticated', c.oid, p.priv))
      or (p.priv in ('INSERT', 'UPDATE', 'DELETE') and has_table_privilege('authenticated', c.oid, p.priv)
          and (c.relname::text || ':' || p.priv) <> all (array['buddy_shares:INSERT', 'buddy_shares:UPDATE', 'buddy_messages:INSERT',
            'push_subscriptions:INSERT', 'push_subscriptions:UPDATE', 'push_subscriptions:DELETE'])));
  checks := checks || jsonb_build_object('id', 'table_privileges_minimal', 'ok', cardinality(bad) = 0, 'detail', to_jsonb(bad));
  -- c) user_data: kein direktes Schreiben durch Clients (P0.2; ein erneut eingespieltes setup.sql würde das zurückdrehen)
  checks := checks || jsonb_build_object('id', 'user_data_no_client_write', 'ok',
    not has_table_privilege('authenticated', 'public.user_data', 'INSERT') and not has_table_privilege('authenticated', 'public.user_data', 'UPDATE')
    and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'user_data' and cmd <> 'SELECT'));
  -- d) Funktionsstände (ein erneut eingespieltes Altskript würde neuere Fassungen überschreiben)
  checks := checks || jsonb_build_object('id', 'weekly_backup_has_epoch', 'ok',
    coalesce((select prosrc ~ 'epoch' from pg_proc where oid = 'public.weekly_backup()'::regprocedure), false));
  checks := checks || jsonb_build_object('id', 'plan_commit_validates', 'ok',
    coalesce((select prosrc ~ 'azm_plan_validate' from pg_proc where oid = 'public.plan_commit(int, uuid, text, jsonb, bigint)'::regprocedure), false));
  checks := checks || jsonb_build_object('id', 'plan_validate_trigger', 'ok',
    exists (select 1 from pg_trigger where tgname = 'azm_training_plans_validate' and tgrelid = 'public.training_plans'::regclass and not tgisinternal));
  checks := checks || jsonb_build_object('id', 'export_format_2', 'ok',
    coalesce((select prosrc ~ 'azm-export-2' from pg_proc where oid = 'public.export_my_data()'::regprocedure), false));
  checks := checks || jsonb_build_object('id', 'delete_covers_photos_buddies', 'ok',
    coalesce((select prosrc ~ 'progress-photos' and prosrc ~ 'buddy_messages' from pg_proc where oid = 'public.delete_my_data(text)'::regprocedure), false));
  -- e) Ausführungsrechte: Kontingent/Katalog/Validierung/Selbstprüfung nie für Clients
  bad := '{}';
  for t in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('ai_quota_reserve', 'ai_quota_release', 'ai_quota_reserve_key', 'ai_quota_mark_sent', 'ai_quota_commit',
      'ai_quota_release_key', 'ai_quota_cleanup_stale', 'ai_coach_gate_state', 'azm_exercise_catalog_sync', 'azm_plan_validate', 'azm_lock_account',
      'azm_bump_safety', 'weekly_backup', 'azm_delete_optional', 'azm_export_optional', 'azm_rollout_check')
  loop
    if has_function_privilege('authenticated', t, 'EXECUTE') or has_function_privilege('anon', t, 'EXECUTE') then bad := bad || t; end if;
  end loop;
  checks := checks || jsonb_build_object('id', 'service_functions_not_client_executable', 'ok', cardinality(bad) = 0, 'detail', to_jsonb(bad));
  -- f) Katalog geladen, Server-Schalter aus
  checks := checks || jsonb_build_object('id', 'catalog_loaded', 'ok', exists (select 1 from azm_exercise_catalog));
  checks := checks || jsonb_build_object('id', 'server_flags_off', 'ok', not exists (select 1 from azm_server_flags where enabled));
  -- g) Foto-Bucket privat
  checks := checks || jsonb_build_object('id', 'photo_bucket_private', 'ok',
    to_regclass('storage.buckets') is not null and exists (select 1 from storage.buckets where id = 'progress-photos' and public is not true));
  return jsonb_build_object('ok', not exists (select 1 from jsonb_array_elements(checks) x where (x->>'ok')::boolean is not true), 'checks', checks);
end $$;
revoke execute on function public.azm_rollout_check() from public, anon, authenticated;
grant execute on function public.azm_rollout_check() to service_role;

notify pgrst, 'reload schema';
