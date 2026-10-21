import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { db, uid, now, hashOtp, publicUser } from './db.js';
import { generateOtp, sendOtp } from './sms.js';

const { JWT_SECRET = 'dev-secret', OTP_TTL_SECONDS = '300' } = process.env;

// E.164: + followed by 7-15 digits
const PHONE_RE = /^\+[1-9]\d{6,14}$/;

export function signToken(user) {
  return jwt.sign({ sub: user.id, phone: user.phone }, JWT_SECRET, {
    expiresIn: '90d',
  });
}

export function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing token' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
    if (!user) return res.status(401).json({ error: 'Unknown user' });
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

const lastRequestAt = new Map(); // simple per-phone rate limit

export const authRoutes = Router();

authRoutes.post('/request-otp', async (req, res) => {
  const phone = String(req.body?.phone || '').trim();
  if (!PHONE_RE.test(phone)) {
    return res.status(400).json({ error: 'Phone must be in international format, e.g. +919876543210' });
  }
  const last = lastRequestAt.get(phone) || 0;
  if (Date.now() - last < 60_000) {
    return res.status(429).json({ error: 'Please wait 60 seconds before requesting another code' });
  }

  const code = generateOtp();
  const ttl = Number(OTP_TTL_SECONDS) * 1000;
  db.prepare(
    `INSERT INTO otps (phone, code_hash, expires_at, attempts) VALUES (?, ?, ?, 0)
     ON CONFLICT(phone) DO UPDATE SET code_hash = excluded.code_hash,
       expires_at = excluded.expires_at, attempts = 0`
  ).run(phone, hashOtp(code), now() + ttl);

  try {
    const { mode } = await sendOtp(phone, code);
    lastRequestAt.set(phone, Date.now());
    res.json({ ok: true, mode, expiresInSeconds: Number(OTP_TTL_SECONDS) });
  } catch (err) {
    console.error('[OTP] send failed:', err.message);
    res.status(502).json({ error: 'Failed to send SMS. Check Twilio configuration.' });
  }
});

authRoutes.post('/verify-otp', (req, res) => {
  const phone = String(req.body?.phone || '').trim();
  const code = String(req.body?.code || '').trim();
  if (!PHONE_RE.test(phone) || !code) return res.status(400).json({ error: 'phone and code are required' });

  const row = db.prepare('SELECT * FROM otps WHERE phone = ?').get(phone);
  if (!row || row.expires_at < now()) {
    return res.status(400).json({ error: 'Code expired. Request a new one.' });
  }
  if (row.attempts >= 5) {
    db.prepare('DELETE FROM otps WHERE phone = ?').run(phone);
    return res.status(429).json({ error: 'Too many attempts. Request a new code.' });
  }
  if (row.code_hash !== hashOtp(code)) {
    db.prepare('UPDATE otps SET attempts = attempts + 1 WHERE phone = ?').run(phone);
    return res.status(400).json({ error: 'Incorrect code' });
  }

  db.prepare('DELETE FROM otps WHERE phone = ?').run(phone);

  let user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
  let isNew = false;
  if (!user) {
    const id = uid();
    db.prepare('INSERT INTO users (id, phone, created_at) VALUES (?, ?, ?)').run(id, phone, now());
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    isNew = true;
  }

  res.json({ token: signToken(user), user: publicUser(user), isNew });
});
