/**
 * Donkey (Kazhutakali) — client for the server-authoritative table.
 *
 * The server owns the deck and validates every move. This module only
 * *describes* the public state and offers pure helpers the UI uses to sort a
 * hand and grey out cards that cannot be played. Nothing here can reveal an
 * opponent's cards: `fetchDonkeyGame` returns the caller's own hand, and the
 * realtime subscription is filtered by RLS to the caller's own row.
 */
import { supabase } from './supabase';

export type Suit = 'S' | 'H' | 'D' | 'C';
export type DonkeyStatus = 'lobby' | 'playing' | 'finished';

export const SUITS: Suit[] = ['S', 'H', 'D', 'C'];

export const SUIT_GLYPH: Record<Suit, string> = {
  S: '♠',
  H: '♥',
  D: '♦',
  C: '♣',
};

export const SUIT_NAME: Record<Suit, string> = {
  S: 'spades',
  H: 'hearts',
  D: 'diamonds',
  C: 'clubs',
};

export type DonkeyPlayer = {
  id: string;
  name: string;
  seat: number;
  cardCount: number;
  out?: boolean;
  left?: boolean;
};

export type DonkeyPileCard = { seat: number; card: string };

export type DonkeyLast = {
  seat: number | null;
  card?: string | null;
  message: string;
} | null;

export type DonkeyState = {
  version: number;
  status: DonkeyStatus;
  hostId: string | null;
  players: DonkeyPlayer[];
  turn: number | null;
  leadSuit: Suit | null;
  pile: DonkeyPileCard[];
  highestSeat: number | null;
  trickSeats: number[];
  trick: number;
  last: DonkeyLast;
  log: string[];
  loser: string | null;
  loserName: string | null;
};

export type DonkeySnapshot = {
  gameId: string;
  code: string;
  chatId: string | null;
  status: DonkeyStatus;
  hostId: string;
  state: DonkeyState;
  /** Only ever the caller's cards. */
  hand: string[];
  /** The caller's seat, or null for a chat member watching the lobby. */
  me: number | null;
  serverTime: number;
};

export type DonkeyGameRow = {
  id: string;
  code: string;
  chat_id: string | null;
  host_id: string;
  status: DonkeyStatus;
  player_ids: string[];
  state: any;
};

/* ── card helpers ─────────────────────────────────────────────────────── */

const CARD_RE = /^(10|[2-9JQKA])[SHDC]$/;

export function isCard(value: unknown): value is string {
  return typeof value === 'string' && CARD_RE.test(value);
}

export function suitOf(card: string): Suit | null {
  return isCard(card) ? (card.slice(-1) as Suit) : null;
}

export function rankLabel(card: string): string {
  return isCard(card) ? card.slice(0, -1) : '';
}

export function rankOf(card: string): number {
  if (!isCard(card)) return 0;
  const rank = card.slice(0, -1);
  switch (rank) {
    case 'A':
      return 14;
    case 'K':
      return 13;
    case 'Q':
      return 12;
    case 'J':
      return 11;
    default:
      return Number(rank) || 0;
  }
}

/** `AS` → `A♠`. */
export function cardLabel(card: string): string {
  const suit = suitOf(card);
  return suit ? `${rankLabel(card)}${SUIT_GLYPH[suit]}` : card;
}

export function isRedCard(card: string): boolean {
  const suit = suitOf(card);
  return suit === 'H' || suit === 'D';
}

/**
 * Spades, hearts, diamonds, clubs — each suit grouped, high cards first. A
 * stable order makes the fan feel like a hand instead of a random pile.
 */
export function sortHand(cards: string[]): string[] {
  const suitOrder: Record<string, number> = { S: 0, H: 1, D: 2, C: 3 };
  return [...cards]
    .filter(isCard)
    .sort((a, b) => {
      const sa = suitOrder[suitOf(a) ?? 'S'];
      const sb = suitOrder[suitOf(b) ?? 'S'];
      if (sa !== sb) return sa - sb;
      return rankOf(b) - rankOf(a);
    });
}

/**
 * The cards the rules will actually accept. With no lead suit everything is
 * legal; otherwise you must follow when you can and may only cut when void.
 */
export function playableCards(hand: string[], leadSuit: Suit | null): string[] {
  const cards = hand.filter(isCard);
  if (!leadSuit) return cards;
  const following = cards.filter(card => suitOf(card) === leadSuit);
  return following.length > 0 ? following : cards;
}

