-- Corrective follow-up to 20261126190000_messages_updated_at.sql.
--
-- That migration has already been applied on production, so it is left exactly
-- as it ran: `add column ... not null default now()` stamps every pre-existing
-- row with the moment of the migration, not with the row's real age. Editing an
-- applied migration is not an option, so the backfill lives here instead.
--
-- What can be recovered safely: the original `now()` is a single transaction
-- timestamp, so every row that has not been touched since still carries the
-- table's minimum `updated_at`. A real edit, receipt or delete moves a row
-- strictly later, so rows at the minimum are provably unmodified and may take
-- their `created_at` back. Rows that moved keep their real edit time — rewriting
-- those backwards would make every client's delta cursor skip them.
--
-- The statement is idempotent: after the first run the minimum `updated_at` is
-- one of the backfilled `created_at` values, and no row satisfies
-- `created_at < min(updated_at)` any more.
--
-- The rest re-asserts the intended shape so a fresh environment ends in the same
-- place regardless of which file created the column.
--
-- The UPDATE below must not fire `messages_touch_updated_at`, or it would
-- reset every row to now(). We disable the trigger before the UPDATE and
-- re-enable it after, so the backfill writes `created_at` values safely.

-- Disable the trigger so the UPDATE doesn't reset updated_at to now()
drop trigger if exists messages_touch_updated_at on public.messages;

with legacy as (
  select min(updated_at) as stamp
    from public.messages
   where updated_at is not null
)
update public.messages m
   set updated_at = m.created_at
  from legacy l
 where l.stamp is not null
   and m.updated_at = l.stamp
   and m.created_at < l.stamp;

-- Re-enable the trigger after the backfill
create trigger messages_touch_updated_at
  before update on public.messages
  for each row
  execute function public.touch_messages_updated_at();

alter table public.messages
  alter column updated_at set default now();

alter table public.messages
  alter column updated_at set not null;

create index if not exists messages_updated_at_idx
  on public.messages (updated_at, id);
