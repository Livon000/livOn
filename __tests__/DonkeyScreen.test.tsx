/**
 * Donkey screen smoke tests: every stage (landing, lobby, live table, result)
 * must paint from a snapshot, and tapping a legal card must arm PLAY.
 *
 * Only the RPC/realtime boundary is mocked — card helpers and normalisation
 * stay real, because they are what decides which cards the table offers.
 */
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

jest.mock('../src/donkey', () => {
  const actual = jest.requireActual('../src/donkey');
  return {
    ...actual,
    createDonkeyGame: jest.fn(),
    findDonkeyGame: jest.fn(async () => null),
    fetchDonkeyGame: jest.fn(),
    joinDonkeyGame: jest.fn(),
    joinDonkeyByCode: jest.fn(),
    leaveDonkeyGame: jest.fn(),
    playDonkeyCard: jest.fn(),
    startDonkeyGame: jest.fn(),
    subscribeToDonkey: jest.fn(() => () => {}),
  };
});

jest.mock('../src/SessionContext', () => ({
  useSession: () => ({ user: { id: 'u1', name: 'Me' } }),
}));

jest.mock('../src/haptics', () => ({ haptic: jest.fn() }));

jest.mock('../src/call/callStore', () => ({
  useCallStore: (selector: any) => selector({ phase: 'idle', minimized: false }),
}));

import DonkeyScreen from '../src/screens/DonkeyScreen';
import { fetchDonkeyGame, playDonkeyCard } from '../src/donkey';

const fetchGame = fetchDonkeyGame as unknown as jest.Mock;
const playCard = playDonkeyCard as unknown as jest.Mock;

const nav = { goBack: jest.fn(), navigate: jest.fn(), setOptions: jest.fn() };

const players = [
  { id: 'u1', name: 'Me', seat: 0, cardCount: 3, out: false },
  { id: 'u2', name: 'Bea', seat: 1, cardCount: 5, out: false },
  { id: 'u3', name: 'Cy', seat: 2, cardCount: 0, out: true },
];

function snapshot(over: any = {}) {
  return {
    gameId: 'g1',
    code: 'ABC12345',
    chatId: null,
    status: 'lobby',
    hostId: 'u1',
    state: {
      version: 3,
      status: 'lobby',
      hostId: 'u1',
      players,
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
    },
    hand: [],
    me: 0,
    serverTime: Date.now(),
    ...over,
  };
}

async function render(params: any = {}) {
  let tree: ReactTestRenderer.ReactTestRenderer | null = null;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <DonkeyScreen route={{ params }} navigation={nav} />
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree!;
}

const flatText = (value: any): string =>
  Array.isArray(value)
    ? value.map(flatText).join('')
    : value == null || typeof value === 'boolean'
    ? ''
    : String(value);

/** Every rendered Text, flattened into one searchable string. */
function textOf(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType('Text' as any)
    .map(node => flatText(node.props.children))
    .join(' | ');
}

function pressCard(tree: ReactTestRenderer.ReactTestRenderer, label: string) {
  const node = tree.root.findAll(
    n => n.props?.accessibilityLabel === label && typeof n.props?.onPress === 'function'
  )[0];
  if (!node) throw new Error(`No pressable card ${label}`);
  ReactTestRenderer.act(() => node.props.onPress());
}

function findButton(
  tree: ReactTestRenderer.ReactTestRenderer,
  label: string
): ReactTestRenderer.ReactTestInstance | undefined {
  return tree.root
    .findAll(n => typeof n.props?.onPress === 'function' && n.props?.activeOpacity === 0.85)
    .find(node =>
      node
        .findAllByType('Text' as any)
        .some(t => flatText(t.props.children).includes(label))
    );
}

afterEach(() => {
  jest.clearAllMocks();
});

describe('DonkeyScreen landing', () => {
  test('offers a table and a code without touching the network', async () => {
    const tree = await render();
    const copy = textOf(tree);
    expect(copy).toContain('DONKEY');
    expect(copy).toContain('CREATE A TABLE');
    expect(copy).toContain('JOIN');
    expect(fetchGame).not.toHaveBeenCalled();
    ReactTestRenderer.act(() => tree.unmount());
  });
});

