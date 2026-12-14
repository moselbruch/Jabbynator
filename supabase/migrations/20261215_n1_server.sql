-- AZM 2.0 N1 – technische Serverpunkte (ENTWURF, nicht produktiv ausgeführt). Rein additiv zu 20261214_p7_integration.sql.
-- Voraussetzung: 20261214_p7_integration.sql. Idempotent ausführbar (mehrfach einspielbar).
--
--  1) C-161: Bereinigung hängengebliebener KI-Reservierungen (nur Zustand reserved → released, Zählung zurück wie Storno).
--  2) Serverkatalog der Übungen (Spiegel der Exercise Database 2.0, erzeugt durch scripts/build-catalog-sql.mjs) und
--     Server-Schalter (Standard: alles aus).
--  3) Verbindliche serverseitige Planvalidierung VOR jeder Übernahme: plan_commit prüft Schema, Plausibilität, Größe und
--     jede Übungs-ID gegen den Serverkatalog (existiert, erlaubt) in derselben Transaktion; zusätzlich prüft ein Trigger
--     jede Zeile in training_plans. Ein ungeprüfter Plan kann über keinen Weg (Client-RPC, service_role, direkter Insert)
--     mehr gespeichert werden. CAS, Idempotenz und Safety-Nachprüfung von plan_commit unverändert.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1) C-161: hängengebliebene Reservierungen sicher bereinigen (nur service_role)
-- ---------------------------------------------------------------------------------------------------------------------
-- Überführt NUR Zeilen im Zustand reserved, deren letzte Änderung älter als p_older_than ist, nach released und zählt
-- ai_usage je Zeile genau einmal zurück (gleiche Semantik wie ai_quota_release_key). sent/committed/released bleiben
-- unberührt: Ein gesendeter Aufruf zählt immer. Mindestalter 1 Minute (Edge-Deadline 20 s); eine spät eintreffende
-- mark_sent-Anfrage einer bereinigten Reservierung erhält KEY_RELEASED und sendet nicht.
-- Nebenläufigkeit: gleiche Sperrreihenfolge wie ai_quota_reserve_key (ai_usage → ai_requests), aber ausschließlich mit
-- SKIP LOCKED – die Bereinigung wartet nie, kann daher an keinem Deadlock beteiligt sein und blockiert laufende
-- Reservierungen/Stornos/Markierungen nicht; gesperrte Zeilen werden beim nächsten Lauf erfasst. Nach dem Sperren wird
-- der Zustand erneut geprüft (die Zeile kann inzwischen gesendet/storniert worden sein).
-- Ergebnis: {ok:true, released, skippedLocked} | {ok:false, code:'INVALID'}. Idempotent (zweiter Lauf: released = 0).
create index if not exists ai_requests_reserved_age on public.ai_requests (updated_at) where state = 'reserved';

create or replace function public.ai_quota_cleanup_stale(p_older_than interval, p_max int default 1000) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cand record; r record; n int := 0; skipped int := 0; cutoff timestamptz;
begin
  if p_older_than is null or p_older_than < interval '1 minute' or p_max is null or p_max < 1 or p_max > 10000 then
    return jsonb_build_object('ok', false, 'code', 'INVALID');
  end if;
  cutoff := now() - p_older_than;
  for cand in
    select user_id, request_key, day from ai_requests where state = 'reserved' and updated_at < cutoff
     order by updated_at, user_id, request_key limit p_max
  loop
    perform 1 from ai_usage where user_id = cand.user_id and day = cand.day for update skip locked;
    if not found and exists (select 1 from ai_usage where user_id = cand.user_id and day = cand.day) then
      skipped := skipped + 1; continue;   -- Tageszeile gerade gesperrt (laufende Reservierung/Storno) → nächster Lauf
    end if;
    select state, updated_at into r from ai_requests where user_id = cand.user_id and request_key = cand.request_key for update skip locked;
    if not found then skipped := skipped + 1; continue; end if;
    if r.state <> 'reserved' or r.updated_at >= cutoff then continue; end if;   -- inzwischen gesendet/storniert/erneuert
    update ai_requests set state = 'released', outcome = 'STALE_RELEASED', updated_at = now()
     where user_id = cand.user_id and request_key = cand.request_key;
    update ai_usage set count = greatest(count - 1, 0) where user_id = cand.user_id and day = cand.day;
    n := n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'released', n, 'skippedLocked', skipped);
