import jwt from 'jsonwebtoken';
import { db, uid, now, publicUser, findOrCreateDirectChat } from './db.js';

const { JWT_SECRET = 'dev-secret' } = process.env;

/** userId -> Set<socketId> for online presence */
const online = new Map();

const emitToUser = (io, userId, event, payload) => {
  for (const sid of online.get(userId) || []) io.to(sid).emit(event, payload);
};

const isMember = (chatId, userId) =>
  db.prepare('SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ?').get(chatId, userId);

export function setupSocket(io) {
  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      const payload = jwt.verify(token, JWT_SECRET);
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
      if (!user) return next(new Error('Unknown user'));
      socket.data.user = user;
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  io.on('connection', socket => {
    const user = socket.data.user;
    if (!online.has(user.id)) online.set(user.id, new Set());
    online.get(user.id).add(socket.id);

    // Deliver anything queued while the user was offline: notify senders.
    const pending = db
      .prepare(
        `SELECT m.id, m.sender_id FROM messages m
         JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
         WHERE m.delivered_at IS NULL AND m.sender_id != ?`
      )
      .all(user.id, user.id);
    if (pending.length) {
      const ids = pending.map(p => p.id);
      const placeholders = ids.map(() => '?').join(',');
      db.prepare(`UPDATE messages SET delivered_at = ? WHERE id IN (${placeholders})`).run(now(), ...ids);
      const senders = [...new Set(pending.map(p => p.sender_id))];
      for (const s of senders) {
        const mine = ids.filter((_, i) => pending[i].sender_id === s);
        emitToUser(io, s, 'message:delivered', { messageIds: mine });
      }
    }

    socket.on('message:send', (payload, ack) => {
      try {
        const toUserId = String(payload?.toUserId || '');
        const text = String(payload?.text || '').trim().slice(0, 4000);
        if (!text || !toUserId) return ack?.({ error: 'toUserId and text are required' });

        const chat = findOrCreateDirectChat(user.id, toUserId);
        const recipientOnline = online.has(toUserId) && online.get(toUserId).size > 0;
        const id = uid();
        const createdAt = now();
        db.prepare(
          `INSERT INTO messages (id, chat_id, sender_id, text, created_at, delivered_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(id, chat.id, user.id, text, createdAt, recipientOnline ? createdAt : null);

        const message = {
          id,
          chatId: chat.id,
          senderId: user.id,
          text,
          createdAt,
          deliveredAt: recipientOnline ? createdAt : null,
          readAt: null,
        };

        const otherId = toUserId;
        emitToUser(io, otherId, 'message:new', {
          message,
          chat: { id: chat.id },
          from: publicUser(user),
        });
        if (recipientOnline) {
          emitToUser(io, user.id, 'message:delivered', { messageIds: [id] });
        }
        ack?.({ message });
      } catch (err) {
        console.error('[socket] message:send failed:', err);
        ack?.({ error: 'Failed to send message' });
      }
    });

    socket.on('messages:read', ({ chatId } = {}) => {
      if (!chatId || !isMember(chatId, user.id)) return;
      const result = db
        .prepare(
          `UPDATE messages SET read_at = ?
           WHERE chat_id = ? AND sender_id != ? AND read_at IS NULL`
        )
        .run(now(), chatId, user.id);
      if (result.changes > 0) {
        const others = db
          .prepare('SELECT user_id FROM chat_members WHERE chat_id = ? AND user_id != ?')
          .all(chatId, user.id);
        for (const o of others) {
          emitToUser(io, o.user_id, 'message:read', { chatId, readerId: user.id });
        }
      }
    });

    socket.on('typing', ({ chatId, isTyping } = {}) => {
      if (!chatId || !isMember(chatId, user.id)) return;
      const others = db
        .prepare('SELECT user_id FROM chat_members WHERE chat_id = ? AND user_id != ?')
        .all(chatId, user.id);
      for (const o of others) {
        emitToUser(io, o.user_id, 'typing', { chatId, isTyping: !!isTyping, userId: user.id });
      }
    });

    socket.on('disconnect', () => {
      const set = online.get(user.id);
      if (set) {
        set.delete(socket.id);
        if (set.size === 0) online.delete(user.id);
      }
    });
  });
}
