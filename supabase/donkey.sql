-- Donkey (Kazhutakali) — server-authoritative card game.
--
-- Design notes
--   * Every rule runs inside Postgres. The client only ever sends "play this
--     card"; the server checks the turn, that the card is really in the
--     caller's hand and that the lead suit is followed.
--   * `donkey_games.state` is public table information (turn, pile, card
--     counts). It never contains a hand.
--   * `donkey_hands` holds the cards. RLS lets a player read exactly one row:
--     their own. Realtime applies the same policy, so hands cannot leak over
--     the wire even if the client asks for the whole table.
--   * All mutations are SECURITY DEFINER functions; the tables themselves are
--     read-only for clients.
--
-- Rules implemented (Kazhutakali suit-follow version)
--   * 3–8 players, one 52-card deck, A(14) > K > Q > J > 10 … 2, no trumps.
--   * The Ace of Spades holder starts by playing it.
--   * Follow the lead suit when you can; the highest lead-suit card wins the
--     trick and leads next.
--   * You cannot follow → you may play anything ("vettu" / cut). The trick
--     stops at once, the highest lead-suit card so far picks up the whole
--     pile (including the cut card) and leads next.
--   * Empty your hand and you are safe. The last player still holding cards
--     is the Donkey.

create table if not exists public.donkey_games (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,
  chat_id     uuid references public.chats (id) on delete set null,
  host_id     uuid not null references public.users (id) on delete cascade,
  status      text not null default 'lobby'
              check (status in ('lobby', 'playing', 'finished')),
  player_ids  uuid[] not null default '{}',
  state       jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists donkey_games_chat on public.donkey_games (chat_id, updated_at desc);
create index if not exists donkey_games_code on public.donkey_games (code);

create table if not exists public.donkey_hands (
  game_id  uuid not null references public.donkey_games (id) on delete cascade,
  user_id  uuid not null references public.users (id) on delete cascade,
  cards    jsonb not null default '[]'::jsonb,
  primary key (game_id, user_id)
);

alter table public.donkey_games enable row level security;
alter table public.donkey_hands enable row level security;

-- Chat membership helper. SECURITY DEFINER so policies can use it without
-- recursing through chat_members' own RLS.
create or replace function public.donkey_is_chat_member(p_chat_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $function$
  select p_chat_id is not null and exists (
    select 1 from public.chat_members
    where chat_id = p_chat_id and user_id = auth.uid()
  );
$function$;

-- Players see the public table; every member of the linked chat sees it too so
-- a Corom can discover an open table. Hands are a different table entirely.
drop policy if exists "donkey games for players and chat" on public.donkey_games;
create policy "donkey games for players and chat"
  on public.donkey_games for select
  using (
    auth.uid() = any (player_ids)
    or public.donkey_is_chat_member(chat_id)
  );

-- Exactly one readable row per player: their own hand.
drop policy if exists "donkey hands are private" on public.donkey_hands;
create policy "donkey hands are private"
  on public.donkey_hands for select
  using (auth.uid() = user_id);

-- Clients never write directly.
revoke insert, update, delete on public.donkey_games from public, anon, authenticated;
revoke insert, update, delete on public.donkey_hands from public, anon, authenticated;
revoke select on public.donkey_games from anon;
revoke select on public.donkey_hands from anon;
grant select on public.donkey_games to authenticated;
grant select on public.donkey_hands to authenticated;

-- Realtime needs the tables in the publication. Postgres Changes evaluates the
-- SELECT policies above for every subscriber, which is what keeps hands
-- private even on the broadcast path.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'donkey_games'
  ) then
    alter publication supabase_realtime add table public.donkey_games;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'donkey_hands'
  ) then
    alter publication supabase_realtime add table public.donkey_hands;
  end if;
end
$$;

/* ── card helpers ─────────────────────────────────────────────────────── */

create or replace function public.donkey_rank(p_card text)
returns integer
language sql
immutable
as $function$
  select case left(p_card, length(p_card) - 1)
    when 'A' then 14
    when 'K' then 13
    when 'Q' then 12
    when 'J' then 11
    else left(p_card, length(p_card) - 1)::integer
  end;
