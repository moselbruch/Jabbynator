-- AZM 2.0 Beta – verbindliche serverseitige KI-Kostenbegrenzung (E-K3, VORBEREITET; ENTWURF, nicht produktiv ausgeführt).
-- Voraussetzung: 20261217_release.sql. Rein additiv, idempotent ausführbar. Rückweg: supabase/rollback/20261218_beta.down.sql.
--
--  1) ai_cost_log: Kostenprotokoll je echtem KI-Aufruf (nur service_role; RLS an, keine Policies, keine Client-Rechte).
--     Gespeichert werden NUR user_id, Zeitpunkt, Zweck, Modell, Tokenzahlen und die geschätzten Kosten in USD – nie Prompt,
--     Antwort oder Anfrage-Schlüssel. user_id hängt mit ON DELETE SET NULL an auth.users: nach einer Kontolöschung bleibt
--     der Betrag (anonym) für die Monatssumme erhalten. delete_my_data('all') anonymisiert die Einträge ebenso (Betrag bleibt
--     für den Budgetschutz, der Personenbezug entfällt).
--  2) ai_budget_month: ein Merker je Kalendermonat (UTC) – Zeitpunkt der ersten Warnung (Warnschwelle) bzw. der ersten
--     Ausschöpfung und das zuletzt von den Edge Functions gemeldete Budget (für die Admin-Karte). Nur service_role.
--  3) Funktionen (nur service_role): ai_cost_record (Eintrag), ai_month_cost (Monatssumme), ai_budget_check (Prüfung vor
--     dem Aufruf: Monatssumme gegen Budget, einmalige Warnung je Monat). Kalendermonat immer in UTC.
--     Admin (authenticated, nur is_admin): admin_ai_month_cost() für die Admin-Karte.
--     Die Prüfung ist bewusst „weich“ gegenüber parallel laufenden Aufrufen: sie zählt nur bereits verbuchte Kosten, gleichzeitige
--     Aufrufe können das Budget um ihre eigenen Kosten überschreiten (je Aufruf höchstens einige Cent bis wenige Dollar).
--  4) Export (aiCosts) und Löschung 'all' (Anonymisierung des Kostenprotokolls) – Betroffenenrechte auch für die neue Tabelle.
--  5) azm_rollout_check(): erweitert um die Punkte 1–3.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1) Kostenprotokoll
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.ai_cost_log (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  purpose text not null check (purpose in ('coach', 'food', 'label', 'plan_training', 'plan_meal', 'recipe')),
  model text not null check (char_length(model) between 1 and 64),
  input_tokens bigint not null default 0 check (input_tokens >= 0),
  output_tokens bigint not null default 0 check (output_tokens >= 0),
  est_usd numeric(12, 6) not null check (est_usd >= 0 and est_usd < 10000)
);
create index if not exists ai_cost_log_created on public.ai_cost_log (created_at);
alter table public.ai_cost_log enable row level security;
revoke all on public.ai_cost_log from public, anon, authenticated;
grant select, insert on public.ai_cost_log to service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2) Monatsmerker (Warnung einmal je Monat, zuletzt gemeldetes Budget)
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.ai_budget_month (
  month date primary key check (extract(day from month) = 1),
  budget_usd numeric(12, 2),
  warn_ratio numeric(4, 3),
  warned_at timestamptz,
  exhausted_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.ai_budget_month enable row level security;
revoke all on public.ai_budget_month from public, anon, authenticated;
grant select, insert, update on public.ai_budget_month to service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3) Funktionen
-- ---------------------------------------------------------------------------------------------------------------------
-- Erster Tag des Kalendermonats (UTC) eines Zeitpunkts.
create or replace function public.azm_ai_month(p_at timestamptz) returns date
language sql stable set search_path = public as $$
  select date_trunc('month', p_at at time zone 'UTC')::date;
$$;
revoke execute on function public.azm_ai_month(timestamptz) from public, anon, authenticated;
grant execute on function public.azm_ai_month(timestamptz) to service_role;

