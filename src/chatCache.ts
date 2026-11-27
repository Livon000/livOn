import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ChatSummary, Message } from './api';
import { MESSAGE_PAGE_SIZE } from './chatWindow';

/**
 * Device-side cache for the heavy read paths — the client layer of the
 * read-through strategy. The server (Supabase realtime + queries) stays the
 * source of truth: this only makes screens open instantly and keeps history
 * readable offline/weak signal.
 *
 *   • chat list          → `@livon/chats`
 *   • per-chat history   → `@livon/messages/<chatId>` (most recent slice)
 *
 * Storage errors are always swallowed: a cache miss just means the normal
 * network fetch, never a broken screen.
 */

const CHATS_KEY = '@livon/chats';
const MESSAGES_PREFIX = '@livon/messages/';
/**
 * Messages kept on disk per chat.
 *
 * Deliberately deeper than the network window (`MESSAGE_PAGE_SIZE`): the first
 * page comes from the server, but pages the user has already scrolled back
 * through would otherwise be thrown away, and scrolling older history offline
 * is exactly when the cache matters most. The rendered window stays paginated —
 * this only controls how much history survives a restart.
 */
export const MESSAGES_PER_CHAT = Math.max(MESSAGE_PAGE_SIZE, 300);

/**
 * Strip optimistic-only fields before writing. Local preview URIs point into
 * per-session temp storage; resurrecting them after a restart would only
 * produce broken images and half-sent bubbles.
 */
const stripLocal = (m: Message): Message => {
  if (
    m.pending == null &&
    m.progress == null &&
    m.failed == null &&
    m.localUri == null &&
    m.localThumbUri == null
  ) {
    return m;
  }
  const server: Message = { ...m };
  delete server.localUri;
  delete server.localThumbUri;
  delete server.pending;
  delete server.progress;
  delete server.failed;
  return server;
};

export const cacheChats = (chats: ChatSummary[]): void => {
  AsyncStorage.setItem(CHATS_KEY, JSON.stringify(chats)).catch(() => {});
};

export const readCachedChats = async (): Promise<ChatSummary[]> => {
  try {
    const raw = await AsyncStorage.getItem(CHATS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? (parsed as ChatSummary[]) : [];
  } catch {
    return [];
  }
};

/** Keeps the newest slice; the store list is ordered oldest → newest. */
export const cacheMessages = (chatId: string, messages: Message[]): void => {
  const slice = messages
    .filter(m => !m.pending && !m.failed)
    .map(stripLocal)
    .slice(-MESSAGES_PER_CHAT);
  AsyncStorage.setItem(MESSAGES_PREFIX + chatId, JSON.stringify(slice)).catch(() => {});
};

export const readCachedMessages = async (chatId: string): Promise<Message[]> => {
  try {
    const raw = await AsyncStorage.getItem(MESSAGES_PREFIX + chatId);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? (parsed as Message[]) : [];
  } catch {
    return [];
  }
};

/** Wipes every cache key — used on sign-out so the next account starts clean. */
export const clearChatCache = async (): Promise<void> => {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const targets = [CHATS_KEY, ...keys.filter(k => k.startsWith(MESSAGES_PREFIX))];
    await Promise.all(targets.map(k => AsyncStorage.removeItem(k)));
  } catch {
    // Best effort only.
  }
};
