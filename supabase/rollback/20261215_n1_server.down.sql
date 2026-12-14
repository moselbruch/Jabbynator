-- Rollback zu supabase/migrations/20261215_n1_server.sql (N1 Server) → Stand nach 20261214_p7_integration.sql. ENTWURF, nicht produktiv ausgeführt.
-- Voraussetzung: 20261216_n2_privacy.down.sql wurde bereits ausgeführt (sonst Abbruch). Idempotent.
-- DATENVERLUST (unvermeidbar, keine Nutzerinhalte):
--   * Tabelle azm_exercise_catalog (Serverkatalog; reproduzierbar aus supabase/catalog/azm-exercise-catalog.generated.sql)
--   * Tabelle azm_server_flags (Betreiber-Schalter; Standard: alle aus)
--   * Spalte training_plans.plan_validator (technische Herkunftskennung je Planversion; die Pläne selbst bleiben erhalten)
-- Wirkung: plan_commit ohne verbindliche Planvalidierung (P7-Fassung), Validierungs-Trigger und Bereinigung (C-161) entfallen;
-- ein optionaler Cron-Job azm-ai-quota-cleanup-stale wird entfernt.
begin;
do $$ begin
  if to_regprocedure('public.azm_rollout_check()') is not null then raise exception 'ROLLBACK_ORDER: zuerst supabase/rollback/20261216_n2_privacy.down.sql ausführen'; end if;
end $$;

-- wörtlich aus supabase/migrations/20261214_p7_integration.sql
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

drop trigger if exists azm_training_plans_validate on public.training_plans;
drop function if exists public.azm_training_plans_validate_trg();
drop function if exists public.azm_plan_validate(text, jsonb);
drop function if exists public.azm_exercise_catalog_sync(text, jsonb);
drop function if exists public.ai_quota_cleanup_stale(interval, int);
drop index if exists public.ai_requests_reserved_age;
do $$ begin
  if to_regclass('cron.job') is not null and exists (select 1 from cron.job where jobname = 'azm-ai-quota-cleanup-stale') then
    perform cron.unschedule('azm-ai-quota-cleanup-stale');
  end if;
end $$;
alter table public.training_plans drop column if exists plan_validator;
drop table if exists public.azm_server_flags;
drop table if exists public.azm_exercise_catalog;
commit;
notify pgrst, 'reload schema';
