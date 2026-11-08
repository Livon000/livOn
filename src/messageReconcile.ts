import type { Message } from './api';

/** Fields that exist only on the device and must survive a server snapshot. */
const LOCAL_FIELDS = [
  'localUri',
  'localThumbUri',
  'pending',
  'uploading',
  'progress',
  'failed',
] as const;

const hasOwn = (value: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

const sameValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  }
  return false;
};

/** True when two app-level messages would render exactly the same. */
export const sameMessage = (a: Message, b: Message): boolean => {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(
    key => hasOwn(b, key) && sameValue((a as any)[key], (b as any)[key])
  );
};

/**
 * Merge one server row into its existing local row.
 *
 * Reusing the previous object whenever the values are unchanged is what keeps
 * the FlatList quiet: React.memo can then skip rows that did not change.
 * Explicit local flags from `fresh` win (for example `uploading: false` when an
 * upload finishes); otherwise the device-only state is retained.
 */
export const mergeMessage = (previous: Message, fresh: Message): Message => {
  const merged: Message = { ...fresh };
  for (const key of LOCAL_FIELDS) {
    if (hasOwn(fresh, key)) {
      (merged as any)[key] = (fresh as any)[key];
    } else if (hasOwn(previous, key)) {
      (merged as any)[key] = (previous as any)[key];
    }
  }
  // A finished upload should not leave a stale progress bar behind.
  if (merged.uploading === false && !hasOwn(fresh, 'progress')) {
    delete merged.progress;
  }
  return sameMessage(previous, merged) ? previous : merged;
};

const isLocalOnly = (message: Message): boolean =>
  message.pending === true ||
  message.uploading === true ||
  message.failed === true ||
  message.localUri != null ||
  message.localThumbUri != null ||
  message.id.startsWith('temp-') ||
  message.id.startsWith('failed-');

const compareMessages = (a: Message, b: Message): number => {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

/**
 * Reconcile a server snapshot into the current in-memory history.
 *
 * - unchanged rows keep their original object reference;
 * - local optimistic/uploading rows survive a refresh;
 * - an older page is appended without disturbing the rows already loaded;
 * - a complete refresh removes rows the server no longer returns (for example
 *   a message deleted for this account on another device).
 *
 * Returns the original array when nothing changed, so callers can skip the
 * Zustand write and therefore the render entirely.
 */
export const reconcileMessages = (
  existing: Message[],
  incoming: Message[],
  options: { hasMore?: boolean; older?: boolean } = {}
): Message[] => {
  if (existing.length === 0 && incoming.length === 0) return existing;

  const previousById = new Map(existing.map(message => [message.id, message]));
  const incomingIds = new Set(incoming.map(message => message.id));
  const merged = incoming.map(fresh => {
    const previous = previousById.get(fresh.id);
    return previous ? mergeMessage(previous, fresh) : fresh;
  });

  if (incoming.length > 0) {
    const oldestIncoming = incoming[0].createdAt;
    const newestIncoming = incoming[incoming.length - 1].createdAt;

    for (const message of existing) {
      if (incomingIds.has(message.id)) continue;

      const keep =
        isLocalOnly(message) ||
        options.older === true ||
        message.createdAt > newestIncoming ||
        (options.hasMore === true && message.createdAt < oldestIncoming);

      if (keep) merged.push(message);
    }
  } else if (options.older !== true) {
    // The server says the conversation is empty. Only in-flight local sends
    // should remain visible.
    for (const message of existing) {
      if (isLocalOnly(message)) merged.push(message);
    }
  } else {
    return existing;
  }

  merged.sort(compareMessages);

  const unchanged =
    merged.length === existing.length && merged.every((message, index) => message === existing[index]);
  return unchanged ? existing : merged;
};
