import { create } from 'zustand';
import { api, ApiError, type ChatSummary, type Message } from './api';
import {
  cacheChats,
  cacheMessages,
  clearChatCache,
  readCachedChats,
  readCachedMessages,
} from './chatCache';
import {
  MAX_ATTEMPTS,
  allQueued,
  clearOutbox,
  dequeueSend,
  enqueueSend,
  hydrateOutbox,
  noteAttempt,
  queuedFor,
  queuedToMessage,
} from './outbox';
import { mergeMessage, reconcileMessages } from './messageReconcile';

/**
 * Message-history persistence is debounced per chat: the store fires many tiny
 * mutations in bursts (send → optimistic → replaced → receipts), and only the
 * settled end state is worth a disk write.
 */
const persistTimers: Record<string, ReturnType<typeof setTimeout> | undefined> = {};

const queuePersist = (chatId: string): void => {
  if (persistTimers[chatId] != null) return;
  persistTimers[chatId] = setTimeout(() => {
    delete persistTimers[chatId];
    const list = useChatStore.getState().messages[chatId];
    if (list?.length) cacheMessages(chatId, list);
  }, 800);
};

/** Only one flush at a time: overlapping runs would send the same row twice. */
let flushingOutbox = false;

/** Chats already warmed this session, so a focus-driven refresh doesn't refetch. */
const warmedChats = new Set<string>();
let warming = false;

/** Replaces a queued row's pending clock with the server copy. */
const settleQueued = (
  chatId: string,
  id: string,
  patch: Partial<Message>
): void => {
  useChatStore.setState(state => {
    const list = state.messages[chatId];
    if (!list?.some(message => message.id === id)) return state;
    return {
      messages: {
        ...state.messages,
        [chatId]: list.map(message => (message.id === id ? { ...message, ...patch } : message)),
      },
    };
  });
};


type ChatState = {
  chats: ChatSummary[];
  messages: Record<string, Message[]>;
  typing: Record<string, boolean>; // chatId -> other person is typing
  loadedChats: Record<string, boolean>;

  loadChats: () => Promise<void>;
  ensureChat: (userId: string) => Promise<ChatSummary>;
  loadMessages: (chatId: string, older?: boolean) => Promise<void>;
  /** Paints a text bubble immediately and queues it for delivery. */
  queueSend: (chatId: string, msg: Message) => void;
  /** Pushes queued sends; safe to call often (no-op when the queue is empty). */
  flushOutbox: () => Promise<void>;
  /** Pulls the rows realtime missed while the phone was offline. */
  catchUp: (chatId: string) => Promise<void>;
  /** Warms the history cache for the most recent chats. */
  warmChats: (limit?: number) => Promise<void>;
  /** Warms any chat by id — corom rooms are not in the 1:1 list. */
  warmChatIds: (chatIds: string[]) => Promise<void>;
  addOptimistic: (chatId: string, msg: Message) => void;
  replaceOptimistic: (chatId: string, tempId: string, msg: Message) => void;
  removeOptimistic: (chatId: string, tempId: string) => void;
  applyIncoming: (chatId: string, msg: Message, fromUser?: ChatSummary['user']) => void;
  /** Merge a realtime UPDATE (tombstone / receipts) into the open chat + list. */
  applyUpdate: (chatId: string, msg: Message) => void;
  /** Drop a message locally ("delete for me"). */
  removeMessage: (chatId: string, messageId: string) => void;
  applyDelivered: (messageIds: string[]) => void;
  applyRead: (chatId: string, readerId: string) => void;
  setTyping: (chatId: string, isTyping: boolean) => void;
  reset: () => void;
};

const upsertChatFromMessage = (
  chats: ChatSummary[],
  chatId: string,
  msg: Message,
  fromUser?: ChatSummary['user']
): ChatSummary[] => {
  const existing = chats.find(c => c.id === chatId);
  const preview = {
    id: msg.id,
    text: msg.text,
    senderId: msg.senderId,
    createdAt: msg.createdAt,
    kind: msg.kind,
    viewLimit: msg.viewLimit,
    deleted: !!msg.deletedAt,
  };
  if (existing) {
    const updated: ChatSummary = {
      ...existing,
      lastMessage: preview,
      user: fromUser ?? existing.user,
    };
    return [updated, ...chats.filter(c => c.id !== chatId)];
  }
  if (!fromUser) return chats;
  return [
    { id: chatId, user: fromUser, lastMessage: preview, unread: 0 },
    ...chats,
  ];
};

