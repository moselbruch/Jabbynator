-- AZM 2.0 Release – Betroffenenrechte und KI-Ledger (ENTWURF, nicht produktiv ausgeführt). Rein additiv zu 20261216_n2_privacy.sql.
-- Voraussetzung: 20261216_n2_privacy.sql. Idempotent ausführbar (mehrfach einspielbar). Rückweg: supabase/rollback/20261217_release.down.sql.
--
--  1) C-192: Export und Löschung der EIGENEN Daten auch für gesperrte Konten (Betroffenenrechte Art. 15/17/20 DSGVO).
--     Voraussetzung ist nur noch ein angemeldetes Konto mit Profil (azm_has_account), nicht mehr is_active(). Alle anderen
--     Funktionen (Sync, Pläne, Safety, Buddy, Fotos, KI) bleiben für gesperrte Konten gesperrt – kein sonstiger Zugriff.
--     Die Löschlogik liegt jetzt in azm_delete_user_data(uid, scope) (nur Server), delete_my_data ist die Client-Hülle.
--     Semantik unverändert (auch Buddy: 'all' entfernt Verbindungen beider Richtungen und Nachrichten beider Richtungen).
--  2) Art. 17 vollständige Kontolöschung (VORBEREITET, standardmäßig nicht erreichbar): azm_account_delete_prepare(uid)
--     (nur service_role) löscht alle Daten wie delete_my_data('all') und meldet die Fotopfade; das eigentliche Auth-Konto
--     löscht danach die Edge Function delete-account über die Admin-API (Sitzungen/Tokens werden dabei mit entfernt; alle
--     Tabellen hängen per ON DELETE CASCADE bzw. SET NULL an auth.users). Schutz: das letzte Admin-Konto kann nicht gelöscht
--     werden (LAST_ADMIN) – sonst würde die nächste Registrierung ohne Einladung Admin (handle_new_user: erstes Profil = Admin).
--  3) C-162: Bereinigung schließt zusätzlich hängengebliebene 'sent'-Zeilen (Commit fehlgeschlagen, QUOTA_COMMIT_FAILED) als
--     committed/COMMIT_MISSING ab. Zählung bleibt (der Aufruf ging möglicherweise raus). Gleiche Signatur, gleiche Sperrregeln.
--  4) C-166: aiRequests bleiben im Export (Metadaten sind personenbezogen); interne Registerkennung durch sachlichen Hinweis ersetzt.
--  5) azm_rollout_check(): erweitert um die Punkte 1–3.

