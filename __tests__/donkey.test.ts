/**
 * Pure helpers behind the Donkey table. The rules themselves live in
 * Postgres (supabase/donkey.sql); these tests pin the client's description of
 * a hand — ranking, sorting, what the UI marks playable — and the defensive
 * normalisation of RPC/realtime payloads.
 */
import {
  canPlay,
  cardLabel,
  currentPlayer,
  isMyTurn,
  normalizeSnapshot,
  normalizeState,
  opponents,
  playableCards,
  rankOf,
  snapshotFromRow,
  sortHand,
} from '../src/donkey';

describe('card ranking', () => {
  it('ranks A high and 2 low', () => {
    expect(rankOf('AS')).toBe(14);
    expect(rankOf('KH')).toBe(13);
    expect(rankOf('QD')).toBe(12);
    expect(rankOf('JC')).toBe(11);
    expect(rankOf('10S')).toBe(10);
    expect(rankOf('9S')).toBe(9);
    expect(rankOf('2S')).toBe(2);
  });

  it('returns 0 for anything that is not a card', () => {
    expect(rankOf('')).toBe(0);
    expect(rankOf('1S')).toBe(0);
    expect(rankOf('AS ')).toBe(0);
    expect(rankOf(null as any)).toBe(0);
  });

  it('labels a card with its suit glyph', () => {
    expect(cardLabel('AS')).toBe('A♠');
    expect(cardLabel('10D')).toBe('10♦');
    expect(cardLabel('2C')).toBe('2♣');
  });
});

describe('sortHand', () => {
  it('groups suits spades → hearts → diamonds → clubs, high first', () => {
    expect(sortHand(['2C', 'AH', '10S', 'KS', '3D', 'KC'])).toEqual([
      'KS',
      '10S',
      'AH',
      '3D',
      'KC',
      '2C',
    ]);
  });

  it('does not mutate the input and drops junk', () => {
    const hand = ['2C', 'nope', 'AS'];
    expect(sortHand(hand)).toEqual(['AS', '2C']);
    expect(hand).toEqual(['2C', 'nope', 'AS']);
  });
});

describe('playableCards', () => {
  const hand = ['AS', '10S', 'KH', '2C'];

  it('allows every card when there is no lead suit', () => {
    expect(playableCards(hand, null)).toEqual(hand);
  });

  it('restricts the hand to the lead suit when one is held', () => {
    expect(playableCards(hand, 'S')).toEqual(['AS', '10S']);
  });

  it('allows any card when the lead suit is missing (a cut)', () => {
    expect(playableCards(hand, 'D')).toEqual(hand);
  });

  it('rejects anything not in the hand', () => {
    expect(canPlay(hand, 'QD', 'S')).toBe(false);
    expect(canPlay(hand, 'KH', 'S')).toBe(false);
    expect(canPlay(hand, 'AS', 'S')).toBe(true);
    expect(canPlay(hand, '2C', 'D')).toBe(true);
  });
});

const players = [
  { id: 'a', name: 'A', seat: 0, cardCount: 3, out: false },
  { id: 'b', name: 'B', seat: 1, cardCount: 5, out: false },
  { id: 'c', name: 'C', seat: 2, cardCount: 0, out: true },
];