-- Summe eines Kalendermonats (UTC). p_month null → laufender Monat. Ergebnis {ok, month:'YYYY-MM', spentUsd, calls, inputTokens, outputTokens}.
create or replace function public.ai_month_cost(p_month date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare m date := public.azm_ai_month(coalesce(p_month::timestamp at time zone 'UTC', now())); r record;
begin
  select coalesce(sum(est_usd), 0) as usd, count(*) as n, coalesce(sum(input_tokens), 0) as i, coalesce(sum(output_tokens), 0) as o into r
    from ai_cost_log
   where created_at >= (m::timestamp at time zone 'UTC') and created_at < ((m + interval '1 month')::timestamp at time zone 'UTC');
  return jsonb_build_object('ok', true, 'month', to_char(m, 'YYYY-MM'), 'spentUsd', round(r.usd, 6), 'calls', r.n, 'inputTokens', r.i, 'outputTokens', r.o);
end $$;
revoke execute on function public.ai_month_cost(date) from public, anon, authenticated;
grant execute on function public.ai_month_cost(date) to service_role;

-- Kosteneintrag nach einem echten Aufruf (nur Metadaten). {ok:true, id} | {ok:false, code:'INVALID'}.
-- Unbekannter Nutzer (z. B. Konto inzwischen gelöscht) → Eintrag ohne user_id (der Betrag zählt weiter).
create or replace function public.ai_cost_record(p_user uuid, p_purpose text, p_model text, p_input_tokens bigint, p_output_tokens bigint, p_est_usd numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare uid uuid := p_user; new_id bigint;
begin
  if p_purpose is null or p_purpose not in ('coach', 'food', 'label', 'plan_training', 'plan_meal', 'recipe')
     or p_model is null or char_length(p_model) not between 1 and 64
     or p_input_tokens is null or p_input_tokens < 0 or p_output_tokens is null or p_output_tokens < 0
     or p_est_usd is null or p_est_usd < 0 or p_est_usd >= 10000 then
    return jsonb_build_object('ok', false, 'code', 'INVALID');
  end if;
  if uid is not null and not exists (select 1 from auth.users where id = uid) then uid := null; end if;
  insert into ai_cost_log (user_id, purpose, model, input_tokens, output_tokens, est_usd)
    values (uid, p_purpose, p_model, p_input_tokens, p_output_tokens, round(p_est_usd, 6)) returning id into new_id;
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;
revoke execute on function public.ai_cost_record(uuid, text, text, bigint, bigint, numeric) from public, anon, authenticated;
grant execute on function public.ai_cost_record(uuid, text, text, bigint, bigint, numeric) to service_role;

-- Prüfung VOR einem KI-Aufruf. Budget und Warnschwelle kommen aus der Umgebung der Edge Function.
-- {ok:true, month, spentUsd, budgetUsd, warnRatio, exhausted, warn, warnFirst} | {ok:false, code:'INVALID'}.
-- warnFirst ist genau einmal je Kalendermonat true (Merker in ai_budget_month; Zeilensperre beim Setzen von warned_at).
create or replace function public.ai_budget_check(p_budget_usd numeric, p_warn_ratio numeric) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m date := public.azm_ai_month(now()); spent numeric; exhausted boolean; warn boolean; first_warn boolean := false; n int;
begin
  if p_budget_usd is null or p_budget_usd <= 0 or p_budget_usd >= 1000000 or p_warn_ratio is null or p_warn_ratio <= 0 or p_warn_ratio > 1 then
    return jsonb_build_object('ok', false, 'code', 'INVALID');
  end if;
  spent := (public.ai_month_cost(m)->>'spentUsd')::numeric;
  exhausted := spent >= p_budget_usd;
  warn := spent >= p_budget_usd * p_warn_ratio;
  insert into ai_budget_month as b (month, budget_usd, warn_ratio, exhausted_at)
    values (m, p_budget_usd, p_warn_ratio, case when exhausted then now() end)
    on conflict (month) do update set budget_usd = excluded.budget_usd, warn_ratio = excluded.warn_ratio, updated_at = now(),
      exhausted_at = coalesce(b.exhausted_at, excluded.exhausted_at);
  if warn then
    -- Zeilensperre: bei gleichzeitigen Prüfungen setzt genau eine den Merker (die andere sieht danach warned_at gesetzt).
    update ai_budget_month set warned_at = now() where month = m and warned_at is null;
    get diagnostics n = row_count; first_warn := n > 0;
  end if;
  return jsonb_build_object('ok', true, 'month', to_char(m, 'YYYY-MM'), 'spentUsd', spent, 'budgetUsd', p_budget_usd, 'warnRatio', p_warn_ratio,
    'exhausted', exhausted, 'warn', warn, 'warnFirst', coalesce(first_warn, false));
end $$;
revoke execute on function public.ai_budget_check(numeric, numeric) from public, anon, authenticated;
grant execute on function public.ai_budget_check(numeric, numeric) to service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3b) Betroffenenrechte: Export enthält das eigene Kostenprotokoll (aiCosts); Löschung 'all' anonymisiert es (user_id → null).
--     Fassungen aus 20261217_release.sql, nur um diese beiden Stellen ergänzt.
-- ---------------------------------------------------------------------------------------------------------------------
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
    -- Beta (E-K3): Kostenprotokoll anonymisieren (Betrag bleibt für die Monatssumme, der Personenbezug entfällt).
    update ai_cost_log set user_id = null where user_id = uid; get diagnostics n = row_count; d := d || jsonb_build_object('aiCostsAnonymized', n);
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
    -- Beta (E-K3): Kostenprotokoll der eigenen KI-Aufrufe (nur Metadaten).
    'aiCosts', coalesce((select jsonb_agg(jsonb_build_object('createdAt', created_at, 'purpose', purpose, 'model', model, 'inputTokens', input_tokens,
      'outputTokens', output_tokens, 'estUsd', est_usd) order by created_at, id) from ai_cost_log where user_id = uid), '[]'::jsonb),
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
      'aiRequests: Protokoll deiner KI-Anfragen (Tag, Status, Ergebniscode, Zeitpunkt). Inhalte von Anfragen und Antworten werden nicht gespeichert.',
      'aiCosts: Kostenprotokoll deiner KI-Aufrufe (Zeitpunkt, Zweck, Modell, Tokenzahlen, geschätzte Kosten in USD). Bei der Löschung werden die Einträge anonymisiert.'),
    -- Abwärtskompatibel (azm-export-2): Schlüssel bleibt, keine internen Registerkennungen mehr.
    'openDecisions', '[]'::jsonb);
