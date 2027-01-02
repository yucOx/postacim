// Faz 7 — çoklu cihaz yönetimi.
//
// Sunucu private key saklamaz; cihaz kimlik blob'ları şifreli zarf olarak
// saklanır. Bu uçlar public key'leri + şifreli blob metadata'sını yönetir. Linking
// akışı WS üzerinden yürür (docs/faz7-multidevice-design.md §"Linking
// protokolü"): joinee ephemeral public'ını gönderir, primary onaylar,
// joinee kimliğini yazar. Sunucu opak relay + minimal state — hiçbir
// noktada private key ya da kimlik blob'u sunucudan geçmez.
import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { db } from '../db.js';
import { hub } from '../ws/hub.js';
import { appendKeyLog } from './keys.js';
import { issueSession, revokeDeviceSessions, SESSION_COOKIE } from '../auth/sessions.js';
import { config } from '../config.js';

export interface DeviceRow {
  id: string;
  user_id: string;
  name: string;
  x25519_public_key: string;
  ed25519_public_key: string | null;
  is_primary: number;
  linked_at: number;
  last_seen_at: number | null;
  revoked_at: number | null;
  identity_blob?: string | null;
  identity_blob_version?: number;
  blob_created_at?: number | null;
  device_auth_public_key?: string | null;
  pq_public_key?: string | null;
}

export function deviceList(userId: string): DeviceRow[] {
  return db
    .prepare(
      'SELECT id, user_id, name, x25519_public_key, ed25519_public_key, pq_public_key, is_primary, linked_at, last_seen_at, revoked_at FROM users_devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY is_primary DESC, linked_at',
    )
    .all(userId) as DeviceRow[];
}

export function pqDeviceListForUsers(userIds: string[]): Record<string, { device_id: string; pq_public_key: string }[]> {
  const out: Record<string, { device_id: string; pq_public_key: string }[]> = {};
  for (const userId of userIds) {
    out[userId] = db.prepare(
      'SELECT id AS device_id, pq_public_key FROM users_devices WHERE user_id = ? AND revoked_at IS NULL AND pq_public_key IS NOT NULL ORDER BY is_primary DESC, linked_at',
    ).all(userId) as { device_id: string; pq_public_key: string }[];
  }
  return out;
}

/** joinee'in göndereceği device_id → henüz yazılmamışken üretilir (client
 *  bekler). Authed user'ın primary cihazı olmalı, aksi halde cihaz iptal
 *  edemez. (Joinee'ler yetkisiz.) */
export function requirePrimaryDevice(userId: string): DeviceRow {
  const row = db
    .prepare(
      "SELECT id, user_id, name, x25519_public_key, ed25519_public_key, is_primary, linked_at, last_seen_at, revoked_at FROM users_devices WHERE user_id = ? AND is_primary = 1 AND revoked_at IS NULL",
    )
    .get(userId) as DeviceRow | undefined;
  if (!row) throw new Error('primary cihaz bulunamadı');
  return row;
}

// --- in-memory linking state: token → ephemeral pub + name + joinee user ---
// Redis gerektirmez (küçük deploy); süre 10 dk, sonra düşer. Joinee
// ephemeral public'ı + adı saklanır; primary onayında bu bilgiyle imza
// üretir. Sunucu private key saklamaz — yalnız public.
interface PendingLink {
  userId: string;
  deviceName: string;
  ephemeralPub: string;
  deviceId?: string;
  primaryDeviceId: string;
  approval?: string | VersionedApproval;
  createdAt: number;
}
const PENDING_TTL_MS = 10 * 60 * 1000;
const pendingLinks = new Map<string, PendingLink>();
export function cancelPendingLinks(userId:string):void {
  for (const [token,link] of pendingLinks) if (link.userId===userId) pendingLinks.delete(token);
}
const validB64Bytes = (value: string, bytes: number): boolean => {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try {
    return Buffer.from(value, 'base64').length === bytes;
  } catch {
    return false;
  }
};
const QR_TTL_MS = 10 * 60 * 1000;
const qrTokenHash = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');
const qrInviteId = (): string => crypto.randomUUID();
export function pruneQrInvites(): void {
  db.prepare('DELETE FROM qr_link_invites WHERE expires_at <= ? OR consumed_at IS NOT NULL').run(Date.now());
}

