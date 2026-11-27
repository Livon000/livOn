/**
 * Change notification for the local database.
 *
 * Screens never poll and never re-query on a timer: the writer says which chats
 * it touched and only those repaint. Deliberately tiny — an EventEmitter
 * dependency would ship a polyfill to do what eight lines already do.
 */

type Listener = (chatId: string) => void;

const listeners = new Set<Listener>();

/** Subscribes to row changes; returns the unsubscribe function. */
export function subscribeLocalChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Announces that `chatId` changed. Listeners run in a microtask so a write
 * inside a render pass cannot re-enter the component that caused it.
 */
export function emitLocalChange(chatId: string): void {
  if (listeners.size === 0) return;
  Promise.resolve().then(() => {
    for (const listener of listeners) {
      try {
        listener(chatId);
      } catch {
        // A screen that unmounted mid-flush must not stop the others.
      }
    }
  });
}
