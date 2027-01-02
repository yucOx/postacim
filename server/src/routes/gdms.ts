import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { db } from '../db.js';
import {
  assertAttachmentAllowed,
  ATTACHMENT_ID_RE,
  attachInsert,
  attachedFileOf,
  coerceMultipartFields,
  maxAttachmentBytes,
} from '../lib/attachments.js';
import { areFriends, isBlocked } from '../lib/social.js';
import { reactionsFor } from '../lib/reactions.js';
import { isExpired, parseExpiresAt } from '../lib/ttl.js';
import { hub } from '../ws/hub.js';
import { clientChannelId } from '../lib/keysig.js';
import { coveredPqMap } from '../lib/pq.js';

const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const isSealedSender = (value: unknown): boolean => value === true || value === 'true' || value === 1 || value === '1';
const CAPABILITY_RE = /^[A-Za-z0-9+/]{43}=$/;
// replay hardening: client UUID + timestamp bound into the AAD; the server
// only stores/echoes them. Both-or-neither — a half-bound row could never
// decrypt on the client.
const CLIENT_ID_RE = /^[0-9a-f-]{36}$/;
const SENT_AT_CLIENT_MAX = 4_102_444_800_000; // 2100-01-01
const validBinding = (clientId: unknown, sentAtClient: unknown): boolean =>
  typeof clientId === 'string' &&
  CLIENT_ID_RE.test(clientId) &&
  typeof sentAtClient === 'number' &&
  Number.isInteger(sentAtClient) &&
  sentAtClient >= 0 &&
  sentAtClient <= SENT_AT_CLIENT_MAX;
const validSigner = (w: { signer_id?: unknown; signature?: unknown }, me: string, members: Set<string>): boolean => w.signer_id == null || (w.signer_id === me && members.has(w.signer_id) && typeof w.signature === 'string' && w.signature.length > 0);

const validWrapped = (w: unknown): w is string =>
  typeof w === 'string' && w.length >= 48 && w.length <= 1024 && B64_RE.test(w);

interface GdmRow {
  id: string;
  name: string;
  creator_id: string;
  key_version: number;
}

export function getGdm(channelId: string, userId: string): GdmRow | null {
  const row = db.prepare('SELECT * FROM gdm_channels WHERE id = ?').get(channelId) as GdmRow | undefined;
  if (!row) return null;
  const member = db
    .prepare('SELECT 1 FROM gdm_members WHERE channel_id = ? AND user_id = ?')
    .get(channelId, userId);
  return member ? row : null;
}

export function gdmMemberIds(channelId: string): string[] {
  return (
    db
      .prepare('SELECT user_id FROM gdm_members WHERE channel_id = ? ORDER BY added_at, rowid')
      .all(channelId) as { user_id: string }[]
  ).map((r) => r.user_id);
}

export function gdmPayload(userId: string): {
  id: string;
  name: string;
  creator_id: string;
  key_version: number;
  members: { id: string; nick: string; public_key: string }[];
  my_wrapped_key: string | null; signer_id?: string | null; signature?: string | null;
  last_message_at: number | null;
  rotation_pending?: boolean;
}[] {
  const rows = db
    .prepare(
      `SELECT g.id, g.name, g.creator_id, g.key_version,
        (SELECT MAX(sent_at) FROM gdm_messages m WHERE m.channel_id = g.id) AS last_at
       FROM gdm_channels g
       JOIN gdm_members mem ON mem.channel_id = g.id AND mem.user_id = ?
       ORDER BY last_at DESC, g.created_at DESC`,
    )
    .all(userId) as {
    id: string;
    name: string;
    creator_id: string;
    key_version: number;
    last_at: number | null;
  }[];
  return rows.map((r) => {
    const members = db
      .prepare(
        `SELECT u.id, u.nick, u.public_key FROM gdm_members m JOIN users u ON u.id = m.user_id
         WHERE m.channel_id = ? ORDER BY m.added_at, m.rowid`,
      )
      .all(r.id) as { id: string; nick: string; public_key: string }[];
    const key = db
      .prepare('SELECT wrapped_key, signer_id, signature FROM gdm_keys WHERE channel_id = ? AND user_id = ? AND key_version = ?')
      .get(r.id, userId, r.key_version) as { wrapped_key: string; signer_id: string | null; signature: string | null } | undefined;
    return {
      id: r.id,
      name: r.name,
      creator_id: r.creator_id,
      key_version: r.key_version,
      members,
      my_wrapped_key: key?.wrapped_key ?? null, signer_id: key?.signer_id ?? null, signature: key?.signature ?? null,
      last_message_at: r.last_at,
      rotation_pending: !!db.prepare('SELECT 1 FROM gdm_rotation_pending WHERE channel_id = ? AND key_version = ?').get(r.id, r.key_version),
    };
  });
}