describe('DonkeyScreen lobby', () => {
  test('shows the code, seats and the host gate', async () => {
    fetchGame.mockResolvedValue(snapshot());
    const tree = await render({ gameId: 'g1' });
    const copy = textOf(tree);
    expect(copy).toContain('ABC12345');
    expect(copy).toContain('3/8 SEATS · 3 MINIMUM');
    // Three seats are filled, so the host may start.
    expect(copy).toContain('START THE ROUND');
    expect(copy).toContain('YOU');
    expect(copy).toContain('Bea');
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('a spectator can take a seat', async () => {
    fetchGame.mockResolvedValue(snapshot({ me: null, hostId: 'u2' }));
    const tree = await render({ gameId: 'g1' });
    expect(textOf(tree)).toContain('TAKE A SEAT');
    ReactTestRenderer.act(() => tree.unmount());
  });
});

describe('DonkeyScreen table', () => {
  const live = snapshot({
    status: 'playing',
    state: {
      version: 9,
      status: 'playing',
      hostId: 'u1',
      players,
      turn: 0,
      leadSuit: 'S',
      pile: [
        { seat: 2, card: 'AS' },
        { seat: 0, card: '10S' },
        { seat: 1, card: 'KS' },
      ],
      highestSeat: 1,
      trickSeats: [0, 1, 2],
      trick: 2,
      last: { seat: 1, card: 'KS', message: 'Bea wins the trick with K♠.' },
      log: ['Bea wins the trick with K♠.'],
      loser: null,
      loserName: null,
    },
    hand: ['2S', 'KH', '3S'],
  });

  test('paints opponents, pile, turn and my hand', async () => {
    fetchGame.mockResolvedValue(live);
    const tree = await render({ gameId: 'g1' });
    const copy = textOf(tree);
    expect(copy).toContain('LEAD ♠ SPADES');
    expect(copy).toContain('3 ON TABLE');
    expect(copy).toContain('YOUR TURN');
    expect(copy).toContain('1 SAFE · 2 HOLDING');
    expect(copy).toContain('5 CARDS');
    expect(copy).toContain('SAFE');
    expect(copy).toContain('YOUR HAND · 3');
    expect(copy).toContain('K');
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('tapping a legal follow-suit card arms PLAY', async () => {
    fetchGame.mockResolvedValue(live);
    const tree = await render({ gameId: 'g1' });
    pressCard(tree, '3♠');
    expect(textOf(tree)).toContain('PLAY 3♠');
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('an off-suit card cannot be played while the lead suit is held', async () => {
    fetchGame.mockResolvedValue(live);
    const tree = await render({ gameId: 'g1' });
    pressCard(tree, 'K♥');
    expect(textOf(tree)).not.toContain('PLAY K♥');
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('moving a card calls the server and repaints its answer', async () => {
    fetchGame.mockResolvedValue(live);
    playCard.mockResolvedValue({
      ...live,
      state: {
        ...live.state,
        version: 10,
        turn: 1,
        pile: [...live.state.pile, { seat: 0, card: '3S' }],
      },
      hand: ['2S', 'KH'],
    });
    const tree = await render({ gameId: 'g1' });
    pressCard(tree, '3♠');
    const playButton = findButton(tree, 'PLAY 3♠');
    expect(playButton).toBeTruthy();
    await ReactTestRenderer.act(async () => {
      playButton!.props.onPress();
    });
    expect(playCard).toHaveBeenCalledWith('g1', '3S');
    expect(textOf(tree)).toContain('YOUR HAND · 2');
    ReactTestRenderer.act(() => tree.unmount());
  });
});

describe('DonkeyScreen result', () => {
  test('names the Donkey and offers a rematch to the host', async () => {
    fetchGame.mockResolvedValue(
      snapshot({
        status: 'finished',
        state: {
          ...snapshot().state,
          status: 'finished',
          turn: null,
          pile: [],
          loser: 'u2',
          loserName: 'Bea',
        },
      })
    );
    const tree = await render({ gameId: 'g1' });
    const copy = textOf(tree);
    expect(copy).toContain('ROUND OVER');
    expect(copy).toContain('BEA IS THE DONKEY');
    expect(copy).toContain('PLAY AGAIN');
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('a safe player sees round-over copy, not the live cut warning', async () => {
    fetchGame.mockResolvedValue(
      snapshot({
        status: 'finished',
        hand: [],
        state: {
          ...snapshot().state,
          status: 'finished',
          turn: null,
          pile: [],
          loser: 'u2',
          loserName: 'Bea',
        },
      })
    );
    const tree = await render({ gameId: 'g1' });
    const copy = textOf(tree);
    expect(copy).toContain('you emptied your hand this round');
    expect(copy).not.toContain('a cut can still send the pile back');
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('a watching non-host sees the verdict without a rematch button', async () => {
    fetchGame.mockResolvedValue(
      snapshot({
        status: 'finished',
        me: null,
        hostId: 'u2',
        state: {
          ...snapshot().state,
          status: 'finished',
          hostId: 'u2',
          turn: null,
          pile: [],
          loser: 'u2',
          loserName: 'Bea',
        },
      })
    );
    const tree = await render({ gameId: 'g1' });
    const copy = textOf(tree);
    expect(copy).toContain('BEA IS THE DONKEY');
    expect(copy).toContain('WAITING FOR THE HOST…');
  });
});
