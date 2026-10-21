-- ---------------------------------------------------------------------------
-- Push notifications: device token storage + trigger that calls the Edge
-- Function whenever a new message is inserted.
-- Safe to re-run.
-- ---------------------------------------------------------------------------

create table if not exists public.device_tokens (
  token text primary key,
  user_id uuid references public.users(id) on delete cascade not null,
  platform text not null default 'android',
  updated_at timestamptz default now()
);

create index if not exists idx_device_tokens_user on public.device_tokens(user_id);

alter table public.device_tokens enable row level security;

drop policy if exists "Users manage own device tokens" on public.device_tokens;
create policy "Users manage own device tokens" on public.device_tokens
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Trigger -> Edge Function.
--
-- Replace the two placeholders below before running:
--   <PROJECT_REF>      e.g. kysruqhxuwybsunpxudr
--   <WEBHOOK_SECRET>   any long random string you invent
-- ---------------------------------------------------------------------------
create extension if not exists pg_net;

create or replace function public.notify_new_message()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform net.http_post(
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/notify-message',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer <WEBHOOK_SECRET>'
    ),
    body := jsonb_build_object(
      'type', 'INSERT',
      'table', 'messages',
      'record', to_jsonb(new)
    )
  );
  return new;
end;
$$;

drop trigger if exists trg_notify_new_message on public.messages;
create trigger trg_notify_new_message
  after insert on public.messages
  for each row execute function public.notify_new_message();
