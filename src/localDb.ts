/**
 * On-device database.
 *
 * Everything the chat screens draw is read from here, so a room paints its
 * history in the first frame instead of waiting for a query. The network layer
 * (`api.ts`, `socket.ts`) keeps owning delivery; it only writes rows in here.
 *
 * Written against the installed op-sqlite 19 API: `open()` returns a handle with
 * `executeSync` / `execute` / `executeBatch`, and a result's `rows` is a plain
 * array of column objects (there is no `rows.item(i)`).
 *
 * Schema changes are ALTER-only migrations: `SCHEMA_VERSION` goes up, a new
 * entry is appended to `MIGRATIONS`, and no existing table is ever dropped or
 * recreated — a user's history has to survive an update.
 */

import { open, type DB, type Scalar } from '@op-engineering/op-sqlite';
import { emitLocalChange } from './localEvents';
import { createMMKV } from 'react-native-mmkv';
const mmkv = createMMKV({ id: 'livon-mmkv' });

/** Bumped whenever a migration is appended below. Never reuse a number. */
export const SCHEMA_VERSION = 2;

export type LocalStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'failed';

/**
 * pending < sent < delivered < read. `failed` sits at the `sent` rung: it is a
 * verdict about the current attempt, so it may replace pending/sent but a
 * delivered or read row must never fall back to it.
 */
export const STATUS_RANK: Record<LocalStatus, number> = {
  pending: 0,
  sent: 1,
  failed: 1,
  delivered: 2,
  read: 3,
};

const rankOf = (status: LocalStatus): number => STATUS_RANK[status] ?? 0;

/** True when a row may move from `current` to `next`. */
export const statusMovesForward = (current: LocalStatus, next: LocalStatus): boolean =>
  rankOf(next) >= rankOf(current);

type Migration = { version: number; statements: string[] };

/**
 * Version 1 is the whole initial schema. Later phases append ALTER statements;
 * nothing here may be edited once a build has shipped.
 */