$function$;

create or replace function public.donkey_card_label(p_card text)
returns text
language sql
immutable
as $function$
  select left(p_card, length(p_card) - 1) ||
    case right(p_card, 1)
      when 'S' then '♠'
      when 'H' then '♥'
      when 'D' then '♦'
      when 'C' then '♣'
      else '?'
    end;
$function$;

/**
 * Next seat clockwise that still holds cards. `p_from` is skipped, so this is
 * both "whose turn is next" and "who leads after a winner goes out".
 */
create or replace function public.donkey_next_seat(p_players jsonb, p_from integer)
returns integer
language sql
immutable
as $function$
  with active as (
    select (p ->> 'seat')::integer as seat
    from jsonb_array_elements(p_players) p
    where coalesce((p ->> 'cardCount')::integer, 0) > 0
      and coalesce((p ->> 'left')::boolean, false) = false
  )
  select coalesce(
    (select min(seat) from active where seat > p_from),
    (select min(seat) from active)
  );
$function$;

create or replace function public.donkey_player_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $function$
  select coalesce(
    nullif(btrim(u.name), ''),
    nullif(btrim(u.email), ''),
    nullif(btrim(u.phone), ''),
    'Player'
  )
  from public.users u
  where u.id = p_user_id;
$function$;

/** Turns the current hand table into the public `players` array. */
create or replace function public.donkey_active_seats(p_players jsonb)
returns jsonb
language sql
immutable
as $function$
  select coalesce(
    jsonb_agg((p ->> 'seat')::integer order by (p ->> 'seat')::integer),
    '[]'::jsonb
  )
  from jsonb_array_elements(p_players) p
  where coalesce((p ->> 'cardCount')::integer, 0) > 0;
$function$;

/* ── snapshot ─────────────────────────────────────────────────────────── */

/**
 * Everything this caller is allowed to know: the public state plus their own
 * hand. Chat members who are not seated may read the public state (so they can
 * see the lobby and join) but always get an empty hand.
 */
