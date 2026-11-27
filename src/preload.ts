import { AppState } from 'react-native';
import { useChatStore } from './chatStore';
import { isProbablyOffline } from './netState';

/**
 * Background preloading for the read path.
 *
 * The chat list renders from disk and each room reads its cache before the
 * network, but a room the user has never opened has nothing on disk. This warms
 * the recent conversations ahead of the tap — on cold start and on every return
 * to the foreground — so the first open is a cache hit instead of a spinner.
 *
 * Rules:
 *   • never blocks a screen → runs after a delay, off the first frames;
 *   • never throws → offline just means the next launch tries again;
 *   • never thrashes → one run at a time, and at most one per `MIN_GAP_MS`
 *     (AppState fires `active` for every permission dialog and share sheet).
 */

/** Conversations warmed each launch: enough to cover the visible list. */
export const PRELOAD_CHATS = 8;

/** Do not re-warm more often than this while the app stays open. */
const MIN_GAP_MS = 60_000;

/** Let the first screen paint and its own queries start before we compete. */
const START_DELAY_MS = 1200;

let running = false;
let lastRun = 0;

/**
 * Loads the list (cache-first, so it is instant offline) and then fetches the
 * first page of recent history for the newest chats. `warmMessages` writes
 * straight to disk and never touches the rendered store, so a screen that is
 * already open is unaffected.
 */
export async function preloadRecentChats(options: { force?: boolean } = {}): Promise<void> {
  if (running) return;
  const now = Date.now();
  if (!options.force && now - lastRun < MIN_GAP_MS) return;
  running = true;
  lastRun = now;
  try {
    const store = useChatStore.getState();
    if (store.chats.length === 0) {
      // Paints cached chats first, then refreshes; a failure here is offline.
      await store.loadChats().catch(() => {});
    }
    // Offline (the list fetch just said so): the cache already holds what we
    // would fetch, and every remaining request would fail anyway.
    if (isProbablyOffline()) return;
    await useChatStore.getState().warmChats(PRELOAD_CHATS);
  } catch {
    // Best effort: a warm-up must never surface as an error.
  } finally {
    running = false;
  }
}

/**
 * Kicks off preloading on mount and keeps it fresh while the app is in use.
 * Returns the disposer so the caller can clean up on unmount.
 */
export function startPreloader(): () => void {
  const first = setTimeout(() => {
    preloadRecentChats({ force: true }).catch(() => {});
  }, START_DELAY_MS);

  const sub = AppState.addEventListener('change', state => {
    if (state === 'active') preloadRecentChats().catch(() => {});
  });

  return () => {
    clearTimeout(first);
    sub.remove();
  };
}
