import { Router } from 'express';
import multer from 'multer';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { db, publicUser, findOrCreateDirectChat } from './db.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
export const uploadsDir = path.join(dir, '..', 'uploads');

const upload = multer({
  storage: multer.diskStorage({
    destination: uploadsDir,
    filename: (_req, file, cb) => {
      const ext = (path.extname(file.originalname) || '.jpg').toLowerCase();
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

export const apiRoutes = Router();

/* ------------------------------- profile ------------------------------- */

apiRoutes.get('/me', (req, res) => res.json({ user: publicUser(req.user) }));

apiRoutes.put('/me', (req, res) => {
  const name = String(req.body?.name ?? req.user.name).trim().slice(0, 40);
  const about = String(req.body?.about ?? req.user.about).trim().slice(0, 140);
  db.prepare('UPDATE users SET name = ?, about = ? WHERE id = ?').run(name, about, req.user.id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ user: publicUser(user) });
});

apiRoutes.post('/me/photo', upload.single('photo'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image received' });
  const base = process.env.PUBLIC_URL || `${req.protocol}://${req.headers.host}`;
  const photoUrl = `${base}/uploads/${req.file.filename}`;
  db.prepare('UPDATE users SET photo_url = ? WHERE id = ?').run(photoUrl, req.user.id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ user: publicUser(user) });
});

/* -------------------------------- users -------------------------------- */

apiRoutes.get('/users', (req, res) => {
  const q = String(req.query.q || '').trim();
  let rows;
  if (q) {
    rows = db
      .prepare(
        `SELECT * FROM users WHERE id != ? AND (name LIKE ? OR phone LIKE ?)
         ORDER BY name COLLATE NOCASE LIMIT 50`
      )
      .all(req.user.id, `%${q}%`, `%${q}%`);
  } else {
    rows = db
      .prepare('SELECT * FROM users WHERE id != ? ORDER BY name COLLATE NOCASE LIMIT 200')
      .all(req.user.id);
  }
  res.json({ users: rows.map(publicUser) });
});

apiRoutes.get('/users/:id', (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) return res.status(404).json({ error: 'Not found' });
  res.json({ user: publicUser(u) });
});

/* -------------------------------- chats -------------------------------- */

apiRoutes.get('/chats', (req, res) => {
  const rows = db
    .prepare(
      `SELECT c.id AS chat_id, c.created_at,
              u.*,
              m.id AS last_id, m.text AS last_text, m.sender_id AS last_sender,
              m.created_at AS last_at,
              (SELECT COUNT(*) FROM messages x
                 WHERE x.chat_id = c.id AND x.sender_id != @me AND x.read_at IS NULL) AS unread
       FROM chats c
       JOIN chat_members me ON me.chat_id = c.id AND me.user_id = @me
       JOIN chat_members other ON other.chat_id = c.id AND other.user_id != @me
       JOIN users u ON u.id = other.user_id
       LEFT JOIN messages m ON m.id = (
         SELECT id FROM messages WHERE chat_id = c.id ORDER BY created_at DESC LIMIT 1)
       ORDER BY COALESCE(m.created_at, c.created_at) DESC`
    )
    .all({ me: req.user.id });

  res.json({
    chats: rows.map(r => ({
      id: r.chat_id,
      createdAt: r.created_at,
      unread: r.unread,
      user: publicUser(r),
      lastMessage: r.last_id
        ? { id: r.last_id, text: r.last_text, senderId: r.last_sender, createdAt: r.last_at }
        : null,
    })),
  });
});

/** Start (or get) a direct chat with another user. */
apiRoutes.post('/chats/direct', (req, res) => {
  const otherId = String(req.body?.userId || '');
  const other = db.prepare('SELECT * FROM users WHERE id = ?').get(otherId);
  if (!other) return res.status(404).json({ error: 'User not found' });

  const chat = findOrCreateDirectChat(req.user.id, otherId);
  res.json({ chat: { id: chat.id, user: publicUser(other), lastMessage: null, unread: 0 } });
});

apiRoutes.get('/chats/:id/messages', (req, res) => {
  const member = db
    .prepare('SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ?')
    .get(req.params.id, req.user.id);
  if (!member) return res.status(403).json({ error: 'Not a member of this chat' });

  const before = req.query.before ? Number(req.query.before) : Number.MAX_SAFE_INTEGER;
  const rows = db
    .prepare(
      `SELECT * FROM messages WHERE chat_id = ? AND created_at < ?
       ORDER BY created_at DESC LIMIT 50`
    )
    .all(req.params.id, before);

  res.json({
    messages: rows.reverse().map(m => ({
      id: m.id,
      chatId: m.chat_id,
      senderId: m.sender_id,
      text: m.text,
      createdAt: m.created_at,
      deliveredAt: m.delivered_at,
      readAt: m.read_at,
    })),
  });
});