const validB64 = (value: unknown, minBytes: number, maxBytes: number): value is string => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try {
    const n = Buffer.from(value, 'base64').length;
    return n >= minBytes && n <= maxBytes;
  } catch {
    return false;
  }
};

interface VersionedApproval {
  version: 1;
  primary_device_id: string;
  device_id: string;
  ephemeral_pub: string;
  envelope_nonce: string;
  envelope_ciphertext: string;
  envelope_aad: string;
  signature: string;
}

function gcPending(): void {
  const cutoff = Date.now() - PENDING_TTL_MS;
  for (const [k, v] of pendingLinks) if (v.createdAt < cutoff) pendingLinks.delete(k);
}

export async function deviceRoutes(app: FastifyInstance): Promise<void> {
  // Aktif cihaz listesi (id, name, public keys, is_primary, linked_at, last_seen_at)
  app.get(
    '/devices',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req) => ({ devices: deviceList(req.user.id) }),
  );

  app.post('/devices/me/pq-key', {
    // public per-device value; per-session re-registration is expected, so the
    // limit only guards abuse — 30/hour keeps reloads unblocked
    config: { rateLimit: { max: 30, timeWindow: '1 hour' } },
    schema: { body: { type: 'object', required: ['pq_public_key'], additionalProperties: false, properties: { pq_public_key: { type: 'string', minLength: 1580, maxLength: 1584 } } } },
  }, async (req, reply) => {
    const body = req.body as { pq_public_key: string };
    if (!validB64Bytes(body.pq_public_key, 1184)) return reply.code(400).send({ error: 'geçersiz PQ public key' });
    const target = req.sessionDeviceId
      ? db.prepare('SELECT id FROM users_devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL').get(req.sessionDeviceId, req.user.id) as { id: string } | undefined
      : requirePrimaryDevice(req.user.id);
    if (!target) return reply.code(403).send({ error: 'cihaz yetkisi yok' });
    db.prepare('UPDATE users_devices SET pq_public_key = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').run(body.pq_public_key, target.id, req.user.id);
    return reply.code(204).send();
  });

  app.post('/devices/link/qr/start', { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } }, async (req, reply) => {
    const primary = requirePrimaryDevice(req.user.id);
    if (req.sessionDeviceId && req.sessionDeviceId !== primary.id) return reply.code(403).send({ error: 'primary cihaz gerekli' });
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + QR_TTL_MS;
    db.prepare(`INSERT INTO qr_link_invites(id, token_hash, user_id, primary_device_id, expires_at) VALUES (?, ?, ?, ?, ?)`)
      .run(qrInviteId(), qrTokenHash(token), req.user.id, primary.id, expiresAt);
    return reply.code(201).send({ version: 1, invite_token: token, user_id: req.user.id, primary_device_id: primary.id, primary_x25519_public_key: primary.x25519_public_key, primary_ed25519_public_key: primary.ed25519_public_key, expires_at: expiresAt, blob_version: 1 });
  });

  app.post('/devices/link/qr/claim', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { body: { type: 'object', required: ['invite_token', 'device_id', 'ephemeral_pub'], additionalProperties: false, properties: { invite_token: { type: 'string', minLength: 20, maxLength: 128 }, device_id: { type: 'string', minLength: 20, maxLength: 32 }, ephemeral_pub: { type: 'string', minLength: 44, maxLength: 44 } } } } }, async (req, reply) => {
    const body = req.body as { invite_token: string; device_id: string; ephemeral_pub: string };
    if (!validB64Bytes(body.device_id, 16) || !validB64Bytes(body.ephemeral_pub, 32)) return reply.code(400).send({ error: 'geçersiz cihaz verisi' });
    const invite = db.prepare('SELECT * FROM qr_link_invites WHERE token_hash = ?').get(qrTokenHash(body.invite_token)) as any;
    if (!invite || invite.expires_at <= Date.now() || invite.consumed_at) return reply.code(410).send({ error: 'davet süresi doldu' });
    if (invite.user_id !== req.user.id) return reply.code(403).send({ error: 'yetkisiz davet' });
    if (invite.claim_device_id) return reply.code(409).send({ error: 'davet zaten kullanıldı' });
    const claimed = db.prepare('UPDATE qr_link_invites SET claim_device_id = ?, joinee_ephemeral_pub = ?, claimed_at = ? WHERE id = ? AND claim_device_id IS NULL').run(body.device_id, body.ephemeral_pub, Date.now(), invite.id);
    if (claimed.changes !== 1) return reply.code(409).send({ error: 'davet zaten kullanıldı' });
    hub.sendToUser(req.user.id, { type: 'device:qr_claimed', invite_token_hash: invite.token_hash, claim_device_id: body.device_id, joinee_ephemeral_pub: body.ephemeral_pub });
    return reply.code(202).send({ claimed: true });
  });

  app.get('/devices/link/qr/pending', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const primary = requirePrimaryDevice(req.user.id);
    if (req.sessionDeviceId && req.sessionDeviceId !== primary.id) return reply.code(403).send({ error: 'primary cihaz gerekli' });
    const rows = db.prepare('SELECT token_hash, primary_device_id, claim_device_id, joinee_ephemeral_pub, expires_at, claimed_at FROM qr_link_invites WHERE user_id = ? AND primary_device_id = ? AND claimed_at IS NOT NULL AND consumed_at IS NULL AND expires_at > ? ORDER BY claimed_at').all(req.user.id, primary.id, Date.now());
    return { invites: rows };
  });

  app.post('/devices/link/qr/approve', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } }, schema: { body: { type: 'object', required: ['invite_token', 'approval'], additionalProperties: false, properties: { invite_token: { type: 'string', minLength: 20, maxLength: 128 }, approval: { type: 'object', required: ['version', 'primary_device_id', 'device_id', 'ephemeral_pub', 'envelope_nonce', 'envelope_ciphertext', 'envelope_aad', 'signature'], additionalProperties: false, properties: { version: { const: 1 }, primary_device_id: { type: 'string' }, device_id: { type: 'string' }, ephemeral_pub: { type: 'string' }, envelope_nonce: { type: 'string' }, envelope_ciphertext: { type: 'string' }, envelope_aad: { type: 'string' }, signature: { type: 'string' } } } } } } }, async (req, reply) => {
    const body = req.body as { invite_token: string; approval: VersionedApproval };
    const primary = requirePrimaryDevice(req.user.id);
    if (req.sessionDeviceId && req.sessionDeviceId !== primary.id) return reply.code(403).send({ error: 'primary cihaz gerekli' });
    const invite = db.prepare('SELECT * FROM qr_link_invites WHERE token_hash = ?').get(qrTokenHash(body.invite_token)) as any;
    if (!invite || invite.expires_at <= Date.now()) return reply.code(410).send({ error: 'davet süresi doldu' });
    if (!invite.claim_device_id || invite.approved_at || invite.consumed_at) return reply.code(409).send({ error: 'davet onaylanamaz' });
    const pending: PendingLink = { userId: req.user.id, deviceName: 'qr', ephemeralPub: invite.joinee_ephemeral_pub, deviceId: invite.claim_device_id, primaryDeviceId: invite.primary_device_id, createdAt: invite.claimed_at };
    if (!primary.ed25519_public_key || !verifyVersionedApproval(pending, invite.token_hash, body.approval, primary.ed25519_public_key, 'postacim/device-qr-link/v1')) return reply.code(400).send({ error: 'geçersiz QR onayı' });
    const approved = db.prepare('UPDATE qr_link_invites SET approved_at = ?, envelope_nonce = ?, envelope_ciphertext = ?, envelope_aad = ? WHERE id = ? AND approved_at IS NULL').run(Date.now(), body.approval.envelope_nonce, body.approval.envelope_ciphertext, body.approval.envelope_aad, invite.id);
    if (approved.changes !== 1) return reply.code(409).send({ error: 'davet onaylanamaz' });
    return reply.code(204).send();
  });

  app.get('/devices/link/qr/status', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const q = req.query as { invite_token?: string };
    if (typeof q.invite_token !== 'string') return reply.code(400).send({ error: 'davet gerekli' });
    const invite = db.prepare('SELECT * FROM qr_link_invites WHERE token_hash = ? AND user_id = ?').get(qrTokenHash(q.invite_token), req.user.id) as any;
    if (!invite) return reply.code(404).send({ error: 'davet bulunamadı' });
    if (invite.consumed_at) return reply.code(410).send({ error: 'davet tüketildi' });
    if (invite.expires_at <= Date.now()) return reply.code(410).send({ error: 'davet süresi doldu' });
    return { claimed: Boolean(invite.claimed_at), approved: Boolean(invite.approved_at), claim_device_id: invite.claim_device_id, joinee_ephemeral_pub: invite.joinee_ephemeral_pub, envelope_nonce: invite.envelope_nonce, envelope_ciphertext: invite.envelope_ciphertext, envelope_aad: invite.envelope_aad };
  });

  // 1) Joinee: ephemeral X25519 keypair + cihaz adı → opak link_token.
  //    Sunucu WS ile primary'a device:link_request frame'i yollar.
  app.post(
    '/devices/link/start',
    {
      config: { rateLimit: { max: 5, timeWindow: '1 hour' } },
      schema: {
        body: {
          type: 'object',
          required: ['name', 'ephemeral_pub'],
          additionalProperties: false,
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 64 },
            ephemeral_pub: { type: 'string', minLength: 44, maxLength: 44 },
            device_id: { type: 'string', minLength: 20, maxLength: 32 },
          },
        },
      },
    },
    async (req, reply) => {
      gcPending();
      const { name, ephemeral_pub } = req.body as { name: string; ephemeral_pub: string };
      const requestedDeviceId = (req.body as { device_id?: string }).device_id;
      if (requestedDeviceId !== undefined && !validB64Bytes(requestedDeviceId, 16)) {
        return reply.code(400).send({ error: 'geçersiz cihaz kimliği' });
      }
      const primary = requirePrimaryDevice(req.user.id);
      const token = crypto.randomBytes(24).toString('base64url');
      pendingLinks.set(token, {
        userId: req.user.id,
        deviceName: name,
        ephemeralPub: ephemeral_pub,
        ...(typeof requestedDeviceId === 'string'
          ? { deviceId: requestedDeviceId }
          : {}),
        primaryDeviceId: primary.id,
        createdAt: Date.now(),
      });
      // primary cihaza bildirim — yalnız tek bir primary var
      hub.sendToUser(req.user.id, {
        type: 'device:link_request',
        device_id: token, // joinee'ı bu tokenla eşleştirir
        device_name: name,
        ephemeral_pub: ephemeral_pub,
        primary_device_id: primary.id,
        ...(requestedDeviceId ? { requested_device_id: requestedDeviceId } : {}),
      });
      return reply.code(201).send({ link_token: token });
    },
  );

  // 2) Primary: onay. Sunucu primary'ın onayladığını kaydeder (pending →
  //    approved). Joinee finish'te görür. Burada private key YOK — primary
  //    client'ı kendi tarafında shared secret türetip onay imzası yapar;
  //    sunucu yalnız approval'ı taşır.
  app.post(
    '/devices/link/approve',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 hour' } },
      schema: {
        body: {
          type: 'object',
          required: ['link_token', 'approval'],
          additionalProperties: false,
          properties: {
            link_token: { type: 'string', minLength: 32, maxLength: 64 },
            approval: {
              anyOf: [
                { type: 'string', minLength: 64, maxLength: 512 },
                {
                  type: 'object',
                  required: ['version', 'primary_device_id', 'device_id', 'ephemeral_pub', 'envelope_nonce', 'envelope_ciphertext', 'envelope_aad', 'signature'],
                  additionalProperties: false,
                  properties: {
                    version: { const: 1 },
                    primary_device_id: { type: 'string', minLength: 1, maxLength: 128 },
                    device_id: { type: 'string', minLength: 20, maxLength: 32 },
                    ephemeral_pub: { type: 'string', minLength: 44, maxLength: 64 },
                    envelope_nonce: { type: 'string', minLength: 32, maxLength: 64 },
                    envelope_ciphertext: { type: 'string', minLength: 1, maxLength: 4096 },
                    envelope_aad: { type: 'string', minLength: 1, maxLength: 1024 },
                    signature: { type: 'string', minLength: 80, maxLength: 256 },
                  },
                },
              ],
            },
          },
        },
      },
    },
    async (req, reply) => {
      gcPending();
      const { link_token, approval } = req.body as { link_token: string; approval: string | VersionedApproval };
      const pending = pendingLinks.get(link_token);
      if (!pending) return reply.code(404).send({ error: 'link bulunamadı veya süresi doldu' });
      const primary = requirePrimaryDevice(req.user.id);
      if (pending.userId !== req.user.id || primary.id !== pending.primaryDeviceId) {
        return reply.code(403).send({ error: 'primary cihaz gerekli' });
      }
      if (req.sessionDeviceId && req.sessionDeviceId !== primary.id) {
        return reply.code(403).send({ error: 'primary cihaz gerekli' });
      }
      if (pending.approval) return reply.code(409).send({ error: 'link zaten onaylandı' });
      if (!verifyApproval(pending, link_token, approval, primary.ed25519_public_key)) {
        return reply.code(400).send({ error: 'geçersiz primary onayı' });
      }
      // Keep state until the joinee commits its public keys. This fixes the
      // approval/finish race while preserving one-use semantics at finish.
      pending.approval = approval;
      // joinee'e onay frame'i
      hub.sendToUser(pending.userId, {
        type: 'device:link_approved',
        link_token,
        approval,
      });
      return reply.code(204).send();
    },
  );

  // 3) Joinee: kimliğini sunucuya yazar. Cihaz public key'leri + ad +
  //    link_token. Sunucu pending'ten doğrular, device_id üretir,
  //    users_devices'e ekler.
  app.post(
    '/devices/link/finish',
    {
      config: { rateLimit: { max: 5, timeWindow: '1 hour' } },
      schema: {
        body: {
          type: 'object',
          required: ['name', 'x25519_public_key', 'ed25519_public_key'],
          additionalProperties: false,
          properties: {
            link_token: { type: 'string', minLength: 32, maxLength: 64 },
            name: { type: 'string', minLength: 1, maxLength: 64 },
            x25519_public_key: { type: 'string', minLength: 44, maxLength: 44 },
            ed25519_public_key: { type: 'string', minLength: 44, maxLength: 44 },
            device_id: { type: 'string', minLength: 20, maxLength: 32 },
            identity_blob: { type: 'string', minLength: 48, maxLength: 4096 },
            identity_blob_version: { type: 'integer', minimum: 1, maximum: 1 },
            device_auth_public_key: { type: 'string', minLength: 44, maxLength: 44 },
            pq_public_key: { type: 'string', minLength: 1580, maxLength: 1584 },
            qr_invite_token: { type: 'string', minLength: 20, maxLength: 128 },
          },
        },
      },
    },
    async (req, reply) => {
      const { link_token, name, x25519_public_key, ed25519_public_key, device_id, identity_blob, identity_blob_version, device_auth_public_key, pq_public_key, qr_invite_token } = req.body as {
        link_token?: string;
        name: string;
        x25519_public_key: string;
        ed25519_public_key: string;
        device_id?: string;
        identity_blob?: string;
        identity_blob_version?: number;
        device_auth_public_key?: string;
        pq_public_key?: string;
        qr_invite_token?: string;
      };
      const qrInvite = qr_invite_token ? db.prepare('SELECT * FROM qr_link_invites WHERE token_hash = ?').get(qrTokenHash(qr_invite_token)) as any : undefined;
      if (qrInvite && (qrInvite.expires_at <= Date.now() || qrInvite.consumed_at || !qrInvite.approved_at)) return reply.code(qrInvite.consumed_at ? 410 : 409).send({ error: 'QR daveti geçersiz' });
      const pending = (link_token ? pendingLinks.get(link_token) : undefined) ?? (qrInvite ? { userId: qrInvite.user_id, deviceName: name, ephemeralPub: qrInvite.joinee_ephemeral_pub, deviceId: qrInvite.claim_device_id, primaryDeviceId: qrInvite.primary_device_id, createdAt: qrInvite.claimed_at, approval: { version: 1, primary_device_id: qrInvite.primary_device_id, device_id: qrInvite.claim_device_id, ephemeral_pub: qrInvite.joinee_ephemeral_pub, envelope_nonce: qrInvite.envelope_nonce, envelope_ciphertext: qrInvite.envelope_ciphertext, envelope_aad: qrInvite.envelope_aad, signature: '' } as VersionedApproval } as PendingLink : undefined);
      if (!pending) return reply.code(404).send({ error: 'link bulunamadı veya süresi doldu' });
      if (pending.userId !== req.user.id) return reply.code(403).send({ error: 'yetkisiz' });
      if (!pending.approval) return reply.code(409).send({ error: 'primary onayı bekleniyor' });
      if (!validB64Bytes(x25519_public_key, 32) || !validB64Bytes(ed25519_public_key, 32)) {
        return reply.code(400).send({ error: 'geçersiz cihaz anahtarı' });
      }
      const pendingDeviceId = pending.deviceId ?? device_id;
      if (pending.deviceId && device_id !== pending.deviceId) return reply.code(400).send({ error: 'cihaz kimliği uyuşmuyor' });
      const provisioned = identity_blob !== undefined || device_auth_public_key !== undefined || identity_blob_version !== undefined;
      if (pending.deviceId && !provisioned) return reply.code(400).send({ error: 'cihaz provision verisi gerekli' });
      if (pending.deviceId && typeof pending.approval === 'string') {
        return reply.code(400).send({ error: 'sürüm numaralı primary onayı gerekli' });
      }
      if (provisioned && (!device_id || !validB64(device_id, 16, 16) || !validB64(identity_blob, 32, 4096) || identity_blob_version !== 1 || !validB64Bytes(device_auth_public_key ?? '', 32))) {
        return reply.code(400).send({ error: 'geçersiz cihaz provision verisi' });
      }
      if (provisioned && device_auth_public_key === ed25519_public_key) {
        return reply.code(400).send({ error: 'cihaz auth anahtarı identity anahtarından ayrı olmalı' });
      }
      if (pq_public_key !== undefined && !validB64Bytes(pq_public_key, 1184)) return reply.code(400).send({ error: 'geçersiz PQ public key' });
      const deviceId = crypto.randomUUID();
      const storedDeviceId = pendingDeviceId ?? deviceId;
      if (db.prepare('SELECT 1 FROM users_devices WHERE id = ?').get(storedDeviceId)) {
        return reply.code(409).send({ error: 'cihaz kimliği zaten kullanılıyor' });
      }
      const finishTx = db.transaction(() => {
        if (qrInvite) {
          const consumed = db.prepare('UPDATE qr_link_invites SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL').run(Date.now(), qrInvite.id);
          if (consumed.changes !== 1) throw new Error('QR daveti zaten tüketildi');
        }
        db.prepare(
          `INSERT INTO users_devices(id, user_id, name, x25519_public_key, ed25519_public_key, pq_public_key, is_primary, linked_at, identity_blob, identity_blob_version, blob_created_at, device_auth_public_key)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
        ).run(storedDeviceId, req.user.id, name, x25519_public_key, ed25519_public_key, pq_public_key ?? null, Date.now(),
          provisioned ? identity_blob : null, provisioned ? identity_blob_version : 0,
          provisioned ? Date.now() : null, provisioned ? device_auth_public_key : null);
      });
      try { finishTx(); } catch (error) {
        if (error instanceof Error && error.message === 'QR daveti zaten tüketildi') return reply.code(409).send({ error: error.message });
        throw error;
      }
      if (link_token) pendingLinks.delete(link_token);
      // primary'a "bağlandı" bildirimi (UI kapatma için)
      hub.sendToUser(req.user.id, { type: 'device:link_completed', device_id: storedDeviceId });
      if (provisioned) {
        const session = issueSession(req.user.id, storedDeviceId);
        reply.setCookie(SESSION_COOKIE, session, {
          path: '/', httpOnly: true, sameSite: 'strict',
          secure: config.requireHttps || req.protocol === 'https',
          maxAge: config.sessionTtlDays * 86_400,
        });
      }
      return reply.code(201).send({ device_id: storedDeviceId });
    },
  );

  // 4) Cihaz iptali — primary only. Cihazı soft-delete + identity rotation:
  //    kullanıcının X25519 + Ed25519 anahtarları YENİLENİR (istemci
  //    tetikler), tüm peer'lara yeni public key bildirilir. Bu uç yalnız
  //    iptal state'ini işaretler + key_log'a yeni satır hazırlığı için
  //    iskelet sunar — gerçek rewrap client'tadır (tüm peer'lara yeni
  //    public key bildirimi dahil). Spec §"Cihaz iptali".
  app.post(
    '/devices/:id/revoke',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 hour' } },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const device = db
        .prepare(
          'SELECT id, user_id, name, x25519_public_key, ed25519_public_key, is_primary, linked_at, last_seen_at, revoked_at FROM users_devices WHERE id = ? AND user_id = ?',
        )
        .get(id, req.user.id) as DeviceRow | undefined;
      if (!device) return reply.code(404).send({ error: 'cihaz bulunamadı' });
      if (device.is_primary) return reply.code(400).send({ error: 'primary cihaz iptal edilemez' });
      const primary = db.prepare("SELECT id FROM users_devices WHERE user_id = ? AND is_primary = 1 AND revoked_at IS NULL").get(req.user.id) as { id: string } | undefined;
      // NULL device_id is the explicit legacy-client compatibility window.
      if (req.sessionDeviceId && req.sessionDeviceId !== primary?.id) {
        return reply.code(403).send({ error: 'primary cihaz gerekli' });
      }
      if (device.revoked_at) return reply.code(409).send({ error: 'cihaz zaten iptal' });
      const tx = db.transaction(() => {
        db.prepare('UPDATE users_devices SET revoked_at = ?, identity_blob = NULL, device_auth_public_key = NULL WHERE id = ?').run(Date.now(), id);
        // identity rotation: kullanıcının primary public key'i değişmedi
        // henüz — istemci /auth/rotate-identity ile yeni keypair üretip
        // burada kaydeder + peer'lara yayar. Bu uç yalnız cihazı siler.
      });
      tx();
      revokeDeviceSessions(req.user.id, id);
      hub.closeUserDevice(req.user.id, id, 'cihaz iptal edildi');
      // iptal edilen cihazın sonraki oturumları da verifySession içindeki
      // device-bound kontrolle düşer.
      hub.sendToUser(req.user.id, { type: 'device:revoked', device_id: id });
      hub.sendToUser(req.user.id, { type: 'device:rekey_required', device_id: id });
      return reply.code(204).send();
    },
  );
}

/** Approval signs the exact joinee ephemeral public key with the registered
 * primary Ed25519 key. The server verifies it before forwarding/finishing. */
function verifyApproval(pending: PendingLink, linkToken: string, approval: string | VersionedApproval, primarySignPublic: string | null): boolean {
  if (!primarySignPublic) return false;
  if (typeof approval !== 'string') {
    return verifyVersionedApproval(pending, linkToken, approval, primarySignPublic, 'postacim/device-link/v1');
  }
  const [sigB64, pubB64, ...extra] = approval.split('.');
  if (!sigB64 || !pubB64 || extra.length || pubB64 !== primarySignPublic) return false;
  try {
    const raw = Buffer.from(pubB64, 'base64');
    const sig = Buffer.from(sigB64, 'base64');
    if (raw.length !== 32 || sig.length !== 64) return false;
    const key = crypto.createPublicKey({
      key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]),
      format: 'der',
      type: 'spki',
    });
    return crypto.verify(null, Buffer.from(pending.ephemeralPub), key, sig);
  } catch {
    return false;
  }
}

function verifyVersionedApproval(pending: PendingLink, token: string, approval: VersionedApproval, primarySignPublic: string, label: string): boolean {
  if (approval.version !== 1 || !pending.deviceId || approval.device_id !== pending.deviceId || approval.primary_device_id !== pending.primaryDeviceId || approval.ephemeral_pub !== pending.ephemeralPub || !validB64Bytes(approval.envelope_nonce, 24) || !validB64(approval.envelope_ciphertext, 1, 3072) || !validB64(approval.envelope_aad, 1, 768) || !validB64Bytes(approval.signature, 64)) return false;
  try {
    const msg = Buffer.from([label, token, approval.primary_device_id, approval.device_id, approval.ephemeral_pub, approval.envelope_nonce, approval.envelope_ciphertext, approval.envelope_aad].join('\x00'));
    const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(primarySignPublic, 'base64')]), format: 'der', type: 'spki' });
    return crypto.verify(null, msg, key, Buffer.from(approval.signature, 'base64'));
  } catch { return false; }
}

// Identity rotation uçları — primary cihaz kendi keypair'ini yeniler.
// Mevcut Faz 1 sign_public_key publish'i (/keys/sign) bu akışı yeniden
// kullanır; ek bir /auth/rotate-identity eklemek gerekirse buraya gelir.
export function recordIdentityRotation(
  userId: string,
  newPublicKey: string,
  newSignPublicKey: string,
): void {
  // users.public_key + sign_public_key'i güncelle + key_log'a yeni satır
  const tx = db.transaction(() => {
    db.prepare('UPDATE users SET public_key = ?, sign_public_key = ? WHERE id = ?').run(
      newPublicKey,
      newSignPublicKey,
      userId,
    );
    appendKeyLog(userId, newPublicKey, newSignPublicKey);
  });
  tx();
}
