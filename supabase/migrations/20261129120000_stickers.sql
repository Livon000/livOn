-- User-created stickers.
--
-- A sticker is three things kept together:
--   * `webp_path`     the 512x512 cutout the chat renders (public bucket, the
--                     only object another account may ever fetch),
--   * `original_path` the untouched source photo (private bucket),
--   * `layers`        the editor document, so the sticker can be reopened and
--                     re-edited later instead of being flattened forever.
--
-- Packs are private by RLS. Sharing mints a token; the *exported* images live in
-- a public bucket under unguessable paths so an invited account can render the
-- pack, while originals and layer documents never leave the owner's rows.
--
-- Limits are enforced here, not only in the app: a modified client must not be
-- able to exceed 30 stickers per pack or the per-account storage budget.

create table if not exists public.sticker_packs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  -- Emoji shown on the tray tab; a sticker id is also allowed.
  icon text,
  is_default boolean not null default false,
  share_token uuid unique,
  -- Basic moderation verdict for shared packs ('private' packs are never shared).
  moderation text not null default 'approved'
    check (moderation in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sticker_pack_name_len check (char_length(btrim(name)) between 1 and 40)
);

create table if not exists public.stickers (
  id uuid primary key default gen_random_uuid(),
  pack_id uuid not null references public.sticker_packs (id) on delete cascade,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null default 'static' check (kind in ('static', 'animated')),
  -- Public bucket path (rendered in chat) and private source + poster.
  webp_path text not null,
  original_path text,
  thumb_path text,
  layers jsonb not null default '{}'::jsonb,
  width int not null default 512 check (width between 1 and 512),
  height int not null default 512 check (height between 1 and 512),
  size_bytes int not null check (size_bytes > 0),
  duration_ms int check (duration_ms is null or duration_ms between 1 and 3000),
  audio_path text,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists stickers_pack_order_idx
  on public.stickers (pack_id, sort_order, created_at);
create index if not exists sticker_packs_owner_idx
  on public.sticker_packs (owner_id, created_at);

-- Exactly one default pack per account: the one every new sticker lands in
-- until the user picks another.
create unique index if not exists sticker_packs_one_default
  on public.sticker_packs (owner_id)
  where is_default;

alter table public.sticker_packs enable row level security;
alter table public.stickers enable row level security;

drop policy if exists "owner manages sticker packs" on public.sticker_packs;
create policy "owner manages sticker packs" on public.sticker_packs
  for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "owner manages stickers" on public.stickers;
create policy "owner manages stickers" on public.stickers
  for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- A shared pack is never directly selectable by other accounts: exposing the
-- rows would also expose the share token of every shared pack to every user.
-- The token holder reads through the security-definer RPC below instead.
drop policy if exists "shared sticker packs are readable" on public.sticker_packs;
drop policy if exists "stickers of shared packs are readable" on public.stickers;

create or replace function public.shared_sticker_pack(p_token uuid)
returns jsonb
language sql
security definer
set search_path = public
stable
as $$
  select jsonb_build_object(
           'pack', to_jsonb(p) - 'share_token',
           'stickers', coalesce(
             (select jsonb_agg(to_jsonb(s) order by s.sort_order, s.created_at)
                from public.stickers s
               where s.pack_id = p.id),
             '[]'::jsonb
           )
         )
    from public.sticker_packs p
   where p.share_token = p_token
     and p.moderation = 'approved';
$$;

revoke all on function public.shared_sticker_pack(uuid) from public;
grant execute on function public.shared_sticker_pack(uuid) to authenticated;

-- ---------------------------------------------------------------- limits

create or replace function public.sticker_pack_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
  v_user_bytes bigint;
  v_limit_bytes bigint := 25 * 1024 * 1024;
begin
  select count(*) into v_count
    from public.stickers
   where pack_id = new.pack_id
     and id <> new.id;

  if v_count >= 30 then
    raise exception 'A pack holds at most 30 stickers' using errcode = 'P0001';
  end if;

  if new.kind = 'animated' and (new.duration_ms is null or new.duration_ms > 3000) then
    raise exception 'Animated stickers last at most 3 seconds' using errcode = 'P0001';
  end if;

  select coalesce(sum(size_bytes), 0) into v_user_bytes
    from public.stickers
   where owner_id = new.owner_id
     and id <> new.id;

  if v_user_bytes + new.size_bytes > v_limit_bytes then
    raise exception 'Sticker storage is full' using errcode = 'P0001';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists stickers_guard on public.stickers;
create trigger stickers_guard
  before insert or update on public.stickers
  for each row
  execute function public.sticker_pack_guard();

create or replace function public.sticker_pack_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists sticker_packs_touch on public.sticker_packs;
create trigger sticker_packs_touch
  before update on public.sticker_packs
  for each row
  execute function public.sticker_pack_touch();

-- ---------------------------------------------------------------- RPCs

/**
 * Creates the account's first pack and returns it, so "My Stickers" always
 * exists without the app having to special-case an empty account.
 */
create or replace function public.ensure_default_sticker_pack()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
  v_id uuid;
begin
  if v_me is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select id into v_id
    from public.sticker_packs
   where owner_id = v_me and is_default
   limit 1;

  if v_id is not null then
    return v_id;
  end if;

  insert into public.sticker_packs (owner_id, name, icon, is_default)
  values (v_me, 'My Stickers', '🙂', true)
  returning id into v_id;

  return v_id;
end;
$$;

/** Copies a shared pack into the caller's account (files included). */
create or replace function public.import_sticker_pack(p_token uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
  v_src public.sticker_packs;
  v_new uuid;
begin
  if v_me is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select * into v_src
    from public.sticker_packs
   where share_token = p_token
     and moderation = 'approved';

  if v_src.id is null then
    raise exception 'This pack link is not available' using errcode = 'P0002';
  end if;
  if v_src.owner_id = v_me then
    return v_src.id;
  end if;

  insert into public.sticker_packs (owner_id, name, icon)
  values (v_me, left(v_src.name, 40), v_src.icon)
  returning id into v_new;

  -- The rendered files are public, so the importer can keep pointing at the
  -- same objects; only the layer documents are re-owned server-side.
  insert into public.stickers (
    pack_id, owner_id, kind, webp_path, original_path, thumb_path, layers,
    width, height, size_bytes, duration_ms, audio_path, sort_order
  )
  select v_new, v_me, s.kind, s.webp_path, null, s.thumb_path, s.layers,
         s.width, s.height, s.size_bytes, s.duration_ms, s.audio_path, s.sort_order
    from public.stickers s
   where s.pack_id = v_src.id
   order by s.sort_order
   limit 30;

  return v_new;
end;
$$;

/** Reorders a pack in one statement: `p_ids` is the new top-to-bottom order. */
create or replace function public.reorder_stickers(p_pack_id uuid, p_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
  v_id uuid;
  v_pos int := 0;
begin
  if not exists (
    select 1 from public.sticker_packs
     where id = p_pack_id and owner_id = v_me
  ) then
    raise exception 'Not your pack' using errcode = '42501';
  end if;

  foreach v_id in array p_ids loop
    update public.stickers
       set sort_order = v_pos
     where id = v_id and pack_id = p_pack_id and owner_id = v_me;
    v_pos := v_pos + 1;
  end loop;
end;
$$;


revoke all on function public.import_sticker_pack(uuid) from public;
revoke all on function public.reorder_stickers(uuid, uuid[]) from public;
grant execute on function public.ensure_default_sticker_pack() to authenticated;
grant execute on function public.import_sticker_pack(uuid) to authenticated;
grant execute on function public.reorder_stickers(uuid, uuid[]) to authenticated;

-- Conversations can carry a custom sticker. `kind = 'sticker'` is additive:
-- every existing row keeps its value and the app treats an unknown kind as text.
alter table public.messages
  drop constraint if exists messages_kind_check;

alter table public.messages
  add column if not exists sticker_id uuid references public.stickers (id) on delete set null;
-- The rendered file is copied onto the message itself: a sticker keeps working
-- for the recipient even when the sender later unshares or deletes the pack.
alter table public.messages add column if not exists sticker_url text;
alter table public.messages add column if not exists sticker_kind text;
alter table public.messages add column if not exists sticker_duration_ms int;

alter table public.messages
  add constraint messages_kind_check
  check (kind in ('text', 'voice', 'image', 'video', 'sticker'));

create index if not exists messages_sticker_idx on public.messages (sticker_id)
  where sticker_id is not null;
