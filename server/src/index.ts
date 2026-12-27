import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import crypto from 'node:crypto';
import { config, clientIp } from './config.js';
import './db.js'; // open + migrate on boot
import './types.js';
import {
  verifySession,
  touchSession,
  sha256,
  SESSION_COOKIE,
  pruneSessions,
} from './auth/sessions.js';
import { authRoutes } from './routes/auth.js';
import { profileRoutes } from './routes/profile.js';
import { bootstrapRoutes } from './routes/bootstrap.js';
import { communityRoutes } from './routes/communities.js';
import { channelRoutes } from './routes/channels.js';
import { messageRoutes } from './routes/messages.js';
import { messageDeleteRoutes } from './routes/messageDel.js';
import { messageEditRoutes } from './routes/messageEdit.js';
import { attachmentRoutes } from './routes/attachments.js';
import { reactionRoutes } from './routes/reactions.js';
import { pinRoutes } from './routes/pins.js';
import { voiceRoutes } from './routes/voice.js';
import { statsRoutes } from './routes/stats.js';
import { inviteRoutes } from './routes/invites.js';
import { friendRoutes } from './routes/friends.js';
import { dmRoutes } from './routes/dms.js';
import { gdmRoutes } from './routes/gdms.js';
import { userRoutes } from './routes/users.js';
import { keyRoutes, backfillKeyLog } from './routes/keys.js';
import { deviceRoutes, pruneQrInvites } from './routes/devices.js';
import { noiseRoutes } from './routes/noise.js';
import { attachWs } from './ws/index.js';
import { expireExpiredMessages } from './lib/expire.js';
import { cleanupExpiredAttachments } from './lib/attachments.js';
import { sessionRoutes } from './routes/sessions.js';

export const app = Fastify({
  // we sit behind nginx, which OVERWRITES X-Forwarded-For with $remote_addr
  // (web/nginx.conf) — never append; a preserved client XFF + leftmost-wins
  // would let a forged header mint fresh rate-limit buckets. Without trusting
  // the proxy every caller shares one IP and per-IP limits collapse.
  trustProxy: config.trustProxy ? (process.env.NODE_ENV === 'production'
    ? (address: string) => address === '127.0.0.1' || address === '::1' ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(address) ||
      /^10\./.test(address) || /^192\.168\./.test(address)
    : true) : false,
  logger: {
    // LOG_LEVEL env: 'info' default (geliştirme), 'warn' önerilir (prod).
    // 2 vCPU/3 GB hedefinde debug/info düşürülmeli — JSON serialize + I/O
    // %5-10 azalır.
    level: process.env.LOG_LEVEL ?? 'info',
    // PRIVACY: log yalnız yöntem+yol taşır. Default seriyalayıcı url'yi
    // query'siz değil yazıyor (?nick=... gibi hassas parametreler düşer) ve
    // remoteAddress (istemci IP'si) ekliyordu — ikisini de sansürledik.
    serializers: {
      req: (req) => ({ method: req.method, url: req.url?.split('?')[0] }),
    },
    redact: { paths: ['req.headers.authorization'], remove: true },
  },
  bodyLimit: 1024 * 1024,
});

await app.register(cookie);

// dosya ekli mesaj POST'ları multipart/form-data ile gelir: alanlar gövdeye
// düz değer, `file` parçası Buffer olarak iliştirilir (rota kodu JSON gövde
// gibi okur — geriye dönük uyum korunur). fileSize tavanı busboy'da uygulanır:
// aşan istek FST_REQ_FILE_TOO_LARGE (413) ile döner; içerik sunucuya görünmez.
await app.register(multipart, {
  attachFieldsToBody: 'keyValues',
  limits: { fileSize: config.maxAttachmentMb * 1024 * 1024, files: 1, fields: 20 },
});

await app.register(rateLimit, {
  global: false,
  // Authenticated requests are bucketed per session (≈ per user) so one heavy
  // user cannot exhaust everyone's quota; anonymous ones fall back to client IP.
  keyGenerator: (req) => {
    // login/register must never get a fresh bucket from an existing session
    if (PUBLIC_PATHS.has(req.routeOptions.url ?? '')) return clientIp(req);
    const raw = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7)
      : req.cookies?.[SESSION_COOKIE];
    if (raw) {
      const user = verifySession(raw);
      if (user) return 'u:' + user.id;
    }
    return clientIp(req);
  },
});