end $$;

revoke execute on function public.delete_my_data(text), public.export_my_data() from public, anon;
grant execute on function public.delete_my_data(text), public.export_my_data() to authenticated;

-- Admin-Karte: Monatssumme (laufender Kalendermonat, UTC) und zuletzt gemeldetes Budget. Nur für Admins (sonst Fehler).
-- {ok, month, spentUsd, calls, inputTokens, outputTokens, budgetUsd, warnRatio, warnedAt, exhaustedAt}
create or replace function public.admin_ai_month_cost() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c jsonb; b record;
begin
  if not exists (select 1 from profiles where id = auth.uid() and is_admin) then raise exception 'Nur für Admins' using errcode = '42501'; end if;
  c := public.ai_month_cost(null);
  select budget_usd, warn_ratio, warned_at, exhausted_at into b from ai_budget_month where month = public.azm_ai_month(now());
  return c || jsonb_build_object('budgetUsd', b.budget_usd, 'warnRatio', b.warn_ratio, 'warnedAt', b.warned_at, 'exhaustedAt', b.exhausted_at);
end $$;
revoke execute on function public.admin_ai_month_cost() from public, anon;
grant execute on function public.admin_ai_month_cost() to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 5) Rollout-Selbstprüfung (Fassung 20261217 + Beta-Punkte)
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public.azm_rollout_check() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  checks jsonb := '[]'::jsonb;
  rpc_only text[] := array['user_data', 'user_data_backups', 'deletion_log', 'safety_state', 'safety_warnings', 'safety_warning_overflow',
    'training_plans', 'training_plan_head', 'ai_requests', 'ai_usage', 'azm_exercise_catalog', 'azm_server_flags', 'app_secrets', 'invites',
    'profiles', 'buddy_attempts', 'reminder_log', 'buddy_codes', 'buddies', 'ai_cost_log', 'ai_budget_month'];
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
  -- Beta (E-K3): Kostenprotokoll und Monatsmerker nur für service_role (RLS an, keine Policies, keine Client-Rechte);
  -- Budgetprüfung vorhanden; Admin-Monatssumme nur für Admins.
  checks := checks || jsonb_build_object('id', 'ai_cost_tables_service_only', 'ok',
    coalesce((select bool_and(c.relrowsecurity and not has_table_privilege('authenticated', c.oid, 'SELECT') and not has_table_privilege('anon', c.oid, 'SELECT')
      and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname))
      from pg_class c where c.oid in (to_regclass('public.ai_cost_log'), to_regclass('public.ai_budget_month'))), false)
    and to_regclass('public.ai_cost_log') is not null and to_regclass('public.ai_budget_month') is not null);
  checks := checks || jsonb_build_object('id', 'ai_budget_check_present', 'ok',
    coalesce((select prosrc ~ 'warned_at' and prosrc ~ 'ai_month_cost' from pg_proc where to_regprocedure('public.ai_budget_check(numeric, numeric)') = oid), false));
  checks := checks || jsonb_build_object('id', 'admin_month_cost_admin_only', 'ok',
    coalesce((select prosrc ~ 'is_admin' from pg_proc where to_regprocedure('public.admin_ai_month_cost()') = oid), false)
    and not coalesce(has_function_privilege('anon', 'public.admin_ai_month_cost()', 'EXECUTE'), true));
  bad := '{}';
  for t in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('ai_quota_reserve', 'ai_quota_release', 'ai_quota_reserve_key', 'ai_quota_mark_sent', 'ai_quota_commit',
      'ai_quota_release_key', 'ai_quota_cleanup_stale', 'ai_coach_gate_state', 'azm_exercise_catalog_sync', 'azm_plan_validate', 'azm_lock_account',
      'azm_bump_safety', 'weekly_backup', 'azm_delete_optional', 'azm_export_optional', 'azm_rollout_check', 'azm_delete_user_data',
      'azm_account_delete_prepare', 'azm_has_account', 'azm_ai_month', 'ai_month_cost', 'ai_cost_record', 'ai_budget_check')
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
