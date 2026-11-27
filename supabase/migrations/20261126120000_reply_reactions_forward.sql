-- Reply quoting, emoji reactions and forwarding.
--
-- * `reply_to` lets a reply point at the message it answers, so both phones can
--   draw the quoted card (and it survives a reload) instead of shipping the
--   quote inside the text.
-- * `reactions` is `emoji -> "senderId,senderId"` (the shape the app renders).
-- * `forwarded` marks a copy, which the bubble labels as "Forwarded".
--
-- Reactions are written through `toggle_message_reaction` rather than a plain
-- UPDATE: messages are only writable by their own sender under RLS, yet anyone
-- in the chat must be able to react to anyone's message. The function is the
-- only door, and it re-checks membership before touching the row.

alter table public.messages
  add column if not exists reply_to uuid references public.messages (id) on delete set null,
  add column if not exists reactions jsonb not null default '{}'::jsonb,
  add column if not exists forwarded boolean not null default false;

create index if not exists messages_reply_to_idx on public.messages (reply_to);

create or replace function public.toggle_message_reaction(p_message_id uuid, p_emoji text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_chat uuid;
  v_cur jsonb := '{}'::jsonb;
  v_out jsonb := '{}'::jsonb;
  v_key text;
  v_val text;
  v_ids text[];
  v_had boolean := false;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if p_emoji is null or length(p_emoji) = 0 then
    raise exception 'emoji required';
  end if;

  select chat_id, coalesce(reactions, '{}'::jsonb)
    into v_chat, v_cur
    from public.messages
   where id = p_message_id
     and deleted_at is null;

  if v_chat is null then
    raise exception 'message not found' using errcode = 'P0002';
  end if;

  if not exists (
    select 1 from public.chat_members
     where chat_id = v_chat and user_id = v_uid
  ) then
    raise exception 'not a member of this chat' using errcode = '42501';
  end if;

  -- WhatsApp keeps one reaction per person: adding a new emoji replaces the old
  -- one, and tapping the same emoji again removes it.
  for v_key, v_val in select key, value from jsonb_each_text(v_cur) loop
    v_ids := array(
      select trim(part) from unnest(string_to_array(coalesce(v_val, ''), ',')) as part
       where trim(part) <> ''
    );
    if v_key = p_emoji and v_uid::text = any (v_ids) then
      v_had := true;
    end if;
    v_ids := array(select id from unnest(v_ids) as id where id <> v_uid::text);
    if v_key = p_emoji and not v_had then
      v_ids := v_ids || v_uid::text;
    end if;
    if array_length(v_ids, 1) is not null then
      v_out := v_out || jsonb_build_object(v_key, array_to_string(v_ids, ','));
    end if;
  end loop;

  if not (v_cur ? p_emoji) then
    v_out := v_out || jsonb_build_object(p_emoji, v_uid::text);
  end if;

  update public.messages set reactions = v_out where id = p_message_id;
  return v_out;
end;
$$;

revoke all on function public.toggle_message_reaction(uuid, text) from public;
revoke all on function public.toggle_message_reaction(uuid, text) from anon;
grant execute on function public.toggle_message_reaction(uuid, text) to authenticated;