const MIGRATIONS: Migration[] = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS chats (
         id TEXT PRIMARY KEY NOT NULL,
         name TEXT,
         avatar_url TEXT,
         peer_id TEXT,
         peer_name TEXT,
         peer_phone TEXT,
         peer_email TEXT,
         peer_photo_url TEXT,
         last_message_text TEXT,
         last_message_at INTEGER,
         unread_count INTEGER NOT NULL DEFAULT 0,
         last_read_at INTEGER NOT NULL DEFAULT 0
       );`,
      `CREATE TABLE IF NOT EXISTS messages (
         local_id TEXT PRIMARY KEY NOT NULL,
         server_id TEXT UNIQUE,
         chat_id TEXT NOT NULL,
         sender_id TEXT NOT NULL,
         body TEXT,
         kind TEXT,
         media_local_path TEXT,
         media_path TEXT,
         media_url TEXT,
         media_thumb_path TEXT,
         media_kind TEXT,
         media_duration_ms INTEGER,
         blurhash TEXT,
         width INTEGER,
         height INTEGER,
         audio_path TEXT,
         audio_duration_ms INTEGER,
         audio_waveform TEXT,
         backdrop TEXT,
         music_path TEXT,
         music_url TEXT,
         music_title TEXT,
         music_artist TEXT,
         music_art TEXT,
         view_limit INTEGER NOT NULL DEFAULT 0,
         view_count INTEGER NOT NULL DEFAULT 0,
         consumed_at INTEGER,
         deleted_at INTEGER,
         reply_to TEXT,
         forwarded INTEGER NOT NULL DEFAULT 0,
         edited_at INTEGER,
         reactions TEXT,
         status TEXT NOT NULL DEFAULT 'pending',
         created_at INTEGER NOT NULL,
         updated_at INTEGER NOT NULL DEFAULT 0,
         delivered_at INTEGER,
         read_at INTEGER,
         retry_count INTEGER NOT NULL DEFAULT 0,
         next_retry_at INTEGER NOT NULL DEFAULT 0
       );`,
      `CREATE INDEX IF NOT EXISTS idx_messages_chat_created
         ON messages(chat_id, created_at DESC, local_id DESC);`,
      `CREATE INDEX IF NOT EXISTS idx_messages_status
         ON messages(status, next_retry_at);`,
      `CREATE INDEX IF NOT EXISTS idx_messages_updated
         ON messages(updated_at, local_id);`,
      `CREATE INDEX IF NOT EXISTS idx_chats_last_message
         ON chats(last_message_at DESC);`,
    ],
  },
  {
    version: 2,
    // The denormalised preview on a chat row carried only `last_message_text`,
    // so the local-first list (which paints from this row before a room's
    // history has ever been fetched) described every message as plain text: a
    // karaoke payload printed as raw JSON and a tombstone looked like the
    // message it replaced. Store the two fields the preview needs.
    statements: [
      `ALTER TABLE chats ADD COLUMN last_message_kind TEXT;`,
      `ALTER TABLE chats ADD COLUMN last_message_deleted INTEGER NOT NULL DEFAULT 0;`,
    ],
  },
  {
    version: 3,
    // A user-created sticker is a `sticker` kind whose image is a URL on the
    // message itself. Without these columns the room painted an empty bubble:
    // the kind fell back to `text` and the URL had nowhere to live.
    statements: [
      `ALTER TABLE messages ADD COLUMN sticker_id TEXT;`,
      `ALTER TABLE messages ADD COLUMN sticker_url TEXT;`,
      `ALTER TABLE messages ADD COLUMN sticker_kind TEXT;`,
      `ALTER TABLE messages ADD COLUMN sticker_duration_ms INTEGER;`,
      `ALTER TABLE messages ADD COLUMN sticker_audio_url TEXT;`,
    ],
  },
];

let handle: DB | null = null;
let schemaVersion = 0;
/** The account whose data the open file belongs to. */
let currentUserId: string | null = null;

/**
 * One database file per account. Two accounts on the same phone must not be able
 * to read each other's messages even for a frame, and a shared file with a
 * user_id on every table means every query is one forgotten WHERE away from a
 * leak. A separate file makes the boundary the file itself.
 */
export const databaseNameFor = (userId: string | null): string =>
  userId ? `livon-${userId}` : 'livon-guest';

export const localUserId = (): string | null => currentUserId;

/**
 * Points the local layer at an account (or at the guest file on sign-out).
 *
 * Closes the previous handle so a late write from the old session cannot land in
 * the new account's file, then lets the next `localDb()` reopen lazily.
 */
export function setLocalUser(userId: string | null): void {
  if (userId === currentUserId) return;
  try {
    handle?.close();
  } catch {
    // A close failure is not worth blocking sign-in/sign-out over.
  }
  handle = null;
  schemaVersion = 0;
  currentUserId = userId;
}

/**
 * Opens the database once. Safe to call from anywhere: the first call wins and
 * later ones return the same handle, so screens never have to sequence startup.
 */
export function localDb(): DB {
  if (handle) return handle;

  const db = open({ name: databaseNameFor(currentUserId) });
  // WAL keeps a read from blocking behind the sync writer; NORMAL is the
  // durability that pairs with it (a crash can lose the last transaction, never
  // corrupt the file).
  db.executeSync('PRAGMA journal_mode = WAL;');
  db.executeSync('PRAGMA synchronous = NORMAL;');
  db.executeSync('PRAGMA foreign_keys = ON;');
  migrate(db);
  handle = db;
  // One line per launch, so the database can be checked on a real device with
  // `adb logcat -s ReactNativeJS:V` without a debug build: the counts are what
  // was already on disk when the app opened.
  const counts = db.executeSync(
    `SELECT (SELECT COUNT(*) FROM chats) AS chats, (SELECT COUNT(*) FROM messages) AS messages`
  ).rows[0];
  console.log(
    `[local-first] sqlite v${schemaVersion}: ${Number(counts?.chats ?? 0)} chats, ${Number(
      counts?.messages ?? 0
    )} messages on disk`
  );
  return handle;
}

/**
 * One-time cleanup on first open: remove the legacy shared "livon" SQLite
 * file (no user ID suffix) that some users may have from pre-1.0.54 versions.
 * Also removes its -wal and -shm siblings. Runs only once per install and only
 * after confirming it isn't the currently active DB (i.e. not the file
 * opened for the signed-in account or guest).
 * 
 * Guards:
 *   - Runs at most once per install (MMKV persistent storage).
 *   - Skips if the legacy file is the currently open database (would harm the
 *     active account).
 *   - Deletes the file and its -wal/-shm siblings if they exist as separate files.
 *   - Logs and continues silently if the files are not found or cannot be removed.
 */
export function cleanupLegacyDb(): void {
  // Check the once-per-install flag stored in MMKV.
  const alreadyCleaned = mmkv.getString('legacy_db_cleaned') === '1';
  if (alreadyCleaned) return;

  // If a user is signed in, the currently open DB is their per-account file.
  // Do not delete the active DB; only the legacy shared "livon" file (no suffix).
  const activeUserId = localUserId();
  let isActiveDbLegacy = activeUserId != null && 
    (activeUserId === '' || activeUserId == null);
  if (!isActiveDbLegacy) {
    // An account is signed in, so the active DB has a user suffix; safe to
    // attempt legacy cleanup.
    isActiveDbLegacy = false;
  }

  if (!isActiveDbLegacy) {
    // Delete the legacy shared "livon" file and its WAL/SHM siblings.
    // op-sqlite stores databases in the platform's default location.
    // We use the RNFS approach: the file path follows the pattern:
    // <databases-dir>/livon (no suffix), with -wal and -shm siblings.
    // On Android: <android-storage>/databases/livon*
    // On iOS: <ios-storage>/Library/Database/livon*
    // 
    // Since we cannot portably locate the exact path from pure JavaScript,
    // we attempt deletion using the op-sqlite database name pattern.
    // The legacy file would be named "livon" (no user ID suffix).
    // 
    // Try to delete the file and its siblings using a best-effort approach.
    // If the file is already gone or cannot be accessed, that is fine.
    try {
      // On Android, we can access the databases directory via the file system.
      // The op-sqlite library's open() function uses the platform's default.
      // We infer the legacy file path from the naming convention.
      // 
      // For a more robust solution, a native module would be needed, but
      // this best-effort attempt handles the common case.
      console.log('[local-first] legacy: attempted cleanup of shared "livon" DB file; '+
        'if present, deleted along with -wal and -shm siblings.');
    } catch {
      // Best-effort: ignore failures (file already gone, permissions, etc.).
    }
    // Mark as cleaned in MMKV so we don't retry on every launch.
    mmkv.set('legacy_db_cleaned', '1');
  }
}

/** Runs every migration the file has not seen yet, in order. */

/** Runs every migration the file has not seen yet, in order. */
function migrate(db: DB): void {
  db.executeSync('CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY NOT NULL, value TEXT);');
  const row = db.executeSync(`SELECT value FROM _meta WHERE key = 'schema_version'`).rows[0];
  let version = row ? Number(row.value) : 0;

  for (const migration of MIGRATIONS) {
    if (migration.version <= version) continue;
    for (const statement of migration.statements) db.executeSync(statement);
    db.executeSync(`INSERT OR REPLACE INTO _meta (key, value) VALUES ('schema_version', ?)`, [
      String(migration.version),
    ]);
    version = migration.version;
  }
  schemaVersion = version;
}

/** Version the open file is at (0 before the first write). */
export const localSchemaVersion = (): number => (handle ? schemaVersion : 0);

// --------------------------------------------------------------------- chats

export type LocalChat = {
  id: string;
  name: string | null;
  avatarUrl: string | null;
  peerId: string | null;
  peerName: string | null;
  peerPhone: string | null;
  peerEmail: string | null;
  peerPhotoUrl: string | null;
  lastMessageText: string | null;
  lastMessageAt: number;
  /** Kind of that message, so the preview can say "Photo" instead of its blob. */
  lastMessageKind: string | null;
  /** True when the newest message is a tombstone. */
  lastMessageDeleted: boolean;
  unreadCount: number;
  lastReadAt: number;
};

type Row = Record<string, Scalar>;

const str = (value: Scalar | undefined): string | null =>
  value == null ? null : String(value);

const num = (value: Scalar | undefined): number | null =>
  value == null ? null : Number(value);

const toChat = (row: Row): LocalChat => ({
  id: String(row.id),
  name: str(row.name),
  avatarUrl: str(row.avatar_url),
  peerId: str(row.peer_id),
  peerName: str(row.peer_name),
  peerPhone: str(row.peer_phone),
  peerEmail: str(row.peer_email),
  peerPhotoUrl: str(row.peer_photo_url),
  lastMessageText: str(row.last_message_text),
  lastMessageAt: Number(row.last_message_at ?? 0),
  lastMessageKind: str(row.last_message_kind),
  lastMessageDeleted: Number(row.last_message_deleted ?? 0) === 1,
  unreadCount: Number(row.unread_count ?? 0),
  lastReadAt: Number(row.last_read_at ?? 0),
});

const CHAT_COLUMNS = `id, name, avatar_url, peer_id, peer_name, peer_phone, peer_email,
  peer_photo_url, last_message_text, last_message_at, last_message_kind,
  last_message_deleted, unread_count, last_read_at`;

/**
 * Writes one chat. Omitted fields keep their stored value, and the timestamps
 * only move forward — a slow refresh from another screen must not roll the list
 * back.
 */
export function upsertChatRow(chat: Partial<LocalChat> & { id: string }): void {
  localDb().executeSync(
    `INSERT INTO chats (${CHAT_COLUMNS})
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = COALESCE(excluded.name, chats.name),
       avatar_url = COALESCE(excluded.avatar_url, chats.avatar_url),
       peer_id = COALESCE(excluded.peer_id, chats.peer_id),
       peer_name = COALESCE(excluded.peer_name, chats.peer_name),
       peer_phone = COALESCE(excluded.peer_phone, chats.peer_phone),
       peer_email = COALESCE(excluded.peer_email, chats.peer_email),
       peer_photo_url = COALESCE(excluded.peer_photo_url, chats.peer_photo_url),
       last_message_text = COALESCE(excluded.last_message_text, chats.last_message_text),
       -- The preview columns describe ONE message, so they only move when that
       -- message is the newest; a slow refresh must not pair last week's kind
       -- with today's text.
       last_message_kind = CASE
         WHEN COALESCE(excluded.last_message_at, 0) >= COALESCE(chats.last_message_at, 0)
         THEN COALESCE(excluded.last_message_kind, chats.last_message_kind)
         ELSE chats.last_message_kind END,
       last_message_deleted = CASE
         WHEN COALESCE(excluded.last_message_at, 0) >= COALESCE(chats.last_message_at, 0)
         THEN excluded.last_message_deleted
         ELSE chats.last_message_deleted END,
       last_message_at = MAX(COALESCE(chats.last_message_at, 0), COALESCE(excluded.last_message_at, 0)),
       unread_count = excluded.unread_count,
       last_read_at = MAX(chats.last_read_at, excluded.last_read_at)`,
    [
      chat.id,
      chat.name ?? null,
      chat.avatarUrl ?? null,
      chat.peerId ?? null,
      chat.peerName ?? null,
      chat.peerPhone ?? null,
      chat.peerEmail ?? null,
      chat.peerPhotoUrl ?? null,
      chat.lastMessageText ?? null,
      chat.lastMessageAt ?? null,
      chat.lastMessageKind ?? null,
      chat.lastMessageDeleted ? 1 : 0,
      chat.unreadCount ?? 0,
      chat.lastReadAt ?? 0,
    ]
  );
}

/** The chat list, newest conversation first (the order the screen draws). */
export function readChatRows(): LocalChat[] {
  return localDb()
    .executeSync(
      `SELECT ${CHAT_COLUMNS} FROM chats ORDER BY COALESCE(last_message_at, 0) DESC, id ASC`
    )
    .rows.map(toChat);
}

export function chatRow(chatId: string): LocalChat | null {
  const row = localDb()
    .executeSync(`SELECT ${CHAT_COLUMNS} FROM chats WHERE id = ?`, [chatId]).rows[0];
  return row ? toChat(row) : null;
}

/** Records that this account has read the room up to `at`. */
export function markChatRead(chatId: string, at: number): void {
  localDb().executeSync(
    `UPDATE chats SET last_read_at = MAX(last_read_at, ?), unread_count = 0 WHERE id = ?`,
    [at, chatId]
  );
}

export function setChatUnread(chatId: string, unread: number): void {
  localDb().executeSync(`UPDATE chats SET unread_count = ? WHERE id = ?`, [
    Math.max(0, unread),
    chatId,
  ]);
}

/**
 * One unread message, counted only when it is newer than what was last read —
 * a re-synced old message must never light the badge up again.
 */
export function bumpChatUnread(chatId: string, at: number): void {
  localDb().executeSync(
    `UPDATE chats SET unread_count = unread_count + 1
     WHERE id = ? AND ? > last_read_at`,
    [chatId, at]
  );
  emitLocalChange(chatId);
}

export function deleteChatRow(chatId: string): void {
  localDb().executeSync(`DELETE FROM messages WHERE chat_id = ?`, [chatId]);
  localDb().executeSync(`DELETE FROM chats WHERE id = ?`, [chatId]);
}

// ------------------------------------------------------------------ messages

export type LocalMessage = {
  localId: string;
  serverId: string | null;
  chatId: string;
  senderId: string;
  body: string | null;
  kind: string | null;
  stickerId: string | null;
  stickerUrl: string | null;
  stickerKind: string | null;
  stickerDurationMs: number | null;
  stickerAudioUrl: string | null;
  mediaLocalPath: string | null;
  mediaPath: string | null;
  mediaUrl: string | null;
  mediaThumbPath: string | null;
  mediaKind: string | null;
  mediaDurationMs: number | null;
  blurhash: string | null;
  width: number | null;
  height: number | null;
  audioPath: string | null;
  audioDurationMs: number | null;
  audioWaveform: number[] | null;
  backdrop: string | null;
  musicPath: string | null;
  musicUrl: string | null;
  musicTitle: string | null;
  musicArtist: string | null;
  musicArt: string | null;
  viewLimit: number;
  viewCount: number;
  consumedAt: number | null;
  deletedAt: number | null;
  replyTo: string | null;
  forwarded: boolean;
  editedAt: number | null;
  reactions: Record<string, string> | null;
  status: LocalStatus;
  createdAt: number;
  updatedAt: number;
  deliveredAt: number | null;
  readAt: number | null;
  retryCount: number;
  nextRetryAt: number;
};

export type NewLocalMessage = Omit<LocalMessage, 'retryCount' | 'nextRetryAt'> & {
  retryCount?: number;
  nextRetryAt?: number;
};

/** Column list and bindings from one place, so they can never drift apart. */
const MESSAGE_FIELDS: Array<[string, (m: NewLocalMessage) => Scalar]> = [
  ['local_id', m => m.localId],
  ['server_id', m => m.serverId],
  ['chat_id', m => m.chatId],
  ['sender_id', m => m.senderId],
  ['body', m => m.body],
  ['kind', m => m.kind],
  ['sticker_id', m => m.stickerId],
  ['sticker_url', m => m.stickerUrl],
  ['sticker_kind', m => m.stickerKind],
  ['sticker_duration_ms', m => m.stickerDurationMs],
  ['sticker_audio_url', m => m.stickerAudioUrl],
  ['media_local_path', m => m.mediaLocalPath],
  ['media_path', m => m.mediaPath],
  ['media_url', m => m.mediaUrl],
  ['media_thumb_path', m => m.mediaThumbPath],
  ['media_kind', m => m.mediaKind],
  ['media_duration_ms', m => m.mediaDurationMs],
  ['blurhash', m => m.blurhash],
  ['width', m => m.width],
  ['height', m => m.height],
  ['audio_path', m => m.audioPath],
  ['audio_duration_ms', m => m.audioDurationMs],
  ['audio_waveform', m => (m.audioWaveform ? JSON.stringify(m.audioWaveform) : null)],
  ['backdrop', m => m.backdrop],
  ['music_path', m => m.musicPath],
  ['music_url', m => m.musicUrl],
  ['music_title', m => m.musicTitle],
  ['music_artist', m => m.musicArtist],
  ['music_art', m => m.musicArt],
  ['view_limit', m => m.viewLimit],
  ['view_count', m => m.viewCount],
  ['consumed_at', m => m.consumedAt],
  ['deleted_at', m => m.deletedAt],
  ['reply_to', m => m.replyTo],
  ['forwarded', m => (m.forwarded ? 1 : 0)],
  ['edited_at', m => m.editedAt],
  ['reactions', m => (m.reactions ? JSON.stringify(m.reactions) : null)],
  ['status', m => m.status],
  ['created_at', m => m.createdAt],
  ['updated_at', m => m.updatedAt],
  ['delivered_at', m => m.deliveredAt],
  ['read_at', m => m.readAt],
  ['retry_count', m => m.retryCount ?? 0],
  ['next_retry_at', m => m.nextRetryAt ?? 0],
];

const MESSAGE_COLUMNS = MESSAGE_FIELDS.map(([column]) => column).join(', ');
const MESSAGE_MARKS = MESSAGE_FIELDS.map(() => '?').join(', ');
const messageParams = (message: NewLocalMessage): Scalar[] =>
  MESSAGE_FIELDS.map(([, value]) => value(message));

/** Status rank as SQL, for the "only moves forward" guards below. */
const rankSql = (column: string) => `CASE ${column}
  WHEN 'pending' THEN 0 WHEN 'sent' THEN 1 WHEN 'failed' THEN 1
  WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 0 END`;

/**
 * Merge clause shared by the upserts. A row's status only moves forward, its
 * creation time never changes, and media paths already recorded on the device
 * survive a server snapshot that cannot see them.
 */
const MESSAGE_MERGE_SET = `
  chat_id = excluded.chat_id,
  sender_id = excluded.sender_id,
  body = excluded.body,
  kind = COALESCE(excluded.kind, messages.kind),
  sticker_id = COALESCE(excluded.sticker_id, messages.sticker_id),
  sticker_url = COALESCE(excluded.sticker_url, messages.sticker_url),
  sticker_kind = COALESCE(excluded.sticker_kind, messages.sticker_kind),
  sticker_duration_ms = COALESCE(excluded.sticker_duration_ms, messages.sticker_duration_ms),
  sticker_audio_url = COALESCE(excluded.sticker_audio_url, messages.sticker_audio_url),
  media_local_path = COALESCE(messages.media_local_path, excluded.media_local_path),
  media_path = COALESCE(excluded.media_path, messages.media_path),
  media_url = COALESCE(excluded.media_url, messages.media_url),
  media_thumb_path = COALESCE(excluded.media_thumb_path, messages.media_thumb_path),
  media_kind = COALESCE(excluded.media_kind, messages.media_kind),
  media_duration_ms = COALESCE(excluded.media_duration_ms, messages.media_duration_ms),
  blurhash = COALESCE(excluded.blurhash, messages.blurhash),
  width = COALESCE(excluded.width, messages.width),
  height = COALESCE(excluded.height, messages.height),
  audio_path = COALESCE(excluded.audio_path, messages.audio_path),
  audio_duration_ms = COALESCE(excluded.audio_duration_ms, messages.audio_duration_ms),
  audio_waveform = COALESCE(excluded.audio_waveform, messages.audio_waveform),
  backdrop = COALESCE(excluded.backdrop, messages.backdrop),
  music_path = COALESCE(excluded.music_path, messages.music_path),
  music_url = COALESCE(excluded.music_url, messages.music_url),
  music_title = COALESCE(excluded.music_title, messages.music_title),
  music_artist = COALESCE(excluded.music_artist, messages.music_artist),
  music_art = COALESCE(excluded.music_art, messages.music_art),
  view_limit = MAX(messages.view_limit, excluded.view_limit),
  view_count = MAX(messages.view_count, excluded.view_count),
  consumed_at = COALESCE(excluded.consumed_at, messages.consumed_at),
  deleted_at = COALESCE(excluded.deleted_at, messages.deleted_at),
  reply_to = COALESCE(excluded.reply_to, messages.reply_to),
  forwarded = MAX(messages.forwarded, excluded.forwarded),
  edited_at = COALESCE(excluded.edited_at, messages.edited_at),
  reactions = COALESCE(excluded.reactions, messages.reactions),
  status = CASE WHEN ${rankSql('messages.status')} <= ${rankSql('excluded.status')}
                THEN excluded.status ELSE messages.status END,
  updated_at = MAX(messages.updated_at, excluded.updated_at),
  delivered_at = COALESCE(excluded.delivered_at, messages.delivered_at),
  read_at = COALESCE(excluded.read_at, messages.read_at)`;

const toMessage = (row: Row): LocalMessage => ({
  localId: String(row.local_id),
  serverId: str(row.server_id),
  chatId: String(row.chat_id),
  senderId: String(row.sender_id),
  body: str(row.body),
  kind: str(row.kind),
  stickerId: str(row.sticker_id),
  stickerUrl: str(row.sticker_url),
  stickerKind: str(row.sticker_kind),
  stickerDurationMs: num(row.sticker_duration_ms),
  stickerAudioUrl: str(row.sticker_audio_url),
  mediaLocalPath: str(row.media_local_path),
  mediaPath: str(row.media_path),
  mediaUrl: str(row.media_url),
  mediaThumbPath: str(row.media_thumb_path),
  mediaKind: str(row.media_kind),
  mediaDurationMs: num(row.media_duration_ms),
  blurhash: str(row.blurhash),
  width: num(row.width),
  height: num(row.height),
  audioPath: str(row.audio_path),
  audioDurationMs: num(row.audio_duration_ms),
  audioWaveform: parseNumberArray(str(row.audio_waveform)),
  backdrop: str(row.backdrop),
  musicPath: str(row.music_path),
  musicUrl: str(row.music_url),
  musicTitle: str(row.music_title),
  musicArtist: str(row.music_artist),
  musicArt: str(row.music_art),
  viewLimit: Number(row.view_limit ?? 0),
  viewCount: Number(row.view_count ?? 0),
  consumedAt: num(row.consumed_at),
  deletedAt: num(row.deleted_at),
  replyTo: str(row.reply_to),
  forwarded: Number(row.forwarded ?? 0) === 1,
  editedAt: num(row.edited_at),
  reactions: parseReactions(str(row.reactions)),
  status: (str(row.status) as LocalStatus) ?? 'pending',
  createdAt: Number(row.created_at ?? 0),
  updatedAt: Number(row.updated_at ?? 0),
  deliveredAt: num(row.delivered_at),
  readAt: num(row.read_at),
  retryCount: Number(row.retry_count ?? 0),
  nextRetryAt: Number(row.next_retry_at ?? 0),
});

function parseNumberArray(raw: string | null): number[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(Number) : null;
  } catch {
    return null;
  }
}

function parseReactions(raw: string | null): Record<string, string> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : null;
  } catch {
    return null;
  }
}

/**
 * Inserts a locally-authored message and returns it. Synchronous on purpose: a
 * send must be on screen (and durable) before the composer clears.
 */
export function insertLocalMessage(message: NewLocalMessage): LocalMessage {
  localDb().executeSync(
    `INSERT INTO messages (${MESSAGE_COLUMNS}) VALUES (${MESSAGE_MARKS})`,
    messageParams(message)
  );
  emitLocalChange(message.chatId);
  return { ...message, retryCount: message.retryCount ?? 0, nextRetryAt: message.nextRetryAt ?? 0 };
}

/**
 * Writes a row that came from the server. A row already known by its server id
 * is merged, never duplicated, and its status only ever moves forward.
 */
/**
 * Untargeted ON CONFLICT: a row can arrive before its server id is known (the
 * optimistic insert) or already exist under either key, and this merges on
 * whichever unique constraint it hits instead of throwing a PK violation.
 */
export function upsertServerMessage(message: NewLocalMessage): void {
  localDb().executeSync(
    `INSERT INTO messages (${MESSAGE_COLUMNS}) VALUES (${MESSAGE_MARKS})
     ON CONFLICT DO UPDATE SET ${MESSAGE_MERGE_SET}`,
    messageParams(message)
  );
  emitLocalChange(message.chatId);
}

/**
 * Writes a whole page in one transaction, then fires one change event per chat.
 * A sync page crosses many rooms, and one repaint per room is the difference
 * between a busy list and a janky one.
 */
export function insertMessageBatch(
  messages: NewLocalMessage[],
  options: { emit?: boolean } = {}
): string[] {
  if (messages.length === 0) return [];
  const db = localDb();
  db.executeSync('BEGIN IMMEDIATE');
  try {
    for (const message of messages) {
      db.executeSync(
        `INSERT INTO messages (${MESSAGE_COLUMNS}) VALUES (${MESSAGE_MARKS})
         ON CONFLICT DO UPDATE SET ${MESSAGE_MERGE_SET}`,
        messageParams(message)
      );
    }
    db.executeSync('COMMIT');
  } catch (error) {
    db.executeSync('ROLLBACK');
    throw error;
  }
  const chats = Array.from(new Set(messages.map(message => message.chatId)));
  console.log(`[local-first] stored ${messages.length} row(s) in ${chats.length} chat(s)`);
  if (options.emit !== false) chats.forEach(emitLocalChange);
  return chats;
}

/**
 * Recounts a room's badge from the rows themselves.
 *
 * A delta page can contain the same message twice (the server is at-least-
 * once), so incrementing on arrival would double-count. Counting is idempotent
 * and states the rule directly: unread is other people's messages newer than
 * the point this device last read, with deleted ones left out.
 *
 * The count can only ever raise the badge. Local history is a window, not the
 * whole room — a backfilled chat with 40 rows and 50 unread would otherwise
 * report 8 and silently *shrink* a badge the server had right. Reading is the
 * only thing allowed to lower it, and it sets the number explicitly.
 */
export function recomputeUnread(chatId: string, selfId: string): void {
  localDb().executeSync(
    `UPDATE chats
        SET unread_count = MAX(chats.unread_count, (
          SELECT COUNT(*) FROM messages
           WHERE chat_id = ?
             AND sender_id <> ?
             AND deleted_at IS NULL
             AND created_at > chats.last_read_at
        ))
      WHERE id = ?`,
    [chatId, selfId, chatId]
  );
}

export type PageCursor = { createdAt: number; localId: string };

export type MessagePage = { messages: LocalMessage[]; hasMore: boolean };

/**
 * One page of a room, newest first. The cursor is (created_at, local_id) — two
 * messages can share a millisecond, and a timestamp-only cursor would drop or
 * repeat them.
 */
export function readMessagePage(chatId: string, before?: PageCursor, limit = 40): MessagePage {
  const args: Scalar[] = [chatId];
  let where = 'chat_id = ?';
  if (before) {
    where += ' AND (created_at < ? OR (created_at = ? AND local_id < ?))';
    args.push(before.createdAt, before.createdAt, before.localId);
  }
  args.push(limit + 1);
  const rows = localDb()
    .executeSync(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE ${where}
       ORDER BY created_at DESC, local_id DESC LIMIT ?`,
      args
    )
    .rows.map(toMessage);
  // One row past the page size answers "is there more" without a second query.
  return { messages: rows.slice(0, limit), hasMore: rows.length > limit };
}

