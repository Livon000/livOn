-- Call history (see supabase/calls.sql) plus the mode column.
--
-- Video calls need their own history rows: the Calls screen shows a camera or a
-- handset, and a log entry knows which kind of call to redial. The table is
-- created here when the environment never ran calls.sql, so this migration is
-- safe on a fresh and on an existing database.
create table if not exists public.call_history (
  id          text primary key,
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

alter table public.call_history
  add column if not exists mode text not null default 'voice'
  check (mode in ('voice', 'video'));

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
