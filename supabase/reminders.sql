-- Push-Erinnerungen (Supplemente, Trainingstag). Einmal im SQL Editor ausführen.
-- Voraussetzung: buddies.sql wurde schon ausgeführt und die Function "reminders" ist angelegt
-- (dort "Verify JWT" bzw. "Enforce JWT verification" AUSSCHALTEN; geschützt wird sie über das cron_secret).

create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists public.reminder_log (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  kind text not null,
  primary key (user_id, day, kind)
);
alter table public.reminder_log enable row level security;
grant all on public.reminder_log to service_role;

insert into public.app_secrets (key, value)
values ('cron_secret', encode(extensions.gen_random_bytes(24), 'hex'))
on conflict (key) do nothing;

-- Alle 15 Minuten die Function aufrufen
select cron.unschedule('jabby-reminders') where exists (select 1 from cron.job where jobname = 'jabby-reminders');
select cron.schedule(
  'jabby-reminders',
  '*/15 * * * *',
  $$
  select net.http_post(
    url := 'https://cfhonrfvwswotgcniots.supabase.co/functions/v1/reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select value from public.app_secrets where key = 'cron_secret')),
    body := '{}'::jsonb
  );
  $$
);