// a full-version wrapped-key set: every expected user exactly once, given version
function fullKeySet(
  wrapped: { user_id: string; wrapped_key: string; signer_id?: string; signature?: string }[] | undefined,
  expected: string[],
  version: number,
): boolean {
  if (!Array.isArray(wrapped) || wrapped.length !== expected.length) return false;
  const seen = new Set(wrapped.map((w) => w.user_id));
  if (seen.size !== expected.length || !expected.every((u) => seen.has(u))) return false;
  return wrapped.every((w) => validWrapped(w.wrapped_key)) && Number.isInteger(version);
}

function gdmPqMap(value: unknown, members: string[]): Record<string, string> | undefined {
  const ids = new Set(
    (db.prepare(`SELECT d.id FROM users_devices d WHERE d.revoked_at IS NULL AND d.user_id IN (${members.map(() => '?').join(',')})`).all(...members) as { id: string }[]).map((d) => d.id),
  );
  // partial coverage would lock PQ-less devices out of the new epoch —
  // strip the map so the rekey falls back to the DH-only derivation
  return coveredPqMap(value, ids);
}

const gdmNick = (id: string): string =>
  (db.prepare('SELECT nick FROM users WHERE id = ?').get(id) as { nick: string }).nick;

db.exec(`CREATE TABLE IF NOT EXISTS gdm_rotation_pending(
  channel_id TEXT PRIMARY KEY REFERENCES gdm_channels(id) ON DELETE CASCADE,
  key_version INTEGER NOT NULL,
  departed_user_id TEXT NOT NULL
)`);

