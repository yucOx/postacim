import type { FastifyInstance } from 'fastify';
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
import { areFriends, findDmByPair, getDm, isBlocked, newDmChannelId } from '../lib/social.js';
import { clientChannelId } from '../lib/keysig.js';
import { reactionsFor } from '../lib/reactions.js';
import { isExpired, parseExpiresAt } from '../lib/ttl.js';
import { hub } from '../ws/hub.js';
import { mintVoiceToken } from '../livekit.js';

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

export function dmsPayload(userId: string): {
  id: string;
  peer: { id: string; nick: string };
  key_version: number;
  my_wrapped_key: string | null; signer_id?: string | null; signature?: string | null;
  last_message_at: number | null;
  rotation_pending?: boolean;
  approval_by?: string;
}[] {
  const rows = db
    .prepare(
      `SELECT d.id, d.key_version,
        (CASE WHEN d.user_a = ? THEN d.user_b ELSE d.user_a END) AS peer_id,
        u.nick AS peer_nick,
        (SELECT MAX(sent_at) FROM dm_messages m WHERE m.channel_id = d.id) AS last_at
       FROM dm_channels d
       JOIN users u ON u.id = (CASE WHEN d.user_a = ? THEN d.user_b ELSE d.user_a END)
       WHERE d.user_a = ? OR d.user_b = ?
       ORDER BY last_at DESC, d.created_at DESC`,
    )
    .all(userId, userId, userId, userId) as {
    id: string;
    key_version: number;
    peer_id: string;
    peer_nick: string;
    last_at: number | null;
  }[];
  const keys = db
    .prepare(
      `SELECT k.channel_id, k.wrapped_key, k.signer_id, k.signature FROM dm_keys k
       JOIN dm_channels d ON d.id = k.channel_id
       WHERE k.user_id = ? AND k.key_version = d.key_version`,
    )
    .all(userId) as { channel_id: string; wrapped_key: string; signer_id: string | null; signature: string | null }[];
  const keyByDm = new Map(keys.map((k) => [k.channel_id, k]));
  return rows.map((r) => ({
    id: r.id,
    peer: { id: r.peer_id, nick: r.peer_nick },
    key_version: r.key_version,
    my_wrapped_key: keyByDm.get(r.id)?.wrapped_key ?? null, signer_id: keyByDm.get(r.id)?.signer_id ?? null, signature: keyByDm.get(r.id)?.signature ?? null,
    last_message_at: r.last_at,
    approval_by: (db.prepare('SELECT rotated_user_id FROM dm_rotation_pending WHERE channel_id=? AND key_version<?').get(r.id,r.key_version) as {rotated_user_id:string}|undefined)?.rotated_user_id,
    rotation_pending: !!db.prepare('SELECT 1 FROM dm_rotation_pending WHERE channel_id = ? AND key_version = ?').get(r.id, r.key_version),
  }));
}