end $$;

revoke execute on function public.ai_quota_cleanup_stale(interval, int) from public, anon, authenticated;
grant execute on function public.ai_quota_cleanup_stale(interval, int) to service_role;

-- Optionaler Zeitplan (pg_cron). Standard AUS: nur wenn pg_cron installiert ist UND der Betreiber beim Einspielen
-- ausdrücklich „set azm.enable_quota_cleanup_cron = 'on'“ gesetzt hat. Lokal (ohne pg_cron) passiert nichts.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and coalesce(current_setting('azm.enable_quota_cleanup_cron', true), '') = 'on' then
    perform cron.schedule('azm-ai-quota-cleanup-stale', '*/15 * * * *', $job$select public.ai_quota_cleanup_stale(interval '30 minutes')$job$);
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2) Serverkatalog und Server-Schalter
-- ---------------------------------------------------------------------------------------------------------------------
-- Spiegel der Exercise Database 2.0 (js/exercise-db.js). „allowed“ = gleiche Definition wie im gemeinsamen Server-Gate
-- (js/server-gate-core.js, catalogEntryAllowed): geprüft/empfohlen, nicht veraltet, nicht simuliert. Befüllung nur über
-- azm_exercise_catalog_sync (erzeugte Datei supabase/catalog/azm-exercise-catalog.generated.sql, nach jeder Kataloganpassung
-- einspielen). Simulierte IDs (sim.*) stehen nie im Serverkatalog.
create table if not exists public.azm_exercise_catalog (
  exercise_id text primary key check (exercise_id ~ '^[a-z0-9_.]{1,80}$' and exercise_id !~ '^sim[.]'),
  family_id text, category text, primary_pattern text, status text,
  allowed boolean not null default false,
  catalog_version text not null check (char_length(catalog_version) between 1 and 80),
  updated_at timestamptz not null default now()
);
alter table public.azm_exercise_catalog enable row level security;
revoke all on public.azm_exercise_catalog from public, anon, authenticated;
grant select on public.azm_exercise_catalog to service_role;

