import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { authRoutes, authMiddleware } from './auth.js';
import { apiRoutes, uploadsDir } from './routes.js';
import { setupSocket } from './socket.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
fs.mkdirSync(uploadsDir, { recursive: true });

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use('/uploads', express.static(uploadsDir, { maxAge: '30d' }));

app.get('/health', (_req, res) => res.json({ ok: true, app: 'livon' }));

app.use('/auth', authRoutes);
app.use('/api', authMiddleware, apiRoutes);

// Multer / route errors -> JSON, not HTML
app.use((err, _req, res, _next) => {
  console.error('[http]', err.message);
  res.status(400).json({ error: err.message || 'Request failed' });
});

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
setupSocket(io);

const PORT = Number(process.env.PORT || 4000);
server.listen(PORT, () => {
  console.log(`livOn server listening on http://0.0.0.0:${PORT}`);
  console.log(`Socket.IO ready. Twilio configured: ${Boolean(process.env.TWILIO_ACCOUNT_SID)}`);
});
