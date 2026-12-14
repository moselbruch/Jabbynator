-- AZM 2.0 P7 – Serverintegration: KI-Anfrage-Ledger, versionierte Trainingspläne, Löschung/Export (ENTWURF, nicht produktiv ausgeführt).
-- Voraussetzung: setup.sql, buddies.sql, nutrition.sql, update-security-backup.sql, 20261213_p02_data_integrity.sql.
-- Idempotent ausführbar (mehrfach einspielbar). Spezifikation: Master §11 (KI-Budget, Persistenz), MASTER-T21/T22.
--
-- Grundsätze
--  * KI-Kontingent je Anfrage-Schlüssel (idempotent): reserviert → gesendet → verbucht | storniert. Storniert wird nur,
--    solange sicher nichts gesendet wurde (Zustand reserved). Zählung weiterhin in ai_usage (kompatibel mit ai_quota_reserve).
--  * Admins haben ein ausdrückliches, endliches Limit (kein unendlicher Pfad).
--  * Trainingspläne sind versioniert (append-only Versionen + Kopfzeiger). Übernahme nur per Compare-and-Swap auf die
--    Basisversion, idempotent je decision_id, mit Safety-Nachprüfung in derselben Transaktion.
--  * Kontingentfunktionen nur für service_role; Planfunktionen nur für angemeldete, aktive Konten mit auth.uid().

-- ---------------------------------------------------------------------------------------------------------------------
-- 1) KI-Anfrage-Ledger
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.ai_requests (
  user_id uuid not null references auth.users on delete cascade,
  request_key text not null check (char_length(request_key) between 1 and 120),
  day date not null,
  state text not null default 'reserved' check (state in ('reserved', 'sent', 'committed', 'released')),
  outcome text check (outcome is null or outcome ~ '^[A-Z][A-Z0-9_]{0,39}$'),   -- nur Codes, nie Payloads
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, request_key)                                            -- unique(user_id, request_key)
);
create index if not exists ai_requests_user_day on public.ai_requests (user_id, day);
alter table public.ai_requests enable row level security;
-- Keine Policy: angemeldete Nutzer haben keinen direkten Zugriff (nur Edge Functions mit service_role).
revoke all on public.ai_requests from public, anon, authenticated;
grant all on public.ai_requests to service_role;