-- ---------------------------------------------------------------------------------------------------------------------
-- 0) Hilfsfunktion: angemeldet und Konto vorhanden (gesperrt oder nicht)
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public.azm_has_account() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from profiles where id = auth.uid());
$$;
revoke execute on function public.azm_has_account() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 1) Löschung: Kern (nur Server) + Client-Hülle
-- ---------------------------------------------------------------------------------------------------------------------
-- Ergebnis wie 20261216: {ok:true, epoch, scope, deleted:{…}, photos:{found, deleted, pending, storageApiRequired[, errorCode]}}
create or replace function public.azm_delete_user_data(p_uid uuid, p_scope text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := p_uid; e int; d jsonb := '{}'::jsonb; n int;
  ph_found int := 0; ph_deleted int := 0; ph_pending jsonb := '[]'::jsonb; ph_err text := null;
begin
  if uid is null then raise exception 'NO_USER' using errcode = '42501'; end if;
  if p_scope is null or p_scope not in ('training', 'all') then return jsonb_build_object('ok', false, 'code', 'INVALID'); end if;
  perform public.azm_lock_account(uid);
  perform 1 from user_data where user_id = uid for update;
  e := greatest(coalesce((select epoch from user_data where user_id = uid), 0), coalesce((select max(epoch) from deletion_log where user_id = uid), 0)) + 1;
  delete from user_data where user_id = uid;
  delete from user_data_backups where user_id = uid; get diagnostics n = row_count; d := d || jsonb_build_object('backups', n);
  delete from training_plan_head where user_id = uid;
  delete from training_plans where user_id = uid; get diagnostics n = row_count; d := d || jsonb_build_object('plans', n);
  if p_scope = 'all' then
    delete from safety_warnings where user_id = uid; get diagnostics n = row_count; d := d || jsonb_build_object('safetyWarnings', n);
    delete from safety_warning_overflow where user_id = uid;
    delete from safety_state where user_id = uid;
    delete from ai_requests where user_id = uid; get diagnostics n = row_count; d := d || jsonb_build_object('aiRequests', n);
    delete from ai_usage where user_id = uid and day < current_date; get diagnostics n = row_count; d := d || jsonb_build_object('aiUsageDays', n);
    d := d || jsonb_build_object(
      'buddyLinks', public.azm_delete_optional('public.buddies', 'user_id = $1 or buddy_id = $1', uid),
      'buddyShare', public.azm_delete_optional('public.buddy_shares', 'user_id = $1', uid),
      'buddyCodes', public.azm_delete_optional('public.buddy_codes', 'owner = $1', uid),
      'buddyMessages', public.azm_delete_optional('public.buddy_messages', 'from_id = $1 or to_id = $1', uid),
      'buddyAttempts', public.azm_delete_optional('public.buddy_attempts', 'user_id = $1 and at < now() - interval ''1 hour''', uid),
      'pushSubscriptions', public.azm_delete_optional('public.push_subscriptions', 'user_id = $1', uid),
      'reminderLog', public.azm_delete_optional('public.reminder_log', 'user_id = $1', uid));
    -- Fortschrittsfotos: Metadaten per SQL (eigener Unterblock). Verbindlich ist der Weg über die Storage-API (Client
    -- js/cloud.js removeAllProgressPhotos bzw. Edge Function delete-account), der auch die Dateien im Objektspeicher entfernt.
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
revoke execute on function public.azm_delete_user_data(uuid, text) from public, anon, authenticated;

-- C-192: auch gesperrte Konten dürfen ihre eigenen Daten löschen (nur eigene, nur über auth.uid()).
create or replace function public.delete_my_data(p_scope text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.azm_has_account() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  return public.azm_delete_user_data(auth.uid(), p_scope);
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2) Export (Format azm-export-2, unverändert bis auf: gesperrte Konten erlaubt, sachlicher Hinweis statt Registerkennung)
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public.export_my_data() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if not public.azm_has_account() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  return jsonb_build_object(
    'exportedAt', now(), 'format', 'azm-export-2',
    'profile', (select jsonb_build_object('id', id, 'name', name, 'email', email, 'isAdmin', is_admin, 'blocked', blocked, 'createdAt', created_at)
      from profiles where id = uid),
    'userData', (select jsonb_build_object('data', data, 'revision', revision, 'epoch', epoch, 'device', device, 'updatedAt', updated_at) from user_data where user_id = uid),
    'backups', coalesce((select jsonb_agg(jsonb_build_object('week', week, 'revision', revision, 'epoch', epoch, 'createdAt', created_at, 'data', data) order by week)
      from user_data_backups where user_id = uid), '[]'::jsonb),
    -- gleiche Struktur wie safety_my_state() (das gesperrten Konten verweigert wird)
    'safety', jsonb_build_object(
      'revision', coalesce((select revision from safety_state where user_id = uid), 0),
      'profileRevision', (select profile_revision from safety_state where user_id = uid),
      'profileDigest', (select profile_digest from safety_state where user_id = uid),
      'confirmedAt', (select confirmed_at from safety_state where user_id = uid),
      'warnings', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'reasonCodes', reason_codes, 'source', source, 'reportedAt', reported_at,
        'receivedAt', received_at, 'serverRevision', server_revision, 'state', state) order by received_at, id) from safety_warnings where user_id = uid), '[]'::jsonb),
      'overflow', (select jsonb_build_object('reasonCodes', reason_codes, 'count', count) from safety_warning_overflow where user_id = uid)),
    'deletions', coalesce((select jsonb_agg(jsonb_build_object('scope', scope, 'epoch', epoch, 'at', at) order by id) from deletion_log where user_id = uid), '[]'::jsonb),
    'planHead', (select jsonb_build_object('version', current_version, 'updatedAt', updated_at) from training_plan_head where user_id = uid),
    'plans', coalesce((select jsonb_agg(jsonb_build_object('version', plan_version, 'decisionId', decision_id, 'kind', kind, 'plan', plan,
      'safetyRevision', safety_revision, 'planValidator', plan_validator, 'createdAt', created_at) order by plan_version) from training_plans where user_id = uid), '[]'::jsonb),
    -- C-166: nur Metadaten (Tag, Zustand, Ergebniscode, Zeit) – nie Prompt/Antwort, nie der Anfrage-Schlüssel.
    'aiRequests', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'state', state, 'outcome', outcome, 'createdAt', created_at) order by created_at, request_key)
      from ai_requests where user_id = uid), '[]'::jsonb),
    'aiUsage', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'count', count) order by day) from ai_usage where user_id = uid), '[]'::jsonb),
    'buddy', jsonb_build_object(
      'code', public.azm_export_optional('public.buddy_codes', 'select to_jsonb(min(code)) from buddy_codes where owner = $1', uid, 'null'::jsonb),
      'links', public.azm_export_optional('public.buddies', 'select jsonb_agg(jsonb_build_object(''buddyId'', buddy_id, ''since'', created_at) order by created_at, buddy_id) from buddies where user_id = $1', uid, '[]'::jsonb),
      'share', public.azm_export_optional('public.buddy_shares', 'select jsonb_build_object(''data'', data, ''updatedAt'', updated_at) from buddy_shares where user_id = $1', uid, 'null'::jsonb),
      'messagesSent', public.azm_export_optional('public.buddy_messages', 'select jsonb_agg(jsonb_build_object(''id'', id, ''toId'', to_id, ''kind'', kind, ''createdAt'', created_at, ''readAt'', read_at) order by id) from buddy_messages where from_id = $1', uid, '[]'::jsonb),
      'messagesReceived', public.azm_export_optional('public.buddy_messages', 'select jsonb_agg(jsonb_build_object(''id'', id, ''fromId'', from_id, ''kind'', kind, ''createdAt'', created_at, ''readAt'', read_at) order by id) from buddy_messages where to_id = $1', uid, '[]'::jsonb),
      'failedCodeAttempts', public.azm_export_optional('public.buddy_attempts', 'select to_jsonb(count(*)) from buddy_attempts where user_id = $1', uid, '0'::jsonb)),
    'pushSubscriptions', public.azm_export_optional('public.push_subscriptions', 'select jsonb_agg(jsonb_build_object(''endpoint'', endpoint, ''createdAt'', created_at) order by created_at) from push_subscriptions where user_id = $1', uid, '[]'::jsonb),
    'reminderLog', public.azm_export_optional('public.reminder_log', 'select jsonb_agg(jsonb_build_object(''day'', day, ''kind'', kind) order by day, kind) from reminder_log where user_id = $1', uid, '[]'::jsonb),
    'photos', public.azm_export_optional('storage.objects', 'select jsonb_agg(jsonb_build_object(''bucket'', bucket_id, ''path'', name, ''createdAt'', created_at, ''updatedAt'', updated_at, ''size'', metadata->''size'', ''mimetype'', metadata->''mimetype'') order by name) from storage.objects where bucket_id = ''progress-photos'' and (storage.foldername(name))[1] = $1::text', uid, '[]'::jsonb),
    'invites', jsonb_build_object(
      'created', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'createdAt', created_at, 'used', used_by is not null, 'usedAt', used_at) order by created_at) from invites where created_by = uid), '[]'::jsonb),
      'redeemedAt', (select to_jsonb(min(used_at)) from invites where used_by = uid)),
    'notIncluded', jsonb_build_array(
      'photoFiles: Bilddateien über die Storage-API (Pfade unter photos)',
      'pushKeys: Schlüsselmaterial der Push-Abos',
      'aiRequestKeys: Anfrage-Schlüssel des KI-Ledgers (technisch)',
      'buddyProfiles: Namen und Daten anderer Nutzer'),
    'notes', jsonb_build_array(
      'aiRequests: Protokoll deiner KI-Anfragen (Tag, Status, Ergebniscode, Zeitpunkt). Inhalte von Anfragen und Antworten werden nicht gespeichert.'),
    -- Abwärtskompatibel (azm-export-2): Schlüssel bleibt, keine internen Registerkennungen mehr.
    'openDecisions', '[]'::jsonb);
