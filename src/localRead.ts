/**
 * Read path helpers for the local-first layer.
 *
 * Everything here is split in two: a synchronous read straight out of SQLite
 * (used to paint a screen in its first frame) and a network refresh that only
 * writes rows — it never touches React state, so a slow network can never hold a
 * spinner in front of the user.
 */

import { api, type ChatSummary } from './api';
import {
  chatRow,
  hasMessages,
  type LocalChat,
  insertMessageBatch,
  localDb,
  newestMessage,
  readChatRows,
  upsertChatRow,
} from './localDb';
import { chatToSummary, messageToRow } from './localMap';
import { isProbablyOffline, looksNetworkError, markOffline } from './netState';

/** Messages painted synchronously when a room opens. */
export const LOCAL_PAGE_SIZE = 40;

/** How many rooms the first-launch backfill warms before the user opens one. */
const BACKFILL_CHATS = 5;

/** The chat list straight from disk, newest conversation first. */
export function localChatSummaries(): ChatSummary[] {
  try {
    return readChatRows().map(row => chatToSummary(row, newestMessage(row.id)));
  } catch {
    return [];
  }
}

/** One server chat summary as the stored row it becomes. */
export const chatRowFor = (chat: ChatSummary): Partial<LocalChat> & { id: string } => ({
  id: chat.id,
  name: chat.user?.name ?? null,
  avatarUrl: chat.user?.photoUrl ?? null,
  peerId: chat.user?.id ?? null,
  peerName: chat.user?.name ?? null,
  peerPhone: chat.user?.phone ?? null,
  peerEmail: chat.user?.email ?? null,
  peerPhotoUrl: chat.user?.photoUrl ?? null,
  lastMessageText: chat.lastMessage?.text ?? null,
  lastMessageAt: chat.lastMessage?.createdAt ?? 0,
  // Without these the first paint had to guess "text" for every preview.
  lastMessageKind: chat.lastMessage?.kind ?? null,
  lastMessageDeleted: chat.lastMessage?.deleted === true,
  unreadCount: chat.unread ?? 0,
});

/**
 * Pulls the server chat list into the local table.
 *
 * One transaction for the whole list: the list screen repaints from a single
 * consistent snapshot instead of half-updated rows.
 */
export async function refreshChatsFromServer(): Promise<void> {
  const { chats } = await api.chats();
  const db = localDb();
  db.executeSync('BEGIN IMMEDIATE');
  try {
    for (const chat of chats) upsertChatRow(chatRowFor(chat));
    db.executeSync('COMMIT');
  } catch (error) {
    db.executeSync('ROLLBACK');
    throw error;
  }
}

/**
 * Refreshes the newest page of one room. The rows land in SQLite; the caller
 * re-reads them, so screen state is always derived from one source.
 */
export async function refreshHistoryFromServer(chatId: string): Promise<void> {
  const { messages } = await api.messages(chatId);
  insertMessageBatch(messages.map(message => messageToRow(message)));
}

/** Fetches one older page than `before` (a millisecond timestamp). */
export async function fetchOlderFromServer(chatId: string, before: number): Promise<void> {
  const { messages } = await api.messages(chatId, before);
  insertMessageBatch(messages.map(message => messageToRow(message)));
}

/** Rooms already seeded this session, so a focus refresh does not re-ask. */
const backfilled = new Set<string>();

/**
 * First launch after the update: the database is empty, so seed the rooms the
 * user is most likely to open. Failures are per-room and silent — an empty room
 * simply falls back to its own refresh.
 */
export async function backfillLocalHistory(chatIds: string[]): Promise<void> {
  if (isProbablyOffline()) return;
  const empty = chatIds
    .filter(chatId => !backfilled.has(chatId) && !hasMessages(chatId))
    .slice(0, BACKFILL_CHATS);
  empty.forEach(chatId => backfilled.add(chatId));
  for (const chatId of empty) {
    try {
      await refreshHistoryFromServer(chatId);
    } catch (error) {
      backfilled.delete(chatId);
      if (looksNetworkError(error)) {
        markOffline();
        return;
      }
    }
  }
}

/** The chat row, for the preview/unread bookkeeping that follows a read. */
export const localChat = chatRow;
