import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import { getChannel, memberRole } from '../lib/access.js';
import { getDm } from '../lib/social.js';
import { getGdm, gdmMemberIds } from './gdms.js';
import { isBlocked } from '../lib/social.js';
import { hub } from '../ws/hub.js';

// Prepared once per table — no string-built SQL on the request path.
const msgRow = db.prepare('SELECT sender_id, capability, deleted FROM messages WHERE id = ? AND channel_id = ?');
const dmRow = db.prepare('SELECT sender_id, capability, deleted FROM dm_messages WHERE id = ? AND channel_id = ?');
const gdmRow = db.prepare('SELECT sender_id, capability, deleted FROM gdm_messages WHERE id = ? AND channel_id = ?');

// Düzenleme: satır yerinde kalır (id/sent_at/reply_to/expires_at dokunulmaz),
// yalnızca içerik kolonları yenisiyle değişir + edited_at damgalanır. AAD
// bağının (client_id + sent_at_client) de yenilenmesi şart — eski ciphertext'in
// eski AAD'i yeni blob'la asla açılmaz.
const msgEdit = db.prepare(
  'UPDATE messages SET key_version = ?, nonce = ?, ciphertext = ?, client_id = ?, sent_at_client = ?, edited_at = ? WHERE id = ? AND channel_id = ?',
);
const dmEdit = db.prepare(
  'UPDATE dm_messages SET key_version = ?, nonce = ?, ciphertext = ?, client_id = ?, sent_at_client = ?, edited_at = ? WHERE id = ? AND channel_id = ?',
);
const gdmEdit = db.prepare(
  'UPDATE gdm_messages SET key_version = ?, nonce = ?, ciphertext = ?, client_id = ?, sent_at_client = ?, edited_at = ? WHERE id = ? AND channel_id = ?',
);

// WS olayı tam satırı taşır (message:new deseni) — alıcılar çözüp yerel
// kopyalarını değiştirir. Tepkiler bilinçli olarak yok: "me" bayrağı
// alıcıya özeldir, istemci elindeki tepkileri korur.
const msgFull = db.prepare(
  `SELECT m.id, m.channel_id, CASE WHEN m.sender_id = '__sealed__' THEN NULL ELSE m.sender_id END AS sender_id, u.nick, m.key_version, m.nonce, m.ciphertext, m.sent_at, m.client_id, m.sent_at_client, m.deleted, m.reply_to, m.expires_at, m.edited_at, CASE WHEN m.sender_id = '__sealed__' THEN NULL ELSE ru.nick END AS reply_nick
   FROM messages m
   LEFT JOIN users u ON u.id = NULLIF(m.sender_id, '__sealed__')
   LEFT JOIN messages r ON r.id = m.reply_to
   LEFT JOIN users ru ON ru.id = NULLIF(r.sender_id, '__sealed__')
   WHERE m.id = ? AND m.channel_id = ?`,
);
const dmFull = db.prepare(
  `SELECT m.id, m.channel_id, CASE WHEN m.sender_id = '__sealed__' THEN NULL ELSE m.sender_id END AS sender_id, u.nick, m.key_version, m.nonce, m.ciphertext, m.sent_at, m.client_id, m.sent_at_client, m.deleted, m.reply_to, m.expires_at, m.edited_at, CASE WHEN m.sender_id = '__sealed__' THEN NULL ELSE ru.nick END AS reply_nick
   FROM dm_messages m
   LEFT JOIN users u ON u.id = NULLIF(m.sender_id, '__sealed__')
   LEFT JOIN dm_messages r ON r.id = m.reply_to
   LEFT JOIN users ru ON ru.id = NULLIF(r.sender_id, '__sealed__')
   WHERE m.id = ? AND m.channel_id = ?`,
);
const gdmFull = db.prepare(
  `SELECT m.id, m.channel_id, CASE WHEN m.sender_id = '__sealed__' THEN NULL ELSE m.sender_id END AS sender_id, u.nick, m.key_version, m.nonce, m.ciphertext, m.sent_at, m.client_id, m.sent_at_client, m.deleted, m.reply_to, m.expires_at, m.edited_at, CASE WHEN m.sender_id = '__sealed__' THEN NULL ELSE ru.nick END AS reply_nick
   FROM gdm_messages m
   LEFT JOIN users u ON u.id = NULLIF(m.sender_id, '__sealed__')
   LEFT JOIN gdm_messages r ON r.id = m.reply_to
   LEFT JOIN users ru ON ru.id = NULLIF(r.sender_id, '__sealed__')
   WHERE m.id = ? AND m.channel_id = ?`,
);