export async function gdmRoutes(app: FastifyInstance): Promise<void> {
  app.post('/gdms', async (req, reply) => {
    const body = (req.body ?? {}) as {
      channel_id?: string;
      name?: string;
      member_ids?: string[];
      wrapped_keys?: { user_id: string; wrapped_key: string; signer_id?: string; signature?: string }[];
    };
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 64) : '';
    const members = Array.isArray(body.member_ids)
      ? [...new Set(body.member_ids.filter((m) => typeof m === 'string' && m !== req.user.id))]
      : [];
    if (!name) return reply.code(400).send({ error: 'grup adı gerekli' });
    if (members.length === 0) return reply.code(400).send({ error: 'en az bir arkadaş seç' });
    if (members.length > 20) return reply.code(400).send({ error: 'en fazla 20 üye' });
    for (const m of members) {
      if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(m)) {
        return reply.code(404).send({ error: 'kullanıcı bulunamadı' });
      }
      // engelli çift yeni gruba birlikte giremez (mevcut üyelik etkilenmez)
      if (isBlocked(req.user.id, m)) {
        return reply.code(403).send({ error: `${gdmNick(m)} engelli` });
      }
      if (!areFriends(req.user.id, m)) {
        return reply.code(403).send({ error: `${gdmNick(m)} arkadaşın değil` });
      }
    }
    const all = [req.user.id, ...members];
    if (body.wrapped_keys?.some((w) => w.signer_id != null && !validSigner(w, req.user.id, new Set(all)))) return reply.code(403).send({ error: 'geçersiz imzalayan' });
    if (!fullKeySet(body.wrapped_keys, all, 1) || body.wrapped_keys!.some((w) => !validSigner(w, req.user.id, new Set(all)))) {
      return reply.code(400).send({ error: 'sarılı anahtarlar tüm üyeleri kapsamalı' });
    }
    const requestedId = clientChannelId(body.channel_id, 'gdm_');
    if (requestedId === null) return reply.code(400).send({ error: 'geçersiz istek' });
    if (requestedId && db.prepare('SELECT 1 FROM gdm_channels WHERE id = ?').get(requestedId)) {
      return reply.code(409).send({ error: 'kanal kimliği kullanımda' });
    }
    const id = requestedId ?? `gdm_${crypto.randomUUID()}`;
    const tx = db.transaction(() => {
      db.prepare(
        'INSERT INTO gdm_channels(id, name, creator_id, key_version, created_at) VALUES (?, ?, ?, 1, ?)',
      ).run(id, name, req.user.id, Date.now());
      for (const u of all) {
        db.prepare('INSERT INTO gdm_members(channel_id, user_id, added_at) VALUES (?, ?, ?)').run(
          id,
          u,
          Date.now(),
        );
      }
      for (const w of body.wrapped_keys!) {
        db.prepare(
          'INSERT INTO gdm_keys(channel_id, user_id, key_version, wrapped_key, signer_id, signature) VALUES (?, ?, 1, ?, ?, ?)',
        ).run(id, w.user_id, w.wrapped_key, w.signer_id ?? null, w.signature ?? null);
      }
    });
    tx();
    for (const m of members) {
      hub.sendToUser(m, { type: 'gdm:new', channel_id: id, name });
    }
    return reply.code(201).send({ channel: { id } });
  });

  app.get('/gdms', async (req) => ({ gdms: gdmPayload(req.user.id) }));

  // add member + rekey: new member starts from the new version only
  app.post('/gdms/:id/members', async (req, reply) => {
    const { id } = req.params as { id: string };
    const gdm = getGdm(id, req.user.id);
    if (!gdm) return reply.code(404).send({ error: 'grup bulunamadı' });
    const body = (req.body ?? {}) as {
      user_id?: string;
      wrapped_keys?: { user_id: string; wrapped_key: string; signer_id?: string; signature?: string }[];
      key_version?: number;
      pq_ciphertexts?: Record<string, string>;
    };
    const newMember = body.user_id;
    if (!newMember || !db.prepare('SELECT 1 FROM users WHERE id = ?').get(newMember)) {
      return reply.code(404).send({ error: 'kullanıcı bulunamadı' });
    }
    // engelli kullanıcı gruba eklenemez — blok kapsamı DM/arkadaşlık dışını
    // etkilemez ama YENİ üyelik denemesi her yerde reddedilir
    if (isBlocked(req.user.id, newMember)) {
      return reply.code(403).send({ error: 'engelli kullanıcı eklenemez' });
    }
    if (!areFriends(req.user.id, newMember)) {
      return reply.code(403).send({ error: 'sadece arkadaşını ekleyebilirsin' });
    }
    const current = gdmMemberIds(id);
    if (current.includes(newMember)) return reply.code(409).send({ error: 'zaten üye' });
    const next = current.length + 1;
    if (next > 21) return reply.code(400).send({ error: 'en fazla 21 üye' });
    const pqMap = body.pq_ciphertexts ? gdmPqMap(body.pq_ciphertexts, [...current, newMember]) : undefined;
    if (Array.isArray(body.wrapped_keys) && body.wrapped_keys.some((w) => !w?.signer_id || !w.signature)) {
      return reply.code(426).send({ error: 'gruba kişi eklemek için uygulamayı güncelle' });
    }
    if (body.key_version !== gdm.key_version + 1 || !fullKeySet(body.wrapped_keys, [...current, newMember], body.key_version) || body.wrapped_keys!.some((w) => !validSigner(w, req.user.id, new Set(current)))) {
      return reply.code(400).send({ error: 'yeni sürüm anahtarlar tüm üyeleri kapsamalı' });
    }
    const tx = db.transaction(() => {
      db.prepare('UPDATE gdm_channels SET key_version = ? WHERE id = ?').run(body.key_version, id);
      for (const w of body.wrapped_keys!) {
        db.prepare(
          'INSERT INTO gdm_keys(channel_id, user_id, key_version, wrapped_key, signer_id, signature) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(id, w.user_id, body.key_version!, w.wrapped_key, w.signer_id ?? null, w.signature ?? null);
      }
      db.prepare('INSERT INTO gdm_members(channel_id, user_id, added_at) VALUES (?, ?, ?)').run(
        id,
        newMember,
        Date.now(),
      );
    });
    tx();
    for (const m of current) {
      if (m !== req.user.id) {
        hub.sendToUser(m, { type: 'gdm:updated', channel_id: id, ...(pqMap ? { pq_ciphertexts: pqMap } : {}) });
      }
    }
    hub.sendToUser(newMember, { type: 'gdm:new', channel_id: id, name: gdm.name });
    return reply.code(204).send();
  });

  // Leaving only removes membership; remaining clients produce next epoch.
  app.post('/gdms/:id/leave', async (req, reply) => {
    const { id } = req.params as { id: string };
    const gdm = getGdm(id, req.user.id);
    if (!gdm) return reply.code(404).send({ error: 'grup bulunamadı' });
    const current = gdmMemberIds(id);
    const remaining = current.filter((m) => m !== req.user.id);
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM gdm_members WHERE channel_id = ? AND user_id = ?').run(id, req.user.id);
      db.prepare('DELETE FROM gdm_keys WHERE channel_id = ? AND user_id = ?').run(id, req.user.id);
      if (remaining.length === 0) {
        // mesajlar cascade ile silinir ama tepkiler message_id FK'suz —
        // kanal giderken kapsamın tepkilerini açıkça temizle
        db.prepare(
          `DELETE FROM reactions WHERE scope = 'gdm'
           AND message_id IN (SELECT id FROM gdm_messages WHERE channel_id = ?)`,
        ).run(id);
        db.prepare('DELETE FROM gdm_channels WHERE id = ?').run(id);
        return;
      }
      db.prepare('UPDATE gdm_channels SET creator_id = ? WHERE id = ? AND creator_id = ?').run(remaining[0], id, req.user.id);
      db.prepare('INSERT OR REPLACE INTO gdm_rotation_pending(channel_id, key_version, departed_user_id) VALUES (?, ?, ?)').run(id, gdm.key_version, req.user.id);
    });
    tx();
    for (const m of remaining) hub.sendToUser(m, { type: 'gdm:updated', channel_id: id, creator_id: remaining[0] });
    return reply.code(204).send();
  });

  app.post('/gdms/:id/rotate', async (req, reply) => {
    const { id } = req.params as { id: string };
    const gdm = getGdm(id, req.user.id);
    if (!gdm) return reply.code(403).send({ error: 'üye değilsin' });
    const body = (req.body ?? {}) as { key_version?: number; wrapped_keys?: { user_id: string; wrapped_key: string; signer_id?: string; signature?: string }[]; pq_ciphertexts?: Record<string, string> };
    const members = gdmMemberIds(id);
    const pending = db.prepare('SELECT key_version FROM gdm_rotation_pending WHERE channel_id = ?').get(id) as { key_version: number } | undefined;
    if (!pending) return reply.code(409).send({ error: 'rotasyon zaten tamamlandı' });
    if (body.key_version !== gdm.key_version + 1 || pending.key_version !== gdm.key_version || !fullKeySet(body.wrapped_keys, members, body.key_version)) return reply.code(400).send({ error: 'yeni sürüm anahtarlar tüm üyeleri kapsamalı' });
    if (!body.wrapped_keys!.every((w) => w.signer_id === req.user.id && typeof w.signature === 'string' && w.signature.length > 0)) return reply.code(400).send({ error: 'imzalı anahtar gerekli' });
    const pqMap = body.pq_ciphertexts ? gdmPqMap(body.pq_ciphertexts, members) : undefined;
    const won = db.transaction(() => {
      const live = db.prepare('SELECT key_version FROM gdm_channels WHERE id = ?').get(id) as { key_version: number };
      if (!db.prepare('SELECT 1 FROM gdm_rotation_pending WHERE channel_id = ?').get(id) || live.key_version !== gdm.key_version) return false;
      db.prepare('UPDATE gdm_channels SET key_version = ? WHERE id = ?').run(body.key_version, id);
      for (const w of body.wrapped_keys!) db.prepare('INSERT INTO gdm_keys(channel_id, user_id, key_version, wrapped_key, signer_id, signature) VALUES (?, ?, ?, ?, ?, ?)').run(id, w.user_id, body.key_version!, w.wrapped_key, w.signer_id, w.signature);
      db.prepare('DELETE FROM gdm_rotation_pending WHERE channel_id = ?').run(id);
      return true;
    })();
    if (!won) return reply.code(409).send({ error: 'rotasyon zaten gönderildi' });
    for (const m of members) hub.sendToUser(m, { type: 'gdm:updated', channel_id: id, ...(pqMap ? { pq_ciphertexts: pqMap } : {}) });
    return reply.code(204).send();
  });

  app.get('/gdms/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string };
    const gdm = getGdm(id, req.user.id);
    if (!gdm) return reply.code(404).send({ error: 'grup bulunamadı' });
    const q = req.query as { before?: string; limit?: string };
    const before = q.before && /^\d+$/.test(q.before) ? Number(q.before) : Number.MAX_SAFE_INTEGER;
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 100);
    const rows = db
      .prepare(
        `SELECT m.id, m.channel_id, CASE WHEN m.sender_id = '__sealed__' THEN NULL ELSE m.sender_id END AS sender_id, u.nick, m.key_version, m.nonce, m.ciphertext, m.sent_at, m.client_id, m.sent_at_client, m.deleted, m.reply_to, m.expires_at, m.edited_at, CASE WHEN m.sender_id = '__sealed__' THEN NULL ELSE ru.nick END AS reply_nick
         FROM gdm_messages m
         LEFT JOIN users u ON u.id = NULLIF(m.sender_id, '__sealed__')
         LEFT JOIN gdm_messages r ON r.id = m.reply_to
         LEFT JOIN users ru ON ru.id = NULLIF(r.sender_id, '__sealed__')
         WHERE m.channel_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?`,
      )
      .all(id, before, limit) as { id: number }[];
    const rx = reactionsFor('gdm', rows.map((m) => m.id), req.user.id);
    const messages = rows.reverse().map((m) => ({ ...m, reactions: rx.get(m.id) ?? [] }));
    return { messages, has_more: rows.length === limit };
  });

  app.post(
    '/gdms/:id/messages',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const gdm = getGdm(id, req.user.id);
      if (!gdm) return reply.code(404).send({ error: 'grup bulunamadı' });
      if (db.prepare('SELECT 1 FROM gdm_rotation_pending WHERE channel_id=?').get(id)) return reply.code(409).send({error:'grup anahtarı yenilenmeli'});
      const body = (req.body ?? {}) as {
        key_version?: number;
        nonce?: string;
        ciphertext?: string;
        client_id?: string;
        sent_at_client?: number;
        reply_to?: number;
        /** kaybolan mesaj TTL'i — null/absent = kapalı; sunucu metadata'sı (AAD dışı) */
        expires_at?: number | null;
        /** dosya eki: istemci üretimi uuid — `file` parçasıyla birlikte zorunlu */
        attachment_id?: string;
        sealed_sender?: boolean;
        capability?: string;
      };
      // multipart alanları dize gelir — sayısal mesaj alanlarını tiple
      coerceMultipartFields(body as Record<string, unknown>);
      // dosya eki varsa (multipart `file` parçası) attachment_id de şart
      const attachment = attachedFileOf(body as Record<string, unknown>);
      const attachmentOk =
        attachment === null ||
        (typeof body.attachment_id === 'string' && ATTACHMENT_ID_RE.test(body.attachment_id));
      if (attachment && attachment.length > maxAttachmentBytes) {
        return reply.code(413).send({ error: `dosya çok büyük (max ${config.maxAttachmentMb}MB)` });
      }
      // kota denetimi — insert'ten önce, transaction dışında (hızlı red;
      // yüklenen bayt zaten geldi, dosya-başı tavan busboy'da ayrıca korunur)
      if (attachment) {
        const quotaErr = assertAttachmentAllowed(req.user.id, attachment.length);
        if (quotaErr) return reply.code(413).send({ error: quotaErr });
      }
      const nonceOk =
        typeof body.nonce === 'string' && body.nonce.length === 32 && B64_RE.test(body.nonce);
      const ctOk =
        typeof body.ciphertext === 'string' &&
        body.ciphertext.length >= 16 &&
        body.ciphertext.length <= 87_484 &&
        B64_RE.test(body.ciphertext);
      if (!Number.isInteger(body.key_version) || body.key_version !== gdm.key_version || !nonceOk || !ctOk || !attachmentOk) {
        return reply.code(400).send({ error: 'geçersiz mesaj verisi' });
      }
      // sender must hold the current key (leaver without rekey is gone from keys)
      const hasKey = db
        .prepare('SELECT 1 FROM gdm_keys WHERE channel_id = ? AND user_id = ? AND key_version = ?')
        .get(id, req.user.id, gdm.key_version);
      if (!hasKey) return reply.code(403).send({ error: 'anahtarın yok' });
      const hasBinding = body.client_id !== undefined || body.sent_at_client !== undefined;
      if (hasBinding && !validBinding(body.client_id, body.sent_at_client)) {
        return reply.code(400).send({ error: 'geçersiz mesaj verisi' });
      }
      const now = Date.now();
      const sealedSender = isSealedSender(body.sealed_sender);
      if (sealedSender && (typeof body.capability !== 'string' || !CAPABILITY_RE.test(body.capability))) return reply.code(400).send({ error: 'geçersiz mesaj verisi' });
      const senderId = req.user.id;
      // kaybolan mesajlar: null = kapalı; süresi geçmiş veya tavan üstü reddedilir
      const expiresAt = parseExpiresAt(body.expires_at, now);
      if (expiresAt === undefined) {
        return reply.code(400).send({ error: 'geçersiz mesaj verisi' });
      }
      // cevap hedefi aynı grupta olmalı — id tablolar arasında çakışabildiği
      // için grup dışından gelen id reddedilir (tombstone hedef olabilir)
      let replyTo: number | null = null;
      let replyNick: string | null = null;
      if (body.reply_to !== undefined) {
        const rt = body.reply_to;
        if (!Number.isInteger(rt)) {
          return reply.code(400).send({ error: 'geçersiz cevap hedefi' });
        }
        const target = db
          .prepare(
            `SELECT u.nick FROM gdm_messages m LEFT JOIN users u ON u.id = NULLIF(m.sender_id, '__sealed__') WHERE m.id = ? AND m.channel_id = ?`,
          )
          .get(rt, id) as { nick: string } | undefined;
        if (!target) return reply.code(400).send({ error: 'geçersiz cevap hedefi' });
        replyTo = rt;
        replyNick = target.nick;
      }
      const clientId = hasBinding ? body.client_id ?? null : null;
      const sentAtClient = hasBinding ? body.sent_at_client ?? null : null;
      const msgInsert = db.prepare(
        'INSERT INTO gdm_messages(channel_id, sender_id, key_version, nonce, ciphertext, sent_at, client_id, sent_at_client, reply_to, expires_at, capability) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      // dosya eki varsa mesaj satırı + attachments satırı tek işlemde açılır
      const insertWithAttachment = db.transaction((): number => {
        const info = msgInsert.run(id, senderId, body.key_version, body.nonce, body.ciphertext, now, clientId, sentAtClient, replyTo, expiresAt, body.capability ?? null);
        attachInsert.run(body.attachment_id, 'gdm', id, Number(info.lastInsertRowid), req.user.id, attachment!.length, now, attachment);
        return Number(info.lastInsertRowid);
      });
      const message = {
        id: attachment ? insertWithAttachment() : Number(msgInsert.run(id, senderId, body.key_version, body.nonce, body.ciphertext, now, clientId, sentAtClient, replyTo, expiresAt, body.capability ?? null).lastInsertRowid),
        channel_id: id,
        sender_id: req.user.id,
        nick: req.user.nick,
        key_version: body.key_version,
        nonce: body.nonce,
        ciphertext: body.ciphertext,
        sent_at: now,
        client_id: clientId,
        sent_at_client: sentAtClient,
        reply_to: replyTo,
        reply_nick: replyNick,
        expires_at: expiresAt,
        reactions: [],
      };
      // canlı dağıtım: süresi çoktan geçmiş bir mesaj frame olarak dağıtılmaz
      // (validation normalde bunu engeller — savunma derinliği)
      if (!isExpired(expiresAt, Date.now())) {
        hub.sendToUsers(gdmMemberIds(id), { type: 'gdm:message', message });
      }
      return reply.code(201).send({ id: message.id, sent_at: now });
    },
  );
}
