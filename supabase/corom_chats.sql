-- Corom Chats: private group chats reachable only through single-use QR invites.

alter table public.chats add column if not exists name text;
alter table public.chats add column if not exists created_by uuid;

create table if not exists public.corom_invites (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.chats(id) on delete cascade,
  created_by uuid not null,
  token uuid not null unique default gen_random_uuid(),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  used_by uuid,
  used_at timestamptz
);

alter table public.corom_invites enable row level security;

drop policy if exists "creator manages corom invites" on public.corom_invites;
create policy "creator manages corom invites" on public.corom_invites
  for all
  using (created_by = auth.uid())
  with check (created_by = auth.uid());

-- Creates a corom and makes the caller its creator + first member.
create or replace function public.create_corom(p_name text)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_me uuid := auth.uid();
  v_chat_id uuid;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  insert into public.chats (type, name, created_by)
  values ('corom', coalesce(nullif(btrim(p_name), ''), 'Corom'), v_me)
  returning id into v_chat_id;

  insert into public.chat_members (chat_id, user_id) values (v_chat_id, v_me);

  return v_chat_id;
end;
$function$;

-- Creator-only: mints one single-use QR token for a new member.
create or replace function public.create_corom_invite(p_chat_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_me uuid := auth.uid();
  v_token uuid;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  if not exists (
    select 1 from public.chats
    where id = p_chat_id and type = 'corom' and created_by = v_me
  ) then
    raise exception 'Only the corom creator can create invites';
  end if;

  -- Each QR is good for one scan and for one day.
  insert into public.corom_invites (chat_id, created_by, expires_at)
  values (p_chat_id, v_me, now() + interval '24 hours')
  returning token into v_token;

  return v_token;
end;
$function$;

-- Redeems a QR token: adds the caller as a member exactly once.
create or replace function public.join_corom(p_token uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_me uuid := auth.uid();
  v_invite public.corom_invites;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  select * into v_invite from public.corom_invites where token = p_token for update;

  if not found then
    raise exception 'This invite is not valid';
  end if;
  if v_invite.used_at is not null then
    raise exception 'This invite has already been used';
  end if;
  if v_invite.expires_at is not null and v_invite.expires_at < now() then
    raise exception 'This invite has expired';
  end if;

  insert into public.chat_members (chat_id, user_id)
  values (v_invite.chat_id, v_me)
  on conflict (chat_id, user_id) do nothing;

  update public.corom_invites
  set used_by = v_me, used_at = now()
  where token = p_token;

  return v_invite.chat_id;
end;
$function$;

-- Corom photo: the group's own picture, shown in the chat list, the room header
-- and the invite screen. Creator-only, and only from this project's public
-- avatars bucket, so a corom can never be pointed at a remote image.
alter table public.chats add column if not exists avatar_url text;

create or replace function public.set_corom_avatar(p_chat_id uuid, p_url text)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_me uuid := auth.uid();
  v_url text := nullif(btrim(coalesce(p_url, '')), '');
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  if not exists (
    select 1 from public.chats
    where id = p_chat_id and type = 'corom' and created_by = v_me
  ) then
    raise exception 'Only the corom creator can change its photo';
  end if;

  if v_url is not null
     and v_url !~ ('^https://[a-z0-9.-]+\.supabase\.co/storage/v1/object/public/avatars/'
                   || v_me::text || '/') then
    raise exception 'Invalid photo URL';
  end if;

  update public.chats set avatar_url = v_url where id = p_chat_id;
  return v_url;
end;
$function$;

revoke all on function public.set_corom_avatar(uuid, text) from public;
revoke all on function public.set_corom_avatar(uuid, text) from anon;
grant execute on function public.set_corom_avatar(uuid, text) to authenticated;