// Routes reachable without a session
const PUBLIC_PATHS = new Set([
  '/api/health',
  '/api/auth/kdf-params',
  '/api/auth/device-challenge',
  '/api/auth/register',
  '/api/auth/register-from-backup',
  '/api/auth/login',
  '/api/auth/recovery-params',
  '/api/auth/recover/unlock',
  '/api/auth/recover/finish',
  '/api/keys/log',
  '/api/keys/log/head',
]);

app.addHook('onRequest', async (req, reply) => {
  // GET-only public avatar fetch — the URL is only knowable by people who
  // already talk to this user; no message content, same exposure as nicks
  // matched route, not the raw URL: '/%61pi/...' reaches the same handler
  const route = req.routeOptions.url ?? '';
  if (req.method === 'GET' && route === '/api/users/:id/avatar') return;
  if (!route.startsWith('/api')) return;
  if (PUBLIC_PATHS.has(route)) return;
  const header = req.headers.authorization;
  // Bearer header (scripts/tests) or the httpOnly session cookie (browser —
  // XSS cannot read it, unlike a localStorage token)
  const token =
    (header?.startsWith('Bearer ') ? header.slice(7) : null) ?? req.cookies?.[SESSION_COOKIE] ?? null;
  const user = token ? verifySession(token) : null;
  if (!user) return reply.code(401).send({ error: 'oturum gerekli' });
  // rolling refresh: extends at most once per half-TTL, skipped while young
  touchSession(sha256(token!), user.expires_at);
  req.user = user;
  req.sessionToken = token!;
  req.sessionDeviceId = user.device_id;
});

app.get('/api/health', async () => ({ ok: true }));

await app.register(authRoutes, { prefix: '/api' });
await app.register(profileRoutes, { prefix: '/api' });
await app.register(noiseRoutes, { prefix: '/api' });
await app.register(bootstrapRoutes, { prefix: '/api' });
await app.register(communityRoutes, { prefix: '/api' });
await app.register(channelRoutes, { prefix: '/api' });
await app.register(messageRoutes, { prefix: '/api' });
await app.register(messageDeleteRoutes, { prefix: '/api' });
await app.register(messageEditRoutes, { prefix: '/api' });
await app.register(attachmentRoutes, { prefix: '/api' });
await app.register(reactionRoutes, { prefix: '/api' });
await app.register(pinRoutes, { prefix: '/api' });
await app.register(voiceRoutes, { prefix: '/api' });
await app.register(statsRoutes, { prefix: '/api' });
await app.register(inviteRoutes, { prefix: '/api' });
await app.register(friendRoutes, { prefix: '/api' });
await app.register(dmRoutes, { prefix: '/api' });
await app.register(userRoutes, { prefix: '/api' });
await app.register(gdmRoutes, { prefix: '/api' });
await app.register(keyRoutes, { prefix: '/api' });
await app.register(deviceRoutes, { prefix: '/api' });
await app.register(sessionRoutes, { prefix: '/api' });

// anahtar defteri: özellikten önce kaydolmuş hesaplar için eksik satırları
// işle (tek yazı yolu appendKeyLog — sadece ekler)
backfillKeyLog();

attachWs(app);

const start = async (): Promise<void> => {
  const safeCleanup = (name: string, job: () => unknown): void => {
    try { job(); } catch (err) { app.log.error({ err }, `${name} cleanup failed`); }
  };
  safeCleanup('sessions', pruneSessions);
  safeCleanup('QR invites', pruneQrInvites);
  safeCleanup('messages', expireExpiredMessages);
  // ek retention süpürmesi — retention 0 (süresiz) no-op; zarfa dokunmaz
  safeCleanup('attachments', cleanupExpiredAttachments);
  setInterval(() => {
    safeCleanup('sessions', pruneSessions);
    safeCleanup('QR invites', pruneQrInvites);
    safeCleanup('messages', expireExpiredMessages);
  }, config.messageTtlSweepMs).unref();
  setInterval(() => {
    safeCleanup('attachments', cleanupExpiredAttachments);
  }, config.attachmentSweepMs).unref();
  await app.listen({ port: config.port, host: '0.0.0.0' });
  if (config.port === 0 && process.send) {
    const address = app.server.address();
    if (address && typeof address !== 'string') process.send({ port: address.port });
  }
  // docker stop / systemd restart — close sockets and the DB handle cleanly
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => {
      app.close().finally(() => process.exit(0));
    });
  }
};

start().catch((err) => {
  app.log.error(err);
  process.exit(1);
});