export async function dmRoutes(app: FastifyInstance): Promise<void> {
  // Open (or get) a DM. Idempotent: existing pair returns without touching keys.
  app.post('/dms', async (req, reply) => {
    const body = (req.body ?? {}) as {
      channel_id?: string;
      user_id?: string;
      wrapped_keys?: { user_id: string; wrapped_key: string; signer_id?: string; signature?: string }[];
    };
    const peerId = body.user_id;
    if (!peerId || !db.prepare('SELECT 1 FROM users WHERE id = ?').get(peerId)) {
      return reply.code(404).send({ error: 'kullanıcı bulunamadı' });
    }
    if (peerId === req.user.id) return reply.code(400).send({ error: 'kendine DM olmaz' });
    // engelli çift arasında DM açılamaz (tek yönlü kayıt, çift yönlü denetim)
    if (isBlocked(req.user.id, peerId)) {
      return reply.code(403).send({ error: 'engelli kullanıcıyla DM açılamaz' });
    }
    if (!areFriends(req.user.id, peerId)) {
      return reply.code(403).send({ error: 'sadece arkadaşlarına mesaj atabilirsin' });
    }
    const existing = findDmByPair(req.user.id, peerId);
    if (existing) return { channel: { id: existing.id, existing: true } };

    const wrapped = body.wrapped_keys;
    if (Array.isArray(wrapped) && wrapped.some((w) => w.signer_id != null && !validSigner(w, req.user.id, new Set([req.user.id, peerId])))) return reply.code(403).send({ error: 'geçersiz imzalayan' });
    if (
      !Array.isArray(wrapped) ||
      !wrapped.every(
        (w) => [req.user.id, peerId].includes(w.user_id) && validWrapped(w.wrapped_key),
      ) ||
      new Set(wrapped.map((w) => w.user_id)).size < 2 || wrapped.some((w) => !validSigner(w, req.user.id, new Set([req.user.id, peerId])))
    ) {
      return reply.code(400).send({ error: 'sarılı anahtarlar iki tarafı kapsamalı' });
    }
    const requestedId = clientChannelId(body.channel_id, 'dm_');
    if (requestedId === null) return reply.code(400).send({ error: 'geçersiz istek' });
    if (requestedId && db.prepare('SELECT 1 FROM dm_channels WHERE id = ?').get(requestedId)) {
      return reply.code(409).send({ error: 'kanal kimliği kullanımda' });
    }
    const id = requestedId ?? newDmChannelId();
    const [a, b] = req.user.id < peerId ? [req.user.id, peerId] : [peerId, req.user.id];
    const tx = db.transaction(() => {
      db.prepare(
        'INSERT INTO dm_channels(id, user_a, user_b, key_version, created_at) VALUES (?, ?, ?, 1, ?)',
      ).run(id, a, b, Date.now());
      for (const w of wrapped) {
        db.prepare(
          'INSERT INTO dm_keys(channel_id, user_id, key_version, wrapped_key, signer_id, signature) VALUES (?, ?, 1, ?, ?, ?)',
        ).run(id, w.user_id, w.wrapped_key, w.signer_id ?? null, w.signature ?? null);
      }
    });
    tx();
    hub.sendToUser(peerId, {
      type: 'dm:new',
      channel_id: id,
      from: { id: req.user.id, nick: req.user.nick },
    });
    return reply.code(201).send({ channel: { id, existing: false } });
  });

  app.get('/dms', async (req) => ({ dms: dmsPayload(req.user.id) }));

  app.post('/dms/:id/approve', async (req,reply)=>{
    const {id}=req.params as {id:string};
    const dm=getDm(id,req.user.id);
    if (!dm) return reply.code(403).send({error:'üye değilsin'});
    if ((req.body as {key_version?:number})?.key_version!==dm.key_version ||
      !db.prepare('DELETE FROM dm_rotation_pending WHERE channel_id=? AND key_version<? AND rotated_user_id<>?').run(id,dm.key_version,req.user.id).changes)
      return reply.code(409).send({error:'onay beklenmiyor'});
    hub.sendToUsers([dm.user_a,dm.user_b],{type:'dm:updated',channel_id:id});
    return reply.code(204).send();
  });

  app.post('/dms/:id/rotate', async (req, reply) => {
    const { id } = req.params as { id: string };
    const dm = getDm(id, req.user.id);
    if (!dm) return reply.code(403).send({ error: 'üye değilsin' });
    const body = (req.body ?? {}) as {
      key_version?: number;
      wrapped_keys?: { user_id: string; wrapped_key: string; signer_id?: string; signature?: string }[];
    };
    const members = [dm.user_a, dm.user_b];
    const pending = db.prepare('SELECT key_version FROM dm_rotation_pending WHERE channel_id = ?').get(id) as { key_version: number } | undefined;
    if (!pending) return reply.code(409).send({ error: 'rotasyon zaten tamamlandı' });
    const wrapped = body.wrapped_keys;
    if (
      body.key_version !== dm.key_version + 1 ||
      pending.key_version !== dm.key_version ||
      !Array.isArray(wrapped) ||
      wrapped.length !== 2 ||
      new Set(wrapped.map((w) => w.user_id)).size !== 2 ||
      !members.every((u) => wrapped.some((w) => w.user_id === u && validWrapped(w.wrapped_key)))
    ) {
      return reply.code(400).send({ error: 'yeni sürüm anahtarlar iki tarafı kapsamalı' });
    }
    if (!wrapped.every((w) => w.signer_id === req.user.id && typeof w.signature === 'string' && w.signature.length > 0)) {
      return reply.code(400).send({ error: 'imzalı anahtar gerekli' });
    }
    const won = db.transaction(() => {
      const live = db.prepare('SELECT key_version FROM dm_channels WHERE id = ?').get(id) as { key_version: number };
      if (!db.prepare('SELECT 1 FROM dm_rotation_pending WHERE channel_id = ?').get(id) || live.key_version !== dm.key_version) return false;
      db.prepare('UPDATE dm_channels SET key_version = ? WHERE id = ?').run(body.key_version, id);
      for (const w of wrapped) {
        db.prepare('INSERT INTO dm_keys(channel_id, user_id, key_version, wrapped_key, signer_id, signature) VALUES (?, ?, ?, ?, ?, ?)').run(id, w.user_id, body.key_version!, w.wrapped_key, w.signer_id, w.signature);
      }
      // Keep the previous version as a send lock until the peer approves.
      return true;
    })();
    if (!won) return reply.code(409).send({ error: 'rotasyon zaten gönderildi' });
    hub.sendToUsers(members, { type: 'dm:updated', channel_id: id });
    return reply.code(204).send();
  });

  app.get('/dms/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string };
    const dm = getDm(id, req.user.id);
    if (!dm) return reply.code(404).send({ error: 'DM bulunamadı' });
    const q = req.query as { before?: string; limit?: string };
    const before = q.before && /^\d+$/.test(q.before) ? Number(q.before) : Number.MAX_SAFE_INTEGER;
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 100);
    const rows = db
      .prepare(
        `SELECT m.id, m.channel_id, CASE WHEN m.sender_id = '__sealed__' THEN NULL ELSE m.sender_id END AS sender_id, u.nick, m.key_version, m.nonce, m.ciphertext, m.sent_at, m.client_id, m.sent_at_client, m.deleted, m.reply_to, m.expires_at, m.edited_at, CASE WHEN m.sender_id = '__sealed__' THEN NULL ELSE ru.nick END AS reply_nick
         FROM dm_messages m
         LEFT JOIN users u ON u.id = NULLIF(m.sender_id, '__sealed__')
         LEFT JOIN dm_messages r ON r.id = m.reply_to
         LEFT JOIN users ru ON ru.id = NULLIF(r.sender_id, '__sealed__')
         WHERE m.channel_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?`,
      )
      .all(id, before, limit) as { id: number }[];
    const rx = reactionsFor('dm', rows.map((m) => m.id), req.user.id);
    const messages = rows.reverse().map((m) => ({ ...m, reactions: rx.get(m.id) ?? [] }));
    return { messages, has_more: rows.length === limit };
  });

  app.post(
    '/dms/:id/messages',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const dm = getDm(id, req.user.id);
      if (!dm) return reply.code(404).send({ error: 'DM bulunamadı' });
      // engelleme mevcut DM'i de kilitler — iki yön de yazamaz (geçmiş okunur
      // kalır). Blok arkadaşlığı da düşürdüğü için bu denetim arkadaşlık
      // denetiminden önce olmalı; yoksa bloklu kullanıcı yanıltıcı "artık
      // arkadaş değilsiniz" hata mesajı alır.
      if (isBlocked(dm.user_a, dm.user_b)) {
        return reply.code(403).send({ error: 'engelleme nedeniyle yazışma kapalı' });
      }
      if (db.prepare('SELECT 1 FROM dm_rotation_pending WHERE channel_id = ?').get(id)) {
        return reply.code(409).send({ error: 'DM anahtarı yenilenmeli' });
      }
      if (!areFriends(dm.user_a, dm.user_b)) {
        return reply.code(403).send({ error: 'artık arkadaş değilsiniz' });
      }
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
      if (!Number.isInteger(body.key_version) || body.key_version !== dm.key_version || !nonceOk || !ctOk || !attachmentOk) {
        return reply.code(400).send({ error: 'geçersiz mesaj verisi' });
      }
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
      // cevap hedefi aynı DM'de olmalı — id tablolar arasında çakışabildiği
      // için DM dışından gelen id reddedilir (tombstone hedef olabilir)
      let replyTo: number | null = null;
      let replyNick: string | null = null;
      if (body.reply_to !== undefined) {
        const rt = body.reply_to;
        if (!Number.isInteger(rt)) {
          return reply.code(400).send({ error: 'geçersiz cevap hedefi' });
        }
        const target = db
          .prepare(
            `SELECT u.nick FROM dm_messages m LEFT JOIN users u ON u.id = NULLIF(m.sender_id, '__sealed__') WHERE m.id = ? AND m.channel_id = ?`,
          )
          .get(rt, id) as { nick: string } | undefined;
        if (!target) return reply.code(400).send({ error: 'geçersiz cevap hedefi' });
        replyTo = rt;
        replyNick = target.nick;
      }
      const clientId = hasBinding ? body.client_id ?? null : null;
      const sentAtClient = hasBinding ? body.sent_at_client ?? null : null;
      const msgInsert = db.prepare(
        'INSERT INTO dm_messages(channel_id, sender_id, key_version, nonce, ciphertext, sent_at, client_id, sent_at_client, reply_to, expires_at, capability) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      // dosya eki varsa mesaj satırı + attachments satırı tek işlemde açılır
      const insertWithAttachment = db.transaction((): number => {
        const info = msgInsert.run(id, senderId, body.key_version, body.nonce, body.ciphertext, now, clientId, sentAtClient, replyTo, expiresAt, body.capability ?? null);
        attachInsert.run(body.attachment_id, 'dm', id, Number(info.lastInsertRowid), req.user.id, attachment!.length, now, attachment);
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
        hub.sendToUsers([dm.user_a, dm.user_b], { type: 'dm:message', message });
      }
      return reply.code(201).send({ id: message.id, sent_at: now });
    },
  );

  app.post('/dms/:id/my-key', async (req, reply) => {
    const { id } = req.params as { id: string };
    const dm = getDm(id, req.user.id);
    if (!dm) return reply.code(404).send({ error: 'DM bulunamadı' });
    const row = db
      .prepare(
        'SELECT key_version, wrapped_key, signer_id, signature FROM dm_keys WHERE channel_id = ? AND user_id = ? AND key_version = ?',
      )
      .get(id, req.user.id, dm.key_version) as { key_version: number; wrapped_key: string } | undefined;
    if (!row) return reply.code(404).send({ error: 'anahtarın yok' });
    return row;
  });

  app.post('/dms/:id/call-token', async (req, reply) => {
    if (config.torOnly) return reply.code(403).send({ error: 'Tor gizlilik modunda arama desteklenmez' });
    const { id } = req.params as { id: string };
    const dm = getDm(id, req.user.id);
    if (!dm) return reply.code(404).send({ error: 'DM bulunamadı' });
    if (!areFriends(dm.user_a, dm.user_b)) {
      return reply.code(403).send({ error: 'artık arkadaş değilsiniz' });
    }
    const hasKey = db
      .prepare('SELECT 1 FROM dm_keys WHERE channel_id = ? AND user_id = ? AND key_version = ?')
      .get(id, req.user.id, dm.key_version);
    if (!hasKey) return reply.code(403).send({ error: 'anahtarın yok' });
    const token = await mintVoiceToken(req.user, id);
    return { url: config.livekitUrl, token };
  });
}