-- Reservierung je Schlüssel. Ergebnis: {ok, state, count, replay[, code]}
--  * gleicher Schlüssel → gleiches Ergebnis ohne zweite Zählung (replay:true)
--  * atomar gegen parallele Aufrufe: Zeilensperre auf ai_usage(user, day) serialisiert alle Reservierungen des Tages
--  * Admin: p_admin_limit (endlich, Pflicht), sonst p_limit
create or replace function public.ai_quota_reserve_key(p_user uuid, p_key text, p_day date, p_limit int, p_admin_limit int, p_admin boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ex record; c int; lim int;
begin
  if p_user is null or p_key is null or char_length(p_key) not between 1 and 120 or p_day is null or p_admin is null
     or p_limit is null or p_limit < 0 or p_admin_limit is null or p_admin_limit < 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID', 'state', null, 'count', null, 'replay', false);
  end if;
  lim := case when p_admin then p_admin_limit else p_limit end;
  -- Serialisierung je Konto und Tag (Zeile anlegen, falls nötig, dann sperren).
  insert into ai_usage (user_id, day, count) values (p_user, p_day, 0) on conflict (user_id, day) do nothing;
  select count into c from ai_usage where user_id = p_user and day = p_day for update;
  select * into ex from ai_requests where user_id = p_user and request_key = p_key for update;
  if found then
    -- Wiederholung: nie doppelt buchen. Ein stornierter Schlüssel bleibt verbraucht (neuer Schlüssel nötig).
    return jsonb_build_object('ok', ex.state <> 'released', 'state', ex.state, 'count', c, 'replay', true)
      || case when ex.state = 'released' then jsonb_build_object('code', 'KEY_RELEASED') else '{}'::jsonb end;
  end if;
  if c >= lim then
    return jsonb_build_object('ok', false, 'code', 'QUOTA_EXHAUSTED', 'state', null, 'count', c, 'replay', false);
  end if;
  update ai_usage set count = count + 1 where user_id = p_user and day = p_day returning count into c;
  insert into ai_requests (user_id, request_key, day, state) values (p_user, p_key, p_day, 'reserved');
  return jsonb_build_object('ok', true, 'state', 'reserved', 'count', c, 'replay', false);
end $$;

-- Als gesendet markieren: nur der Übergang reserved → sent liefert ok:true. Damit kann derselbe Schlüssel nie zweimal
-- gesendet werden (auch nicht von zwei parallelen Handlern). {ok, state[, code, replay]}
create or replace function public.ai_quota_mark_sent(p_user uuid, p_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ex record;
begin
  select * into ex from ai_requests where user_id = p_user and request_key = p_key for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'state', null); end if;
  if ex.state = 'reserved' then
    update ai_requests set state = 'sent', updated_at = now() where user_id = p_user and request_key = p_key;
    return jsonb_build_object('ok', true, 'state', 'sent', 'replay', false);
  end if;
  return jsonb_build_object('ok', false, 'code', case when ex.state = 'released' then 'KEY_RELEASED' else 'ALREADY_SENT' end, 'state', ex.state, 'replay', true);
end $$;

-- Verbuchen (Zählung bleibt bestehen; sie wurde bei der Reservierung genommen). Wiederholung idempotent (erstes Ergebnis bleibt).
-- {ok, state, outcome[, code, replay]}
create or replace function public.ai_quota_commit(p_user uuid, p_key text, p_outcome text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ex record;
begin
  if p_outcome is null or p_outcome !~ '^[A-Z][A-Z0-9_]{0,39}$' then return jsonb_build_object('ok', false, 'code', 'INVALID'); end if;
  select * into ex from ai_requests where user_id = p_user and request_key = p_key for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'state', null); end if;
  if ex.state = 'committed' then return jsonb_build_object('ok', true, 'state', 'committed', 'outcome', ex.outcome, 'replay', true); end if;
  if ex.state = 'released' then return jsonb_build_object('ok', false, 'code', 'KEY_RELEASED', 'state', 'released'); end if;
  update ai_requests set state = 'committed', outcome = p_outcome, updated_at = now() where user_id = p_user and request_key = p_key;
  return jsonb_build_object('ok', true, 'state', 'committed', 'outcome', p_outcome, 'replay', false);
end $$;

-- Stornieren: NUR aus reserved (sicher nichts gesendet). Zählt genau einmal zurück; Wiederholung idempotent.
-- {ok, state, count[, code, replay]} · nach sent/committed: {ok:false, code:'ALREADY_SENT'}
create or replace function public.ai_quota_release_key(p_user uuid, p_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ex record; c int;
begin
  select * into ex from ai_requests where user_id = p_user and request_key = p_key for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'state', null); end if;
  if ex.state = 'released' then return jsonb_build_object('ok', true, 'state', 'released', 'replay', true); end if;
  if ex.state <> 'reserved' then return jsonb_build_object('ok', false, 'code', 'ALREADY_SENT', 'state', ex.state); end if;
  update ai_requests set state = 'released', updated_at = now() where user_id = p_user and request_key = p_key;
  update ai_usage set count = greatest(count - 1, 0) where user_id = p_user and day = ex.day returning count into c;
  return jsonb_build_object('ok', true, 'state', 'released', 'count', c, 'replay', false);
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2) Versionierte Trainingspläne
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.training_plans (
  user_id uuid not null references auth.users on delete cascade,
  plan_version int not null check (plan_version >= 1),
  decision_id uuid not null,
  kind text not null check (kind in ('generate', 'swap', 'deload', 'reentry', 'frequency', 'cardio', 'progression')),
  plan jsonb not null check (jsonb_typeof(plan) = 'object' and octet_length(plan::text) <= 262144),
  safety_revision bigint not null check (safety_revision >= 0),
  created_at timestamptz not null default now(),
  primary key (user_id, plan_version),
  unique (user_id, decision_id)
);
alter table public.training_plans enable row level security;
drop policy if exists "own plans" on public.training_plans;
create policy "own plans" on public.training_plans for select using (public.is_active() and auth.uid() = user_id);

create table if not exists public.training_plan_head (
  user_id uuid primary key references auth.users on delete cascade,
  current_version int not null check (current_version >= 0),
  updated_at timestamptz not null default now()
);
alter table public.training_plan_head enable row level security;
drop policy if exists "own plan head" on public.training_plan_head;
create policy "own plan head" on public.training_plan_head for select using (public.is_active() and auth.uid() = user_id);

revoke all on public.training_plans, public.training_plan_head from public, anon, authenticated;
grant select on public.training_plans, public.training_plan_head to authenticated;
grant all on public.training_plans, public.training_plan_head to service_role;

