-- Buckets for user-created stickers.
--
-- `stickers` is public-read on purpose: the rendered cutout is what a shared
-- pack link (and a sticker message) must be able to show to another account.
-- Paths start with a random uuid, so nothing is enumerable. The source photo and
-- the editor document stay in `sticker-originals`, which is private and only
-- readable by its owner.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('stickers', 'stickers', true, 2097152, array['image/webp', 'image/png', 'image/gif'])
on conflict (id) do update
  set public = true,
      file_size_limit = 2097152,
      allowed_mime_types = array['image/webp', 'image/png', 'image/gif'];

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('sticker-originals', 'sticker-originals', false, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = 8388608,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

-- Every object lives under <uid>/..., so "own folder" is the whole check.
drop policy if exists "sticker files insert own" on storage.objects;
create policy "sticker files insert own" on storage.objects
  for insert to authenticated
  with check (
    bucket_id in ('stickers', 'sticker-originals')
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "sticker files update own" on storage.objects;
create policy "sticker files update own" on storage.objects
  for update to authenticated
  using (
    bucket_id in ('stickers', 'sticker-originals')
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id in ('stickers', 'sticker-originals')
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "sticker files delete own" on storage.objects;
create policy "sticker files delete own" on storage.objects
  for delete to authenticated
  using (
    bucket_id in ('stickers', 'sticker-originals')
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "sticker originals read own" on storage.objects;
create policy "sticker originals read own" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'sticker-originals'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
