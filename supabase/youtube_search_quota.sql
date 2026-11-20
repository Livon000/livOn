-- Search allowance for the youtube-search edge function.
--
-- One Google YouTube Data API v3 key gets 10,000 units a day and a single
-- `search.list` costs 100 of them, so a key can answer roughly 95 searches for
-- the *whole app* per day. The per-user cap is therefore 100 a day, but the
-- app-wide budget is usually what runs out first; the app displays whichever
-- will stop the next search. This file makes the app tell the truth:
--
--   * youtube_search_daily   one row per UTC day: the app-wide budget.
--   * youtube_search_usage   one row per user per day: a fair-share cap.
--   * youtube_search_cache   query -> result pages, so a repeat search is free.
--
-- consume_youtube_search() spends one unit from both budgets atomically and
-- refuses once either is exhausted, so a burst of requests cannot overspend.
-- Cache hits never reach it. Everything resets at 00:00 UTC.

-- ── tables ────────────────────────────────────────────────────────────────

create table if not exists public.youtube_search_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null default ((now() at time zone 'utc')::date),
  searches integer not null default 0 check (searches >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);

alter table public.youtube_search_usage enable row level security;

create table if not exists public.youtube_search_daily (
  day date primary key default ((now() at time zone 'utc')::date),
  searches integer not null default 0 check (searches >= 0),
  updated_at timestamptz not null default now()
);

alter table public.youtube_search_daily enable row level security;

create table if not exists public.youtube_search_cache (
  cache_key text primary key,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

alter table public.youtube_search_cache enable row level security;

create index if not exists youtube_search_cache_expires_idx
  on public.youtube_search_cache (expires_at);

-- No policies on any of these: they are reachable only through the
-- security-definer functions below and the service role. Users cannot read or
-- edit other people's usage, and cannot poison the cache.

-- ── allowance ─────────────────────────────────────────────────────────────

-- Replaces the old one-budget version (different return shape).
drop function if exists public.consume_youtube_search(integer);

-- Spends one search from today's per-user and per-app allowances.
-- allowed=false when either budget is exhausted; a unit taken from the app
-- budget is handed back when the user's own cap rejects the request.
create or replace function public.consume_youtube_search(
  p_limit integer default 100,
  p_global_limit integer default 95
)
returns table (
  allowed boolean,
  used integer,
  remaining integer,
  global_remaining integer,
  resets_at timestamptz
)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_me uuid := auth.uid();
  v_user_limit integer := greatest(coalesce(p_limit, 100), 1);
  v_global_limit integer := greatest(coalesce(p_global_limit, 95), 1);
  v_day date := (now() at time zone 'utc')::date;
  v_reset timestamptz := ((v_day + 1)::timestamp at time zone 'utc');
  v_user integer;
  v_global integer;
begin
  if v_me is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  -- App-wide budget first: it is the one Google actually charges.
  insert into public.youtube_search_daily as g (day, searches)
  values (v_day, 1)
  on conflict (day) do update
    set searches = g.searches + 1,
        updated_at = now()
    where g.searches < v_global_limit
  returning g.searches into v_global;

  if v_global is null then
    select g.searches into v_global from public.youtube_search_daily g where g.day = v_day;
    select u.searches into v_user
    from public.youtube_search_usage u
    where u.user_id = v_me and u.day = v_day;
    v_user := coalesce(v_user, 0);

    return query select
      false,
      v_user,
      greatest(v_user_limit - v_user, 0),
      0,
      v_reset;
    return;
  end if;

  insert into public.youtube_search_usage as u (user_id, day, searches)
  values (v_me, v_day, 1)
  on conflict (user_id, day) do update
    set searches = u.searches + 1,
        updated_at = now()
    where u.searches < v_user_limit
  returning u.searches into v_user;

  if v_user is null then
    -- This user is capped: give the app-wide unit back and report it.
    update public.youtube_search_daily g
      set searches = greatest(g.searches - 1, 0)
      where g.day = v_day
      returning g.searches into v_global;

    select u.searches into v_user
    from public.youtube_search_usage u
    where u.user_id = v_me and u.day = v_day;

    return query select
      false,
      coalesce(v_user, v_user_limit),
      0,
      greatest(v_global_limit - coalesce(v_global, 0), 0),
      v_reset;
    return;
  end if;

  return query select
    true,
    v_user,
    greatest(v_user_limit - v_user, 0),
    greatest(v_global_limit - v_global, 0),
    v_reset;
end;
$function$;

revoke all on function public.consume_youtube_search(integer, integer) from public;
revoke all on function public.consume_youtube_search(integer, integer) from anon;
grant execute on function public.consume_youtube_search(integer, integer) to authenticated;

-- Read-only version: what is left right now, without spending anything.
-- Used when a search is answered from the cache, so the label stays honest.
create or replace function public.youtube_search_allowance(
  p_limit integer default 100,
  p_global_limit integer default 95
)
returns table (
  used integer,
  remaining integer,
  global_remaining integer,
  resets_at timestamptz
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_me uuid := auth.uid();
  v_user_limit integer := greatest(coalesce(p_limit, 100), 1);
  v_global_limit integer := greatest(coalesce(p_global_limit, 95), 1);
  v_day date := (now() at time zone 'utc')::date;
  v_user integer;
  v_global integer;
begin
  if v_me is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select u.searches into v_user
  from public.youtube_search_usage u
  where u.user_id = v_me and u.day = v_day;
  select g.searches into v_global
  from public.youtube_search_daily g
  where g.day = v_day;

  v_user := coalesce(v_user, 0);
  v_global := coalesce(v_global, 0);

  return query select
    v_user,
    greatest(v_user_limit - v_user, 0),
    greatest(v_global_limit - v_global, 0),
    ((v_day + 1)::timestamp at time zone 'utc');
end;
$function$;

revoke all on function public.youtube_search_allowance(integer, integer) from public;
revoke all on function public.youtube_search_allowance(integer, integer) from anon;
grant execute on function public.youtube_search_allowance(integer, integer) to authenticated;

-- ── housekeeping ──────────────────────────────────────────────────────────

-- Drops yesterday-and-older counters and expired cache pages.
create or replace function public.prune_youtube_search_usage()
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  delete from public.youtube_search_usage
  where day < ((now() at time zone 'utc')::date - 2);

  delete from public.youtube_search_daily
  where day < ((now() at time zone 'utc')::date - 2);

  delete from public.youtube_search_cache
  where expires_at < now();
end;
$function$;

revoke all on function public.prune_youtube_search_usage() from public;
revoke all on function public.prune_youtube_search_usage() from anon;
