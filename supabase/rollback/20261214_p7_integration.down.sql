-- Rollback zu supabase/migrations/20261214_p7_integration.sql (P7 Integration) → Stand nach 20261213_p02_data_integrity.sql. ENTWURF, nicht produktiv ausgeführt.
-- Voraussetzung: 20261215_n1_server.down.sql wurde bereits ausgeführt (sonst Abbruch). Idempotent.
-- DATENVERLUST (unvermeidbar – neue Tabellen dieser Migration):
--   * training_plans, training_plan_head: serverseitig gespeicherte Trainingspläne aller Nutzer (Planversionen)
--   * ai_requests: KI-Anfrage-Ledger (nur Metadaten; die Tageszähler in ai_usage bleiben erhalten)
--   Vorher sichern, z. B.: pg_dump --data-only -t public.training_plans -t public.training_plan_head -t public.ai_requests
-- Bestandstabellen werden nicht verändert. Wirkung: Plan- und KI-Ledger-Funktionen entfallen; delete_my_data/export_my_data
-- wieder in der P0.2-Fassung. Edge Function ai-coach muss vorher abgeschaltet sein (AI_COACH_SERVER_ENABLED nicht "true").
begin;
do $$ begin
  if to_regclass('public.azm_exercise_catalog') is not null then raise exception 'ROLLBACK_ORDER: zuerst supabase/rollback/20261215_n1_server.down.sql ausführen'; end if;
end $$;

-- wörtlich aus supabase/migrations/20261213_p02_data_integrity.sql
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
  if p_scope = 'all' then
    delete from safety_warnings where user_id = uid;
    delete from safety_warning_overflow where user_id = uid;
    delete from safety_state where user_id = uid;
  end if;
  insert into deletion_log (user_id, scope, epoch) values (uid, p_scope, e);
  return jsonb_build_object('ok', true, 'epoch', e);
end $$;

-- wörtlich aus supabase/migrations/20261213_p02_data_integrity.sql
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
    'deletions', coalesce((select jsonb_agg(jsonb_build_object('scope', scope, 'epoch', epoch, 'at', at) order by id) from deletion_log where user_id = uid), '[]'::jsonb));
end $$;

drop function if exists public.ai_coach_gate_state(uuid);
drop function if exists public.plan_commit(int, uuid, text, jsonb, bigint);
drop function if exists public.plan_get();
drop function if exists public.ai_quota_release_key(uuid, text);
drop function if exists public.ai_quota_commit(uuid, text, text);
drop function if exists public.ai_quota_mark_sent(uuid, text);
drop function if exists public.ai_quota_reserve_key(uuid, text, date, int, int, boolean);
drop table if exists public.training_plan_head;
drop table if exists public.training_plans;
drop table if exists public.ai_requests;
commit;
notify pgrst, 'reload schema';
