-- Jabbynator Buddys: einmal im Supabase SQL Editor ausführen.
-- Buddys sehen nur die Trainings-Zusammenfassung (buddy_shares), nie Körpergewicht, Fotos oder Essen.

create table if not exists public.buddy_codes (
  code text primary key,
  owner uuid not null references auth.users on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists public.buddies (
  user_id uuid not null references auth.users on delete cascade,
  buddy_id uuid not null references auth.users on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, buddy_id)
);
create table if not exists public.buddy_shares (
  user_id uuid primary key references auth.users on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists public.buddy_messages (
  id bigint generated always as identity primary key,
  from_id uuid not null references auth.users on delete cascade,
  to_id uuid not null references auth.users on delete cascade,
  kind text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists buddy_messages_to on public.buddy_messages (to_id, created_at desc);

alter table public.buddy_codes enable row level security;
alter table public.buddies enable row level security;
alter table public.buddy_shares enable row level security;
alter table public.buddy_messages enable row level security;

drop policy if exists "own buddies" on public.buddies;
create policy "own buddies" on public.buddies for select using (auth.uid() = user_id);

drop policy if exists "share own or buddy" on public.buddy_shares;
create policy "share own or buddy" on public.buddy_shares for select using (
  auth.uid() = user_id or exists (select 1 from public.buddies b where b.user_id = auth.uid() and b.buddy_id = buddy_shares.user_id));
drop policy if exists "share insert own" on public.buddy_shares;
create policy "share insert own" on public.buddy_shares for insert with check (auth.uid() = user_id);
drop policy if exists "share update own" on public.buddy_shares;
create policy "share update own" on public.buddy_shares for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "msg read" on public.buddy_messages;
create policy "msg read" on public.buddy_messages for select using (auth.uid() in (from_id, to_id));
drop policy if exists "msg send" on public.buddy_messages;
create policy "msg send" on public.buddy_messages for insert with check (
  auth.uid() = from_id and exists (select 1 from public.buddies b where b.user_id = auth.uid() and b.buddy_id = to_id));
drop policy if exists "msg mark read" on public.buddy_messages;
create policy "msg mark read" on public.buddy_messages for update using (auth.uid() = to_id) with check (auth.uid() = to_id);

grant select on public.buddies to authenticated;
grant select, insert, update on public.buddy_shares to authenticated;
grant select, insert, update on public.buddy_messages to authenticated;

-- Eigenen Buddy-Code holen (bleibt gleich, bis man ihn neu erzeugt)
create or replace function public.my_buddy_code(renew boolean default false) returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if auth.uid() is null then raise exception 'not logged in'; end if;
  if renew then delete from buddy_codes where owner = auth.uid(); end if;
  select code into c from buddy_codes where owner = auth.uid() limit 1;
  if c is null then
    c := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
    insert into buddy_codes (code, owner) values (c, auth.uid());
  end if;
  return c;
end $$;

-- Code einlösen: verbindet beide Seiten, gibt den Namen des Buddys zurück
create or replace function public.accept_buddy(buddy_code text) returns text
language plpgsql security definer set search_path = public as $$
declare o uuid; n text;
begin
  if auth.uid() is null then raise exception 'not logged in'; end if;
  select owner into o from buddy_codes where code = upper(trim(buddy_code));
  if o is null then raise exception 'invalid code'; end if;
  if o = auth.uid() then raise exception 'own code'; end if;
  insert into buddies (user_id, buddy_id) values (auth.uid(), o), (o, auth.uid()) on conflict do nothing;
  select name into n from profiles where id = o;
  return coalesce(n, 'Buddy');
end $$;

create or replace function public.remove_buddy(other uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from buddies where (user_id = auth.uid() and buddy_id = other) or (user_id = other and buddy_id = auth.uid());
end $$;

-- Buddys mit Namen und Trainingsdaten
create or replace function public.my_buddies()
returns table (id uuid, name text, data jsonb, updated_at timestamptz)
language sql security definer set search_path = public as $$
  select b.buddy_id, p.name, s.data, s.updated_at
  from buddies b join profiles p on p.id = b.buddy_id
  left join buddy_shares s on s.user_id = b.buddy_id
  where b.user_id = auth.uid() and not coalesce(p.blocked, false)
  order by p.name;
$$;

-- Ungelesene Nachrichten mit Absendername
create or replace function public.my_buddy_messages()
returns table (id bigint, from_id uuid, from_name text, kind text, created_at timestamptz)
language sql security definer set search_path = public as $$
  select m.id, m.from_id, p.name, m.kind, m.created_at
  from buddy_messages m join profiles p on p.id = m.from_id
  where m.to_id = auth.uid() and m.read_at is null and m.created_at > now() - interval '3 days'
  order by m.created_at desc limit 20;
$$;

grant execute on function public.my_buddy_code(boolean), public.accept_buddy(text), public.remove_buddy(uuid),
  public.my_buddies(), public.my_buddy_messages() to authenticated;

-- Push-Benachrichtigungen
create table if not exists public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references auth.users on delete cascade,
  sub jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
drop policy if exists "own subs" on public.push_subscriptions;
create policy "own subs" on public.push_subscriptions for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, update, delete on public.push_subscriptions to authenticated;

-- Nur für den Server (keine Regeln = für App-Nutzer unsichtbar). Hier legt die Funktion "push" ihre Schlüssel ab.
create table if not exists public.app_secrets (
  key text primary key,
  value text not null
);
alter table public.app_secrets enable row level security;

notify pgrst, 'reload schema';

-- Zugriff für die Edge Functions (Server)
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
notify pgrst, 'reload schema';
