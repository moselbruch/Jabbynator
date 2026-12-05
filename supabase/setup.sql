-- Jabbynator: Datenbank einrichten.
-- Einmal komplett im Supabase SQL Editor ausführen (Run).

-- Profile: eins pro Konto. Das erste Konto wird automatisch Admin.
create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  name text,
  email text,
  is_admin boolean not null default false,
  blocked boolean not null default false,
  created_at timestamptz not null default now()
);

-- Einladungen: nur wer einen gültigen Code hat, kann ein Konto anlegen.
create table if not exists public.invites (
  code text primary key,
  created_by uuid references auth.users on delete set null,
  used_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  used_at timestamptz
);

-- Trainingsdaten: ein Dokument pro Nutzer.
create table if not exists public.user_data (
  user_id uuid primary key references auth.users on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.invites enable row level security;
alter table public.user_data enable row level security;

-- Jeder sieht nur sein eigenes Profil und seine eigenen Daten.
drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles for select using (auth.uid() = id);

drop policy if exists "own data read" on public.user_data;
create policy "own data read" on public.user_data for select
  using (auth.uid() = user_id and not exists (select 1 from public.profiles p where p.id = auth.uid() and p.blocked));
drop policy if exists "own data insert" on public.user_data;
create policy "own data insert" on public.user_data for insert
  with check (auth.uid() = user_id and not exists (select 1 from public.profiles p where p.id = auth.uid() and p.blocked));
drop policy if exists "own data update" on public.user_data;
create policy "own data update" on public.user_data for update
  using (auth.uid() = user_id and not exists (select 1 from public.profiles p where p.id = auth.uid() and p.blocked));
-- invites: kein direkter Zugriff, nur über die Funktionen unten.

-- Neues Konto: Einladung prüfen und Profil anlegen.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  first_user boolean;
  inv text := new.raw_user_meta_data ->> 'invite';
begin
  select not exists (select 1 from public.profiles) into first_user;
  if not first_user then
    update public.invites set used_by = new.id, used_at = now()
      where code = inv and used_by is null;
    if not found then
      raise exception 'Einladung ungültig oder schon benutzt';
    end if;
  end if;
  insert into public.profiles (id, name, email, is_admin)
    values (new.id, coalesce(new.raw_user_meta_data ->> 'name', ''), new.email, first_user);
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Admin: Einladungscode erzeugen.
create or replace function public.create_invite() returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if not exists (select 1 from profiles where id = auth.uid() and is_admin) then
    raise exception 'Nur für Admins';
  end if;
  c := substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
  insert into invites (code, created_by) values (c, auth.uid());
  return c;
end $$;

-- Admin: Nutzerliste (ohne Trainingsdaten).
create or replace function public.list_users()
returns table (id uuid, name text, email text, is_admin boolean, blocked boolean, created_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from profiles where profiles.id = auth.uid() and profiles.is_admin) then
    raise exception 'Nur für Admins';
  end if;
  return query select p.id, p.name, p.email, p.is_admin, p.blocked, p.created_at from profiles p order by p.created_at;
end $$;

-- Admin: Zugang sperren oder freigeben.
create or replace function public.set_blocked(target uuid, value boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from profiles where id = auth.uid() and is_admin) then
    raise exception 'Nur für Admins';
  end if;
  if target = auth.uid() then raise exception 'Du kannst dich nicht selbst sperren'; end if;
  update profiles set blocked = value where id = target;
end $$;

revoke all on function public.create_invite() from anon;
revoke all on function public.list_users() from anon;
revoke all on function public.set_blocked(uuid, boolean) from anon;
grant execute on function public.create_invite() to authenticated;
grant execute on function public.list_users() to authenticated;
grant execute on function public.set_blocked(uuid, boolean) to authenticated;

-- Tabellenrechte für angemeldete Nutzer (die Zeilen-Regeln oben schränken weiter ein).
grant usage on schema public to authenticated;
grant select, insert, update on public.user_data to authenticated;
grant select on public.profiles to authenticated;

-- KI-Nutzung pro Tag (für das Tageslimit; nur die Edge Function schreibt hier).
create table if not exists public.ai_usage (
  user_id uuid references auth.users on delete cascade,
  day date not null,
  count int not null default 0,
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;

-- Fortschrittsfotos: siehe photos.sql

-- Zugriff für die Edge Functions (Server). Neue Supabase-Projekte vergeben diese Rechte nicht immer automatisch.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
notify pgrst, 'reload schema';