-- Server-Schalter (nur Betreiber/service_role). Fehlende Zeile = aus.
--  plan_commit_allow_simulated_catalog: Testbetrieb – Pläne mit simulierten IDs „sim.<id>“ werden angenommen, wenn <id> im
--  Serverkatalog existiert und nicht veraltet ist. NIE produktiv einschalten (keine Freigabe echter Übungen).
create table if not exists public.azm_server_flags (
  flag text primary key check (flag in ('plan_commit_allow_simulated_catalog')),
  enabled boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.azm_server_flags enable row level security;
revoke all on public.azm_server_flags from public, anon, authenticated;
grant all on public.azm_server_flags to service_role;

-- Katalog abgleichen: Zeilen upserten, nicht mehr enthaltene löschen (eine Transaktion). {ok, version, rows, allowed} | {ok:false, code}
create or replace function public.azm_exercise_catalog_sync(p_version text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x jsonb; n int := 0;
begin
  if p_version is null or char_length(p_version) not between 1 and 80 or p_rows is null or jsonb_typeof(p_rows) <> 'array'
     or jsonb_array_length(p_rows) = 0 or jsonb_array_length(p_rows) > 5000 then
    return jsonb_build_object('ok', false, 'code', 'INVALID');
  end if;
  for x in select value from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(x) <> 'object' or jsonb_typeof(x->'id') <> 'string' or (x->>'id') !~ '^[a-z0-9_.]{1,80}$' or (x->>'id') ~ '^sim[.]'
       or jsonb_typeof(x->'allowed') <> 'boolean' then
      return jsonb_build_object('ok', false, 'code', 'INVALID');
    end if;
  end loop;
  delete from azm_exercise_catalog where exercise_id not in (select value->>'id' from jsonb_array_elements(p_rows));
  insert into azm_exercise_catalog (exercise_id, family_id, category, primary_pattern, status, allowed, catalog_version, updated_at)
    select value->>'id', value->>'family', value->>'category', value->>'pattern', value->>'status', (value->>'allowed')::boolean, p_version, now()
      from jsonb_array_elements(p_rows)
  on conflict (exercise_id) do update set family_id = excluded.family_id, category = excluded.category, primary_pattern = excluded.primary_pattern,
    status = excluded.status, allowed = excluded.allowed, catalog_version = excluded.catalog_version, updated_at = now();
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'version', p_version, 'rows', n, 'allowed', (select count(*) from azm_exercise_catalog where allowed));
end $$;
revoke execute on function public.azm_exercise_catalog_sync(text, jsonb) from public, anon, authenticated;
grant execute on function public.azm_exercise_catalog_sync(text, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3) Verbindliche Planvalidierung
-- ---------------------------------------------------------------------------------------------------------------------
-- Technische Plausibilitätsgrenzen (T, keine fachlichen Grenzwerte; großzügig über den Werten der Engine):
--   1–7 Einheiten, je 0–20 Übungen (mindestens eine Übung im Plan), Sätze 1–10 (ganzzahlig), Wiederholungen 1–100 (min ≤ max),
--   RIR 0–10, Pause 0–900 s, Zeit je Wiederholung 1–600 s, Last 0–2000 (kg|lb), höchstens 20 Alternativen je Übung,
--   Cardio-Hauptteil 0–240 min. Jede Übungs-ID (auch Alternativen) muss im Serverkatalog stehen und erlaubt sein.
-- Ergebnis {ok:true, exercises} | {ok:false, code, path}; path enthält nur Feldnamen/Indizes (keine Planinhalte).
-- Codes: PLAN_SCHEMA_INVALID | PLAN_VALUE_IMPLAUSIBLE | PLAN_EXERCISE_UNKNOWN | PLAN_EXERCISE_NOT_ALLOWED | PLAN_CATALOG_UNAVAILABLE | PLAN_TOO_LARGE
create or replace function public.azm_plan_validate(p_kind text, p_plan jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  sim_ok boolean := coalesce((select enabled from azm_server_flags where flag = 'plan_commit_allow_simulated_catalog'), false);
  s jsonb; e jsonb; v jsonb; a jsonb; si int; ei int; ai int; total int := 0; p text; id text; c record; n numeric; m numeric;
  ids text[] := '{}'; paths text[] := '{}'; k int;
begin
  if p_plan is null or jsonb_typeof(p_plan) <> 'object' then return jsonb_build_object('ok', false, 'code', 'PLAN_SCHEMA_INVALID', 'path', 'plan'); end if;
  if octet_length(p_plan::text) > 262144 then return jsonb_build_object('ok', false, 'code', 'PLAN_TOO_LARGE', 'path', 'plan'); end if;
  if jsonb_typeof(p_plan->'sessions') is distinct from 'array' or jsonb_array_length(p_plan->'sessions') not between 1 and 7 then
    return jsonb_build_object('ok', false, 'code', 'PLAN_SCHEMA_INVALID', 'path', 'sessions');
  end if;
  si := -1;
  for s in select value from jsonb_array_elements(p_plan->'sessions') loop
    si := si + 1;
    p := format('sessions[%s]', si);
    if jsonb_typeof(s) <> 'object' or jsonb_typeof(s->'exercises') is distinct from 'array' or jsonb_array_length(s->'exercises') > 20 then
      return jsonb_build_object('ok', false, 'code', 'PLAN_SCHEMA_INVALID', 'path', p || '.exercises');
    end if;
    ei := -1;
    for e in select value from jsonb_array_elements(s->'exercises') loop
      ei := ei + 1; total := total + 1;
      p := format('sessions[%s].exercises[%s]', si, ei);
      if jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'exerciseId') is distinct from 'string' or (e->>'exerciseId') !~ '^[a-z0-9_.]{1,80}$' then
        return jsonb_build_object('ok', false, 'code', 'PLAN_SCHEMA_INVALID', 'path', p || '.exerciseId');
      end if;
      ids := ids || (e->>'exerciseId'); paths := paths || (p || '.exerciseId');
      -- Sätze: Pflicht, ganzzahlig 1–10
      v := e->'sets';
      if jsonb_typeof(v) is distinct from 'number' or (v::text)::numeric <> trunc((v::text)::numeric) or (v::text)::numeric not between 1 and 10 then
        return jsonb_build_object('ok', false, 'code', 'PLAN_VALUE_IMPLAUSIBLE', 'path', p || '.sets');
      end if;
      -- Wiederholungsbereich: fehlt/null oder [min, max] ganzzahlig 1–100, min ≤ max
      v := e->'repRange';
      if v is not null and jsonb_typeof(v) <> 'null' then
        if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) <> 2 or jsonb_typeof(v->0) <> 'number' or jsonb_typeof(v->1) <> 'number' then
          return jsonb_build_object('ok', false, 'code', 'PLAN_VALUE_IMPLAUSIBLE', 'path', p || '.repRange');
        end if;
        n := ((v->0)::text)::numeric; m := ((v->1)::text)::numeric;
        if n <> trunc(n) or m <> trunc(m) or n < 1 or m > 100 or n > m then
          return jsonb_build_object('ok', false, 'code', 'PLAN_VALUE_IMPLAUSIBLE', 'path', p || '.repRange');
        end if;
      end if;
      -- RIR-Bereich und Ziel-RIR: fehlt/null oder 0–10
      v := e->'rirRange';
      if v is not null and jsonb_typeof(v) <> 'null' then
        if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) <> 2 or jsonb_typeof(v->0) <> 'number' or jsonb_typeof(v->1) <> 'number'
           or ((v->0)::text)::numeric < 0 or ((v->1)::text)::numeric > 10 or ((v->0)::text)::numeric > ((v->1)::text)::numeric then
          return jsonb_build_object('ok', false, 'code', 'PLAN_VALUE_IMPLAUSIBLE', 'path', p || '.rirRange');
        end if;
      end if;
      foreach k in array array[1, 2, 3] loop
        v := e->(case k when 1 then 'targetRir' when 2 then 'restSec' else 'repTimeSec' end);
        if v is not null and jsonb_typeof(v) <> 'null' then
          if jsonb_typeof(v) <> 'number'
             or (k = 1 and (v::text)::numeric not between 0 and 10)
             or (k = 2 and (v::text)::numeric not between 0 and 900)
             or (k = 3 and (v::text)::numeric not between 1 and 600) then
            return jsonb_build_object('ok', false, 'code', 'PLAN_VALUE_IMPLAUSIBLE', 'path', p || '.' || (case k when 1 then 'targetRir' when 2 then 'restSec' else 'repTimeSec' end));
          end if;
        end if;
      end loop;
      -- Last: fehlt/null oder Objekt mit bekanntem Modus, Wert null oder 0–2000, Einheit kg|lb (leer/null erlaubt)
      v := e->'load';
      if v is not null and jsonb_typeof(v) <> 'null' then
        if jsonb_typeof(v) <> 'object'
           or (v ? 'mode' and jsonb_typeof(v->'mode') <> 'null' and (jsonb_typeof(v->'mode') <> 'string' or (v->>'mode') not in
               ('calibrate', 'absolute', 'machine', 'bodyweight', 'bodyweight_plus_external', 'assisted', 'band', 'not_applicable')))
           or (v ? 'unit' and jsonb_typeof(v->'unit') <> 'null' and (jsonb_typeof(v->'unit') <> 'string' or (v->>'unit') not in ('kg', 'lb', ''))) then
          return jsonb_build_object('ok', false, 'code', 'PLAN_VALUE_IMPLAUSIBLE', 'path', p || '.load');
        end if;
        if v ? 'value' and jsonb_typeof(v->'value') <> 'null'
           and (jsonb_typeof(v->'value') <> 'number' or ((v->'value')::text)::numeric not between 0 and 2000) then
          return jsonb_build_object('ok', false, 'code', 'PLAN_VALUE_IMPLAUSIBLE', 'path', p || '.load.value');
        end if;
      end if;
      -- Alternativen: fehlt/null oder höchstens 20 gültige IDs (ebenfalls gegen den Katalog geprüft)
      v := e->'alternatives';
      if v is not null and jsonb_typeof(v) <> 'null' then
        if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 20 then
          return jsonb_build_object('ok', false, 'code', 'PLAN_SCHEMA_INVALID', 'path', p || '.alternatives');
        end if;
        ai := -1;
        for a in select value from jsonb_array_elements(v) loop
          ai := ai + 1;
          if jsonb_typeof(a) <> 'string' or (a #>> '{}') !~ '^[a-z0-9_.]{1,80}$' then
            return jsonb_build_object('ok', false, 'code', 'PLAN_SCHEMA_INVALID', 'path', format('%s.alternatives[%s]', p, ai));
          end if;
          ids := ids || (a #>> '{}'); paths := paths || format('%s.alternatives[%s]', p, ai);
        end loop;
      end if;
    end loop;
  end loop;
  if total = 0 then return jsonb_build_object('ok', false, 'code', 'PLAN_SCHEMA_INVALID', 'path', 'sessions'); end if;
  -- Cardio-Teil (Art „cardio“: Pflicht)
  v := p_plan->'cardio';
  if p_kind = 'cardio' and (v is null or jsonb_typeof(v) <> 'object') then return jsonb_build_object('ok', false, 'code', 'PLAN_SCHEMA_INVALID', 'path', 'cardio'); end if;
  if v is not null and jsonb_typeof(v) <> 'null' then
    if jsonb_typeof(v) <> 'object' then return jsonb_build_object('ok', false, 'code', 'PLAN_SCHEMA_INVALID', 'path', 'cardio'); end if;
    if v ? 'mainMinutes' and jsonb_typeof(v->'mainMinutes') <> 'null'
       and (jsonb_typeof(v->'mainMinutes') <> 'number' or ((v->'mainMinutes')::text)::numeric not between 0 and 240) then
      return jsonb_build_object('ok', false, 'code', 'PLAN_VALUE_IMPLAUSIBLE', 'path', 'cardio.mainMinutes');
    end if;
  end if;
  -- Katalog: jede ID existiert und ist erlaubt (fail closed ohne Katalog)
  if not exists (select 1 from azm_exercise_catalog) then return jsonb_build_object('ok', false, 'code', 'PLAN_CATALOG_UNAVAILABLE', 'path', 'catalog'); end if;
  for k in 1 .. coalesce(array_length(ids, 1), 0) loop
    id := ids[k];
    select allowed, status into c from azm_exercise_catalog where exercise_id = id;
    if found then
      if not c.allowed then return jsonb_build_object('ok', false, 'code', 'PLAN_EXERCISE_NOT_ALLOWED', 'path', paths[k]); end if;
    elsif sim_ok and id ~ '^sim[.]' then
      select allowed, status into c from azm_exercise_catalog where exercise_id = substr(id, 5);
      if not found then return jsonb_build_object('ok', false, 'code', 'PLAN_EXERCISE_UNKNOWN', 'path', paths[k]); end if;
      if c.status = 'deprecated' then return jsonb_build_object('ok', false, 'code', 'PLAN_EXERCISE_NOT_ALLOWED', 'path', paths[k]); end if;
    else
      return jsonb_build_object('ok', false, 'code', 'PLAN_EXERCISE_UNKNOWN', 'path', paths[k]);
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'exercises', total);
end $$;
revoke execute on function public.azm_plan_validate(text, jsonb) from public, anon, authenticated;
grant execute on function public.azm_plan_validate(text, jsonb) to service_role;

-- Herkunft der Validierung je Planversion (Audit; Altzeilen aus P7 bleiben null).
alter table public.training_plans add column if not exists plan_validator text check (plan_validator is null or char_length(plan_validator) <= 40);

-- plan_commit: unverändert bis auf die verbindliche Validierung (nach der idempotenten Wiederholung, vor CAS und Safety).
-- Zusätzliche Ergebnisse: {ok:false, code: PLAN_SCHEMA_INVALID|PLAN_VALUE_IMPLAUSIBLE|PLAN_EXERCISE_UNKNOWN|PLAN_EXERCISE_NOT_ALLOWED|PLAN_CATALOG_UNAVAILABLE, path}
-- Eine Wiederholung derselben decision_id mit identischem Plan liefert weiterhin das erste Ergebnis (der Plan war bei der
-- Übernahme geprüft).
create or replace function public.plan_commit(p_base_version int, p_decision_id uuid, p_kind text, p_plan jsonb, p_safety_revision bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); ex record; cur int; rev bigint; open_n bigint; vr jsonb;
begin
  if not public.is_active() then raise exception 'NOT_ACTIVE' using errcode = '42501'; end if;
  if p_base_version is null or p_base_version < 0 or p_decision_id is null or p_safety_revision is null or p_safety_revision < 0
     or p_kind is null or p_kind not in ('generate', 'swap', 'deload', 'reentry', 'frequency', 'cardio', 'progression')
     or p_plan is null or jsonb_typeof(p_plan) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'INVALID');
  end if;
  if octet_length(p_plan::text) > 262144 then return jsonb_build_object('ok', false, 'code', 'PLAN_TOO_LARGE'); end if;
  perform public.azm_lock_account(uid);
  select plan_version, kind, plan into ex from training_plans where user_id = uid and decision_id = p_decision_id;
  if found then
    if ex.kind <> p_kind or ex.plan <> p_plan then return jsonb_build_object('ok', false, 'code', 'DECISION_ID_CONFLICT', 'version', ex.plan_version); end if;
    return jsonb_build_object('ok', true, 'version', ex.plan_version, 'replay', true,
      'safetyRevision', (select safety_revision from training_plans where user_id = uid and plan_version = ex.plan_version));
  end if;
  -- N1: verbindliche Validierung (Schema, Plausibilität, Katalog) in derselben Transaktion.
  vr := public.azm_plan_validate(p_kind, p_plan);
  if (vr->>'ok') is distinct from 'true' then
    return jsonb_build_object('ok', false, 'code', coalesce(vr->>'code', 'PLAN_SCHEMA_INVALID'), 'path', vr->'path');
  end if;
  cur := coalesce((select current_version from training_plan_head where user_id = uid), 0);
  if p_base_version <> cur then return jsonb_build_object('ok', false, 'code', 'PLAN_VERSION_CONFLICT', 'current', cur); end if;
  insert into safety_state (user_id, revision) values (uid, 0) on conflict (user_id) do nothing;
  select revision into rev from safety_state where user_id = uid for share;
  select (select count(*) from safety_warnings where user_id = uid and state <> 'resolved')
       + coalesce((select count from safety_warning_overflow where user_id = uid), 0) into open_n;
  if open_n > 0 then return jsonb_build_object('ok', false, 'code', 'SAFETY_BLOCK', 'safetyRevision', rev); end if;
  if p_safety_revision <> rev then return jsonb_build_object('ok', false, 'code', 'SAFETY_CHANGED', 'safetyRevision', rev); end if;
  insert into training_plans (user_id, plan_version, decision_id, kind, plan, safety_revision, plan_validator)
    values (uid, cur + 1, p_decision_id, p_kind, p_plan, rev, 'azm_plan_validate-1');
  insert into training_plan_head (user_id, current_version, updated_at) values (uid, cur + 1, now())
    on conflict (user_id) do update set current_version = excluded.current_version, updated_at = now();
  return jsonb_build_object('ok', true, 'version', cur + 1, 'replay', false, 'safetyRevision', rev);
