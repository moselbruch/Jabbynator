-- Jabbynator: Sicherheits-Update, KI-Übersicht für Admins und automatische Sicherung.
-- Einmal komplett im Supabase SQL Editor ausführen (Run). Kann gefahrlos mehrfach ausgeführt werden.
-- Voraussetzung: setup.sql, buddies.sql und reminders.sql wurden schon ausgeführt.

-- 1) Hilfsfunktion: ist der angemeldete Nutzer aktiv (nicht gesperrt)?
create or replace function public.is_active() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from profiles where id = auth.uid() and not blocked);
$$;
grant execute on function public.is_active() to authenticated;

-- 2) Gesperrte Nutzer dürfen auch Buddy-Daten, Nachrichten, Push und Fotos nicht mehr nutzen.
drop policy if exists "share own or buddy" on public.buddy_shares;
create policy "share own or buddy" on public.buddy_shares for select using (
  public.is_active() and (auth.uid() = user_id or exists (select 1 from public.buddies b where b.user_id = auth.uid() and b.buddy_id = buddy_shares.user_id)));
drop policy if exists "share insert own" on public.buddy_shares;
create policy "share insert own" on public.buddy_shares for insert with check (public.is_active() and auth.uid() = user_id);
drop policy if exists "share update own" on public.buddy_shares;
create policy "share update own" on public.buddy_shares for update using (public.is_active() and auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "msg send" on public.buddy_messages;
create policy "msg send" on public.buddy_messages for insert with check (
  public.is_active() and auth.uid() = from_id and exists (select 1 from public.buddies b where b.user_id = auth.uid() and b.buddy_id = to_id));
-- Empfänger darf nur „gelesen“ setzen, sonst nichts ändern
revoke update on public.buddy_messages from authenticated;
grant update (read_at) on public.buddy_messages to authenticated;

drop policy if exists "own subs" on public.push_subscriptions;
create policy "own subs" on public.push_subscriptions for all using (public.is_active() and auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "progress photos read own" on storage.objects;
create policy "progress photos read own" on storage.objects for select to authenticated
  using (bucket_id = 'progress-photos' and (storage.foldername(name))[1] = auth.uid()::text and public.is_active());
drop policy if exists "progress photos insert own" on storage.objects;
create policy "progress photos insert own" on storage.objects for insert to authenticated
  with check (bucket_id = 'progress-photos' and (storage.foldername(name))[1] = auth.uid()::text and public.is_active());

-- 3) Server-Funktionen nicht für nicht angemeldete Besucher freigeben
revoke execute on function public.my_buddy_code(boolean), public.accept_buddy(text), public.remove_buddy(uuid),
  public.my_buddies(), public.my_buddy_messages(), public.create_invite(), public.list_users(), public.set_blocked(uuid, boolean)
  from public, anon;
grant execute on function public.my_buddy_code(boolean), public.accept_buddy(text), public.remove_buddy(uuid),
  public.my_buddies(), public.my_buddy_messages(), public.create_invite(), public.list_users(), public.set_blocked(uuid, boolean)
  to authenticated;

-- Buddy-Code einlösen: höchstens 10 Fehlversuche pro Stunde (gegen Durchprobieren)
create table if not exists public.buddy_attempts (
  user_id uuid not null references auth.users on delete cascade,
  at timestamptz not null default now()
);
alter table public.buddy_attempts enable row level security;
create or replace function public.accept_buddy(buddy_code text) returns text
language plpgsql security definer set search_path = public as $$
declare o uuid; n text; tries int;
begin
  if not public.is_active() then raise exception 'not logged in'; end if;
  select count(*) into tries from buddy_attempts where user_id = auth.uid() and at > now() - interval '1 hour';
  if tries >= 10 then raise exception 'too many attempts'; end if;
  select owner into o from buddy_codes where code = upper(trim(buddy_code));
  if o is null then insert into buddy_attempts (user_id) values (auth.uid()); raise exception 'invalid code'; end if;
  if o = auth.uid() then raise exception 'own code'; end if;
  insert into buddies (user_id, buddy_id) values (auth.uid(), o), (o, auth.uid()) on conflict do nothing;
  select name into n from profiles where id = o;
  return coalesce(n, 'Buddy');
end $$;
revoke execute on function public.accept_buddy(text) from public, anon;
grant execute on function public.accept_buddy(text) to authenticated;

-- 4) KI-Nutzung für Admins: Anfragen pro Nutzer (heute, 7 Tage, 30 Tage)
create or replace function public.admin_ai_usage()
returns table (name text, email text, today int, week int, month int)
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from profiles where id = auth.uid() and is_admin) then raise exception 'Nur für Admins'; end if;
  return query
    select p.name, p.email,
      coalesce(sum(u.count) filter (where u.day = current_date), 0)::int,
      coalesce(sum(u.count) filter (where u.day > current_date - 7), 0)::int,
      coalesce(sum(u.count) filter (where u.day > current_date - 30), 0)::int
    from profiles p left join ai_usage u on u.user_id = p.id
    group by p.id, p.name, p.email
    order by 5 desc, p.name;
end $$;
revoke execute on function public.admin_ai_usage() from public, anon;
grant execute on function public.admin_ai_usage() to authenticated;

-- 5) Automatische Sicherung: jeden Sonntag 03:00 (UTC) eine Kopie aller Nutzerdaten, die letzten 5 Wochen bleiben.
create table if not exists public.user_data_backups (
  user_id uuid not null references auth.users on delete cascade,
  week date not null,
  data jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, week)
);
alter table public.user_data_backups enable row level security;
drop policy if exists "own backups" on public.user_data_backups;
create policy "own backups" on public.user_data_backups for select using (public.is_active() and auth.uid() = user_id);
grant select on public.user_data_backups to authenticated;
grant all on public.user_data_backups, public.buddy_attempts to service_role;

create or replace function public.weekly_backup() returns void
language sql security definer set search_path = public as $$
  insert into user_data_backups (user_id, week, data)
    select user_id, current_date, data from user_data
  on conflict (user_id, week) do update set data = excluded.data, created_at = now();
  delete from user_data_backups where week < current_date - 35;
  delete from buddy_attempts where at < now() - interval '1 day';
$$;
revoke execute on function public.weekly_backup() from public, anon, authenticated;

select cron.unschedule('jabby-backup') where exists (select 1 from cron.job where jobname = 'jabby-backup');
select cron.schedule('jabby-backup', '0 3 * * 0', $$ select public.weekly_backup(); $$);
select public.weekly_backup(); -- erste Sicherung sofort

notify pgrst, 'reload schema';