/**
 * Fetches the first page of a chat's history into the cache only — never into
 * the rendered store, so warming a conversation the user has not opened cannot
 * disturb the one on screen. Shared by the 1:1 list and corom rooms.
 */
const warmMessages = async (chatIds: string[]): Promise<void> => {
  if (warming) return;
  warming = true;
  try {
    for (const chatId of chatIds) {
      if (warmedChats.has(chatId)) continue;
      warmedChats.add(chatId);
      // Already in memory: the cache will be written by the open screen.
      if ((useChatStore.getState().messages[chatId] ?? []).length > 0) continue;
      try {
        const { messages } = await api.messages(chatId);
        if (messages.length > 0 && (useChatStore.getState().messages[chatId] ?? []).length === 0) {
          cacheMessages(chatId, messages);
        }
      } catch {
        // Offline or a slow query: the next launch tries again.
        warmedChats.delete(chatId);
      }
    }
  } finally {
    warming = false;
  }
};

export const useChatStore = create<ChatState>((set, get) => ({
  chats: [],
  messages: {},
  typing: {},
  loadedChats: {},

  async loadChats() {
    // Cache-first: paint last known list immediately, then refresh from the
    // network. The refresh result replaces the store and rewrites the cache.
    if (get().chats.length === 0) {
      const cached = await readCachedChats();
      if (cached.length && get().chats.length === 0) set({ chats: cached });
    }
    const { chats } = await api.chats();
    set({ chats });
    cacheChats(chats);
    // The list is on screen; quietly warm the conversations below it so the
    // first tap into any of them is a cache hit instead of a spinner.
    get()
      .warmChats()
      .catch(() => {});
  },

  async ensureChat(userId) {
    const existing = get().chats.find(c => c.user.id === userId);
    if (existing) return existing;
    const { chat } = await api.startDirectChat(userId);
    set(state => ({ chats: [chat, ...state.chats.filter(c => c.id !== chat.id)] }));
    cacheChats([chat, ...get().chats.filter(c => c.id !== chat.id)]);
    return chat;
  },

  async loadMessages(chatId, older = false) {
    const current = get().messages[chatId] ?? [];
    if (!older) {
      // Cache-first: show the persisted recent slice while the fresh fetch runs.
      if (current.length === 0) {
        await hydrateOutbox();
        const cached = await readCachedMessages(chatId);
        // Anything that never made it to the server is not in the cache, but it
        // is in the outbox — put it back on screen with its pending clock.
        const queued = queuedFor(chatId).map(queuedToMessage);
        const merged = reconcileMessages(cached, queued, { older: true });
        if (merged.length > 0 && (get().messages[chatId] ?? []).length === 0) {
          set(state => ({ messages: { ...state.messages, [chatId]: merged } }));
        }
      }
      const { messages: fresh, hasMore } = await api.messages(chatId);
      set(state => {
        const existing = state.messages[chatId] ?? [];
        const next = reconcileMessages(existing, fresh, { hasMore });
        const loadedChats = state.loadedChats[chatId]
          ? state.loadedChats
          : { ...state.loadedChats, [chatId]: true };
        if (next === existing) {
          return loadedChats === state.loadedChats ? state : { loadedChats };
        }
        return {
          messages: { ...state.messages, [chatId]: next },
          loadedChats,
        };
      });
      // The cache write is debounced; a no-op state update above still leaves
      // the persisted slice in sync without causing a paint.
      queuePersist(chatId);
      return;
    }
    if (current.length === 0) return;
    const oldest = current[0].createdAt;
    const { messages } = await api.messages(chatId, oldest);
    let changed = false;
    set(state => {
      const existing = state.messages[chatId] ?? [];
      const next = reconcileMessages(existing, messages, { older: true });
      if (next === existing) return state;
      changed = true;
      return { messages: { ...state.messages, [chatId]: next } };
    });
    if (changed) queuePersist(chatId);
  },

  queueSend(chatId, msg) {
    const outgoing: Message = { ...msg, pending: true, failed: false };
    enqueueSend({
      id: msg.id,
      chatId,
      senderId: msg.senderId,
      text: msg.text,
      createdAt: msg.createdAt,
    });
    set(state => {
      const list = state.messages[chatId] ?? [];
      if (list.some(message => message.id === msg.id)) {
        // Re-queued after a failure: put the clock back on the same bubble.
        return {
          messages: {
            ...state.messages,
            [chatId]: list.map(message => (message.id === msg.id ? outgoing : message)),
          },
        };
      }
      return { messages: { ...state.messages, [chatId]: [...list, outgoing] } };
    });
    // Keep the chat list preview honest while the message is still queued.
    set(state => ({ chats: upsertChatFromMessage(state.chats, chatId, outgoing) }));
    cacheChats(get().chats);
  },

  async flushOutbox() {
    if (flushingOutbox) return;
    flushingOutbox = true;
    try {
      await hydrateOutbox();
      // Cheap no-op for the retry timer: nothing queued, no network touched.
      if (allQueued().length === 0) return;
      for (const item of allQueued()) {
        try {
          const saved = await api.sendMessageWithId(item.chatId, item.text, item.id);
          dequeueSend(item.id);
          if (saved) {
            get().replaceOptimistic(item.chatId, item.id, saved);
            set(state => ({ chats: upsertChatFromMessage(state.chats, item.chatId, saved) }));
            cacheChats(get().chats);
          } else {
            // An earlier attempt already stored it; just drop the clock.
            settleQueued(item.chatId, item.id, { pending: false });
          }
        } catch (e) {
          noteAttempt(item.id);
          const status = e instanceof ApiError ? e.status : 0;
          /**
           * Only a verdict about the row itself is permanent. 401 is not: the
           * auth check needs the network, so offline looks exactly like a bad
           * token — retrying is what turns the tunnel back into a delivered
           * message instead of a "not sent" tombstone.
           */
          const permanent = status === 400 || status === 403 || status === 404 || status === 422;
          const attempts = allQueued().find(entry => entry.id === item.id)?.attempts ?? 0;
          if (permanent || attempts >= MAX_ATTEMPTS) {
            settleQueued(item.chatId, item.id, { pending: false, failed: true });
            dequeueSend(item.id);
            continue;
          }
          // Offline or the server is having a moment: leave the rest queued.
          break;
        }
      }
    } finally {
      flushingOutbox = false;
    }
  },

  async catchUp(chatId) {
    const list = get().messages[chatId] ?? [];
    const loaded = list.filter(message => !message.pending && !message.failed);
    if (loaded.length === 0) {
      await get().loadMessages(chatId);
      return;
    }

    let cursor = loaded.reduce((newest, message) => Math.max(newest, message.createdAt), 0);
    let added = 0;
    for (let page = 0; page < 10; page += 1) {
      const { messages: fresh, hasMore } = await api.messagesSince(chatId, cursor);
      if (fresh.length === 0) break;
      const newest = fresh[fresh.length - 1].createdAt;
      if (newest <= cursor) break;

      added += fresh.length;
      set(state => {
        const existing = state.messages[chatId] ?? [];
        const next = reconcileMessages(existing, fresh, { older: true });
        return next === existing ? state : { messages: { ...state.messages, [chatId]: next } };
      });
      queuePersist(chatId);
      cursor = newest;
      if (!hasMore) break;
    }

    // Only touch the list when rows actually landed: a reconnect with nothing
    // new must not shuffle the order of the chats on screen.
    if (added === 0) return;
    const newest = (get().messages[chatId] ?? [])
      .filter(message => !message.pending && !message.failed)
      .pop();
    if (newest) {
      set(state => ({ chats: upsertChatFromMessage(state.chats, chatId, newest) }));
      cacheChats(get().chats);
    }
  },

  async warmChats(limit = 5) {
    await warmMessages(get().chats.slice(0, limit).map(chat => chat.id));
  },

  async warmChatIds(chatIds) {
    await warmMessages(chatIds);
  },

  addOptimistic(chatId, msg) {
    set(state => ({
      messages: { ...state.messages, [chatId]: [...(state.messages[chatId] ?? []), msg] },
    }));
    queuePersist(chatId);
  },

  replaceOptimistic(chatId, tempId, msg) {
    set(state => ({
      messages: {
        ...state.messages,
        // The realtime INSERT for our own row can beat the insert response.
        // Drop that copy too so the bubble never appears twice.
        [chatId]: (state.messages[chatId] ?? [])
          .filter(m => m.id !== tempId && m.id !== msg.id)
          .concat(msg),
      },
    }));
    queuePersist(chatId);
  },

  removeOptimistic(chatId, tempId) {
    set(state => ({
      messages: {
        ...state.messages,
        [chatId]: (state.messages[chatId] ?? []).filter(m => m.id !== tempId),
      },
    }));
    queuePersist(chatId);
  },

  applyIncoming(chatId, msg, fromUser) {
    const list = get().messages[chatId];
    set(state => ({
      messages: list
        ? {
            ...state.messages,
            [chatId]: list.some(m => m.id === msg.id) ? list : [...list, msg],
          }
        : state.messages,
      chats: upsertChatFromMessage(state.chats, chatId, msg, fromUser).map(c =>
        c.id === chatId && msg.senderId !== fromUser?.id ? { ...c, unread: c.unread } : c
      ),
    }));
    if (list) {
      queuePersist(chatId);
      cacheChats(get().chats);
    }
  },

  applyUpdate(chatId, msg) {
    let messagesChanged = false;
    let chatsChanged = false;
    set(state => {
      const current = state.messages[chatId];
      let nextMessages = state.messages;
      if (current) {
        const index = current.findIndex(message => message.id === msg.id);
        if (index >= 0) {
          const previous = current[index];
          const merged = mergeMessage(previous, msg);
          if (merged !== previous) {
            const next = current.slice();
            next[index] = merged;
            nextMessages = { ...state.messages, [chatId]: next };
            messagesChanged = true;
          }
        }
      }

      let nextChats = state.chats;
      const chat = state.chats.find(c => c.id === chatId);
      const last = chat?.lastMessage;
      if (
        chat &&
        last?.id === msg.id &&
        (last.text !== msg.text ||
          last.kind !== msg.kind ||
          last.viewLimit !== msg.viewLimit ||
          last.deleted !== !!msg.deletedAt)
      ) {
        nextChats = state.chats.map(c =>
          c.id === chatId
            ? {
                ...c,
                lastMessage: {
                  ...last,
                  text: msg.text,
                  kind: msg.kind,
                  viewLimit: msg.viewLimit,
                  deleted: !!msg.deletedAt,
                },
              }
            : c
        );
        chatsChanged = true;
      }

      if (!messagesChanged && !chatsChanged) return state;
      return { messages: nextMessages, chats: nextChats };
    });
    if (messagesChanged) queuePersist(chatId);
    if (chatsChanged) cacheChats(get().chats);
  },

  removeMessage(chatId, messageId) {
    set(state => {
      const remaining = (state.messages[chatId] ?? []).filter(m => m.id !== messageId);
      return {
        messages: { ...state.messages, [chatId]: remaining },
        chats: state.chats.map(c => {
          if (c.id !== chatId || c.lastMessage?.id !== messageId) return c;
          // The preview fell back to a message that only exists in this list;
          // if we haven't paginated far enough, drop it rather than lie.
          const prev = remaining[remaining.length - 1];
          return {
            ...c,
            lastMessage: prev
              ? {
                  id: prev.id,
                  text: prev.text,
                  senderId: prev.senderId,
                  createdAt: prev.createdAt,
                  kind: prev.kind,
                  viewLimit: prev.viewLimit,
                  deleted: !!prev.deletedAt,
                }
              : null,
          };
        }),
      };
    });
    queuePersist(chatId);
    cacheChats(get().chats);
  },

  applyDelivered(messageIds) {
    const ids = new Set(messageIds);
    set(state => {
      const messages: Record<string, Message[]> = {};
      for (const [chatId, list] of Object.entries(state.messages)) {
        messages[chatId] = list.map(m => (ids.has(m.id) ? { ...m, deliveredAt: Date.now() } : m));
      }
      return { messages };
    });
    for (const chatId of Object.keys(get().messages)) queuePersist(chatId);
  },

  applyRead(chatId, _readerId) {
    set(state => ({
      messages: {
        ...state.messages,
        [chatId]: (state.messages[chatId] ?? []).map(m =>
          m.senderId !== _readerId ? { ...m, readAt: m.readAt ?? Date.now() } : m
        ),
      },
      chats: state.chats.map(c => (c.id === chatId ? { ...c, unread: 0 } : c)),
    }));
    queuePersist(chatId);
    cacheChats(get().chats);
  },

  setTyping(chatId, isTyping) {
    set(state => ({ typing: { ...state.typing, [chatId]: isTyping } }));
  },

  reset() {
    set({ chats: [], messages: {}, typing: {}, loadedChats: {} });
    Object.values(persistTimers).forEach(t => t && clearTimeout(t));
    for (const key of Object.keys(persistTimers)) delete persistTimers[key];
    warmedChats.clear();
    clearOutbox();
    clearChatCache().catch(() => {});
  },
}));