export function canPlay(
  hand: string[],
  card: string,
  leadSuit: Suit | null
): boolean {
  if (!isCard(card) || !hand.includes(card)) return false;
  return playableCards(hand, leadSuit).includes(card);
}

export function currentPlayer(state: DonkeyState): DonkeyPlayer | null {
  if (state.turn == null) return null;
  return state.players.find(p => p.seat === state.turn) ?? null;
}

export function isMyTurn(state: DonkeyState, me: number | null): boolean {
  return state.status === 'playing' && me != null && state.turn === me;
}

/** Players other than me, in clockwise seat order after my seat. */
export function opponents(
  state: DonkeyState,
  me: number | null
): DonkeyPlayer[] {
  const others = state.players.filter(p => p.seat !== me);
  if (me == null) return [...others].sort((a, b) => a.seat - b.seat);
  return [...others].sort(
    (a, b) => ((a.seat - me + 8) % 8) - ((b.seat - me + 8) % 8)
  );
}

/* ── state normalisation ──────────────────────────────────────────────── */

function normalisePlayer(raw: any, index: number): DonkeyPlayer {
  return {
    id: String(raw?.id ?? ''),
    name: String(raw?.name ?? 'Player'),
    seat: Number.isFinite(raw?.seat) ? Number(raw.seat) : index,
    cardCount: Math.max(0, Number(raw?.cardCount ?? 0)),
    out: raw?.out === true,
    left: raw?.left === true,
  };
}

/** Realtime and RPC payloads both pass through here before touching the UI. */
export function normalizeState(raw: any): DonkeyState {
  const players = Array.isArray(raw?.players)
    ? raw.players.map(normalisePlayer)
    : [];
  const leadSuit =
    raw?.leadSuit === 'S' ||
    raw?.leadSuit === 'H' ||
    raw?.leadSuit === 'D' ||
    raw?.leadSuit === 'C'
      ? (raw.leadSuit as Suit)
      : null;
  return {
    version: Number(raw?.version ?? 0),
    status:
      raw?.status === 'playing' || raw?.status === 'finished'
        ? raw.status
        : 'lobby',
    hostId: raw?.hostId ? String(raw.hostId) : null,
    players,
    turn: Number.isFinite(raw?.turn) ? Number(raw.turn) : null,
    leadSuit,
    pile: Array.isArray(raw?.pile)
      ? raw.pile
          .filter((p: any) => isCard(p?.card))
          .map((p: any) => ({ seat: Number(p.seat ?? 0), card: String(p.card) }))
      : [],
    highestSeat: Number.isFinite(raw?.highestSeat)
      ? Number(raw.highestSeat)
      : null,
    trickSeats: Array.isArray(raw?.trickSeats)
      ? raw.trickSeats.map(Number).filter(Number.isFinite)
      : [],
    trick: Number(raw?.trick ?? 0),
    last:
      raw?.last && typeof raw.last.message === 'string'
        ? {
            seat: Number.isFinite(raw.last.seat) ? Number(raw.last.seat) : null,
            card: isCard(raw.last.card) ? raw.last.card : null,
            message: raw.last.message,
          }
        : null,
    log: Array.isArray(raw?.log)
      ? raw.log.filter((line: any) => typeof line === 'string').slice(0, 8)
      : [],
    loser: raw?.loser ? String(raw.loser) : null,
    loserName: raw?.loserName ? String(raw.loserName) : null,
  };
}

export function normalizeSnapshot(raw: any): DonkeySnapshot {
  const state = normalizeState(raw?.state);
  return {
    gameId: String(raw?.gameId ?? ''),
    code: String(raw?.code ?? ''),
    chatId: raw?.chatId ? String(raw.chatId) : null,
    status: state.status,
    hostId: String(raw?.hostId ?? state.hostId ?? ''),
    state,
    hand: Array.isArray(raw?.hand) ? raw.hand.filter(isCard) : [],
    me: Number.isFinite(raw?.me) ? Number(raw.me) : null,
    serverTime: Number(raw?.serverTime ?? Date.now()),
  };
}