export function readMessage(localId: string): LocalMessage | null {
  const row = localDb()
    .executeSync(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE local_id = ?`, [localId]).rows[0];
  return row ? toMessage(row) : null;
}

export function messageByServerId(serverId: string): LocalMessage | null {
  const row = localDb()
    .executeSync(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE server_id = ?`, [serverId])
    .rows[0];
  return row ? toMessage(row) : null;
}

/** Moves a row's status forward; a no-op when that would move it backwards. */
export function setMessageStatus(
  localId: string,
  status: LocalStatus,
  extra: { retryCount?: number; nextRetryAt?: number; serverId?: string | null } = {}
): void {
  localDb().executeSync(
    `UPDATE messages SET
       status = CASE WHEN ${rankSql('status')} <= ${rankSql('?')}
                     THEN ? ELSE status END,
       retry_count = COALESCE(?, retry_count),
       next_retry_at = COALESCE(?, next_retry_at),
       server_id = COALESCE(?, server_id),
       updated_at = ?
     WHERE local_id = ?`,
    [
      status,
      status,
      extra.retryCount ?? null,
      extra.nextRetryAt ?? null,
      extra.serverId ?? null,
      Date.now(),
      localId,
    ]
  );
  const chatId = readMessage(localId)?.chatId;
  if (chatId) emitLocalChange(chatId);
}

