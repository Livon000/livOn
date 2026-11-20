/**
 * The outbox is the only place an unsent message exists. If it loses a row on
 * a restart the user's text is gone; if it keeps a delivered row the message is
 * sent twice. Both are tested here against a real (mocked) disk.
 */

const mockStore: Record<string, string> = {};

jest.mock('@react-native-async-storage/async-storage', () => ({
  setItem: async (key: string, value: string) => {
    mockStore[key] = value;
  },
  getItem: async (key: string) => (key in mockStore ? mockStore[key] : null),
  removeItem: async (key: string) => {
    delete mockStore[key];
  },
  getAllKeys: async () => Object.keys(mockStore),
  clear: async () => {
    for (const key of Object.keys(mockStore)) delete mockStore[key];
  },
}));

type Outbox = typeof import('../src/outbox');
type QueuedSend = import('../src/outbox').QueuedSend;

const KEY = '@livon/outbox';

/** A cold start: fresh module state, the same bytes on disk. */
async function coldStart(): Promise<Outbox> {
  jest.resetModules();
  const outbox = require('../src/outbox') as Outbox;
  await outbox.hydrateOutbox();
  return outbox;
}

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

const entry = (id: string, over: Partial<Omit<QueuedSend, 'id'>> = {}): QueuedSend => ({
  id,
  chatId: 'chat-1',
  senderId: 'me',
  text: `text-${id}`,
  createdAt: 1000,
  attempts: 0,
  ...over,
});

beforeEach(() => {
  for (const key of Object.keys(mockStore)) delete mockStore[key];
});

describe('outbox', () => {
  it('keeps a queued message across a restart', async () => {
    const first = await coldStart();
    first.enqueueSend(entry('a1'));
    await settle();

    const second = await coldStart();
    expect(second.allQueued()).toHaveLength(1);
    expect(second.allQueued()[0].id).toBe('a1');
    expect(second.allQueued()[0].text).toBe('text-a1');
  });

  it('never queues the same id twice', async () => {
    const outbox = await coldStart();
    outbox.enqueueSend(entry('a1'));
    outbox.enqueueSend(entry('a1'));
    await settle();

    expect(outbox.allQueued()).toHaveLength(1);
  });

  it('orders by when it was written, not by insertion order', async () => {
    const outbox = await coldStart();
    outbox.enqueueSend(entry('late', { createdAt: 3000 }));
    outbox.enqueueSend(entry('early', { createdAt: 1000 }));
    await settle();

    expect(outbox.allQueued().map(item => item.id)).toEqual(['early', 'late']);
  });

  it('drops a row once it is delivered', async () => {
    const outbox = await coldStart();
    outbox.enqueueSend(entry('a1'));
    outbox.enqueueSend(entry('a2'));
    await settle();

    outbox.dequeueSend('a1');
    await settle();

    const afterRestart = await coldStart();
    expect(afterRestart.allQueued().map(item => item.id)).toEqual(['a2']);
  });

  it('counts attempts so a hopeless send can be given up on', async () => {
    const outbox = await coldStart();
    outbox.enqueueSend(entry('a1'));
    await settle();

    outbox.noteAttempt('a1');
    outbox.noteAttempt('a1');
    await settle();

    const afterRestart = await coldStart();
    expect(afterRestart.allQueued()[0].attempts).toBe(2);
  });

  it('ignores a corrupt payload instead of crashing the chat list', async () => {
    mockStore[KEY] = 'not json';
    const outbox = await coldStart();
    expect(outbox.allQueued()).toEqual([]);
  });

  it('filters rows that are missing the ids the sender needs', async () => {
    mockStore[KEY] = JSON.stringify([{ id: 'a1', text: 'no chat' }, entry('a2')]);
    const outbox = await coldStart();
    expect(outbox.allQueued().map(item => item.id)).toEqual(['a2']);
  });

  it('rebuilds a pending bubble that still knows who sent it', async () => {
    const outbox = await coldStart();
    const bubble = outbox.queuedToMessage(entry('a1', { senderId: 'livon' }));

    expect(bubble.id).toBe('a1');
    expect(bubble.senderId).toBe('livon');
    expect(bubble.pending).toBe(true);
    expect(bubble.kind).toBe('text');
    expect(bubble.createdAt).toBe(1000);
  });

  it('clears everything on sign-out', async () => {
    const outbox = await coldStart();
    outbox.enqueueSend(entry('a1'));
    await settle();

    outbox.clearOutbox();
    await settle();

    expect(mockStore[KEY]).toBe('[]');
    const afterRestart = await coldStart();
    expect(afterRestart.allQueued()).toEqual([]);
  });
});
