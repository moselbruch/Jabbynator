-- Rollback zu supabase/migrations/20261213_p02_data_integrity.sql (P0.2 Datenintegrität) → Stand nach den Altskripten (setup.sql … update-security-backup.sql).
-- ENTWURF, nicht produktiv ausgeführt. Voraussetzung: 20261214_p7_integration.down.sql wurde bereits ausgeführt (sonst Abbruch).
-- Idempotent.
-- DATENVERLUST (unvermeidbar):
--   * neue Tabellen deletion_log (Löschprotokoll/Tombstones), safety_state, safety_warnings, safety_warning_overflow
--     (serverseitige Sicherheitswarnungen aller Nutzer). Vorher sichern, z. B.:
--     pg_dump --data-only -t public.deletion_log -t public.safety_state -t public.safety_warnings -t public.safety_warning_overflow
--   * Synchronisierungs-Metadaten in Bestandstabellen: Spalten user_data.revision/epoch/device und user_data_backups.epoch/revision.
--     Die Inhalte (user_data.data, user_data_backups.data) bleiben unverändert erhalten.
-- Wirkung: direktes Schreiben der eigenen Zeile in user_data durch angemeldete Nutzer wieder erlaubt (Policies und Rechte wie
-- setup.sql, für App-Versionen ohne SERVER_SYNC_V2); weekly_backup wieder in der Fassung aus update-security-backup.sql.
-- Edge Functions analyze-food/generate-plan der aktuellen Fassung nutzen ai_quota_reserve (entfällt hier) → vorher die
-- Function-Fassung vor P0.2 deployen oder die Functions abschalten.
begin;
do $$ begin
  if to_regclass('public.ai_requests') is not null then raise exception 'ROLLBACK_ORDER: zuerst supabase/rollback/20261214_p7_integration.down.sql ausführen'; end if;
end $$;

-- wörtlich aus supabase/update-security-backup.sql
create or replace function public.weekly_backup() returns void
language sql security definer set search_path = public as $$
  insert into user_data_backups (user_id, week, data)
    select user_id, current_date, data from user_data
  on conflict (user_id, week) do update set data = excluded.data, created_at = now();
  delete from user_data_backups where week < current_date - 35;
  delete from buddy_attempts where at < now() - interval '1 day';
$$;
revoke execute on function public.weekly_backup() from public, anon, authenticated;

drop function if exists public.restore_backup(date, bigint);
drop function if exists public.export_my_data();
drop function if exists public.delete_my_data(text);
drop function if exists public.ai_quota_release(uuid, date);
drop function if exists public.ai_quota_reserve(uuid, date, int, boolean);
drop function if exists public.safety_my_state();
drop function if exists public.safety_confirm_profile(bigint, int, text);
drop function if exists public.safety_report_warning(uuid, text[], text, timestamptz);
drop function if exists public.azm_bump_safety(uuid);
drop function if exists public.sync_put(bigint, int, jsonb, text);
drop function if exists public.sync_get();
drop function if exists public.azm_lock_account(uuid);
drop function if exists public.azm_keep_warnings(jsonb, jsonb);
drop function if exists public.azm_union_warnings(jsonb, jsonb);
drop table if exists public.safety_warning_overflow;
drop table if exists public.safety_warnings;
drop table if exists public.safety_state;
drop table if exists public.deletion_log;
alter table public.user_data_backups drop column if exists revision;
alter table public.user_data_backups drop column if exists epoch;
alter table public.user_data drop constraint if exists user_data_size_limit;
alter table public.user_data drop column if exists device;
alter table public.user_data drop column if exists epoch;
alter table public.user_data drop column if exists revision;
-- wörtlich aus supabase/setup.sql (direktes Schreiben der eigenen Zeile, gesperrte Konten ausgenommen)
drop policy if exists "own data insert" on public.user_data;
create policy "own data insert" on public.user_data for insert
  with check (auth.uid() = user_id and not exists (select 1 from public.profiles p where p.id = auth.uid() and p.blocked));
drop policy if exists "own data update" on public.user_data;
create policy "own data update" on public.user_data for update
  using (auth.uid() = user_id and not exists (select 1 from public.profiles p where p.id = auth.uid() and p.blocked));
grant select, insert, update on public.user_data to authenticated;
commit;
notify pgrst, 'reload schema';
