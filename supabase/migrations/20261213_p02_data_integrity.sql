-- AZM 2.0 P0.2 – Datenintegrität, Serverautorität und Privacy (ENTWURF, nicht produktiv ausgeführt).
-- Voraussetzung: setup.sql, buddies.sql, reminders.sql, update-security-backup.sql.
-- Idempotent ausführbar. Spezifikation: audit/AZM_P0_2_DATA_INTEGRITY_SPEC.md.
--
-- Grundsätze
--  * Kein direktes Schreiben der Nutzerdaten mehr durch den Client: nur über sync_put (Compare-and-Swap auf revision,
--    Zeilensperre, Größenlimit, Löschepoche). Ersetzt das bisherige Last-write-wins-upsert.
--  * Sicherheitsrelevante Angaben liegen NICHT im Nutzerdokument, sondern in eigenen, append-only Tabellen mit
--    Serverzeit und Serverrevision. Gespeichert werden nur Codes, Zeitpunkte und ein Profil-Fingerabdruck (sha256),
--    keine Antworten, keine Freitexte. Keine Auflösung, keine Löschung einzelner Warnungen durch den Client.
--  * Kontotrennung: jede Funktion arbeitet ausschließlich mit auth.uid(); keine Nutzer-ID als Parameter
--    (Ausnahme: Kontingentfunktionen, nur für service_role).
--  * Gesperrte Konten (is_active() = false) können nichts lesen oder schreiben.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1) Revision und Löschepoche am Nutzerdokument
-- ---------------------------------------------------------------------------------------------------------------------
alter table public.user_data add column if not exists revision bigint not null default 0;
alter table public.user_data add column if not exists epoch int not null default 0;
alter table public.user_data add column if not exists device text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'user_data_size_limit') then
    alter table public.user_data add constraint user_data_size_limit check (octet_length(data::text) <= 4000000) not valid;
  end if;
end $$;

-- Direktes Einfügen/Ändern durch Clients entfällt (nur noch über sync_put). Lesen der eigenen Zeile bleibt.
revoke insert, update, delete on public.user_data from authenticated, anon;
drop policy if exists "own data insert" on public.user_data;
drop policy if exists "own data update" on public.user_data;

-- Löschprotokoll (Tombstones): verhindert, dass ein veraltetes Gerät gelöschte Daten wiederherstellt.
create table if not exists public.deletion_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  scope text not null check (scope in ('training', 'all')),
  epoch int not null,
  at timestamptz not null default now()
);
alter table public.deletion_log enable row level security;
drop policy if exists "own deletions" on public.deletion_log;
create policy "own deletions" on public.deletion_log for select using (public.is_active() and auth.uid() = user_id);
grant select on public.deletion_log to authenticated;

-- Sicherungen merken sich die Epoche; nach einer Löschung sind ältere Sicherungen nicht wiederherstellbar.
alter table public.user_data_backups add column if not exists epoch int not null default 0;
alter table public.user_data_backups add column if not exists revision bigint not null default 0;

-- Vereinigung der Alt-Warnungsliste (state.safetyWarnings) zweier Stände: nie verlieren, nie auflösen.
-- Einträge werden über ihren kanonischen JSON-Text dedupliziert (Reihenfolge: zuerst vorhandene, dann neue).
create or replace function public.azm_union_warnings(a jsonb, b jsonb) returns jsonb
language sql immutable as $$
  select coalesce(jsonb_agg(x order by ord), '[]'::jsonb) from (
    select distinct on (x::text) x, ord from (
      select e as x, 1 * 100000000 + n as ord from jsonb_array_elements(case when jsonb_typeof(a) = 'array' then a when a is null or a = 'null'::jsonb then '[]'::jsonb else jsonb_build_array(a) end) with ordinality t(e, n)
      union all
      select e, 2 * 100000000 + n from jsonb_array_elements(case when jsonb_typeof(b) = 'array' then b when b is null or b = 'null'::jsonb then '[]'::jsonb else jsonb_build_array(b) end) with ordinality t(e, n)
    ) u order by x::text, ord
  ) d;
$$;