end $$;

revoke execute on function public.delete_my_data(text), public.export_my_data() from public, anon;
grant execute on function public.delete_my_data(text), public.export_my_data() to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3) Art. 17: Kontolöschung vorbereiten (nur service_role; Aufruf ausschließlich durch die Edge Function delete-account)
-- ---------------------------------------------------------------------------------------------------------------------
-- {ok:true, epoch, scope:'all', deleted, photos} | {ok:false, code:'NOT_FOUND'|'LAST_ADMIN'}
-- Danach: Fotos über die Storage-API entfernen, dann auth.admin.deleteUser(uid) (kaskadiert Profil, Protokolle, Zähler).
create or replace function public.azm_account_delete_prepare(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p record;
begin
  if p_user is null then return jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); end if;
  perform public.azm_lock_account(p_user);
  select id, is_admin into p from profiles where id = p_user for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); end if;
  if p.is_admin then
    -- Admin-Konten serialisieren (zwei Admins löschen sich nicht gleichzeitig gegenseitig weg).
    perform 1 from profiles where is_admin for update;
    if not exists (select 1 from profiles where is_admin and id <> p_user) then
      return jsonb_build_object('ok', false, 'code', 'LAST_ADMIN');
    end if;
  end if;
  return public.azm_delete_user_data(p_user, 'all');
