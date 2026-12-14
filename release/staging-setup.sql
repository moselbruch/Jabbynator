-- AZM 2.0 Beta – Einrichtung NUR für das Supabase-STAGING-Projekt der internen Testversion. NIE im Produktivprojekt ausführen.
--
-- Voraussetzung: Staging hat die vollständige Kette eingespielt (Altskripte A1–A6, Migrationen M1–M4, 20261217_release,
-- 20261218_beta, Katalog K; Reihenfolge AZM_N2_ROLLOUT_RUNBOOK.md §2).
--
-- Sicherung gegen das falsche Projekt (einfach und dauerhaft):
--  1. Beim ERSTEN Lauf: im Supabase-Dashboard oben links prüfen, dass das STAGING-Projekt geöffnet ist. Dann in Zeile
--     „BESTAETIGUNG“ unten 'NEIN' durch den Namen dieses Staging-Projekts ersetzen (z. B. 'azm-staging') und ausführen.
--     Das Skript legt dann die Markierungstabelle public.azm_environment (name = dieser Projektname, kind = 'staging') an.
--  2. Jeder weitere Lauf (Zeile wieder 'NEIN' oder derselbe Name) prüft nur noch die Markierung. Ohne Markierung bricht
--     das Skript ab, ebenso bei abweichendem Namen oder wenn die Datenbank mehr als 50 Konten hat (Hinweis auf Produktion).
--  Alles läuft in EINER Transaktion: Ein Abbruch ändert nichts (SQL Editor und psql mit/ohne ON_ERROR_STOP).
--
-- Gesetzte Staging-Schalter:
--  * azm_server_flags.plan_commit_allow_simulated_catalog = true: plan_commit nimmt Pläne mit simulierten Übungs-IDs
--    („sim.<id>“) an (Testbetrieb; echte Übungen bleiben Entwurf, allowed = false). Folge: azm_rollout_check meldet
--    server_flags_off = false – auf Staging erwartet, in Produktion ein Fehler.
--
-- Zusätzlich (nicht per SQL, sondern als Secrets der Edge Functions im Staging-Projekt):
--   supabase secrets set --project-ref <STAGING-REF> AZM_AI_TRANSPORT=simulated AI_COACH_SERVER_ENABLED=true
--   NICHT setzen: ANTHROPIC_API_KEY, AI_COACH_REAL_TRANSPORT (mit AZM_AI_TRANSPORT=simulated ist kein Schlüssel nötig).
--
-- Rückgängig (Staging): delete from public.azm_server_flags where flag = 'plan_commit_allow_simulated_catalog';
--                       (die Markierung public.azm_environment darf bleiben)

begin;

select set_config('azm.staging_bestaetigt', 'NEIN', true); -- BESTAETIGUNG: beim ersten Lauf 'NEIN' → Name des Staging-Projekts

create table if not exists public.azm_environment (
  id boolean primary key default true check (id),
  kind text not null check (kind = 'staging'),
  name text not null check (length(name) between 3 and 80),
  marked_at timestamptz not null default now()
);
alter table public.azm_environment enable row level security;
revoke all on public.azm_environment from public, anon, authenticated;
grant select on public.azm_environment to service_role;

do $$
declare
  confirmed text := nullif(btrim(coalesce(current_setting('azm.staging_bestaetigt', true), '')), '');
  marker text := (select name from public.azm_environment where id);
  users int := 0;
begin
  if confirmed = 'NEIN' then confirmed := null; end if;
  if to_regclass('auth.users') is not null then execute 'select count(*) from auth.users' into users; end if;
  if users > 50 then
    raise exception 'ABBRUCH: % Konten – das sieht nach Produktion aus. staging-setup.sql nur im Staging-Projekt ausführen.', users;
  end if;
  if marker is null and confirmed is null then
    raise exception 'ABBRUCH: Datenbank ist nicht als Staging markiert. Projektnamen im Dashboard prüfen und in der Zeile BESTAETIGUNG eintragen.';
  end if;
  if marker is not null and confirmed is not null and confirmed <> marker then
    raise exception 'ABBRUCH: Markierung „%“ passt nicht zum bestätigten Namen „%“.', marker, confirmed;
  end if;
  if marker is null then
    insert into public.azm_environment (kind, name) values ('staging', confirmed);
    raise notice 'Datenbank als Staging markiert: %', confirmed;
  end if;
end $$;

-- Testkatalog-Schalter (nur Staging; siehe 20261215_n1_server.sql)
insert into public.azm_server_flags (flag, enabled, updated_at) values ('plan_commit_allow_simulated_catalog', true, now())
  on conflict (flag) do update set enabled = true, updated_at = now();

commit;

-- Kontrolle (optional): select * from public.azm_environment; select * from public.azm_server_flags;