-- Dokument mit erhaltenen Alt-Warnungen (Server erzwingt: eine neue Version entfernt nie gespeicherte Warnungen).
create or replace function public.azm_keep_warnings(old_doc jsonb, new_doc jsonb) returns jsonb
language sql immutable as $$
  select case
    when old_doc is null or not (old_doc ? 'safetyWarnings') then new_doc
    else jsonb_set(new_doc, '{safetyWarnings}', public.azm_union_warnings(old_doc -> 'safetyWarnings', new_doc -> 'safetyWarnings'), true)
  end;
$$;

-- Serialisierung je Konto (Transaktions-Advisory-Lock): Sync, Löschen und Wiederherstellen laufen nie verschränkt,
-- auch wenn noch keine Zeile existiert (sonst könnte ein paralleles Erstanlegen eine Löschung überholen).
create or replace function public.azm_lock_account(uid uuid) returns void
language sql as $$ select pg_advisory_xact_lock(7231, hashtext(uid::text)) $$;
revoke execute on function public.azm_lock_account(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2) Synchronisierung: lesen und Compare-and-Swap
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public.sync_get() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r record;
begin
  if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  select data, revision, epoch, updated_at into r from user_data where user_id = auth.uid();
  if not found then return jsonb_build_object('exists', false, 'revision', 0, 'epoch', coalesce((select max(epoch) from deletion_log where user_id = auth.uid()), 0)); end if;
  return jsonb_build_object('exists', true, 'data', r.data, 'revision', r.revision, 'epoch', r.epoch, 'updatedAt', r.updated_at);
end $$;

-- Ergebnis: {ok:true, revision} | {ok:false, code:'CONFLICT', revision, epoch, data} | {ok:false, code:'EPOCH_MISMATCH', epoch}
--           | {ok:false, code:'DATA_TOO_LARGE'|'DATA_INVALID'}
create or replace function public.sync_put(p_base_revision bigint, p_epoch int, p_data jsonb, p_device text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r record; uid uuid := auth.uid(); last_epoch int;
begin
  if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then return jsonb_build_object('ok', false, 'code', 'DATA_INVALID'); end if;
  if octet_length(p_data::text) > 4000000 then return jsonb_build_object('ok', false, 'code', 'DATA_TOO_LARGE'); end if;
  if p_base_revision is null or p_base_revision < 0 or p_epoch is null then return jsonb_build_object('ok', false, 'code', 'DATA_INVALID'); end if;
  perform public.azm_lock_account(uid);
  select data, revision, epoch into r from user_data where user_id = uid for update;
  if not found then
    last_epoch := coalesce((select max(epoch) from deletion_log where user_id = uid), 0);
    if p_epoch <> last_epoch then return jsonb_build_object('ok', false, 'code', 'EPOCH_MISMATCH', 'epoch', last_epoch); end if;
    if p_base_revision <> 0 then return jsonb_build_object('ok', false, 'code', 'CONFLICT', 'revision', 0, 'epoch', last_epoch, 'data', null); end if;
    begin
      insert into user_data (user_id, data, revision, epoch, device, updated_at) values (uid, p_data, 1, last_epoch, left(p_device, 64), now());
    exception when unique_violation then
      -- paralleles Erstanlegen: anderer Aufruf war schneller → Konflikt statt Überschreiben
      select data, revision, epoch into r from user_data where user_id = uid;
      return jsonb_build_object('ok', false, 'code', 'CONFLICT', 'revision', r.revision, 'epoch', r.epoch, 'data', r.data);
    end;
    return jsonb_build_object('ok', true, 'revision', 1, 'epoch', last_epoch);
  end if;
  if p_epoch <> r.epoch then return jsonb_build_object('ok', false, 'code', 'EPOCH_MISMATCH', 'epoch', r.epoch); end if;
  if p_base_revision <> r.revision then
    return jsonb_build_object('ok', false, 'code', 'CONFLICT', 'revision', r.revision, 'epoch', r.epoch, 'data', r.data);
  end if;
  update user_data set data = public.azm_keep_warnings(r.data, p_data), revision = r.revision + 1, device = left(p_device, 64), updated_at = now()
    where user_id = uid;
  return jsonb_build_object('ok', true, 'revision', r.revision + 1, 'epoch', r.epoch);
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3) Serverautorität für Safety: Zustand, Profilbestätigung (nur Fingerabdruck), Warnungen (append-only)
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.safety_state (
  user_id uuid primary key references auth.users on delete cascade,
  revision bigint not null default 0,            -- Serverrevision aller Safety-Änderungen dieses Kontos
  profile_revision int,                          -- lokale Profilrevision zum Zeitpunkt der Bestätigung
  profile_digest text check (profile_digest is null or profile_digest ~ '^[0-9a-f]{64}$'),
  confirmed_at timestamptz,                      -- Serverzeit der Bestätigung (user_confirmed, keine Freigabe)
  updated_at timestamptz not null default now()
);
alter table public.safety_state enable row level security;
drop policy if exists "own safety state" on public.safety_state;
create policy "own safety state" on public.safety_state for select using (public.is_active() and auth.uid() = user_id);
grant select on public.safety_state to authenticated;