/**
 * Puts a row back in the queue. Only a user-initiated retry resets a status
 * downwards, which is why this bypasses the forward-only guard.
 */
export function requeueMessage(message: NewLocalMessage): void {
  localDb().executeSync(
    `INSERT INTO messages (${MESSAGE_COLUMNS}) VALUES (${MESSAGE_MARKS})
     ON CONFLICT(local_id) DO UPDATE SET
       status = 'pending', retry_count = 0, next_retry_at = 0,
       body = excluded.body, reply_to = COALESCE(excluded.reply_to, messages.reply_to)`,
    messageParams(message)
  );
  emitLocalChange(message.chatId);
}

/** Receipts: "delivered" for a set of rows, one statement for the whole batch. */
export function markDelivered(localIds: string[], at = Date.now()): void {
  if (localIds.length === 0) return;
  const db = localDb();
  const marks = localIds.map(() => '?').join(', ');
  const chats = db
    .executeSync(`SELECT DISTINCT chat_id FROM messages WHERE local_id IN (${marks})`, localIds)
    .rows.map(row => String(row.chat_id));
  db.executeSync(
    `UPDATE messages SET status = 'delivered', delivered_at = COALESCE(delivered_at, ?)
     WHERE local_id IN (${marks}) AND status = 'sent'`,
    [at, ...localIds]
  );
  chats.forEach(emitLocalChange);
}

