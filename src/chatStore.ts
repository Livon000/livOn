import { create } from 'zustand';
import { api, type ChatSummary, type Message } from './api';
import {
  cacheChats,
  cacheMessages,
  clearChatCache,
  readCachedChats,
  readCachedMessages,
} from './chatCache';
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


type ChatState = {
  chats: ChatSummary[];
  messages: Record<string, Message[]>;
  typing: Record<string, boolean>; // chatId -> other person is typing
  loadedChats: Record<string, boolean>;

  loadChats: () => Promise<void>;
  ensureChat: (userId: string) => Promise<ChatSummary>;
  loadMessages: (chatId: string, older?: boolean) => Promise<void>;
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
        const cached = await readCachedMessages(chatId);
        if (cached.length > 0 && (get().messages[chatId] ?? []).length === 0) {
          set(state => ({ messages: { ...state.messages, [chatId]: cached } }));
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
    clearChatCache().catch(() => {});
  },
}));
