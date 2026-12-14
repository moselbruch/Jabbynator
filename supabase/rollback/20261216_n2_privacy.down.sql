-- Rollback zu supabase/migrations/20261216_n2_privacy.sql (N2 Datenschutz) → Stand nach 20261215_n1_server.sql. ENTWURF, nicht produktiv ausgeführt.
-- Voraussetzung: 20261217_release.down.sql wurde bereits ausgeführt (sonst Abbruch). Idempotent.
-- Nutzerdaten: KEINE Löschung.
-- Wirkung: delete_my_data/export_my_data wieder in der P7-Fassung (ohne Buddy/Push/Fotos bzw. Format azm-export-1),
-- Selbstprüfung azm_rollout_check und Hilfsfunktionen entfallen.
-- BEWUSSTE ABWEICHUNG vom Vorzustand: die Tabellenrechte-Härtung aus Abschnitt 0 (anon ohne Tabellenrechte, authenticated ohne
-- TRUNCATE/REFERENCES/TRIGGER und ohne Schreibrecht auf Nur-RPC-Tabellen) wird NICHT zurückgedreht. Ein Wiederherstellen der
-- Supabase-Standardrechte (u. a. TRUNCATE für anon/authenticated, an RLS vorbei) wäre eine Sicherheitslücke; die App braucht
-- diese Rechte nicht. Soll der exakte Altstand hergestellt werden, ist das eine eigene, bewusste Betreiberentscheidung.
begin;
do $$ begin
  if to_regprocedure('public.azm_delete_user_data(uuid, text)') is not null then raise exception 'ROLLBACK_ORDER: zuerst supabase/rollback/20261217_release.down.sql ausführen'; end if;
end $$;

-- wörtlich aus supabase/migrations/20261214_p7_integration.sql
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

-- wörtlich aus supabase/migrations/20261214_p7_integration.sql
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

drop function if exists public.azm_rollout_check();
drop function if exists public.azm_export_optional(text, text, uuid, jsonb);
drop function if exists public.azm_delete_optional(text, text, uuid);
commit;
notify pgrst, 'reload schema';
