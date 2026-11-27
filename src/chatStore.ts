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
import { isProbablyOffline, looksNetworkError, markOffline, markOnline } from './netState';
import { localFirstEnabled } from './localFlag';
import { subscribeLocalChange } from './localEvents';
import { startConnectivityWatch, stopConnectivityWatch } from './connectivity';
import { startLocalSync, stopLocalSync, syncNow } from './localSync';
import {
  clearLocalData,
  deleteMessageRow,
  insertLocalMessage,
  markDelivered,
  markMessagesRead,
  nextRetryAt,
  pendingMessages,
  readMessage,
  readMessagePage,
  requeueMessage,
  setMessageStatus,
  upsertChatRow,
  upsertServerMessage,
  setLocalUser,
  type PageCursor,
} from './localDb';
import { planSendFailure } from './localOutbox';
import { messageToRow, rowToMessage } from './localMap';
import {
  LOCAL_PAGE_SIZE,
  backfillLocalHistory,
  chatRowFor,
  fetchOlderFromServer,
  localChatSummaries,
  refreshChatsFromServer,
  refreshHistoryFromServer,
} from './localRead';

/**
 * Database writes from the store must never be able to break a send or a
 * render: a failing disk is a diagnostic, not an error the UI reports. Callers
 * that need to know whether the row exists use `mirrorTry`.
 */
const mirrorTry = (write: () => void): boolean => {
  if (!localFirstEnabled()) return false;
  try {
    write();
    return true;
  } catch (error) {
    // Logged unconditionally: a disk write failing is the one thing that makes
    // the local-first path lie, so it has to be visible in a release logcat.
    console.warn('[local-first] write failed', error);
    return false;
  }
};

const mirror = (write: () => void): void => {
  mirrorTry(write);
};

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
/**
 * Warm-ups run one at a time, but a second caller is queued rather than
 * dropped: the chat list warms on load and the app-level preloader asks again a
 * moment later, and silently discarding one of them would leave the extra chats
 * cold.
 */
let warmQueue: Promise<void> = Promise.resolve();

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
  /** Synchronous disk read for a room's first paint. No network, no await. */
  primeThread: (chatId: string) => void;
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
const warmMessages = (chatIds: string[]): Promise<void> => {
  warmQueue = warmQueue.catch(() => {}).then(async () => {
    for (const chatId of chatIds) {
      if (warmedChats.has(chatId)) continue;
      // Already in memory: the cache will be written by the open screen.
      if ((useChatStore.getState().messages[chatId] ?? []).length > 0) {
        warmedChats.add(chatId);
        continue;
      }
      // Offline: every remaining fetch would fail the same way. The cache on
      // disk stays as it is and the next launch or reconnect warms it.
      if (isProbablyOffline()) return;
      warmedChats.add(chatId);
      try {
        const { messages } = await api.messages(chatId);
        markOnline();
        if (messages.length > 0 && (useChatStore.getState().messages[chatId] ?? []).length === 0) {
          cacheMessages(chatId, messages);
        }
      } catch (e) {
        // Offline or a slow query: the next launch tries again.
        warmedChats.delete(chatId);
        if (looksNetworkError(e)) {
          markOffline();
          return;
        }
      }
    }
  });
  return warmQueue;
};

// ------------------------------------------------------------ local-first path

/**
 * Paints a room straight from SQLite. Synchronous on purpose: this runs inside
 * the mount effect, so the first frame already has messages in it and no
 * loading state is ever shown.
 *
 * Returns how many rows came back, so the caller can tell "the disk has nothing
 * older" from "the disk has nothing yet".
 */
