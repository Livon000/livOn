import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Message } from './api';

/**
 * Offline outbox — text you sent while the network was gone.
 *
 * A queued row already carries its final id (see `ids.ts`), so retrying is
 * idempotent: a second insert of the same id is rejected by the primary key and
 * treated as "already delivered", never as a duplicate bubble.
 *
 * Only text is queued. Voice notes and media uploads need their local file to
 * survive a restart, and their own retry paths already handle that failure
 * without pretending the message exists.
 *
 * The store owns the sending; this module only persists and hands out rows.
 */

const KEY = '@livon/outbox';

/** Give up after this many failed attempts and leave the bubble as "not sent". */
export const MAX_ATTEMPTS = 50;

export type QueuedSend = {
  /** Final server id, generated on the device. */
  id: string;
  chatId: string;
  /** Kept so a restored bubble still renders on the right-hand side. */
  senderId: string;
  text: string;
  createdAt: number;
  /** Message this one quotes, so a reply survives a restart. */
  replyTo?: string | null;
  attempts: number;
};

let queue: QueuedSend[] = [];
let hydrated: Promise<void> | null = null;
let ready = false;

/** Writes are chained so a burst of enqueue/dequeue can't interleave. */
let writing: Promise<void> = Promise.resolve();

const persist = (): Promise<void> => {
  const snapshot = JSON.stringify(queue);
  writing = writing
    .catch(() => {})
    .then(() => AsyncStorage.setItem(KEY, snapshot))
    .catch(() => {});
  return writing;
};

const isQueuedSend = (value: any): value is QueuedSend =>
  !!value &&
  typeof value.id === 'string' &&
  typeof value.chatId === 'string' &&
  typeof value.senderId === 'string' &&
  typeof value.text === 'string' &&
  typeof value.createdAt === 'number';

/** Loads the persisted queue once; later calls reuse the in-memory copy. */
export function hydrateOutbox(): Promise<void> {
  if (hydrated) return hydrated;
  hydrated = (async () => {
    try {
      const raw = await AsyncStorage.getItem(KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) {
        queue = parsed.filter(isQueuedSend).map(item => ({
          ...item,
          attempts: Math.max(0, Number(item.attempts) || 0),
        }));
      }
    } catch {
      queue = [];
    }
    ready = true;
  })();
  return hydrated;
}

// Start reading at import time: the first screen can open before the app's
// launch effect gets a turn.
void hydrateOutbox();

/**
 * Mutations wait for the disk read when they arrive first. Without this, a send
 * during the first frames would persist over a queue that was never loaded.
 */
const whenReady = (apply: () => void): void => {
  if (ready) {
    apply();
    return;
  }
  hydrateOutbox().then(apply).catch(() => {});
};


/** Everything still waiting, oldest first. */
export function allQueued(): QueuedSend[] {
  return queue.slice();
}

export function queuedFor(chatId: string): QueuedSend[] {
  return queue.filter(item => item.chatId === chatId);
}

/** Adds a message to the queue, ignoring an id that is already in it. */
export function enqueueSend(item: Omit<QueuedSend, 'attempts'> & { attempts?: number }): void {
  whenReady(() => {
    if (queue.some(existing => existing.id === item.id)) return;
    queue = [...queue, { ...item, attempts: item.attempts ?? 0 }].sort(
      (a, b) => a.createdAt - b.createdAt
    );
    persist();
  });
}

/** Drops a row once it has reached the server (or been given up on). */
export function dequeueSend(id: string): void {
  whenReady(() => {
    const next = queue.filter(item => item.id !== id);
    if (next.length === queue.length) return;
    queue = next;
    persist();
  });
}

export function noteAttempt(id: string): void {
  whenReady(() => {
    let touched = false;
    queue = queue.map(item => {
      if (item.id !== id) return item;
      touched = true;
      return { ...item, attempts: item.attempts + 1 };
    });
    if (touched) persist();
  });
}

export function clearOutbox(): void {
  whenReady(() => {
    queue = [];
    persist();
  });
}

/** Rebuilds the bubble for a queued row, so a restart still shows it. */
export function queuedToMessage(item: QueuedSend): Message {
  return {
    id: item.id,
    chatId: item.chatId,
    senderId: item.senderId,
    text: item.text,
    createdAt: item.createdAt,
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
    pending: true,
    deletedAt: null,
    replyTo: item.replyTo ?? null,
  };
}