-- Aktuellen Plan lesen. {version:0, plan:null, safetyRevision:null} | {version, plan, safetyRevision, kind, decisionId, createdAt}
create or replace function public.plan_get() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare uid uuid := auth.uid(); v int; r record;
begin
  if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  select current_version into v from training_plan_head where user_id = uid;
  if v is null or v = 0 then return jsonb_build_object('version', 0, 'plan', null, 'safetyRevision', null); end if;
  select * into r from training_plans where user_id = uid and plan_version = v;
  if not found then return jsonb_build_object('version', 0, 'plan', null, 'safetyRevision', null); end if;
  return jsonb_build_object('version', r.plan_version, 'plan', r.plan, 'safetyRevision', r.safety_revision, 'kind', r.kind,
    'decisionId', r.decision_id, 'createdAt', r.created_at);
end $$;

-- Plan übernehmen (MASTER-T21/T22).
-- {ok:true, version, replay, safetyRevision}
-- | {ok:false, code:'PLAN_VERSION_CONFLICT', current}
-- | {ok:false, code:'SAFETY_CHANGED', safetyRevision} | {ok:false, code:'SAFETY_BLOCK', safetyRevision}
-- | {ok:false, code:'DECISION_ID_CONFLICT', version} | {ok:false, code:'INVALID'|'PLAN_TOO_LARGE'}
create or replace function public.plan_commit(p_base_version int, p_decision_id uuid, p_kind text, p_plan jsonb, p_safety_revision bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); ex record; cur int; rev bigint; open_n bigint;
begin
  if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  if p_base_version is null or p_base_version < 0 or p_decision_id is null or p_safety_revision is null or p_safety_revision < 0
     or p_kind is null or p_kind not in ('generate', 'swap', 'deload', 'reentry', 'frequency', 'cardio', 'progression')
     or p_plan is null or jsonb_typeof(p_plan) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'INVALID');
  end if;
  if octet_length(p_plan::text) > 262144 then return jsonb_build_object('ok', false, 'code', 'PLAN_TOO_LARGE'); end if;
  -- Serialisierung je Konto (gleicher Lock wie Sync/Löschen/Wiederherstellen).
  perform public.azm_lock_account(uid);
  -- Idempotente Wiederholung je decision_id (vor CAS: die Basis ist nach der ersten Übernahme veraltet).
  select plan_version, kind, plan into ex from training_plans where user_id = uid and decision_id = p_decision_id;
  if found then
    if ex.kind <> p_kind or ex.plan <> p_plan then return jsonb_build_object('ok', false, 'code', 'DECISION_ID_CONFLICT', 'version', ex.plan_version); end if;
    return jsonb_build_object('ok', true, 'version', ex.plan_version, 'replay', true,
      'safetyRevision', (select safety_revision from training_plans where user_id = uid and plan_version = ex.plan_version));
  end if;
  cur := coalesce((select current_version from training_plan_head where user_id = uid), 0);
  if p_base_version <> cur then return jsonb_build_object('ok', false, 'code', 'PLAN_VERSION_CONFLICT', 'current', cur); end if;
  -- Safety-Nachprüfung in derselben Transaktion. Zeilensperre (share) hält parallele Warnmeldungen/Bestätigungen an,
  -- bis diese Übernahme abgeschlossen ist (safety_report_warning / safety_confirm_profile sperren dieselbe Zeile for update).
  insert into safety_state (user_id, revision) values (uid, 0) on conflict (user_id) do nothing;
  select revision into rev from safety_state where user_id = uid for share;
  select (select count(*) from safety_warnings where user_id = uid and state <> 'resolved')
       + coalesce((select count from safety_warning_overflow where user_id = uid), 0) into open_n;
  if open_n > 0 then return jsonb_build_object('ok', false, 'code', 'SAFETY_BLOCK', 'safetyRevision', rev); end if;
  if p_safety_revision <> rev then return jsonb_build_object('ok', false, 'code', 'SAFETY_CHANGED', 'safetyRevision', rev); end if;
  insert into training_plans (user_id, plan_version, decision_id, kind, plan, safety_revision)
    values (uid, cur + 1, p_decision_id, p_kind, p_plan, rev);
  insert into training_plan_head (user_id, current_version, updated_at) values (uid, cur + 1, now())
    on conflict (user_id) do update set current_version = excluded.current_version, updated_at = now();
  return jsonb_build_object('ok', true, 'version', cur + 1, 'replay', false, 'safetyRevision', rev);
end $$;