const paintLocalPage = (chatId: string, older: boolean): number => {
  let before: PageCursor | undefined;
  if (older) {
    const oldest = (useChatStore.getState().messages[chatId] ?? [])[0];
    if (!oldest) return 0;
    // (created_at, id) — two rows can share a millisecond.
    before = { createdAt: oldest.createdAt, localId: oldest.id };
  }
  const page = readMessagePage(chatId, before, LOCAL_PAGE_SIZE);
  if (page.messages.length === 0) return 0;

  // The store holds history oldest → newest; the query returns newest first.
  const incoming = page.messages.slice().reverse().map(rowToMessage);
  useChatStore.setState(state => {
    const existing = state.messages[chatId] ?? [];
    const next = reconcileMessages(
      existing,
      incoming,
      older ? { older: true } : { hasMore: page.hasMore }
    );
    const loadedChats = state.loadedChats[chatId]
      ? state.loadedChats
      : { ...state.loadedChats, [chatId]: true };
    if (next === existing) {
      return loadedChats === state.loadedChats ? state : { loadedChats };
    }
    return { messages: { ...state.messages, [chatId]: next }, loadedChats };
  });
  return page.messages.length;
};

/** One drain at a time across the whole app. */
let flushingLocalOutbox = false;
/** Pending backoff timer, so a retry does not wait for a UI event. */
let localRetryTimer: ReturnType<typeof setTimeout> | null = null;

/** Wakes the outbox when the earliest backoff expires. */
const scheduleLocalRetry = (): void => {
  if (localRetryTimer) return;
  const at = nextRetryAt();
  if (!at) return;
  const delay = Math.min(Math.max(at - Date.now(), 500) + 250, 60_000);
  localRetryTimer = setTimeout(() => {
    localRetryTimer = null;
    flushSqliteOutbox().catch(() => {});
  }, delay);
};

/**
 * Drains the SQLite outbox, oldest first.
 *
 * Sending is the app's existing mechanism (`api.sendMessageWithId`, which treats
 * 23505 as "already stored"), so a retry after a lost response can never
 * duplicate the message: the row id was generated on this device and is the
 * server's primary key.
 */
const flushSqliteOutbox = async (): Promise<void> => {
  if (flushingLocalOutbox) return;
  flushingLocalOutbox = true;
  try {
    for (const row of pendingMessages(20)) {
      let saved: Message | null = null;
      try {
        saved = await api.sendMessageWithId(
          row.chatId,
          row.body ?? '',
          row.serverId ?? row.localId,
          row.replyTo
        );
        markOnline();
      } catch (error) {
        const status = error instanceof ApiError ? error.status : 0;
        const plan = planSendFailure({
          retryCount: row.retryCount,
          status,
          networkError: looksNetworkError(error),
        });

        if (plan.action === 'fail') {
          mirror(() =>
            setMessageStatus(row.localId, 'failed', { retryCount: plan.attempts, nextRetryAt: 0 })
          );
          // A rejected row must not block the ones behind it.
          continue;
        }

        if (plan.action === 'wait' && looksNetworkError(error)) markOffline();
        mirror(() =>
          setMessageStatus(row.localId, 'pending', {
            retryCount: plan.action === 'retry' ? plan.attempts : row.retryCount,
            nextRetryAt: Date.now() + plan.delayMs,
          })
        );
        // Everything after this row would fail the same way.
        break;
      }

      if (saved) {
        // Swaps the queued bubble for the stored row (and records its server id).
        useChatStore.getState().replaceOptimistic(row.chatId, row.localId, saved);
      } else {
        // 23505: a earlier attempt already stored it. Only the clock was left.
        mirror(() => setMessageStatus(row.localId, 'sent', { serverId: row.localId }));
      }
    }
    scheduleLocalRetry();
  } finally {
    flushingLocalOutbox = false;
  }
};

/**
 * Disk first, network second — and never the other way round. The network pass
 * only writes rows; the repaint that follows is what the user sees.
 */
const loadMessagesLocal = async (chatId: string, older: boolean): Promise<void> => {
  if (!older) {
    paintLocalPage(chatId, false);
    if (isProbablyOffline()) return;
    try {
      await refreshHistoryFromServer(chatId);
      markOnline();
    } catch (error) {
      if (!looksNetworkError(error)) throw error;
      markOffline();
      return;
    }
    paintLocalPage(chatId, false);
    return;
  }

  // Older history: whatever the disk already holds, then one server page past
  // the oldest row on screen when it holds none.
  if (paintLocalPage(chatId, true) > 0) return;
  if (isProbablyOffline()) return;
  const oldest = (useChatStore.getState().messages[chatId] ?? [])[0];
  if (!oldest) return;
  try {
    await fetchOlderFromServer(chatId, oldest.createdAt);
    markOnline();
  } catch (error) {
    if (!looksNetworkError(error)) throw error;
    markOffline();
    return;
  }
  paintLocalPage(chatId, true);
};