end $$;
revoke execute on function public.azm_account_delete_prepare(uuid) from public, anon, authenticated;
grant execute on function public.azm_account_delete_prepare(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4) C-162: hängengebliebene 'sent'-Zeilen abschließen (zusätzlich zu C-161 reserved → released)
-- ---------------------------------------------------------------------------------------------------------------------
-- 'sent' älter als p_older_than (≥ 1 min; Edge-Deadline 20 s + Aufräumzeit 3 s) → committed mit outcome COMMIT_MISSING.
-- ai_usage bleibt unverändert (ein gesendeter Aufruf zählt immer). Ergebnis zusätzlich: closedSent.
create index if not exists ai_requests_sent_age on public.ai_requests (updated_at) where state = 'sent';

create or replace function public.ai_quota_cleanup_stale(p_older_than interval, p_max int default 1000) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cand record; r record; n int := 0; skipped int := 0; closed int := 0; cutoff timestamptz;
begin
  if p_older_than is null or p_older_than < interval '1 minute' or p_max is null or p_max < 1 or p_max > 10000 then
    return jsonb_build_object('ok', false, 'code', 'INVALID');
  end if;
  cutoff := now() - p_older_than;
  for cand in
    select user_id, request_key, day from ai_requests where state = 'reserved' and updated_at < cutoff
     order by updated_at, user_id, request_key limit p_max
  loop
    perform 1 from ai_usage where user_id = cand.user_id and day = cand.day for update skip locked;
    if not found and exists (select 1 from ai_usage where user_id = cand.user_id and day = cand.day) then
      skipped := skipped + 1; continue;
    end if;
    select state, updated_at into r from ai_requests where user_id = cand.user_id and request_key = cand.request_key for update skip locked;
    if not found then skipped := skipped + 1; continue; end if;
    if r.state <> 'reserved' or r.updated_at >= cutoff then continue; end if;
    update ai_requests set state = 'released', outcome = 'STALE_RELEASED', updated_at = now()
     where user_id = cand.user_id and request_key = cand.request_key;
    update ai_usage set count = greatest(count - 1, 0) where user_id = cand.user_id and day = cand.day;
    n := n + 1;
  end loop;
  -- C-162: nur ai_requests-Zeile sperren (ai_usage wird nicht berührt → keine Sperrreihenfolge-Frage), SKIP LOCKED.
  for cand in
    select user_id, request_key from ai_requests where state = 'sent' and updated_at < cutoff
     order by updated_at, user_id, request_key limit p_max
  loop
    select state, updated_at into r from ai_requests where user_id = cand.user_id and request_key = cand.request_key for update skip locked;
    if not found then skipped := skipped + 1; continue; end if;
    if r.state <> 'sent' or r.updated_at >= cutoff then continue; end if;
    update ai_requests set state = 'committed', outcome = 'COMMIT_MISSING', updated_at = now()
     where user_id = cand.user_id and request_key = cand.request_key;
    closed := closed + 1;
  end loop;
  return jsonb_build_object('ok', true, 'released', n, 'skippedLocked', skipped, 'closedSent', closed);
