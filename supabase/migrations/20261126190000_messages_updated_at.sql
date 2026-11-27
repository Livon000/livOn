-- Delta sync cursor for the on-device cache.
--
-- The phone needs one cheap question answered: "what changed since the last
-- time I looked?" `created_at` cannot answer it (an edit, a read receipt or a
-- delete-for-everyone leaves it untouched), so the row needs a stamp that moves
-- on every UPDATE.
--
-- Order matters and is deliberate:
--   1. add the column NULLABLE, so the ADD takes no long table lock and no
--      default rewrite of existing rows;
--   2. backfill existing rows from created_at (their real age, not "now");
--   3. only then set the default and the NOT NULL constraint;
--   4. a BEFORE UPDATE trigger moves the stamp for every writer — the app, the
--      reaction RPC, a manual fix in the dashboard;
--   5. the index is (updated_at, id), not updated_at alone, because the cursor
--      is a tuple: two rows can share a millisecond and a timestamp-only cursor
--      would drop or repeat them.
--
-- Every statement is idempotent, so re-running this file is safe.

alter table public.messages
  add column if not exists updated_at timestamptz;

update public.messages
   set updated_at = created_at
 where updated_at is null;

alter table public.messages
  alter column updated_at set default now();

alter table public.messages
  alter column updated_at set not null;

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
