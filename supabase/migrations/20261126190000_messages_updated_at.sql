-- Delta sync cursor for the on-device cache.
--
-- The phone needs one cheap question answered: "what changed since the last
-- time I looked?" `created_at` cannot answer it (an edit, a read receipt or a
-- delete-for-everyone leaves it untouched), so the row needs a stamp that moves
-- on every UPDATE.
--
-- `updated_at` defaults to now() for inserts and is set in a BEFORE UPDATE
-- trigger, so every writer — the app, the reaction RPC, a manual fix in the
-- dashboard — moves it without having to remember to. The composite index is
-- (updated_at, id) because the cursor is a tuple: two rows can share a
-- timestamp and a timestamp-only cursor would drop or repeat them.
--
-- Existing rows all receive one timestamp (the moment this runs). That is
-- deliberate: it is why a client seeds its cursor at "now" on first sync and
-- lets history come from per-chat backfill instead of re-downloading the entire
-- archive one page at a time.

alter table public.messages
  add column if not exists updated_at timestamptz not null default now();

create index if not exists messages_updated_at_idx
  on public.messages (updated_at, id);

create or replace function public.touch_messages_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists messages_touch_updated_at on public.messages;

create trigger messages_touch_updated_at
  before update on public.messages
  for each row
  execute function public.touch_messages_updated_at();
