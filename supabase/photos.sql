-- Jabbynator Fortschrittsfotos: einmal im Supabase SQL Editor ausführen.
-- Privater Speicher: jeder Nutzer sieht nur seine eigenen Fotos (Ordner = eigene Nutzer-ID).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('progress-photos', 'progress-photos', false, 5242880, array['image/jpeg'])
on conflict (id) do nothing;

drop policy if exists "progress photos read own" on storage.objects;
create policy "progress photos read own" on storage.objects for select to authenticated
  using (bucket_id = 'progress-photos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "progress photos insert own" on storage.objects;
create policy "progress photos insert own" on storage.objects for insert to authenticated
  with check (bucket_id = 'progress-photos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "progress photos update own" on storage.objects;
create policy "progress photos update own" on storage.objects for update to authenticated
  using (bucket_id = 'progress-photos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "progress photos delete own" on storage.objects;
create policy "progress photos delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'progress-photos' and (storage.foldername(name))[1] = auth.uid()::text);