export const useChatStore = create<ChatState>((set, get) => ({
  chats: [],
  messages: {},
  typing: {},
  loadedChats: {},

  async loadChats() {
    if (localFirstEnabled()) {
      // Straight off the disk, synchronously: the list is populated before this
      // function's first await, so the screen never shows an empty state.
      set({ chats: localChatSummaries() });
      if (isProbablyOffline() && get().chats.length > 0) return;
      try {
        await refreshChatsFromServer();
        markOnline();
        set({ chats: localChatSummaries() });
      } catch (e) {
        if (!looksNetworkError(e)) throw e;
        markOffline();
        return;
      }
      // Rooms below the fold get their first page seeded while the list is
      // already interactive, so the first tap into any of them is a disk hit.
      get()
        .warmChats()
        .catch(() => {});
      // Reached only with a session and a network: the natural moment to arm
      // the delta triggers again after a sign-out/sign-in, and to catch up after
      // a pull-to-refresh.
      startLocalSync();
      syncNow('chats').catch(() => {});
      return;
    }
    // Cache-first: paint last known list immediately, then refresh from the
    // network. The refresh result replaces the store and rewrites the cache.
    if (get().chats.length === 0) {
      const cached = await readCachedChats();
      if (cached.length && get().chats.length === 0) set({ chats: cached });
    }
    // A request just failed and nothing has succeeded since: the list on screen
    // is the cache, and asking again would only add another 401 to the log.
    if (isProbablyOffline() && get().chats.length > 0) return;
    try {
      const { chats } = await api.chats();
      markOnline();
      set({ chats });
      cacheChats(chats);
      // The list is on screen; quietly warm the conversations below it so the
      // first tap into any of them is a cache hit instead of a spinner.
      get()
        .warmChats()
        .catch(() => {});
    } catch (e) {
      // Offline is not an error the list should report: the cache is already
      // painted, and the next foreground or reconnect refresh takes over.
      if (!looksNetworkError(e)) throw e;
      markOffline();
    }
  },

  async ensureChat(userId) {
    const existing = get().chats.find(c => c.user.id === userId);
    if (existing) return existing;
    const { chat } = await api.startDirectChat(userId);
    // Store it before the list repaints, or a brand-new room would vanish from
    // the next local-first paint (it has no row yet).
    mirror(() => upsertChatRow(chatRowFor(chat)));
    set(state => ({ chats: [chat, ...state.chats.filter(c => c.id !== chat.id)] }));
    cacheChats([chat, ...get().chats.filter(c => c.id !== chat.id)]);
    return chat;
  },

  /**
   * First paint of a room, straight from disk.
   *
   * `loadMessages` does read SQLite before its first await, but it is called
   * from an effect — a frame with an empty list is already on screen by then.
   * This runs in a layout effect, so the rows exist before anything is drawn and
   * the spinner never appears for a room the device already has.
   */
  primeThread(chatId: string) {
    if (!localFirstEnabled()) return;
    if ((get().messages[chatId]?.length ?? 0) > 0) return;
    try {
      paintLocalPage(chatId, false);
    } catch (error) {
      console.warn('[local-first] could not prime thread', error);
    }
  },

  async loadMessages(chatId, older = false) {
    if (localFirstEnabled()) {
      await loadMessagesLocal(chatId, older);
      return;
    }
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
      // Offline: the cached history above is everything there is to show, and
      // a fetch would only fail (401 when the session cannot be refreshed).
      if (isProbablyOffline()) return;
      let fresh: Message[];
      let hasMore = false;
      try {
        const page = await api.messages(chatId);
        markOnline();
        fresh = page.messages;
        hasMore = page.hasMore;
      } catch (e) {
        if (!looksNetworkError(e)) throw e;
        markOffline();
        return;
      }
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
    if (isProbablyOffline()) return;
    const oldest = current[0].createdAt;
    let messages: Message[];
    try {
      ({ messages } = await api.messages(chatId, oldest));
      markOnline();
    } catch (e) {
      if (!looksNetworkError(e)) throw e;
      markOffline();
      return;
    }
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
    const local = localFirstEnabled();
    // Exactly one queue. In local-first mode SQLite is the outbox, and writing
    // the same send to AsyncStorage as well would leave a second copy that a
    // later flag flip drains — the same message, delivered twice.
    if (!local) {
      enqueueSend({
        id: msg.id,
        chatId,
        senderId: msg.senderId,
        text: msg.text,
        createdAt: msg.createdAt,
        replyTo: msg.replyTo ?? null,
      });
    }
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
    if (local) {
      // Durable before the network is touched: a kill between these two lines
      // must not lose the message the user just sent.
      const stored = mirrorTry(() =>
        readMessage(msg.id)
          ? requeueMessage(messageToRow(outgoing))
          : insertLocalMessage(messageToRow(outgoing))
      );
      if (!stored) {
        // The outbox reads SQLite, so a row that never landed will never be
        // sent. Leaving the bubble pending would promise a delivery that cannot
        // happen, so it is shown as failed — which is also what puts the retry
        // affordance in front of the user.
        set(state => ({
          messages: {
            ...state.messages,
            [chatId]: (state.messages[chatId] ?? []).map(message =>
              message.id === msg.id ? { ...message, pending: false, failed: true } : message
            ),
          },
        }));
      }
    }
  },

  async flushOutbox() {
    if (localFirstEnabled()) {
      await flushSqliteOutbox();
      return;
    }
    if (flushingOutbox) return;
    flushingOutbox = true;
    try {
      await hydrateOutbox();
      // Cheap no-op for the retry timer: nothing queued, no network touched.
      if (allQueued().length === 0) return;
      for (const item of allQueued()) {
        try {
          const saved = await api.sendMessageWithId(
            item.chatId,
            item.text,
            item.id,
            item.replyTo
          );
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
    // Nothing to catch up on without a network; the rows on screen stay put.
    if (isProbablyOffline()) return;

    let cursor = loaded.reduce((newest, message) => Math.max(newest, message.createdAt), 0);
    let added = 0;
    for (let page = 0; page < 10; page += 1) {
      let fresh: Message[];
      let hasMore = false;
      try {
        const result = await api.messagesSince(chatId, cursor);
        markOnline();
        fresh = result.messages;
        hasMore = result.hasMore;
      } catch (e) {
        if (!looksNetworkError(e)) throw e;
        markOffline();
        break;
      }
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
    if (localFirstEnabled()) {
      await backfillLocalHistory(get().chats.slice(0, limit).map(chat => chat.id));
      return;
    }
    await warmMessages(get().chats.slice(0, limit).map(chat => chat.id));
  },

  async warmChatIds(chatIds) {
    if (localFirstEnabled()) {
      await backfillLocalHistory(chatIds);
      return;
    }
    await warmMessages(chatIds);
  },

  addOptimistic(chatId, msg) {
    set(state => ({
      messages: { ...state.messages, [chatId]: [...(state.messages[chatId] ?? []), msg] },
    }));
    queuePersist(chatId);
  },

  replaceOptimistic(chatId, tempId, msg) {
    mirror(() => {
      // A temp id (voice/media placeholder) is replaced by the server row.
      if (tempId !== msg.id) deleteMessageRow(tempId);
      upsertServerMessage(messageToRow(msg, msg.id));
    });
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
    mirror(() => deleteMessageRow(tempId));
    set(state => ({
      messages: {
        ...state.messages,
        [chatId]: (state.messages[chatId] ?? []).filter(m => m.id !== tempId),
      },
    }));
    queuePersist(chatId);
  },

  applyIncoming(chatId, msg, fromUser) {
    mirror(() => {
      upsertServerMessage(messageToRow(msg, msg.id));
      if (fromUser) {
        upsertChatRow({
          id: chatId,
          peerId: fromUser.id,
          peerName: fromUser.name,
          peerPhone: fromUser.phone,
          peerEmail: fromUser.email,
          peerPhotoUrl: fromUser.photoUrl,
        });
      }
    });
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
    mirror(() => upsertServerMessage(messageToRow(msg, msg.id)));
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
    mirror(() => deleteMessageRow(messageId));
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
    mirror(() => markDelivered(messageIds));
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
    mirror(() => markMessagesRead(chatId, _readerId));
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

  reset(removeData: boolean = false) {
    set({ chats: [], messages: {}, typing: {}, loadedChats: {} });
    Object.values(persistTimers).forEach(t => t && clearTimeout(t));
    for (const key of Object.keys(persistTimers)) delete persistTimers[key];
    warmedChats.clear();
    clearOutbox();
    clearChatCache().catch(() => {});
    if (removeData && localFirstEnabled()) {
      // User chose "Sign out and remove data on this device": wipe this user's
      // SQLite DB only if the outbox is empty (no pending or failed rows).
      const pending = pendingMessages(50);
      if (pending.length > 0) {
        // Outbox not empty: keep the data so messages can be retried later.
        console.warn('[local-first] cannot remove data: outbox has', pending.length, 'pending/failed rows');
      } else {
        // Outbox empty: wipe this account's data.
        mirror(() => clearLocalData());
        console.log('[local-first] removed account data on sign-out');
      }
    }
    // Sign-out clears the in-memory store only; the SQLite DB is preserved so the
    // next account can read its own file without leaking the previous account's data.
    // mirror(() => clearLocalData());
    if (localRetryTimer) {
      clearTimeout(localRetryTimer);
      localRetryTimer = null;
    }
    stopConnectivityWatch();
    connectivityStarted = false;
    stopLocalFirst();
  },
}));

// ------------------------------------------------- local-first session wiring

let localSubscription: (() => void) | null = null;
let connectivityStarted = false;

/**
 * Points the local layer at a signed-in account and arms the triggers.
 *
 * Deliberately *not* a module side effect any more: at module-evaluation time
 * there is no session yet, and seeding from disk then could only come from
 * whichever account used this phone last. This runs on sign-in with the account
 * id, so the seed can only ever read that account's own file.
 */
export function startLocalFirst(userId: string): void {
  if (!localFirstEnabled()) return;
  setLocalUser(userId);
  try {
    const seeded = localChatSummaries();
    useChatStore.setState({ chats: seeded });
    console.log(`[local-first] account ${userId}: seeded ${seeded.length} chat(s) from disk`);
  } catch (error) {
    console.warn('[local-first] could not seed chats', error);
  }
  // Anything queued from a previous session goes out immediately; a launch
  // without a network does not consume an attempt (see the local outbox).
  flushSqliteOutbox().catch(() => {});
  startLocalSync();
  if (!connectivityStarted) {
    connectivityStarted = true;
    startConnectivityWatch(() => {
      useChatStore.getState().flushOutbox().catch(() => {});
      // A reconnect is also the moment realtime starts over, so anything that
      // happened while the socket was down is missing from SQLite.
      syncNow('reconnect').catch(() => {});
    });
  }
  if (!localSubscription) {
    // Whoever writes a row — a send, a realtime insert, a receipt, the sync
    // engine — repaints only the room it touched plus the list preview.
    localSubscription = subscribeLocalChange(chatId => {
      const state = useChatStore.getState();
      if (state.messages[chatId]) paintLocalPage(chatId, false);
      const chats = localChatSummaries();
      if (chats.length > 0) useChatStore.setState({ chats });
    });
  }
}

/** Stops the triggers and detaches the local layer from the account. */
export function stopLocalFirst(): void {
  localSubscription?.();
  localSubscription = null;
  stopLocalSync();
  setLocalUser(null);
}
