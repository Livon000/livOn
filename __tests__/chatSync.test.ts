/**
 * Offline behaviour at the store level — the layer screens actually read.
 *
 * Two promises are under test:
 *   1. A message typed offline stays on screen and is delivered later, once.
 *   2. A room that was offline fills the gap realtime could not replay.
 */
jest.mock('../src/api', () => {
  class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  }
  return {
    ApiError,
    api: {
      chats: jest.fn(),
      messages: jest.fn(),
      messagesSince: jest.fn(),
      sendMessageWithId: jest.fn(),
    },
  };
});

import AsyncStorage from '@react-native-async-storage/async-storage';
import { api, ApiError, type ChatSummary, type Message } from '../src/api';
import { useChatStore } from '../src/chatStore';
import * as outbox from '../src/outbox';

const sendWithId = api.sendMessageWithId as unknown as jest.Mock;
const fetchMessages = api.messages as unknown as jest.Mock;
const fetchSince = api.messagesSince as unknown as jest.Mock;
const fetchChats = api.chats as unknown as jest.Mock;

const CHAT: ChatSummary = {
  id: 'c1',
  user: {
    id: 'peer',
    name: 'Peer',
    about: '',
    photoUrl: null,
    phone: '',
    email: '',
  },
  lastMessage: null,
  unread: 0,
};

/** A complete Message; every field is required on purpose. */
const msg = (over: Partial<Message> = {}): Message => ({
  id: 'm1',
  chatId: 'c1',
  senderId: 'peer',
  text: 'hello',
  createdAt: 1000,
  deliveredAt: null,
  readAt: null,
  kind: 'text',
  audioPath: null,
  audioDurationMs: null,
  waveform: null,
  mediaPath: null,
  mediaKind: null,
  mediaThumbPath: null,
  mediaWidth: null,
  mediaHeight: null,
  mediaDurationMs: null,
  backdrop: null,
  musicPath: null,
  musicUrl: null,
  musicTitle: null,
  musicArtist: null,
  musicArt: null,
  viewLimit: 0,
  viewCount: 0,
  consumedAt: null,
  deletedAt: null,
  ...over,
});

const ids = (chatId = 'c1') =>
  (useChatStore.getState().messages[chatId] ?? []).map(message => message.id);

const bubble = (id: string, chatId = 'c1') =>
  (useChatStore.getState().messages[chatId] ?? []).find(message => message.id === id);

beforeEach(async () => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  await outbox.hydrateOutbox();
  // A clean device: no persisted history, no warmed chats, empty outbox.
  await AsyncStorage.clear();
  useChatStore.getState().reset();
  useChatStore.setState({ chats: [CHAT], messages: {}, typing: {}, loadedChats: {} });
  fetchMessages.mockResolvedValue({ messages: [], hasMore: false });
  fetchSince.mockResolvedValue({ messages: [], hasMore: false });
  fetchChats.mockResolvedValue({ chats: [CHAT] });
});

