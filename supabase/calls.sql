-- Call history.
--
-- One row per user per call: the caller writes its outgoing row, the receiver
-- writes its incoming row. Keeping a row per user (instead of one shared row)
-- means device-local outcomes (declined, missed, busy) can be written by the
-- side that knows them, and RLS stays a single `user_id = auth.uid()` check.
--
-- The app degrades gracefully when this table is missing: rows are still kept
-- in AsyncStorage on the device, they just do not sync.

create table if not exists public.call_history (
  id          text primary key,           -- `${sessionId}:${userId}`
  session_id  text not null,
  user_id     uuid not null references auth.users (id) on delete cascade,
  peer_id     text,
  peer_name   text,
  chat_id     text,
  direction   text not null check (direction in ('incoming', 'outgoing')),
  kind        text not null default 'direct' check (kind in ('direct', 'corom')),
  corom_name  text,
  status      text not null check (
    status in ('ringing', 'answered', 'declined', 'missed', 'busy', 'failed', 'ended')
  ),
  created_at  timestamptz not null default now(),
  answered_at timestamptz,
  ended_at    timestamptz,
  duration_s  integer
);

alter table public.call_history enable row level security;

drop policy if exists "call_history read own" on public.call_history;
create policy "call_history read own"
  on public.call_history for select
  using (auth.uid() = user_id);

drop policy if exists "call_history insert own" on public.call_history;
create policy "call_history insert own"
  on public.call_history for insert
  with check (auth.uid() = user_id);

drop policy if exists "call_history update own" on public.call_history;
create policy "call_history update own"
  on public.call_history for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "call_history delete own" on public.call_history;
create policy "call_history delete own"
  on public.call_history for delete
  using (auth.uid() = user_id);

create index if not exists call_history_recent
  on public.call_history (user_id, created_at desc);