-- Serverseitiger Gate-Zustand für die Edge Function ai-coach (nur service_role).
-- {active, safetyRevision, openWarnings, planVersion}
create or replace function public.ai_coach_gate_state(p_user uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'active', exists (select 1 from profiles where id = p_user and not blocked),
    'safetyRevision', coalesce((select revision from safety_state where user_id = p_user), 0),
    'openWarnings', (select count(*) from safety_warnings where user_id = p_user and state <> 'resolved')
                    + coalesce((select count from safety_warning_overflow where user_id = p_user), 0),
    'planVersion', coalesce((select current_version from training_plan_head where user_id = p_user), 0));
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3) Löschung und Export (P0.2-Verhalten unverändert, ergänzt um Pläne und KI-Ledger)
-- ---------------------------------------------------------------------------------------------------------------------
-- scope 'training': Nutzerdokument (leer, neue Epoche) + Sicherungen + Pläne/Planzeiger.
-- 'all': zusätzlich Safety-Daten und KI-Anfrage-Ledger des Kontos (ai_usage-Zähler bleiben: Missbrauchsschutz des Tageslimits).
-- Fotos (Storage) und Buddy-Daten werden hier weiterhin NICHT gelöscht (offen: C-108).
create or replace function public.delete_my_data(p_scope text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); e int;
begin
  if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  if p_scope not in ('training', 'all') then return jsonb_build_object('ok', false, 'code', 'INVALID'); end if;
  perform public.azm_lock_account(uid);
  perform 1 from user_data where user_id = uid for update;
  e := greatest(coalesce((select epoch from user_data where user_id = uid), 0), coalesce((select max(epoch) from deletion_log where user_id = uid), 0)) + 1;
  delete from user_data where user_id = uid;
  delete from user_data_backups where user_id = uid;
  delete from training_plan_head where user_id = uid;
  delete from training_plans where user_id = uid;
  if p_scope = 'all' then
    delete from safety_warnings where user_id = uid;
    delete from safety_warning_overflow where user_id = uid;
    delete from safety_state where user_id = uid;
    delete from ai_requests where user_id = uid;
  end if;
  insert into deletion_log (user_id, scope, epoch) values (uid, p_scope, e);
  return jsonb_build_object('ok', true, 'epoch', e);
end $$;

create or replace function public.export_my_data() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  return jsonb_build_object(
    'exportedAt', now(), 'format', 'azm-export-1',
    'userData', (select jsonb_build_object('data', data, 'revision', revision, 'epoch', epoch, 'updatedAt', updated_at) from user_data where user_id = uid),
    'backups', coalesce((select jsonb_agg(jsonb_build_object('week', week, 'revision', revision, 'epoch', epoch, 'createdAt', created_at) order by week) from user_data_backups where user_id = uid), '[]'::jsonb),
    'safety', public.safety_my_state(),
    'deletions', coalesce((select jsonb_agg(jsonb_build_object('scope', scope, 'epoch', epoch, 'at', at) order by id) from deletion_log where user_id = uid), '[]'::jsonb),
    'planHead', (select jsonb_build_object('version', current_version, 'updatedAt', updated_at) from training_plan_head where user_id = uid),
    'plans', coalesce((select jsonb_agg(jsonb_build_object('version', plan_version, 'decisionId', decision_id, 'kind', kind, 'plan', plan,
      'safetyRevision', safety_revision, 'createdAt', created_at) order by plan_version) from training_plans where user_id = uid), '[]'::jsonb),
    'aiRequests', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'state', state, 'outcome', outcome, 'createdAt', created_at) order by created_at, request_key)
      from ai_requests where user_id = uid), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4) Rechte
-- ---------------------------------------------------------------------------------------------------------------------
revoke execute on function public.ai_quota_reserve_key(uuid, text, date, int, int, boolean), public.ai_quota_mark_sent(uuid, text),
  public.ai_quota_commit(uuid, text, text), public.ai_quota_release_key(uuid, text), public.ai_coach_gate_state(uuid) from public, anon, authenticated;
grant execute on function public.ai_quota_reserve_key(uuid, text, date, int, int, boolean), public.ai_quota_mark_sent(uuid, text),
  public.ai_quota_commit(uuid, text, text), public.ai_quota_release_key(uuid, text), public.ai_coach_gate_state(uuid) to service_role;
revoke execute on function public.plan_get(), public.plan_commit(int, uuid, text, jsonb, bigint) from public, anon;
grant execute on function public.plan_get(), public.plan_commit(int, uuid, text, jsonb, bigint) to authenticated;
revoke execute on function public.delete_my_data(text), public.export_my_data() from public, anon;
grant execute on function public.delete_my_data(text), public.export_my_data() to authenticated;
notify pgrst, 'reload schema';