describe('normalizeState', () => {
  it('fills a safe default for a missing payload', () => {
    expect(normalizeState(null)).toEqual({
      version: 0,
      status: 'lobby',
      hostId: null,
      players: [],
      turn: null,
      leadSuit: null,
      pile: [],
      highestSeat: null,
      trickSeats: [],
      trick: 0,
      last: null,
      log: [],
      loser: null,
      loserName: null,
    });
  });

  it('keeps the public table and filters malformed cards', () => {
    const state = normalizeState({
      version: 7,
      status: 'playing',
      hostId: 'a',
      players: [
        { id: 'a', name: 'A', seat: 0, cardCount: '4', out: false },
        { id: 'b', name: 'B', seat: 1, cardCount: -2 },
      ],
      turn: 1,
      leadSuit: 'D',
      pile: [{ seat: 0, card: 'AD' }, { seat: 1, card: 'nope' }],
      highestSeat: 0,
      trickSeats: [0, 1, 'x'],
      trick: 2,
      last: { seat: 1, card: '7D', message: 'B played 7♦.' },
      log: ['one', 42, 'two'],
      loser: null,
      loserName: null,
    });
    expect(state.status).toBe('playing');
    expect(state.players[0].cardCount).toBe(4);
    expect(state.players[1].cardCount).toBe(0);
    expect(state.pile).toEqual([{ seat: 0, card: 'AD' }]);
    expect(state.trickSeats).toEqual([0, 1]);
    expect(state.log).toEqual(['one', 'two']);
    expect(state.last).toEqual({ seat: 1, card: '7D', message: 'B played 7♦.' });
  });

  it('rejects an unknown status, suit and last card', () => {
    const state = normalizeState({
      status: 'paused',
      leadSuit: 'X',
      last: { seat: 0, card: 'ZZ', message: 'hi' },
    });
    expect(state.status).toBe('lobby');
    expect(state.leadSuit).toBeNull();
    expect(state.last).toEqual({ seat: 0, card: null, message: 'hi' });
  });

  it('caps the log at the eight newest lines', () => {
    const log = Array.from({ length: 12 }, (_, i) => `line ${i}`);
    expect(normalizeState({ log }).log).toHaveLength(8);
  });
});

describe('snapshots', () => {
  it('reads a realtime row, keeps my hand and finds my seat', () => {
    const snapshot = snapshotFromRow(
      {
        id: 'g1',
        code: 'ABC12345',
        chat_id: 'c1',
        host_id: 'a',
        status: 'playing',
        state: { status: 'playing', players, turn: 1 },
      },
      'b',
      ['AS', 'bogus', '2C']
    );
    expect(snapshot.gameId).toBe('g1');
    expect(snapshot.code).toBe('ABC12345');
    expect(snapshot.me).toBe(1);
    expect(snapshot.hand).toEqual(['AS', '2C']);
    expect(snapshot.state.turn).toBe(1);
  });

  it('has no seat for a spectator', () => {
    const snapshot = snapshotFromRow(
      { id: 'g1', code: 'X', status: 'lobby', state: { players } },
      'stranger',
      []
    );
    expect(snapshot.me).toBeNull();
  });

  it('normalises an RPC payload and falls back to the state status', () => {
    const snapshot = normalizeSnapshot({
      gameId: 'g1',
      code: 'X',
      hostId: 'a',
      state: { status: 'finished', players, loser: 'b' },
      hand: ['AS'],
      me: 0,
      serverTime: 123,
    });
    expect(snapshot.status).toBe('finished');
    expect(snapshot.me).toBe(0);
    expect(snapshot.hand).toEqual(['AS']);
    expect(snapshot.serverTime).toBe(123);
  });
});

describe('turn and opponents', () => {
  const state = normalizeState({ status: 'playing', players, turn: 1 });

  it('knows whose turn it is and whether it is mine', () => {
    expect(currentPlayer(state)?.name).toBe('B');
    expect(isMyTurn(state, 1)).toBe(true);
    expect(isMyTurn(state, 0)).toBe(false);
    expect(isMyTurn(state, null)).toBe(false);
    expect(isMyTurn(normalizeState({ status: 'lobby', turn: 1 }), 1)).toBe(false);
    expect(currentPlayer(normalizeState({ turn: null }))).toBeNull();
  });

  it('orders opponents clockwise from my seat and wraps around', () => {
    const eight = Array.from({ length: 8 }, (_, seat) => ({
      id: `p${seat}`,
      name: `P${seat}`,
      seat,
      cardCount: 1,
    }));
    const table = normalizeState({ players: eight });
    expect(opponents(table, 2).map(p => p.seat)).toEqual([3, 4, 5, 6, 7, 0, 1]);
    expect(opponents(table, null).map(p => p.seat)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('leaves me out of the opponent list', () => {
    expect(opponents(state, 0).map(p => p.id)).toEqual(['b', 'c']);
  });
});