create or replace function public.donkey_state(p_game_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_me uuid := auth.uid();
  g public.donkey_games%rowtype;
  v_seat integer;
  v_hand jsonb := '[]'::jsonb;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  select * into g from public.donkey_games where id = p_game_id;
  if not found then
    raise exception 'Game not found';
  end if;

  if not (v_me = any (g.player_ids)) and not public.donkey_is_chat_member(g.chat_id) then
    raise exception 'You are not at this table';
  end if;

  select (p ->> 'seat')::integer into v_seat
  from jsonb_array_elements(coalesce(g.state -> 'players', '[]'::jsonb)) p
  where p ->> 'id' = v_me::text;

  if v_me = any (g.player_ids) then
    select cards into v_hand
    from public.donkey_hands
    where game_id = g.id and user_id = v_me;
  end if;

  return jsonb_build_object(
    'gameId', g.id,
    'code', g.code,
    'chatId', g.chat_id,
    'status', g.status,
    'hostId', g.host_id,
    'state', g.state,
    'hand', coalesce(v_hand, '[]'::jsonb),
    'me', v_seat,
    'serverTime', (extract(epoch from now()) * 1000)::bigint
  );
end;
$function$;

/* ── create / discover / join ─────────────────────────────────────────── */

create or replace function public.donkey_create(p_chat_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_me uuid := auth.uid();
  v_name text;
  v_code text;
  v_id uuid := gen_random_uuid();
  v_state jsonb;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  if p_chat_id is not null and not public.donkey_is_chat_member(p_chat_id) then
    raise exception 'You are not in this chat';
  end if;

  v_name := public.donkey_player_name(v_me);

  loop
    v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    exit when not exists (select 1 from public.donkey_games where code = v_code);
  end loop;

  v_state := jsonb_build_object(
    'version', 1,
    'status', 'lobby',
    'hostId', v_me,
    'players', jsonb_build_array(
      jsonb_build_object(
        'id', v_me,
        'name', v_name,
        'seat', 0,
        'cardCount', 0,
        'out', false
      )
    ),
    'turn', null,
    'leadSuit', null,
    'pile', '[]'::jsonb,
    'highestSeat', null,
    'trickSeats', '[]'::jsonb,
    'trick', 0,
    'last', null,
    'log', '[]'::jsonb,
    'loser', null,
    'loserName', null
  );

  insert into public.donkey_games (id, code, chat_id, host_id, status, player_ids, state)
  values (v_id, v_code, p_chat_id, v_me, 'lobby', array[v_me], v_state);

  return v_id;
end;
$function$;

/**
 * Latest table this caller can see for a chat (open, running, or recently
 * finished). Null means "start a new one".
 */
create or replace function public.donkey_active(p_chat_id uuid default null)
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_me uuid := auth.uid();
  v_id uuid;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  if p_chat_id is not null and not public.donkey_is_chat_member(p_chat_id) then
    return null;
  end if;

  select g.id into v_id
  from public.donkey_games g
  where g.updated_at > now() - interval '2 hours'
    and (
      (p_chat_id is null and v_me = any (g.player_ids))
      or (p_chat_id is not null and g.chat_id = p_chat_id)
    )
    and (
      g.status in ('lobby', 'playing')
      or (g.status = 'finished' and g.updated_at > now() - interval '30 minutes')
    )
  order by g.updated_at desc
  limit 1;

  return v_id;
end;
$function$;

/**
 * Takes a seat. Joining is allowed:
 *   * from the lobby, for any member of the linked chat, or with the code,
 *   * while playing, only to reclaim an existing seat (reconnect).
 */
create or replace function public.donkey_join(p_game_id uuid, p_code text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_me uuid := auth.uid();
  g public.donkey_games%rowtype;
  v_players jsonb;
  v_seat integer;
  v_name text;
  v_code text := upper(btrim(coalesce(p_code, '')));
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  select * into g from public.donkey_games where id = p_game_id for update;
  if not found then
    raise exception 'Game not found';
  end if;

  if v_me = any (g.player_ids) then
    return public.donkey_state(g.id);
  end if;

  if g.status <> 'lobby' then
    raise exception 'That table has already started';
  end if;

  if g.chat_id is not null
     and not public.donkey_is_chat_member(g.chat_id)
     and v_code <> g.code then
    raise exception 'Ask the host for the table code';
  end if;

  v_players := coalesce(g.state -> 'players', '[]'::jsonb);
  if jsonb_array_length(v_players) >= 8 then
    raise exception 'That table is full';
  end if;

  select coalesce(max((p ->> 'seat')::integer) + 1, 0) into v_seat
  from jsonb_array_elements(v_players) p;

  v_name := public.donkey_player_name(v_me);

  v_players := v_players || jsonb_build_array(
    jsonb_build_object(
      'id', v_me,
      'name', v_name,
      'seat', v_seat,
      'cardCount', 0,
      'out', false
    )
  );

  update public.donkey_games
  set player_ids = array_append(player_ids, v_me),
      state = g.state
        || jsonb_build_object(
             'version', coalesce((g.state ->> 'version')::integer, 0) + 1,
             'players', v_players
           ),
      updated_at = now()
  where id = g.id;

  return public.donkey_state(g.id);
end;
$function$;

create or replace function public.donkey_join_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_id uuid;
  v_code text := upper(btrim(coalesce(p_code, '')));
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  select id into v_id
  from public.donkey_games
  where code = v_code and status in ('lobby', 'playing')
  order by updated_at desc
  limit 1;

  if v_id is null then
    raise exception 'No table with that code';
  end if;

  return public.donkey_join(v_id, v_code);
end;
$function$;

/* ── deal / start ─────────────────────────────────────────────────────── */

create or replace function public.donkey_start(p_game_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_me uuid := auth.uid();
  g public.donkey_games%rowtype;
  v_players jsonb;
  v_base jsonb;
  v_n integer;
  v_hands jsonb;
  v_as_seat integer;
  v_as_hand jsonb;
  v_turn integer;
  v_trick_seats jsonb;
  v_state jsonb;
  v_seat integer;
  v_cards jsonb;
  v_name text;
  v_msg text;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  select * into g from public.donkey_games where id = p_game_id for update;
  if not found then
    raise exception 'Game not found';
  end if;

  if g.host_id <> v_me then
    raise exception 'Only the host can start';
  end if;

  if g.status = 'playing' then
    raise exception 'The game has already started';
  end if;

  -- Rebuild the roster, dropping anyone who left and assigning fresh seats.
  select coalesce(jsonb_agg(p order by (p ->> 'seat')::integer), '[]'::jsonb)
  into v_base
  from jsonb_array_elements(coalesce(g.state -> 'players', '[]'::jsonb)) p
  where coalesce((p ->> 'left')::boolean, false) = false;

  if jsonb_array_length(v_base) < 3 then
    raise exception 'You need at least 3 players';
  end if;
  if jsonb_array_length(v_base) > 8 then
    raise exception 'A table seats at most 8 players';
  end if;

  select jsonb_agg(
           jsonb_build_object(
             'id', s.id,
             'name', s.name,
             'seat', s.seat,
             'cardCount', 0,
             'out', false
           )
           order by s.old_seat
         )
  into v_players
  from (
    select
      p ->> 'id' as id,
      coalesce(p ->> 'name', 'Player') as name,
      (p ->> 'seat')::integer as old_seat,
      (row_number() over (order by (p ->> 'seat')::integer)) - 1 as seat
    from jsonb_array_elements(v_base) p
  ) s;

  v_n := jsonb_array_length(v_players);

  -- Shuffle 52 cards and deal them round-robin.
  with deck as (
    select r || s as card
    from unnest(array['2','3','4','5','6','7','8','9','10','J','Q','K','A']) r
    cross join unnest(array['S','H','D','C']) s
  ),
  shuffled as (
    select card, row_number() over (order by random()) - 1 as idx
    from deck
  ),
  dealt as (
    select (idx % v_n) as seat, card, idx
    from shuffled
  )
  select jsonb_object_agg(seat::text, cards)
  into v_hands
  from (
    select seat, jsonb_agg(card order by idx) as cards
    from dealt
    group by seat
  ) d;

  delete from public.donkey_hands where game_id = g.id;

  for v_seat in 0 .. v_n - 1 loop
    v_cards := coalesce(v_hands -> v_seat::text, '[]'::jsonb);

    insert into public.donkey_hands (game_id, user_id, cards)
    values (g.id, ((v_players -> v_seat) ->> 'id')::uuid, v_cards);

    v_players := jsonb_set(
      v_players,
      array[v_seat::text, 'cardCount'],
      to_jsonb(jsonb_array_length(v_cards))
    );
  end loop;

  -- Find the Ace of Spades and play it face up to open the first trick.
  select (p ->> 'seat')::integer into v_as_seat
  from jsonb_array_elements(v_players) p
  where exists (
    select 1 from public.donkey_hands h
    where h.game_id = g.id
      and h.user_id = (p ->> 'id')::uuid
      and h.cards ? 'AS'
  );

  if v_as_seat is null then
    raise exception 'The deal went wrong (no Ace of Spades)';
  end if;

  update public.donkey_hands
  set cards = (
    select coalesce(jsonb_agg(c), '[]'::jsonb)
    from jsonb_array_elements_text(cards) c
    where c <> 'AS'
  )
  where game_id = g.id
    and user_id = (v_players -> v_as_seat ->> 'id')::uuid
  returning cards into v_as_hand;

  v_players := jsonb_set(
    v_players,
    array[v_as_seat::text, 'cardCount'],
    to_jsonb(jsonb_array_length(v_as_hand))
  );

  v_turn := public.donkey_next_seat(v_players, v_as_seat);

  select coalesce(
           jsonb_agg(distinct s order by s),
           '[]'::jsonb
         )
  into v_trick_seats
  from (
    select (p ->> 'seat')::integer as s
    from jsonb_array_elements(v_players) p
    where (p ->> 'cardCount')::integer > 0
    union
    select v_as_seat
  ) t;

  v_name := v_players -> v_as_seat ->> 'name';
  v_msg := format('%s starts with the Ace of Spades.', v_name);

  v_state := jsonb_build_object(
    'version', coalesce((g.state ->> 'version')::integer, 0) + 1,
    'status', 'playing',
    'hostId', g.host_id,
    'players', v_players,
    'turn', v_turn,
    'leadSuit', 'S',
    'pile', jsonb_build_array(jsonb_build_object('seat', v_as_seat, 'card', 'AS')),
    'highestSeat', v_as_seat,
    'trickSeats', v_trick_seats,
    'trick', 1,
    'last', jsonb_build_object('seat', v_as_seat, 'card', 'AS', 'message', v_msg),
    'log', jsonb_build_array(v_msg),
    'loser', null,
    'loserName', null
  );

  update public.donkey_games
  set status = 'playing', state = v_state, updated_at = now()
  where id = g.id;

  return public.donkey_state(g.id);
end;
$function$;

/* ── play a card ──────────────────────────────────────────────────────── */

create or replace function public.donkey_play(p_game_id uuid, p_card text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_me uuid := auth.uid();
  g public.donkey_games%rowtype;
  v_state jsonb;
  v_players jsonb;
  v_my_seat integer;
  v_hand jsonb;
  v_card text;
  v_lead text;
  v_pile jsonb;
  v_high_card text;
  v_highest integer;
  v_turn integer;
  v_trick_seats jsonb;
  v_trick integer;
  v_picker integer;
  v_pile_cards jsonb;
  v_win_card text;
  v_winner integer;
  v_resolved boolean := false;
  v_players_json jsonb;
  v_msg text;
  v_my_name text;
  v_remaining jsonb;
  v_status text := 'playing';
  v_loser uuid;
  v_loser_name text;
  v_log jsonb;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  select * into g from public.donkey_games where id = p_game_id for update;
  if not found then
    raise exception 'Game not found';
  end if;
  if g.status <> 'playing' then
    raise exception 'The game is not running';
  end if;

  v_state := g.state;
  v_players := coalesce(v_state -> 'players', '[]'::jsonb);

  select (p ->> 'seat')::integer into v_my_seat
  from jsonb_array_elements(v_players) p
  where p ->> 'id' = v_me::text;

  if v_my_seat is null then
    raise exception 'You are not at this table';
  end if;

  if (v_state ->> 'turn') is null
     or (v_state ->> 'turn')::integer <> v_my_seat then
    raise exception 'It is not your turn';
  end if;

  v_card := upper(btrim(coalesce(p_card, '')));
  if v_card !~ '^(10|[2-9JQKA])[SHDC]$' then
    raise exception 'That is not a card';
  end if;

  select cards into v_hand
  from public.donkey_hands
  where game_id = g.id and user_id = v_me
  for update;

  if v_hand is null then
    raise exception 'Your hand is missing';
  end if;
  if not (v_hand ? v_card) then
    raise exception 'That card is not in your hand';
  end if;

  v_lead := nullif(v_state ->> 'leadSuit', '');

  -- Follow suit when you can. Not having the lead suit is what unlocks a cut.
  if v_lead is not null and right(v_card, 1) <> v_lead then
    if exists (
      select 1 from jsonb_array_elements_text(v_hand) c
      where right(c, 1) = v_lead
    ) then
      raise exception 'You must follow the lead suit';
    end if;
  end if;

  -- Take the card out of the private hand first; every path below works from
  -- the post-play counts.
  v_hand := (
    select coalesce(jsonb_agg(c order by c), '[]'::jsonb)
    from jsonb_array_elements_text(v_hand) c
    where c <> v_card
  );
  update public.donkey_hands
  set cards = v_hand
  where game_id = g.id and user_id = v_me;

  v_players := jsonb_set(
    v_players,
    array[v_my_seat::text, 'cardCount'],
    to_jsonb(jsonb_array_length(v_hand))
  );

  v_my_name := v_players -> v_my_seat ->> 'name';
  v_pile := coalesce(v_state -> 'pile', '[]'::jsonb)
    || jsonb_build_array(jsonb_build_object('seat', v_my_seat, 'card', v_card));
  v_msg := format('%s played %s.', v_my_name, public.donkey_card_label(v_card));
  v_trick := coalesce((v_state ->> 'trick')::integer, 0);

  if v_lead is null then
    -- First card of a new trick.
    v_lead := right(v_card, 1);
    v_highest := v_my_seat;
    v_trick := v_trick + 1;

    -- The leader counts even if this was their last card, otherwise the trick
    -- would resolve one play too early.
    select coalesce(jsonb_agg(distinct s order by s), '[]'::jsonb)
    into v_trick_seats
    from (
      select (p ->> 'seat')::integer as s
      from jsonb_array_elements(v_players) p
      where (p ->> 'cardCount')::integer > 0
      union
      select v_my_seat
    ) t;

    v_turn := public.donkey_next_seat(v_players, v_my_seat);

  elsif right(v_card, 1) = v_lead then
    -- Followed suit: highest lead-suit card still wins.
    v_highest := coalesce((v_state ->> 'highestSeat')::integer, v_my_seat);

    select e ->> 'card' into v_high_card
    from jsonb_array_elements(v_pile) e
    where (e ->> 'seat')::integer = v_highest
      and right(e ->> 'card', 1) = v_lead
    order by public.donkey_rank(e ->> 'card') desc
    limit 1;

    if public.donkey_rank(v_card) > coalesce(public.donkey_rank(v_high_card), 0) then
      v_highest := v_my_seat;
    end if;

    v_trick_seats := coalesce(v_state -> 'trickSeats', '[]'::jsonb);

    if jsonb_array_length(v_pile) >= jsonb_array_length(v_trick_seats) then
      -- Everyone who was in this trick has played: resolve it.
      v_winner := v_highest;
      v_pile_cards := v_pile;

      select e ->> 'card' into v_win_card
      from jsonb_array_elements(v_pile_cards) e
      where (e ->> 'seat')::integer = v_winner
        and right(e ->> 'card', 1) = v_lead
      order by public.donkey_rank(e ->> 'card') desc
      limit 1;

      v_pile := '[]'::jsonb;
      v_lead := null;
      v_highest := null;
      v_trick := v_trick + 1;
      v_resolved := true;

      if (v_players -> v_winner ->> 'cardCount')::integer = 0 then
        v_turn := public.donkey_next_seat(v_players, v_winner);
        v_msg := format('%s wins the trick and is safe!', v_players -> v_winner ->> 'name');
      else
        v_turn := v_winner;
        v_msg := format(
          '%s wins the trick with %s.',
          v_players -> v_winner ->> 'name',
          public.donkey_card_label(v_win_card)
        );
      end if;
    else
      v_turn := public.donkey_next_seat(v_players, v_my_seat);
    end if;

  else
    -- Vettu / cut. The trick stops immediately; the highest lead-suit card so
    -- far picks up the entire pile, cut card included, and leads next.
    v_picker := coalesce((v_state ->> 'highestSeat')::integer, v_my_seat);
    v_pile_cards := (
      select coalesce(jsonb_agg(e ->> 'card'), '[]'::jsonb)
      from jsonb_array_elements(v_pile) e
    );

    update public.donkey_hands
    set cards = cards || v_pile_cards
    where game_id = g.id
      and user_id = (v_players -> v_picker ->> 'id')::uuid;

    v_players := jsonb_set(
      v_players,
      array[v_picker::text, 'cardCount'],
      to_jsonb(
        (v_players -> v_picker ->> 'cardCount')::integer
        + jsonb_array_length(v_pile_cards)
      )
    );

    v_msg := format(
      '%s cut with %s — %s picks up %s cards.',
      v_my_name,
      public.donkey_card_label(v_card),
      v_players -> v_picker ->> 'name',
      jsonb_array_length(v_pile_cards)
    );

    v_pile := '[]'::jsonb;
    v_lead := null;
    v_highest := null;
    v_turn := v_picker;
    v_trick := v_trick + 1;
    v_resolved := true;
  end if;

  -- Refresh the out flags. A player who was safe can be pulled back in by a
  -- cut, so this is recomputed from the counts every time.
  select jsonb_agg(
           jsonb_set(p, '{out}', to_jsonb((p ->> 'cardCount')::integer = 0))
           order by (p ->> 'seat')::integer
         )
  into v_players
  from jsonb_array_elements(v_players) p;

  if v_resolved then
    -- Prepare the next trick's roster; the next leader will extend it with
    -- their own seat when they play the first card.
    select public.donkey_active_seats(v_players) into v_trick_seats;
  else
    v_trick_seats := coalesce(v_state -> 'trickSeats', '[]'::jsonb);
  end if;

  -- Only a resolved trick can end the game: mid-trick a cut may still hand
  -- cards back to somebody who just emptied.
  v_loser := null;
  v_loser_name := null;
  if v_resolved then
    select coalesce(jsonb_agg(p), '[]'::jsonb) into v_remaining
    from jsonb_array_elements(v_players) p
    where (p ->> 'cardCount')::integer > 0;

    if jsonb_array_length(v_remaining) <= 1 then
      v_status := 'finished';
      v_turn := null;

      if jsonb_array_length(v_remaining) = 1 then
        v_loser := (v_remaining -> 0 ->> 'id')::uuid;
        v_loser_name := v_remaining -> 0 ->> 'name';
        v_msg := v_msg || ' Last one holding cards: ' || v_loser_name || ' is the DONKEY!';
      else
        v_msg := v_msg || ' Everyone escaped — no Donkey this round.';
      end if;
    end if;
  end if;

  v_log := jsonb_build_array(v_msg) || coalesce(v_state -> 'log', '[]'::jsonb);
  if jsonb_array_length(v_log) > 8 then
    select jsonb_agg(e) into v_log
    from (
      select e from jsonb_array_elements(v_log) e limit 8
    ) t;
  end if;

  v_state := v_state || jsonb_build_object(
    'version', coalesce((v_state ->> 'version')::integer, 0) + 1,
    'status', v_status,
    'players', v_players,
    'turn', v_turn,
    'leadSuit', v_lead,
    'pile', v_pile,
    'highestSeat', v_highest,
    'trickSeats', v_trick_seats,
    'trick', v_trick,
    'last', jsonb_build_object('seat', v_my_seat, 'card', v_card, 'message', v_msg),
    'log', v_log,
    'loser', v_loser,
    'loserName', v_loser_name
  );

  update public.donkey_games
  set status = v_status, state = v_state, updated_at = now()
  where id = g.id;

  return public.donkey_state(g.id);
end;
$function$;

/* ── leaving ──────────────────────────────────────────────────────────── */

/**
 * Lobby: simply gives up the seat (the table disappears when empty).
 * Playing: leaving concedes the round — the leaver is the Donkey and the game
 *          stops for everyone. This keeps a walk-out from freezing the table.
 */
create or replace function public.donkey_leave(p_game_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_me uuid := auth.uid();
  g public.donkey_games%rowtype;
  v_players jsonb;
  v_remaining_ids uuid[];
  v_new_host uuid;
  v_msg text;
  v_name text;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  select * into g from public.donkey_games where id = p_game_id for update;
  if not found then
    return;
  end if;
  if not (v_me = any (g.player_ids)) then
    return;
  end if;

  v_name := public.donkey_player_name(v_me);

  if g.status = 'playing' then
    v_players := (
      select jsonb_agg(
               case
                 when p ->> 'id' = v_me::text then
                   jsonb_set(
                     jsonb_set(p, '{left}', 'true'::jsonb),
                     '{cardCount}', '0'::jsonb
                   )
                 else p
               end
               order by (p ->> 'seat')::integer
             )
      from jsonb_array_elements(coalesce(g.state -> 'players', '[]'::jsonb)) p
    );

    v_remaining_ids := array_remove(g.player_ids, v_me);
    v_msg := format('%s left the table — the Donkey is %s.', v_name, v_name);

    select u into v_new_host
    from unnest(v_remaining_ids) u
    limit 1;

    update public.donkey_games
    set player_ids = v_remaining_ids,
        host_id = coalesce(v_new_host, g.host_id),
        status = 'finished',
        state = g.state || jsonb_build_object(
          'version', coalesce((g.state ->> 'version')::integer, 0) + 1,
          'status', 'finished',
          'players', coalesce(v_players, '[]'::jsonb),
          'turn', null,
          'pile', '[]'::jsonb,
          'leadSuit', null,
          'highestSeat', null,
          'trickSeats', '[]'::jsonb,
          'loser', v_me,
          'loserName', v_name,
          'last', jsonb_build_object('seat', null, 'message', v_msg),
          'log', jsonb_build_array(v_msg) || coalesce(g.state -> 'log', '[]'::jsonb)
        ),
        updated_at = now()
    where id = g.id;

    delete from public.donkey_hands where game_id = g.id and user_id = v_me;
    return;
  end if;

  -- Lobby or finished: remove the seat entirely.
  v_players := (
    select coalesce(jsonb_agg(p order by (p ->> 'seat')::integer), '[]'::jsonb)
    from jsonb_array_elements(coalesce(g.state -> 'players', '[]'::jsonb)) p
    where p ->> 'id' <> v_me::text
  );

  v_remaining_ids := array_remove(g.player_ids, v_me);

  if coalesce(array_length(v_remaining_ids, 1), 0) = 0 then
    delete from public.donkey_games where id = g.id;
    return;
  end if;

  select u into v_new_host from unnest(v_remaining_ids) u limit 1;

  update public.donkey_games
  set player_ids = v_remaining_ids,
      host_id = case when g.host_id = v_me then v_new_host else g.host_id end,
      state = g.state || jsonb_build_object(
        'version', coalesce((g.state ->> 'version')::integer, 0) + 1,
        'hostId', case when g.host_id = v_me then v_new_host else g.host_id end,
        'players', v_players
      ),
      updated_at = now()
  where id = g.id;

  delete from public.donkey_hands where game_id = g.id and user_id = v_me;
end;
$function$;

/* ── grants ───────────────────────────────────────────────────────────── */

revoke all on function public.donkey_is_chat_member(uuid) from public, anon;
revoke all on function public.donkey_rank(text) from public, anon;
revoke all on function public.donkey_card_label(text) from public, anon;
revoke all on function public.donkey_next_seat(jsonb, integer) from public, anon;
revoke all on function public.donkey_player_name(uuid) from public, anon;
revoke all on function public.donkey_active_seats(jsonb) from public, anon;
revoke all on function public.donkey_state(uuid) from public, anon;
revoke all on function public.donkey_create(uuid) from public, anon;
revoke all on function public.donkey_active(uuid) from public, anon;
revoke all on function public.donkey_join(uuid, text) from public, anon;
revoke all on function public.donkey_join_code(text) from public, anon;
revoke all on function public.donkey_start(uuid) from public, anon;
revoke all on function public.donkey_play(uuid, text) from public, anon;
revoke all on function public.donkey_leave(uuid) from public, anon;

grant execute on function public.donkey_is_chat_member(uuid) to authenticated;
grant execute on function public.donkey_state(uuid) to authenticated;
grant execute on function public.donkey_create(uuid) to authenticated;
grant execute on function public.donkey_active(uuid) to authenticated;
grant execute on function public.donkey_join(uuid, text) to authenticated;
grant execute on function public.donkey_join_code(text) to authenticated;
grant execute on function public.donkey_start(uuid) to authenticated;
grant execute on function public.donkey_play(uuid, text) to authenticated;
grant execute on function public.donkey_leave(uuid) to authenticated;