end $$;
-- Rechte von plan_commit bleiben (create or replace behält sie); zur Sicherheit erneut gesetzt.
revoke execute on function public.plan_commit(int, uuid, text, jsonb, bigint) from public, anon;
grant execute on function public.plan_commit(int, uuid, text, jsonb, bigint) to authenticated;

-- Direktes Schreiben in training_plans/training_plan_head bleibt für authenticated gesperrt (P7: nur select).
revoke insert, update, delete on public.training_plans, public.training_plan_head from authenticated;

-- Bindend für JEDEN Schreibweg (auch service_role oder künftige Funktionen): Trigger prüft jede neue/geänderte Planversion mit
-- derselben Validierung. Ungültig → Fehler 23514 (check_violation) mit dem Code als Meldung; nichts wird geschrieben.
create or replace function public.azm_training_plans_validate_trg() returns trigger
language plpgsql security definer set search_path = public as $$
declare vr jsonb;
begin
  vr := public.azm_plan_validate(new.kind, new.plan);
  if (vr->>'ok') is distinct from 'true' then
    raise exception '%', coalesce(vr->>'code', 'PLAN_SCHEMA_INVALID') using errcode = '23514', detail = coalesce(vr->>'path', '');
  end if;
  return new;
end $$;
revoke execute on function public.azm_training_plans_validate_trg() from public, anon, authenticated;
drop trigger if exists azm_training_plans_validate on public.training_plans;
create trigger azm_training_plans_validate before insert or update of plan, kind on public.training_plans
  for each row execute function public.azm_training_plans_validate_trg();

notify pgrst, 'reload schema';
