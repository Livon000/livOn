/**
 * Delta sync: the catch-up path for everything realtime missed.
 *
 * Realtime only covers the screens that are open and subscribed. Between a
 * closed app and a dead socket, the server moves on — edits, receipts,
 * delete-for-everyone, new messages in rooms nobody opened. This module asks one
 * ordered question, "everything after (updated_at, id)", and writes each page
 * through the same transaction + one-event-per-chat path as everything else.
 *
 * Rules that keep it honest:
 * - The cursor is written only *after* the page's transaction committed, so a
 *   crash mid-page re-fetches rather than loses.
 * - Pages stop when a page comes back short, or at a hard page cap so one
 *   enormous backlog cannot hold the JS thread for minutes.
 * - A stop (sign-out) bumps a generation counter; an in-flight page checks it
 *   before writing, so a sync that started under the old session cannot write
 *   rows into the new one's database.
 */

import { AppState, type NativeEventSubscription } from 'react-native';
import { createMMKV } from 'react-native-mmkv';
import { api, ApiError } from './api';
import { insertMessageBatch, recomputeUnread } from './localDb';
import { emitLocalChange } from './localEvents';
import { localFirstEnabled } from './localFlag';
import { messageToRow } from './localMap';
import { supabase } from './supabase';

/** Rows per request. Big enough to make progress, small enough to commit fast. */
const PAGE_SIZE = 300;
/** Ceiling per sync pass: 6000 rows. The next trigger continues where this stopped. */
const MAX_PAGES = 20;

const CURSOR_KEY = 'delta.cursor';

/** MMKV holds the cursor: it is written on every sync and read on app start. */
const cursorStore = createMMKV({ id: 'livon-sync' });

type Cursor = { updatedAt: string; id: string };

/** The uuid that sorts before every real one, for the first-sync timestamp. */
const MIN_ID = '00000000-0000-0000-0000-000000000000';

let inFlight: Promise<void> | null = null;
let appStateSub: NativeEventSubscription | null = null;
let started = false;
/** Set when the migration is missing; retried on next app start, not in a loop. */
let unavailable = false;
/** Bumped by stop(), so an in-flight page cannot write after sign-out. */
let generation = 0;

/**
 * One cursor per account.
 *
 * Deleting it on sign-out would start the next sign-in at "now" and quietly
 * skip everything that changed while the user was away (only opened rooms get
 * backfilled). Keying it by user instead keeps the position for the account it
 * belongs to, and gives a different account its own.
 */
const cursorKey = (userId: string) => `${CURSOR_KEY}.${userId}`;

const readCursor = (userId: string): Cursor | null => {
  const raw = cursorStore.getString(cursorKey(userId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Cursor>;
    if (typeof parsed.updatedAt === 'string' && typeof parsed.id === 'string') {
      return { updatedAt: parsed.updatedAt, id: parsed.id };
    }
  } catch {
    // A torn write is just a missing cursor: re-sync from now.
  }
  return null;
};

const writeCursor = (userId: string, cursor: Cursor): void => {
  cursorStore.set(cursorKey(userId), JSON.stringify(cursor));
};

/**
 * Where a device with no cursor starts.
 *
 * Not zero: the server stamps every pre-existing row with the moment the
 * `updated_at` migration ran, so anything earlier than that downloads the whole
 * archive again. History is backfill's job (per chat, on open); the delta starts
 * from install and owns changes from then on.
 */
const firstCursor = (): Cursor => ({ updatedAt: new Date().toISOString(), id: MIN_ID });

const selfId = async (): Promise<string | null> => {
  // getSession reads the stored session; getUser would be a network round trip
  // on every sync just to learn a value the disk already has.
  const { data } = await supabase.auth.getSession();
  return data.session?.user?.id ?? null;
};

const missingColumn = (error: unknown): boolean =>
  error instanceof ApiError && /updated_at/i.test(error.message) && /does not exist/i.test(error.message);

/**
 * One sync pass. Safe to call from anywhere, as often as anything likes: calls
 * that arrive while a pass is running share that pass instead of queuing.
 */
export async function syncNow(reason = 'manual'): Promise<void> {
  if (!localFirstEnabled() || unavailable) return;
  if (!inFlight) {
    inFlight = drain(reason).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

async function drain(reason: string): Promise<void> {
  // No session, no sync: before sign-in every request is an anonymous one, and
  // pinning a cursor then would start the real account behind its own history.
  const me = await selfId().catch(() => null);
  if (!me || !started) return;

  const gen = generation;
  let cursor = readCursor(me) ?? firstCursor();

  let pages = 0;
  let stored = 0;
  let capped = false;
  while (pages < MAX_PAGES) {
    let page;
    try {
      page = await api.messagesUpdatedSince(cursor, PAGE_SIZE);
    } catch (error) {
      if (missingColumn(error)) {
        unavailable = true;
        console.warn(
          '[local-first] delta sync off: messages.updated_at does not exist — apply 20261126190000_messages_updated_at.sql'
        );
      } else if (__DEV__) {
        console.warn(`[local-first] delta sync failed (${reason})`, error);
      }
      return;
    }
    if (gen !== generation) return;

    if (page.rows.length) {
      stored += page.rows.length;
      // One transaction, then one event per chat: a page crosses many rooms and
      // a repaint per row would be a stutter per row.
      const chats = insertMessageBatch(
        page.rows.map(row => ({ ...messageToRow(row.message), updatedAt: row.updatedAt })),
        { emit: false }
      );
      chats.forEach(chatId => recomputeUnread(chatId, me));
      chats.forEach(emitLocalChange);
    }

    // Committed — only now may the cursor move past these rows. An empty page
    // writes the seed instead, and because nothing is written before the first
    // successful answer, a launch that never reached the server (offline, or the
    // migration not applied) cannot pin the cursor to a moment it skipped.
    if (page.cursor) cursor = page.cursor;
    writeCursor(me, cursor);

    pages += 1;
    if (!page.hasMore || !page.cursor) break;
    capped = pages >= MAX_PAGES;
  }

  // Success is logged, not inferred from silence: this line is the only
  // evidence in a release build that the request went out and the cursor moved.
  console.log(
    `[local-first] delta sync ok (${reason}): ${stored} row(s) in ${pages} page(s), cursor ${cursor.updatedAt}` +
      (capped ? `, capped at ${MAX_PAGES} pages (continuing next trigger)` : '')
  );
}

/**
 * Starts the triggers: app start, every return to the foreground, and anything
 * the store asks for on reconnect. Idempotent — a second call does nothing.
 */
export function startLocalSync(): void {
  if (!localFirstEnabled() || started) return;
  started = true;

  appStateSub = AppState.addEventListener('change', status => {
    if (status === 'active') syncNow('foreground').catch(() => {});
  });

  syncNow('start').catch(() => {});
}

/**
 * Stops the triggers and orphans any pass still in flight.
 *
 * The cursor is deliberately kept — see `cursorKey`. A signed-out account that
 * comes back resumes where it stopped instead of starting at "now" and missing
 * the days it was away.
 */
export function stopLocalSync(): void {
  started = false;
  generation += 1;
  appStateSub?.remove();
  appStateSub = null;
}