afterEach(() => {
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

describe('sending while offline', () => {
  it('paints the bubble immediately and queues it for delivery', () => {
    useChatStore.getState().queueSend('c1', msg({ id: 'new-1', senderId: 'me', text: 'in a tunnel', createdAt: 5000 }));

    const pending = bubble('new-1');
    expect(pending?.pending).toBe(true);
    expect(pending?.text).toBe('in a tunnel');
    // The chat list must not show a stale preview meanwhile.
    expect(useChatStore.getState().chats[0].lastMessage?.text).toBe('in a tunnel');
    expect(outbox.allQueued().map(item => item.id)).toEqual(['new-1']);
  });

  it('delivers it once the network is back, without a duplicate', async () => {
    useChatStore.getState().queueSend('c1', msg({ id: 'new-1', senderId: 'me', text: 'in a tunnel', createdAt: 5000 }));
    sendWithId.mockResolvedValue(
      msg({ id: 'new-1', senderId: 'me', text: 'in a tunnel', createdAt: 5001 })
    );

    await useChatStore.getState().flushOutbox();

    expect(sendWithId).toHaveBeenCalledWith('c1', 'in a tunnel', 'new-1', null);
    expect(outbox.allQueued()).toEqual([]);
    expect(ids()).toEqual(['new-1']);
    expect(bubble('new-1')?.pending).toBeFalsy();
  });

  it('keeps it queued when the send fails, then sends on the next flush', async () => {
    useChatStore.getState().queueSend('c1', msg({ id: 'new-1', senderId: 'me', text: 'later' }));
    sendWithId.mockRejectedValue(new Error('Network request failed'));

    await useChatStore.getState().flushOutbox();

    expect(outbox.allQueued()).toHaveLength(1);
    expect(outbox.allQueued()[0].attempts).toBe(1);
    expect(bubble('new-1')?.pending).toBe(true);
    expect(bubble('new-1')?.failed).toBeFalsy();

    sendWithId.mockResolvedValue(msg({ id: 'new-1', senderId: 'me', text: 'later' }));
    await useChatStore.getState().flushOutbox();

    expect(outbox.allQueued()).toEqual([]);
    expect(bubble('new-1')?.pending).toBeFalsy();
  });

  it('marks a rejected send as not sent instead of retrying forever', async () => {
    useChatStore.getState().queueSend('c1', msg({ id: 'new-1', senderId: 'me', text: 'nope' }));
    sendWithId.mockRejectedValue(new ApiError('Not a member of this chat', 403));

    await useChatStore.getState().flushOutbox();

    expect(outbox.allQueued()).toEqual([]);
    expect(bubble('new-1')?.failed).toBe(true);
    expect(bubble('new-1')?.pending).toBe(false);
  });

  it('keeps the message queued on 401, because offline looks exactly like it', async () => {
    // `auth.getUser()` needs the network, so a tunnel surfaces as "not signed
    // in". Dropping the message there would lose what the user typed.
    useChatStore.getState().queueSend('c1', msg({ id: 'new-1', senderId: 'me', text: 'tunnel' }));
    sendWithId.mockRejectedValue(new ApiError('Not authenticated', 401));

    await useChatStore.getState().flushOutbox();

    expect(outbox.allQueued()).toHaveLength(1);
    expect(bubble('new-1')?.pending).toBe(true);
    expect(bubble('new-1')?.failed).toBeFalsy();
  });

  it('treats an already-stored id as delivered, not as an error', async () => {
    useChatStore.getState().queueSend('c1', msg({ id: 'new-1', senderId: 'me', text: 'sent once' }));
    // The insert landed on an earlier attempt but the response was lost.
    sendWithId.mockResolvedValue(null);

    await useChatStore.getState().flushOutbox();

    expect(outbox.allQueued()).toEqual([]);
    expect(bubble('new-1')?.pending).toBe(false);
    expect(bubble('new-1')?.failed).toBeFalsy();
  });

  it('re-queues a bubble the user taps to retry', () => {
    useChatStore.setState({
      messages: { c1: [msg({ id: 'new-1', senderId: 'me', text: 'retry me', failed: true })] },
    });

    useChatStore.getState().queueSend('c1', msg({ id: 'new-1', senderId: 'me', text: 'retry me' }));

    expect(bubble('new-1')?.pending).toBe(true);
    expect(bubble('new-1')?.failed).toBe(false);
    expect(outbox.allQueued().map(item => item.id)).toEqual(['new-1']);
  });

  it('puts a queued message back on screen when the room is reopened', async () => {
    outbox.enqueueSend({
      id: 'queued-1',
      chatId: 'c1',
      senderId: 'me',
      text: 'written offline',
      createdAt: 4000,
    });

    await useChatStore.getState().loadMessages('c1');

    const restored = bubble('queued-1');
    expect(restored?.pending).toBe(true);
    expect(restored?.senderId).toBe('me');
    expect(restored?.text).toBe('written offline');
  });
});

describe('catching up after being offline', () => {
  it('asks only for what is newer than the newest row on screen', async () => {
    useChatStore.setState({
      messages: { c1: [msg({ id: 'm1', createdAt: 1000 }), msg({ id: 'm2', createdAt: 2000 })] },
    });
    fetchSince.mockResolvedValue({
      messages: [msg({ id: 'm3', text: 'missed', createdAt: 3000 })],
      hasMore: false,
    });

    await useChatStore.getState().catchUp('c1');

    expect(fetchSince).toHaveBeenCalledWith('c1', 2000);
    expect(ids()).toEqual(['m1', 'm2', 'm3']);
    // The list preview follows the newest message.
    expect(useChatStore.getState().chats[0].lastMessage?.text).toBe('missed');
  });

  it('does not duplicate a row realtime already delivered', async () => {
    useChatStore.setState({
      messages: { c1: [msg({ id: 'm1', createdAt: 1000 }), msg({ id: 'm3', createdAt: 3000 })] },
    });
    fetchSince.mockResolvedValue({
      messages: [msg({ id: 'm3', createdAt: 3000 }), msg({ id: 'm4', createdAt: 4000 })],
      hasMore: false,
    });

    await useChatStore.getState().catchUp('c1');

    expect(ids()).toEqual(['m1', 'm3', 'm4']);
  });

  it('does nothing when no rows were missed', async () => {
    useChatStore.setState({ messages: { c1: [msg({ id: 'm1', createdAt: 1000 })] } });
    fetchSince.mockResolvedValue({ messages: [], hasMore: false });

    await useChatStore.getState().catchUp('c1');

    expect(ids()).toEqual(['m1']);
  });

  it('leaves the chat list order alone when a reconnect finds nothing new', async () => {
    const other: ChatSummary = { ...CHAT, id: 'c2' };
    useChatStore.setState({
      chats: [other, CHAT],
      messages: { c1: [msg({ id: 'm1', createdAt: 1000 })] },
    });
    fetchSince.mockResolvedValue({ messages: [], hasMore: false });

    await useChatStore.getState().catchUp('c1');

    expect(useChatStore.getState().chats.map(chat => chat.id)).toEqual(['c2', 'c1']);
  });

  it('falls back to a normal load when the room has no history yet', async () => {
    fetchMessages.mockResolvedValue({ messages: [msg({ id: 'm1' })], hasMore: false });

    await useChatStore.getState().catchUp('c1');

    expect(fetchMessages).toHaveBeenCalledWith('c1');
    expect(fetchSince).not.toHaveBeenCalled();
    expect(ids()).toEqual(['m1']);
  });

  it('pages through more missed rows than one query returns', async () => {
    useChatStore.setState({ messages: { c1: [msg({ id: 'm1', createdAt: 1000 })] } });
    fetchSince
      .mockResolvedValueOnce({
        messages: [msg({ id: 'm2', createdAt: 2000 })],
        hasMore: true,
      })
      .mockResolvedValueOnce({
        messages: [msg({ id: 'm3', createdAt: 3000 })],
        hasMore: false,
      });

    await useChatStore.getState().catchUp('c1');

    expect(fetchSince).toHaveBeenNthCalledWith(1, 'c1', 1000);
    expect(fetchSince).toHaveBeenNthCalledWith(2, 'c1', 2000);
    expect(ids()).toEqual(['m1', 'm2', 'm3']);
  });
});

describe('preloading recent chats', () => {
  it('warms the cache for the chats at the top of the list', async () => {
    const second: ChatSummary = { ...CHAT, id: 'c2' };
    useChatStore.setState({ chats: [CHAT, second] });
    fetchMessages.mockResolvedValue({ messages: [msg({ id: 'm1' })], hasMore: false });

    await useChatStore.getState().warmChats(2);

    expect(fetchMessages).toHaveBeenCalledWith('c1');
    expect(fetchMessages).toHaveBeenCalledWith('c2');
    // Warming fills the cache, never the rendered store.
    expect(useChatStore.getState().messages).toEqual({});
  });

  it('never fetches a chat twice in the same session', async () => {
    fetchMessages.mockResolvedValue({ messages: [msg({ id: 'm1' })], hasMore: false });

    await useChatStore.getState().warmChats(2);
    await useChatStore.getState().warmChats(2);

    expect(fetchMessages).toHaveBeenCalledTimes(1);
  });

  it('warms corom rooms, which never appear in the 1:1 list', async () => {
    fetchMessages.mockResolvedValue({ messages: [msg({ id: 'm9' })], hasMore: false });

    await useChatStore.getState().warmChatIds(['corom-1', 'corom-2']);

    expect(fetchMessages).toHaveBeenCalledWith('corom-1');
    expect(fetchMessages).toHaveBeenCalledWith('corom-2');
    expect(useChatStore.getState().messages).toEqual({});
  });
});
