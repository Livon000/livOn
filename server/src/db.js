import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const dir = path.dirname(fileURLToPath(import.meta.url));
export const db = new DatabaseSync(path.join(dir, '..', 'livon.db'));
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  phone      TEXT UNIQUE NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  about      TEXT NOT NULL DEFAULT 'Hey there! I am using livOn',
  photo_url  TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS otps (
  phone      TEXT PRIMARY KEY,
  code_hash  TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS chats (
  id         TEXT PRIMARY KEY,
  type       TEXT NOT NULL DEFAULT 'direct',
  direct_key TEXT UNIQUE,           -- sorted "userA:userB" for 1-1 chats
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_members (
  chat_id      TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chat_id, user_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id           TEXT PRIMARY KEY,
  chat_id      TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  sender_id    TEXT NOT NULL REFERENCES users(id),
  text         TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  delivered_at INTEGER,
  read_at      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, created_at);
`);

export const uid = () => crypto.randomUUID();
export const now = () => Date.now();

export const hashOtp = code =>
  crypto.createHash('sha256').update(String(code)).digest('hex');

export function publicUser(u) {
  if (!u) return null;
  const { id, name, about, photo_url, phone } = u;
  return { id, name, about, photoUrl: photo_url, phone };
}

/** Find or create the 1-1 chat between two users (atomic). */
export function findOrCreateDirectChat(a, b) {
  const key = [a, b].sort().join(':');
  db.exec('BEGIN');
  try {
    const existing = db.prepare('SELECT * FROM chats WHERE direct_key = ?').get(key);
    if (existing) {
      db.exec('COMMIT');
      return existing;
    }
    const id = uid();
    db.prepare(
      'INSERT INTO chats (id, type, direct_key, created_at) VALUES (?, ?, ?, ?)'
    ).run(id, 'direct', key, now());
    const ins = db.prepare('INSERT INTO chat_members (chat_id, user_id) VALUES (?, ?)');
    ins.run(id, a);
    ins.run(id, b);
    db.exec('COMMIT');
    return db.prepare('SELECT * FROM chats WHERE id = ?').get(id);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