/** Fold a realtime `donkey_games` row into the last known snapshot. */
export function snapshotFromRow(
  row: any,
  myId: string | null,
  hand: string[]
): DonkeySnapshot {
  const state = normalizeState(row?.state);
  const me =
    myId != null
      ? state.players.find(p => p.id === myId)?.seat ?? null
      : null;
  return {
    gameId: String(row?.id ?? ''),
    code: String(row?.code ?? ''),
    chatId: row?.chat_id ? String(row.chat_id) : null,
    status:
      row?.status === 'playing' || row?.status === 'finished'
        ? row.status
        : state.status,
    hostId: String(row?.host_id ?? state.hostId ?? ''),
    state,
    hand: hand.filter(isCard),
    me,
    serverTime: Date.now(),
  };
}

/* ── RPCs ─────────────────────────────────────────────────────────────── */

function unwrap<T>(data: T | null, error: { message: string } | null): T {
  if (error) throw new Error(error.message);
  if (data == null) throw new Error('The table did not answer');
  return data;
}

export async function createDonkeyGame(chatId?: string | null): Promise<string> {
  const { data, error } = await supabase.rpc('donkey_create', {
    p_chat_id: chatId ?? null,
  });
  return unwrap(data as string | null, error);
}

/** Latest table the caller can see for a chat, or null. */
export async function findDonkeyGame(chatId?: string | null): Promise<string | null> {
  const { data, error } = await supabase.rpc('donkey_active', {
    p_chat_id: chatId ?? null,
  });
  if (error) throw new Error(error.message);
  return (data as string | null) ?? null;
}

export async function fetchDonkeyGame(gameId: string): Promise<DonkeySnapshot> {
  const { data, error } = await supabase.rpc('donkey_state', {
    p_game_id: gameId,
  });
  return normalizeSnapshot(unwrap(data, error));
}

export async function joinDonkeyGame(
  gameId: string,
  code?: string | null
): Promise<DonkeySnapshot> {
  const { data, error } = await supabase.rpc('donkey_join', {
    p_game_id: gameId,
    p_code: code ?? null,
  });
  return normalizeSnapshot(unwrap(data, error));
}

export async function joinDonkeyByCode(code: string): Promise<DonkeySnapshot> {
  const { data, error } = await supabase.rpc('donkey_join_code', {
    p_code: code.trim().toUpperCase(),
  });
  return normalizeSnapshot(unwrap(data, error));
}

export async function startDonkeyGame(gameId: string): Promise<DonkeySnapshot> {
  const { data, error } = await supabase.rpc('donkey_start', {
    p_game_id: gameId,
  });
  return normalizeSnapshot(unwrap(data, error));
}

export async function playDonkeyCard(
  gameId: string,
  card: string
): Promise<DonkeySnapshot> {
  const { data, error } = await supabase.rpc('donkey_play', {
    p_game_id: gameId,
    p_card: card,
  });
  return normalizeSnapshot(unwrap(data, error));
}

export async function leaveDonkeyGame(gameId: string): Promise<void> {
  const { error } = await supabase.rpc('donkey_leave', { p_game_id: gameId });
  if (error) throw new Error(error.message);
}

/* ── realtime ─────────────────────────────────────────────────────────── */

export type DonkeyRealtimeHandlers = {
  onGame: (row: DonkeyGameRow) => void;
  onHand: (cards: string[]) => void;
  onResync?: () => void;
};

/**
 * One channel for a table. The `donkey_games` stream carries public state; the
 * `donkey_hands` stream is filtered by RLS to the caller's own row, so even a
 * malicious client that subscribes here receives nobody else's cards.
 */
export function subscribeToDonkey(
  gameId: string,
  handlers: DonkeyRealtimeHandlers
): () => void {
  let everJoined = false;
  const channel = supabase
    .channel(`donkey:${gameId}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'donkey_games',
        filter: `id=eq.${gameId}`,
      },
      (payload: any) => {
        if (payload?.new?.state) handlers.onGame(payload.new as DonkeyGameRow);
      }
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'donkey_hands',
        filter: `game_id=eq.${gameId}`,
      },
      (payload: any) => {
        const cards = payload?.new?.cards;
        if (Array.isArray(cards)) handlers.onHand(cards.filter(isCard));
      }
    )
    .subscribe((status: string) => {
      if (status !== 'SUBSCRIBED') return;
      const reconnected = everJoined;
      everJoined = true;
      if (reconnected) handlers.onResync?.();
    });

  return () => {
    try {
      supabase.removeChannel(channel);
    } catch {
      // best effort — the channel may already be gone
    }
  };
}
