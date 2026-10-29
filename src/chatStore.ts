import { create } from 'zustand';
import { api, type ChatSummary, type Message } from './api';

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
    const { chats } = await api.chats();
    set({ chats });
  },

  async ensureChat(userId) {
    const existing = get().chats.find(c => c.user.id === userId);
    if (existing) return existing;
    const { chat } = await api.startDirectChat(userId);
    set(state => ({ chats: [chat, ...state.chats.filter(c => c.id !== chat.id)] }));
    return chat;
  },

  async loadMessages(chatId, older = false) {
    const current = get().messages[chatId] ?? [];
    if (!older) {
      const { messages } = await api.messages(chatId);
      set(state => ({ messages: { ...state.messages, [chatId]: messages }, loadedChats: { ...state.loadedChats, [chatId]: true } }));
      return;
    }
    if (current.length === 0) return;
    const oldest = current[0].createdAt;
    const { messages } = await api.messages(chatId, oldest);
    set(state => ({
      messages: { ...state.messages, [chatId]: [...messages, ...(state.messages[chatId] ?? [])] },
    }));
  },

  addOptimistic(chatId, msg) {
    set(state => ({
      messages: { ...state.messages, [chatId]: [...(state.messages[chatId] ?? []), msg] },
    }));
  },

  replaceOptimistic(chatId, tempId, msg) {
    set(state => ({
      messages: {
        ...state.messages,
        [chatId]: (state.messages[chatId] ?? []).map(m => (m.id === tempId ? msg : m)),
      },
    }));
  },

  removeOptimistic(chatId, tempId) {
    set(state => ({
      messages: {
        ...state.messages,
        [chatId]: (state.messages[chatId] ?? []).filter(m => m.id !== tempId),
      },
    }));
  },

  applyIncoming(chatId, msg, fromUser) {
    const list = get().messages[chatId];
    set(state => ({
      messages: list ? { ...state.messages, [chatId]: [...list, msg] } : state.messages,
      chats: upsertChatFromMessage(state.chats, chatId, msg, fromUser).map(c =>
        c.id === chatId && msg.senderId !== fromUser?.id ? { ...c, unread: c.unread } : c
      ),
    }));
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
  },

  setTyping(chatId, isTyping) {
    set(state => ({ typing: { ...state.typing, [chatId]: isTyping } }));
  },

  reset() {
    set({ chats: [], messages: {}, typing: {}, loadedChats: {} });
  },
}));