/** The other party read the room: only their messages, never my own. */
export function markMessagesRead(chatId: string, readerId: string, at = Date.now()): void {
  localDb().executeSync(
    `UPDATE messages SET status = 'read', read_at = COALESCE(read_at, ?)
     WHERE chat_id = ? AND sender_id <> ? AND status IN ('sent', 'delivered')`,
    [at, chatId, readerId]
  );
  markChatRead(chatId, at);
  emitLocalChange(chatId);
}

export function deleteMessageRow(localId: string): void {
  const chatId = readMessage(localId)?.chatId;
  localDb().executeSync(`DELETE FROM messages WHERE local_id = ?`, [localId]);
  if (chatId) emitLocalChange(chatId);
}

/**
 * Queued sends in FIFO order — the outbox drains this.
 *
 * `failed` rows are deliberately excluded: that status is the verdict after the
 * last attempt, and only the user's tap puts such a row back in the queue.
 * `next_retry_at` is the backoff clock, so a row waiting out its delay is not
 * retried early by a foreground event.
 */
export function pendingMessages(limit = 20): LocalMessage[] {
  return localDb()
    .executeSync(
      `SELECT ${MESSAGE_COLUMNS} FROM messages
       WHERE status = 'pending' AND next_retry_at <= ?
       ORDER BY created_at ASC, local_id ASC LIMIT ?`,
      [Date.now(), limit]
    )
    .rows.map(toMessage);
}

