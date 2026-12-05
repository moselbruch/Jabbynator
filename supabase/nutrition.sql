-- Jabbynator Ernährung: einmal im Supabase SQL Editor ausführen.
create table if not exists public.ai_usage (
  user_id uuid references auth.users on delete cascade,
  day date not null,
  count int not null default 0,
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;
