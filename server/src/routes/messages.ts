import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { db } from '../db.js';
import { getChannel, memberRole } from '../lib/access.js';
import {
  assertAttachmentAllowed,
  ATTACHMENT_ID_RE,
  attachInsert,
  attachedFileOf,
  coerceMultipartFields,
  maxAttachmentBytes,
} from '../lib/attachments.js';
import { reactionsFor } from '../lib/reactions.js';
import { isExpired, parseExpiresAt } from '../lib/ttl.js';
import { hub } from '../ws/hub.js';

interface PostBody {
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
}

const SEALED_SENDER_PLACEHOLDER = '__sealed__';
const isSealedSender = (value: unknown): boolean => value === true || value === 'true' || value === 1 || value === '1';
const CAPABILITY_RE = /^[A-Za-z0-9+/]{43}=$/;

const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
// 64 KiB decoded → ~87.5k base64 chars
const MAX_CIPHERTEXT_B64 = 87_484;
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

export async function messageRoutes(app: FastifyInstance): Promise<void> {
  app.get('/channels/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string };
    const channel = getChannel(id);
    if (!channel) return reply.code(404).send({ error: 'kanal bulunamadı' });
    if (!memberRole(channel.community_id, req.user.id)) {
      return reply.code(403).send({ error: 'üye değilsin' });
    }
    const q = req.query as { before?: string; limit?: string };
    const before = q.before && /^\d+$/.test(q.before) ? Number(q.before) : Number.MAX_SAFE_INTEGER;
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 100);
    const rows = db
      .prepare(
        `SELECT m.id, m.channel_id, CASE WHEN m.sender_id = '__sealed__' THEN NULL ELSE m.sender_id END AS sender_id, u.nick, m.key_version, m.nonce, m.ciphertext, m.sent_at, m.client_id, m.sent_at_client, m.deleted, m.reply_to, m.expires_at, m.edited_at, CASE WHEN m.sender_id = '__sealed__' THEN NULL ELSE ru.nick END AS reply_nick
         FROM messages m
         LEFT JOIN users u ON u.id = NULLIF(m.sender_id, '__sealed__')
         LEFT JOIN messages r ON r.id = m.reply_to
         LEFT JOIN users ru ON ru.id = NULLIF(r.sender_id, '__sealed__')
         WHERE m.channel_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?`,
      )
      .all(id, before, limit) as { id: number }[];
    const rx = reactionsFor('channel', rows.map((m) => m.id), req.user.id);
    const messages = rows.reverse().map((m) => ({ ...m, reactions: rx.get(m.id) ?? [] }));
    const hasMore = rows.length === limit;
    return { messages, has_more: hasMore };
  });

  app.post(
    '/channels/:id/messages',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const channel = getChannel(id);
      if (!channel) return reply.code(404).send({ error: 'kanal bulunamadı' });
      if (!memberRole(channel.community_id, req.user.id)) {
        return reply.code(403).send({ error: 'üye değilsin' });
      }
      // frozen after a member removal until staff rotate — the removed user
      // still holds the raw key, so new ciphertext must not appear under it
      if (channel.needs_rekey) {
        return reply.code(409).send({ error: 'kanal yeniden anahtarlanmalı — sahip/admin anahtarı yenilesin' });
      }
      const body = req.body as PostBody;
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
      const nonceOk = typeof body?.nonce === 'string' && body.nonce.length === 32 && B64_RE.test(body.nonce);
      const ctOk =
        typeof body?.ciphertext === 'string' &&
        body.ciphertext.length >= 16 &&
        body.ciphertext.length <= MAX_CIPHERTEXT_B64 &&
        B64_RE.test(body.ciphertext);
      if (!Number.isInteger(body?.key_version) || (body.key_version as number) < 1 || !nonceOk || !ctOk || !attachmentOk) {
        return reply.code(400).send({ error: 'geçersiz mesaj verisi' });
      }
      // stale epoch → client refetches the rotated key and re-encrypts
      if (body.key_version !== channel.key_version) {
        return reply.code(409).send({ error: 'anahtar sürümü eski' });
      }
      const hasBinding = body.client_id !== undefined || body.sent_at_client !== undefined;
      if (hasBinding && !validBinding(body.client_id, body.sent_at_client)) {
        return reply.code(400).send({ error: 'geçersiz mesaj verisi' });
      }
      const now = Date.now();
      const sealedSender = isSealedSender(body.sealed_sender);
      if (sealedSender && (typeof body.capability !== 'string' || !CAPABILITY_RE.test(body.capability))) return reply.code(400).send({ error: 'geçersiz mesaj verisi' });
      const senderId = sealedSender ? SEALED_SENDER_PLACEHOLDER : req.user.id;
      // kaybolan mesajlar: null = kapalı; süresi geçmiş veya tavan üstü reddedilir
      const expiresAt = parseExpiresAt(body.expires_at, now);
      if (expiresAt === undefined) {
        return reply.code(400).send({ error: 'geçersiz mesaj verisi' });
      }
      // cevap hedefi aynı kanalda olmalı — id tablolar arasında çakışabildiği
      // için kanal dışından gelen id reddedilir (tombstone hedef olabilir,
      // sorun değil)
      let replyTo: number | null = null;
      let replyNick: string | null = null;
      if (body.reply_to !== undefined) {
        const rt = body.reply_to;
        if (!Number.isInteger(rt)) {
          return reply.code(400).send({ error: 'geçersiz cevap hedefi' });
        }
        const target = db
          .prepare(
            `SELECT u.nick FROM messages m LEFT JOIN users u ON u.id = NULLIF(m.sender_id, '__sealed__') WHERE m.id = ? AND m.channel_id = ?`,
          )
          .get(rt, id) as { nick: string } | undefined;
        if (!target) return reply.code(400).send({ error: 'geçersiz cevap hedefi' });
        replyTo = rt;
        replyNick = target.nick;
      }
      const clientId = hasBinding ? body.client_id ?? null : null;
      const sentAtClient = hasBinding ? body.sent_at_client ?? null : null;
      const msgInsert = db.prepare(
        'INSERT INTO messages(channel_id, sender_id, key_version, nonce, ciphertext, sent_at, client_id, sent_at_client, reply_to, expires_at, capability) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      // dosya eki varsa mesaj satırı + attachments satırı tek işlemde açılır
      // (yarım çift kalmasın); blob şifreli — sunucu yalnız boyutu taşır
      const insertWithAttachment = db.transaction((): number => {
        const info = msgInsert.run(id, senderId, body.key_version, body.nonce, body.ciphertext, now, clientId, sentAtClient, replyTo, expiresAt, body.capability ?? null);
        attachInsert.run(body.attachment_id, 'ch', id, Number(info.lastInsertRowid), req.user.id, attachment!.length, now, attachment);
        return Number(info.lastInsertRowid);
      });
      const message = {
        id: attachment ? insertWithAttachment() : Number(msgInsert.run(id, senderId, body.key_version, body.nonce, body.ciphertext, now, clientId, sentAtClient, replyTo, expiresAt, body.capability ?? null).lastInsertRowid),
        channel_id: id,
        sender_id: sealedSender ? null : req.user.id,
        nick: sealedSender ? null : req.user.nick,
        key_version: body.key_version,
        nonce: body.nonce,
        ciphertext: body.ciphertext,
        sent_at: now,
        client_id: clientId,
        sent_at_client: sentAtClient,
        reply_to: replyTo,
        reply_nick: sealedSender ? null : replyNick,
        expires_at: expiresAt,
        reactions: [],
      };
      // canlı dağıtım: süresi çoktan geçmiş bir mesaj frame olarak dağıtılmaz
      // (validation normalde bunu engeller — savunma derinliği)
      if (!isExpired(expiresAt, Date.now())) {
        hub.broadcast(channel.community_id, { type: 'message:new', channel_id: id, message });
      }
      return reply.code(201).send({ id: message.id, sent_at: now });
    },
  );
}