interface EditParams {
  scope: string;
  channelId: string;
  messageId: string;
}

interface EditBody {
  key_version?: number;
  nonce?: string;
  ciphertext?: string;
  client_id?: string;
  sent_at_client?: number;
  capability?: string;
}

const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_CIPHERTEXT_B64 = 87_484;
// POST /messages ile aynı replay-bağlama kuralı: ya ikisi de ya hiçbiri
const CLIENT_ID_RE = /^[0-9a-f-]{36}$/;
const SENT_AT_CLIENT_MAX = 4_102_444_800_000; // 2100-01-01
const validBinding = (clientId: unknown, sentAtClient: unknown): boolean =>
  typeof clientId === 'string' &&
  CLIENT_ID_RE.test(clientId) &&
  typeof sentAtClient === 'number' &&
  Number.isInteger(sentAtClient) &&
  sentAtClient >= 0 &&
  sentAtClient <= SENT_AT_CLIENT_MAX;
const CAPABILITY_RE = /^[A-Za-z0-9+/]{43}=$/;
const canEdit = (row: { sender_id: string; capability?: string | null }, uid: string, capability?: unknown): boolean =>
  row.sender_id === '__sealed__'
    ? typeof capability === 'string' && CAPABILITY_RE.test(capability) && capability === row.capability
    : row.sender_id === uid;