create table if not exists public.safety_warnings (
  id uuid primary key,                           -- Ereignis-ID des Clients (idempotent)
  user_id uuid not null references auth.users on delete cascade,
  reason_codes text[] not null check (cardinality(reason_codes) between 1 and 4
    and reason_codes <@ array['EMERGENCY_REPORTED', 'URGENT_REPORTED', 'ACUTE_STOP', 'SAFETY_CHANGED']::text[]),
  source text not null check (source in ('training_check', 'nutrition_check', 'voluntary')),
  reported_at timestamptz not null,
  received_at timestamptz not null default now(),
  server_revision bigint not null,
  state text not null default 'unresolved' check (state = 'unresolved')  -- keine Auflösung in P0.2
);
create index if not exists safety_warnings_user on public.safety_warnings (user_id, received_at);
alter table public.safety_warnings enable row level security;
drop policy if exists "own warnings" on public.safety_warnings;
create policy "own warnings" on public.safety_warnings for select using (public.is_active() and auth.uid() = user_id);
grant select on public.safety_warnings to authenticated;
revoke insert, update, delete on public.safety_warnings, public.safety_state from authenticated, anon;

-- Überlauf: ab 500 Einzelwarnungen werden weitere zusammengefasst (Codes vereinigt, Anzahl), nie verworfen.
create table if not exists public.safety_warning_overflow (
  user_id uuid primary key references auth.users on delete cascade,
  reason_codes text[] not null default '{}',
  count int not null default 0,
  last_received_at timestamptz
);
alter table public.safety_warning_overflow enable row level security;
drop policy if exists "own overflow" on public.safety_warning_overflow;
create policy "own overflow" on public.safety_warning_overflow for select using (public.is_active() and auth.uid() = user_id);
grant select on public.safety_warning_overflow to authenticated;

create or replace function public.azm_bump_safety(uid uuid) returns bigint
language plpgsql security definer set search_path = public as $$
declare rev bigint;
begin
  insert into safety_state (user_id, revision, updated_at) values (uid, 1, now())
    on conflict (user_id) do update set revision = safety_state.revision + 1, updated_at = now()
    returning revision into rev;
  return rev;
end $$;
revoke execute on function public.azm_bump_safety(uuid) from public, anon, authenticated;