end $$;
revoke execute on function public.ai_quota_cleanup_stale(interval, int) from public, anon, authenticated;
grant execute on function public.ai_quota_cleanup_stale(interval, int) to service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- 5) Rollout-Selbstprüfung (Fassung 20261216 + Release-Punkte)
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public.azm_rollout_check() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  checks jsonb := '[]'::jsonb;
  rpc_only text[] := array['user_data', 'user_data_backups', 'deletion_log', 'safety_state', 'safety_warnings', 'safety_warning_overflow',
    'training_plans', 'training_plan_head', 'ai_requests', 'ai_usage', 'azm_exercise_catalog', 'azm_server_flags', 'app_secrets', 'invites',
    'profiles', 'buddy_attempts', 'reminder_log', 'buddy_codes', 'buddies'];
  t text; bad text[] := '{}';
begin
  select coalesce(array_agg(c.relname::text order by c.relname), '{}') into bad from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
  checks := checks || jsonb_build_object('id', 'rls_enabled_all_public_tables', 'ok', cardinality(bad) = 0, 'detail', to_jsonb(bad));
  bad := '{}';
  foreach t in array rpc_only loop
    if exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')) then bad := bad || t; end if;
  end loop;
  checks := checks || jsonb_build_object('id', 'rpc_only_tables_without_write_policy', 'ok', cardinality(bad) = 0, 'detail', to_jsonb(bad));
  select coalesce(array_agg(c.relname::text || ':' || p.priv order by c.relname, p.priv), '{}') into bad
    from pg_class c cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) p(priv)
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and (
      has_table_privilege('anon', c.oid, p.priv)
      or (p.priv = 'TRUNCATE' and has_table_privilege('authenticated', c.oid, p.priv))
      or (p.priv in ('INSERT', 'UPDATE', 'DELETE') and has_table_privilege('authenticated', c.oid, p.priv)
          and (c.relname::text || ':' || p.priv) <> all (array['buddy_shares:INSERT', 'buddy_shares:UPDATE', 'buddy_messages:INSERT',
            'push_subscriptions:INSERT', 'push_subscriptions:UPDATE', 'push_subscriptions:DELETE'])));
  checks := checks || jsonb_build_object('id', 'table_privileges_minimal', 'ok', cardinality(bad) = 0, 'detail', to_jsonb(bad));
  checks := checks || jsonb_build_object('id', 'user_data_no_client_write', 'ok',
    not has_table_privilege('authenticated', 'public.user_data', 'INSERT') and not has_table_privilege('authenticated', 'public.user_data', 'UPDATE')
    and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'user_data' and cmd <> 'SELECT'));
  checks := checks || jsonb_build_object('id', 'weekly_backup_has_epoch', 'ok',
    coalesce((select prosrc ~ 'epoch' from pg_proc where oid = 'public.weekly_backup()'::regprocedure), false));
  checks := checks || jsonb_build_object('id', 'plan_commit_validates', 'ok',
    coalesce((select prosrc ~ 'azm_plan_validate' from pg_proc where oid = 'public.plan_commit(int, uuid, text, jsonb, bigint)'::regprocedure), false));
  checks := checks || jsonb_build_object('id', 'plan_validate_trigger', 'ok',
    exists (select 1 from pg_trigger where tgname = 'azm_training_plans_validate' and tgrelid = 'public.training_plans'::regclass and not tgisinternal));
  checks := checks || jsonb_build_object('id', 'export_format_2', 'ok',
    coalesce((select prosrc ~ 'azm-export-2' from pg_proc where oid = 'public.export_my_data()'::regprocedure), false));
  -- Release: Löschkern deckt Fotos/Buddy ab; Client-Hülle nutzt ihn.
  checks := checks || jsonb_build_object('id', 'delete_covers_photos_buddies', 'ok',
    coalesce((select prosrc ~ 'progress-photos' and prosrc ~ 'buddy_messages' from pg_proc where to_regprocedure('public.azm_delete_user_data(uuid, text)') = oid), false)
    and coalesce((select prosrc ~ 'azm_delete_user_data' from pg_proc where oid = 'public.delete_my_data(text)'::regprocedure), false));
  -- Release (C-192): Export/Löschung auch für gesperrte Konten (nicht an is_active gebunden).
  checks := checks || jsonb_build_object('id', 'data_rights_for_blocked_accounts', 'ok',
    coalesce((select bool_and(prosrc ~ 'azm_has_account' and prosrc !~ 'is_active') from pg_proc
      where oid in ('public.delete_my_data(text)'::regprocedure, 'public.export_my_data()'::regprocedure)), false));
  -- Release (C-162): Bereinigung schließt hängengebliebene 'sent'-Zeilen ab.
  checks := checks || jsonb_build_object('id', 'cleanup_closes_sent', 'ok',
    coalesce((select prosrc ~ 'COMMIT_MISSING' from pg_proc where oid = 'public.ai_quota_cleanup_stale(interval, int)'::regprocedure), false));
  bad := '{}';
  for t in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('ai_quota_reserve', 'ai_quota_release', 'ai_quota_reserve_key', 'ai_quota_mark_sent', 'ai_quota_commit',
      'ai_quota_release_key', 'ai_quota_cleanup_stale', 'ai_coach_gate_state', 'azm_exercise_catalog_sync', 'azm_plan_validate', 'azm_lock_account',
      'azm_bump_safety', 'weekly_backup', 'azm_delete_optional', 'azm_export_optional', 'azm_rollout_check', 'azm_delete_user_data',
      'azm_account_delete_prepare', 'azm_has_account')
  loop
    if has_function_privilege('authenticated', t, 'EXECUTE') or has_function_privilege('anon', t, 'EXECUTE') then bad := bad || t; end if;
  end loop;
  checks := checks || jsonb_build_object('id', 'service_functions_not_client_executable', 'ok', cardinality(bad) = 0, 'detail', to_jsonb(bad));
  checks := checks || jsonb_build_object('id', 'catalog_loaded', 'ok', exists (select 1 from azm_exercise_catalog));
  checks := checks || jsonb_build_object('id', 'server_flags_off', 'ok', not exists (select 1 from azm_server_flags where enabled));
  checks := checks || jsonb_build_object('id', 'photo_bucket_private', 'ok',
    to_regclass('storage.buckets') is not null and exists (select 1 from storage.buckets where id = 'progress-photos' and public is not true));
  return jsonb_build_object('ok', not exists (select 1 from jsonb_array_elements(checks) x where (x->>'ok')::boolean is not true), 'checks', checks);
end $$;
revoke execute on function public.azm_rollout_check() from public, anon, authenticated;
grant execute on function public.azm_rollout_check() to service_role;

notify pgrst, 'reload schema';