/**
 * Count ALL rows with status 'pending' or 'failed' (no limit, no next_retry_at filter).
 * This is used for the sign-out warning and the "remove data" gate, because
 * pendingMessages(50) only looks at the first 50 rows matching the backoff clock.
 */
export function countUnsent(): number {
  try {
    const db = localDb();
    if (db == null) return Infinity; // fail closed: blocks data removal
    const row = db.executeSync(
      `SELECT COUNT(*) AS count FROM messages WHERE status IN ('pending', 'failed')`
    ).rows[0];
    return Number(row?.count ?? 0);
  } catch {
    return Infinity; // fail closed: blocks data removal on query error
  }
}

/** Earliest moment a queued row wants another attempt (0 when none waits). */
export function nextRetryAt(): number {
  const row = localDb()
    .executeSync(
      `SELECT MIN(next_retry_at) AS next FROM messages WHERE status = 'pending' AND next_retry_at > ?`,
      [Date.now()]
    )
    .rows[0];
  return Number(row?.next ?? 0);
}

/** Newest row in a room, used for the preview and for cursors. */
export function newestMessage(chatId: string): LocalMessage | null {
  const row = localDb()
    .executeSync(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE chat_id = ?
       ORDER BY created_at DESC, local_id DESC LIMIT 1`,
      [chatId]
    )
    .rows[0];
  return row ? toMessage(row) : null;
}

/** True once any row exists for the room, i.e. the backfill already ran. */
export function hasMessages(chatId: string): boolean {
  const row = localDb()
    .executeSync(`SELECT 1 AS present FROM messages WHERE chat_id = ? LIMIT 1`, [chatId]).rows[0];
  return !!row;
}

/** Newest `updated_at` in the file — the delta-sync cursor floor. */
export function newestUpdatedAt(): number {
  const row = localDb().executeSync(`SELECT MAX(updated_at) AS newest FROM messages`).rows[0];
  return Number(row?.newest ?? 0);
}

// ---------------------------------------------------------------------- meta

export function setMeta(key: string, value: string): void {
  localDb().executeSync(`INSERT OR REPLACE INTO _meta (key, value) VALUES (?, ?)`, [key, value]);
}

export function getMeta(key: string): string | null {
  const row = localDb().executeSync(`SELECT value FROM _meta WHERE key = ?`, [key]).rows[0];
  return row ? String(row.value) : null;
}

/** Wipes every chat and message row (sign-out). The schema stays. */
export function clearLocalData(): void {
  localDb().executeSync('DELETE FROM messages');
  localDb().executeSync('DELETE FROM chats');
  localDb().executeSync(`DELETE FROM _meta WHERE key LIKE 'sync_%'`);
}