-- Warnung melden (idempotent). {ok:true, duplicate, serverRevision} | {ok:false, code:'ID_CONFLICT'|'INVALID'}
create or replace function public.safety_report_warning(p_id uuid, p_codes text[], p_source text, p_reported_at timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); ex record; rev bigint; n int; codes text[];
begin
  if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  if p_id is null or p_codes is null or p_source is null or p_reported_at is null then return jsonb_build_object('ok', false, 'code', 'INVALID'); end if;
  select array_agg(distinct c order by c) into codes from unnest(p_codes) c;
  if codes is null or cardinality(codes) = 0 or not (codes <@ array['EMERGENCY_REPORTED', 'URGENT_REPORTED', 'ACUTE_STOP', 'SAFETY_CHANGED']::text[])
     or p_source not in ('training_check', 'nutrition_check', 'voluntary') or p_reported_at > now() + interval '5 minutes' then
    return jsonb_build_object('ok', false, 'code', 'INVALID');
  end if;
  -- Serialisierung je Konto (Zeilensperre auf dem Safety-Zustand); Revision steigt nur bei echter Neuaufnahme.
  insert into safety_state (user_id, revision) values (uid, 0) on conflict (user_id) do nothing;
  perform 1 from safety_state where user_id = uid for update;
  select * into ex from safety_warnings where id = p_id;
  if found then
    if ex.user_id <> uid or ex.reason_codes <> codes or ex.source <> p_source then return jsonb_build_object('ok', false, 'code', 'ID_CONFLICT'); end if;
    return jsonb_build_object('ok', true, 'duplicate', true, 'serverRevision', ex.server_revision);
  end if;
  rev := public.azm_bump_safety(uid);
  select count(*) into n from safety_warnings where user_id = uid;
  if n >= 500 then
    insert into safety_warning_overflow (user_id, reason_codes, count, last_received_at) values (uid, codes, 1, now())
      on conflict (user_id) do update set reason_codes = (select array_agg(distinct c order by c) from unnest(safety_warning_overflow.reason_codes || codes) c),
        count = safety_warning_overflow.count + 1, last_received_at = now();
    return jsonb_build_object('ok', true, 'duplicate', false, 'collapsed', true, 'serverRevision', rev);
  end if;
  insert into safety_warnings (id, user_id, reason_codes, source, reported_at, server_revision) values (p_id, uid, codes, p_source, p_reported_at, rev);
  return jsonb_build_object('ok', true, 'duplicate', false, 'serverRevision', rev);
end $$;

-- Profilbestätigung (Serverautorität für user_confirmed; Fingerabdruck optional und standardmäßig NICHT gesendet,
-- Datenschutzentscheidung offen; Compare-and-Swap auf safety_state.revision).
-- {ok:true, revision, confirmedAt} | {ok:false, code:'CONFLICT', revision} | {ok:false, code:'INVALID'}
create or replace function public.safety_confirm_profile(p_base_revision bigint, p_profile_revision int, p_digest text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); cur bigint; rev bigint; t timestamptz := now();
begin
  if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  if (p_digest is not null and p_digest !~ '^[0-9a-f]{64}$') or p_profile_revision is null or p_profile_revision < 1 or p_base_revision is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID');
  end if;
  insert into safety_state (user_id, revision) values (uid, 0) on conflict (user_id) do nothing;
  select revision into cur from safety_state where user_id = uid for update;
  if cur <> p_base_revision then return jsonb_build_object('ok', false, 'code', 'CONFLICT', 'revision', cur); end if;
  update safety_state set revision = cur + 1, profile_revision = p_profile_revision, profile_digest = p_digest, confirmed_at = t, updated_at = t
    where user_id = uid returning revision into rev;
  return jsonb_build_object('ok', true, 'revision', rev, 'confirmedAt', t);
end $$;