export async function messageEditRoutes(app: FastifyInstance): Promise<void> {
  // scope: ch = community channel, dm = 1:1, gdm = group DM.
  // Silmeden farkı: yalnızca GÖNDEREN düzenler (staff/gdm kurucusu bile
  // edemez — içerik gönderenin imzasını taşır) ve silinmiş satır 400.
  app.patch(
    '/messages/:scope/:channelId/:messageId',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { scope, channelId } = req.params as EditParams;
      const rawId = (req.params as EditParams).messageId;
      if (!/^\d+$/.test(rawId)) return reply.code(404).send({ error: 'mesaj bulunamadı' });
      const id = Number(rawId);
      const uid = req.user.id;
      const body = (req.body ?? {}) as EditBody;

      // biçim denetimi POST ile birebir aynı (nonce/ct/key_version + bağlama)
      const nonceOk = typeof body.nonce === 'string' && body.nonce.length === 32 && B64_RE.test(body.nonce);
      const ctOk =
        typeof body.ciphertext === 'string' &&
        body.ciphertext.length >= 16 &&
        body.ciphertext.length <= MAX_CIPHERTEXT_B64 &&
        B64_RE.test(body.ciphertext);
      const formatOk = Number.isInteger(body.key_version) && (body.key_version as number) >= 1 && nonceOk && ctOk;
      const hasBinding = body.client_id !== undefined || body.sent_at_client !== undefined;
      const bindingOk = !hasBinding || validBinding(body.client_id, body.sent_at_client);
      const clientId = hasBinding ? body.client_id ?? null : null;
      const sentAtClient = hasBinding ? body.sent_at_client ?? null : null;
      const editedAt = Date.now();

      if (scope === 'ch') {
        const ch = getChannel(channelId);
        if (!ch) return reply.code(404).send({ error: 'kanal bulunamadı' });
        if (!memberRole(ch.community_id, uid)) {
          return reply.code(403).send({ error: 'üye değilsin' });
        }
        const row = msgRow.get(id, channelId) as { sender_id: string; capability?: string; deleted: number } | undefined;
        if (!row) return reply.code(404).send({ error: 'mesaj bulunamadı' });
        if (!canEdit(row, uid, body.capability)) {
          return reply.code(403).send({ error: 'bu mesajı düzenleme yetkin yok' });
        }
        if (row.deleted) return reply.code(400).send({ error: 'silinmiş mesaj düzenlenemez' });
        if (ch.needs_rekey) {
          return reply.code(409).send({ error: 'kanal yeniden anahtarlanmalı — sahip/admin anahtarı yenilesin' });
        }
        if (!formatOk || !bindingOk) return reply.code(400).send({ error: 'geçersiz mesaj verisi' });
        // bayat epoch → istemci döndürülmüş anahtarı alıp yeniden şifreler
        if (body.key_version !== ch.key_version) {
          return reply.code(409).send({ error: 'anahtar sürümü eski' });
        }
        msgEdit.run(body.key_version, body.nonce, body.ciphertext, clientId, sentAtClient, editedAt, id, channelId);
        const message = msgFull.get(id, channelId);
        hub.broadcast(ch.community_id, { type: 'message:edited', channel_id: channelId, message });
        return { ok: true, edited_at: editedAt };
      }

      if (scope === 'dm') {
        const dm = getDm(channelId, uid);
        if (!dm) return reply.code(404).send({ error: 'DM bulunamadı' });
        if (db.prepare('SELECT 1 FROM dm_rotation_pending WHERE channel_id=?').get(channelId)) return reply.code(409).send({error:'anahtar yenilemesi bekleniyor'});
        if (isBlocked(dm.user_a, dm.user_b)) return reply.code(403).send({ error: 'engelli DM' });
        const row = dmRow.get(id, channelId) as { sender_id: string; capability?: string; deleted: number } | undefined;
        if (!row) return reply.code(404).send({ error: 'mesaj bulunamadı' });
        if (!canEdit(row, uid, body.capability)) {
          return reply.code(403).send({ error: 'bu mesajı düzenleme yetkin yok' });
        }
        if (row.deleted) return reply.code(400).send({ error: 'silinmiş mesaj düzenlenemez' });
        // dm POST gibi: sürüm uyuşmazlığı 400 (dm'de 409 dönüşüm döngüsü yok)
        if (!formatOk || !bindingOk || body.key_version !== dm.key_version) {
          return reply.code(400).send({ error: 'geçersiz mesaj verisi' });
        }
        dmEdit.run(body.key_version, body.nonce, body.ciphertext, clientId, sentAtClient, editedAt, id, channelId);
        const message = dmFull.get(id, channelId);
        hub.sendToUsers([dm.user_a, dm.user_b], { type: 'message:edited', channel_id: channelId, message });
        return { ok: true, edited_at: editedAt };
      }

      if (scope === 'gdm') {
        const gdm = getGdm(channelId, uid);
        if (!gdm) return reply.code(404).send({ error: 'grup bulunamadı' });
        if (db.prepare('SELECT 1 FROM gdm_rotation_pending WHERE channel_id=?').get(channelId)) return reply.code(409).send({error:'anahtar yenilemesi bekleniyor'});
        const row = gdmRow.get(id, channelId) as { sender_id: string; capability?: string; deleted: number } | undefined;
        if (!row) return reply.code(404).send({ error: 'mesaj bulunamadı' });
        // silmeden ayrılan kural: kurucu bile başkasının mesajını düzenleyemez
        if (!canEdit(row, uid, body.capability)) {
          return reply.code(403).send({ error: 'bu mesajı düzenleme yetkin yok' });
        }
        if (row.deleted) return reply.code(400).send({ error: 'silinmiş mesaj düzenlenemez' });
        if (!formatOk || !bindingOk || body.key_version !== gdm.key_version) {
          return reply.code(400).send({ error: 'geçersiz mesaj verisi' });
        }
        // gönderen güncel anahtarı tutmalı (rekey'siz ayrılan üye yolunda)
        const hasKey = db
          .prepare('SELECT 1 FROM gdm_keys WHERE channel_id = ? AND user_id = ? AND key_version = ?')
          .get(channelId, uid, gdm.key_version);
        if (!hasKey) return reply.code(403).send({ error: 'anahtarın yok' });
        gdmEdit.run(body.key_version, body.nonce, body.ciphertext, clientId, sentAtClient, editedAt, id, channelId);
        const message = gdmFull.get(id, channelId);
        hub.sendToUsers(gdmMemberIds(channelId), { type: 'message:edited', channel_id: channelId, message });
        return { ok: true, edited_at: editedAt };
      }

      return reply.code(404).send({ error: 'mesaj bulunamadı' });
    },
  );
}