-- Aktuelle Safety-Lage dieses Kontos (für andere Geräte): Revision, Bestätigung, ungelöste Warnungen, Überlauf.
create or replace function public.safety_my_state() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  return jsonb_build_object(
    'revision', coalesce((select revision from safety_state where user_id = uid), 0),
    'profileRevision', (select profile_revision from safety_state where user_id = uid),
    'profileDigest', (select profile_digest from safety_state where user_id = uid),
    'confirmedAt', (select confirmed_at from safety_state where user_id = uid),
    'warnings', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'reasonCodes', reason_codes, 'source', source, 'reportedAt', reported_at,
      'receivedAt', received_at, 'serverRevision', server_revision, 'state', state) order by received_at, id) from safety_warnings where user_id = uid), '[]'::jsonb),
    'overflow', (select jsonb_build_object('reasonCodes', reason_codes, 'count', count) from safety_warning_overflow where user_id = uid));
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4) KI-Kontingent atomar (nur Edge Functions / service_role)
-- ---------------------------------------------------------------------------------------------------------------------
-- Reserviert genau eine Anfrage, wenn unter dem Limit (Admins ohne Limit). Atomar: ein einziges UPSERT mit Bedingung.
create or replace function public.ai_quota_reserve(p_user uuid, p_day date, p_limit int, p_admin boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c int;
begin
  insert into ai_usage (user_id, day, count) values (p_user, p_day, 1)
    on conflict (user_id, day) do update set count = ai_usage.count + 1
    where p_admin or ai_usage.count < p_limit
    returning count into c;
  if c is null then return jsonb_build_object('ok', false, 'count', (select count from ai_usage where user_id = p_user and day = p_day)); end if;
  if not p_admin and c > p_limit then
    update ai_usage set count = count - 1 where user_id = p_user and day = p_day;  -- nur bei p_limit < 1
    return jsonb_build_object('ok', false, 'count', c - 1);
  end if;
  return jsonb_build_object('ok', true, 'count', c);
end $$;
-- Reservierung zurückgeben (fehlgeschlagene KI-Anfrage zählt nicht).
create or replace function public.ai_quota_release(p_user uuid, p_day date) returns jsonb
language sql security definer set search_path = public as $$
  update ai_usage set count = greatest(count - 1, 0) where user_id = p_user and day = p_day returning jsonb_build_object('ok', true, 'count', count);
$$;
revoke execute on function public.ai_quota_reserve(uuid, date, int, boolean), public.ai_quota_release(uuid, date) from public, anon, authenticated;
grant execute on function public.ai_quota_reserve(uuid, date, int, boolean), public.ai_quota_release(uuid, date) to service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- 5) Löschung, Export, Wiederherstellung
-- ---------------------------------------------------------------------------------------------------------------------
-- scope 'training': Nutzerdokument (leer, neue Epoche) + Sicherungen. 'all': zusätzlich Safety-Daten des Kontos.
-- Fotos (Storage) und Buddy-Daten werden hier NICHT gelöscht (eigener Weg, offen: Register).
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

-- Sicherung wiederherstellen: nur gleiche Epoche, Compare-and-Swap, Alt-Warnungen werden vereinigt (nie verloren).
-- Safety-Tabellen sind nie Teil einer Sicherung und werden daher nie auf einen älteren Stand zurückgesetzt.
create or replace function public.restore_backup(p_week date, p_base_revision bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); b record; r record;
begin
  if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  perform public.azm_lock_account(uid);
  select data, epoch into b from user_data_backups where user_id = uid and week = p_week;
  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); end if;
  select data, revision, epoch into r from user_data where user_id = uid for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); end if;
  if b.epoch <> r.epoch then return jsonb_build_object('ok', false, 'code', 'BACKUP_PREDATES_DELETION'); end if;
  if r.revision <> p_base_revision then return jsonb_build_object('ok', false, 'code', 'CONFLICT', 'revision', r.revision); end if;
  update user_data set data = public.azm_keep_warnings(r.data, b.data), revision = r.revision + 1, updated_at = now(), device = 'restore' where user_id = uid;
  return jsonb_build_object('ok', true, 'revision', r.revision + 1);
end $$;

create or replace function public.weekly_backup() returns void
language sql security definer set search_path = public as $$
  insert into user_data_backups (user_id, week, data, epoch, revision)
    select user_id, current_date, data, epoch, revision from user_data
  on conflict (user_id, week) do update set data = excluded.data, epoch = excluded.epoch, revision = excluded.revision, created_at = now();
  delete from user_data_backups where week < current_date - 35;
  delete from buddy_attempts where at < now() - interval '1 day';
$$;
revoke execute on function public.weekly_backup() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 6) Rechte
-- ---------------------------------------------------------------------------------------------------------------------
revoke execute on function public.sync_get(), public.sync_put(bigint, int, jsonb, text), public.safety_report_warning(uuid, text[], text, timestamptz),
  public.safety_confirm_profile(bigint, int, text), public.safety_my_state(), public.delete_my_data(text), public.export_my_data(),
  public.restore_backup(date, bigint) from public, anon;
grant execute on function public.sync_get(), public.sync_put(bigint, int, jsonb, text), public.safety_report_warning(uuid, text[], text, timestamptz),
  public.safety_confirm_profile(bigint, int, text), public.safety_my_state(), public.delete_my_data(text), public.export_my_data(),
  public.restore_backup(date, bigint) to authenticated;
grant all on public.deletion_log, public.safety_state, public.safety_warnings, public.safety_warning_overflow to service_role;
notify pgrst, 'reload schema';
