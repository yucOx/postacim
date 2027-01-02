import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import { getChannel, isStaff, memberRole } from '../lib/access.js';
import { closeVoiceRoom } from '../livekit.js';
import { hub } from '../ws/hub.js';
import { coveredPqMap, validPqCiphertexts } from '../lib/pq.js';
import { isBlocked } from '../lib/social.js';

interface RotateBody {
  key_version?: number;
  wrapped_keys: { user_id: string; wrapped_key: string; signer_id?: string; signature?: string }[];
  pq_ciphertexts?: Record<string, string>;
}

interface RewrapBody {
  wrapped_keys: { user_id: string; wrapped_key: string; signer_id?: string; signature?: string }[];
}

const validSigner = (w: { signer_id?: unknown; signature?: unknown }, me: string, members: Set<string>): boolean => w.signer_id == null || (w.signer_id === me && members.has(w.signer_id) && typeof w.signature === 'string' && w.signature.length > 0);

const validWrapped = (w: unknown): w is string =>
  typeof w === 'string' && w.length >= 48 && w.length <= 1024 && /^[A-Za-z0-9+/]+={0,2}$/.test(w);

export async function channelRoutes(app: FastifyInstance): Promise<void> {
  // DM recovery after a verified identity-key change. Ciphertext remains
  // unchanged. Only existing sealed rows for current DM epoch are replaced.
  app.post(
    '/channels/:id/wrapped-keys',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const dm = db.prepare('SELECT user_a, user_b, key_version FROM dm_channels WHERE id = ?').get(id) as
        | { user_a: string; user_b: string; key_version: number }
        | undefined;
      if (!dm) return reply.code(404).send({ error: 'DM bulunamadı' });
      const members = new Set([dm.user_a, dm.user_b]);
      if (!members.has(req.user.id)) return reply.code(403).send({ error: 'DM üyesi değilsin' });
      if (isBlocked(dm.user_a, dm.user_b)) return reply.code(403).send({ error: 'engelli DM' });
      const body = req.body as RewrapBody & {key_version?:number};
      if (body?.key_version!==undefined && body.key_version!==dm.key_version) return reply.code(409).send({error:'dönem değişti'});
      const wrapped = body?.wrapped_keys;
      if (Array.isArray(wrapped) && wrapped.some((w) => w.signer_id != null && !validSigner(w, req.user.id, members))) return reply.code(403).send({ error: 'geçersiz imzalayan' });
      if (
        !Array.isArray(wrapped) ||
        wrapped.length === 0 ||
        !wrapped.every((w) => members.has(w?.user_id) && validWrapped(w?.wrapped_key) && validSigner(w, req.user.id, members))
      ) {
        return reply.code(400).send({ error: 'geçersiz DM sarılı anahtarları' });
      }
      const tx = db.transaction(() => {
        for (const w of wrapped) {
          // A member may never replace the peer's active key. Keep this endpoint
          // idempotent for legacy clients, but ignore peer-targeted writes.
          if (w.user_id !== req.user.id) continue;
          const result = db
            .prepare(
              'UPDATE dm_keys SET wrapped_key = ?, signer_id = ?, signature = ? WHERE channel_id = ? AND user_id = ? AND key_version = ?',
            )
            .run(w.wrapped_key, w.signer_id ?? null, w.signature ?? null, id, w.user_id, dm.key_version);
          if (result.changes !== 1) throw new Error('DM anahtar satırı bulunamadı');
        }
      });
      try {
        tx();
      } catch {
        return reply.code(400).send({ error: 'DM anahtar satırı bulunamadı' });
      }
      return reply.code(204).send();
    },
  );

  app.get('/channels/:id/my-key', async (req, reply) => {
    const { id } = req.params as { id: string };
    const channel = getChannel(id);
    if (!channel) return reply.code(404).send({ error: 'kanal bulunamadı' });
    if (!memberRole(channel.community_id, req.user.id)) {
      return reply.code(403).send({ error: 'üye değilsin' });
    }
    const row = db
      .prepare(
        `SELECT key_version, wrapped_key, signer_id, signature FROM wrapped_channel_keys
         WHERE channel_id = ? AND user_id = ? AND key_version = ?`,
      )
      .get(id, req.user.id, channel.key_version) as
      | { key_version: number; wrapped_key: string; signer_id: string | null; signature: string | null }
      | undefined;
    if (!row) return reply.code(404).send({ error: 'anahtarın yok' });
    return row;
  });

  // Rekey after member removal. Old-version wrapped rows for remaining members
  // are kept on purpose: they decrypt pre-rotation history after a reload.
  // Owner OR admin — the kicking admin must be able to finish the rekey even
  // when the owner is offline (the channel stays frozen until then).
  app.post('/channels/:id/rotate', async (req, reply) => {
    const { id } = req.params as { id: string };
    const channel = getChannel(id);
    if (!channel) return reply.code(404).send({ error: 'kanal bulunamadı' });
    if (!isStaff(memberRole(channel.community_id, req.user.id))) {
      return reply.code(403).send({ error: 'sadece sahip veya admin döndürebilir' });
    }
    const members = db
      .prepare('SELECT user_id FROM members WHERE community_id = ?')
      .all(channel.community_id) as { user_id: string }[];
    const body = req.body as RotateBody;
    const memberDeviceIds = new Set(
      (db.prepare(`SELECT d.id FROM users_devices d JOIN members m ON m.user_id = d.user_id WHERE m.community_id = ? AND d.revoked_at IS NULL`).all(channel.community_id) as { id: string }[]).map((d) => d.id),
    );
    if (!validPqCiphertexts(body?.pq_ciphertexts, memberDeviceIds)) {
      return reply.code(400).send({ error: 'geçersiz PQ ciphertext haritası' });
    }
    // partial coverage would lock PQ-less devices out of the new epoch —
    // strip the map and let the rekey fall back to the DH-only derivation
    const pqMap = body.pq_ciphertexts ? coveredPqMap(body.pq_ciphertexts, memberDeviceIds) : undefined;
    const wrapped = body?.wrapped_keys;
    // K11: yeni sürüm imzasız kabul edilmez — güncel istemciler imzasız sürümü
    // reddeder, eski istemcinin yenilemesi kanalı herkese kapatırdı
    if (Array.isArray(wrapped) && wrapped.some((w) => !w?.signer_id || !w.signature)) {
      return reply.code(426).send({ error: 'anahtar yenilemek için uygulamayı güncelle' });
    }
    if (Array.isArray(wrapped) && wrapped.some((w) => w.signer_id != null && !validSigner(w, req.user.id, new Set(members.map((m) => m.user_id))))) return reply.code(403).send({ error: 'geçersiz imzalayan' });
    if (
      !Array.isArray(wrapped) ||
      new Set(wrapped.map((w) => w.user_id)).size !== members.length ||
      !members.every((m) => wrapped.some((w) => w.user_id === m.user_id && validWrapped(w.wrapped_key) && validSigner(w, req.user.id, new Set(members.map((m) => m.user_id)))))
    ) {
      return reply.code(400).send({ error: 'sarılı anahtarlar tüm üyeleri kapsamalı' });
    }
    // İmza sürümü kapsar, bu yüzden sürümü istemci seçer. Geride kalan (araya
    // başka bir yenileme girmiş) 409 alır. Atlamaya izin var: sunucu yedekten
    // dönmüşse istemciler daha yeni bir sürüm biliyordur.
    const newVersion = body.key_version;
    if (typeof newVersion !== 'number' || !Number.isInteger(newVersion) || newVersion <= channel.key_version || newVersion > channel.key_version + 1000) {
      return reply.code(409).send({ error: 'anahtar az önce yenilendi' });
    }
    const tx = db.transaction(() => {
      db.prepare('UPDATE channels SET key_version = ?, needs_rekey = 0 WHERE id = ?').run(newVersion, id);
      for (const w of wrapped) {
        db.prepare(
          'INSERT INTO wrapped_channel_keys(channel_id, user_id, key_version, wrapped_key, signer_id, signature) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(id, w.user_id, newVersion, w.wrapped_key, w.signer_id ?? null, w.signature ?? null);
      }
      // old-version sealed sets can no longer be redeemed; owners regenerate them
      db.prepare('DELETE FROM invite_keys WHERE channel_id = ? AND key_version = ?').run(id, channel.key_version);
      db.prepare('DELETE FROM join_pw_keys WHERE channel_id = ? AND key_version = ?').run(id, channel.key_version);
    });
    tx();
    if (channel.type === 'voice') {
      hub.freezeVoiceChannel(channel.community_id, id);
      void closeVoiceRoom(channel);
    }
    hub.broadcast(channel.community_id, {
      type: 'channel:rotated',
      channel_id: id,
      key_version: newVersion,
      ...(pqMap ? { pq_ciphertexts: pqMap } : {}),
    });
    return reply.code(204).send();
  });

  // Rename. Ad topluluk adı gibi düz sunucu metadata'sıdır — E2EE iddiasına
  // dokunmaz; kanal anahtarları değişmez. Yetki: staff (owner/admin).
  app.patch(
    '/channels/:id',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const channel = getChannel(id);
      if (!channel) return reply.code(404).send({ error: 'kanal bulunamadı' });
      if (!isStaff(memberRole(channel.community_id, req.user.id))) {
        return reply.code(403).send({ error: 'sadece sahip veya admin değiştirebilir' });
      }
      const body = req.body as { name?: unknown };
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (name.length < 1 || name.length > 64) {
        return reply.code(400).send({ error: 'geçersiz kanal adı' });
      }
      try {
        db.prepare('UPDATE channels SET name = ? WHERE id = ?').run(name, id);
      } catch (err) {
        // UNIQUE(community_id, name, type) — aynı ad+tür çakışması
        if (err instanceof Error && err.message.includes('UNIQUE')) {
          return reply.code(409).send({ error: 'aynı adda kanal zaten var' });
        }
        throw err;
      }
      hub.broadcast(channel.community_id, {
        type: 'channel:renamed',
        community_id: channel.community_id,
        channel_id: id,
        name,
      });
      return reply.code(204).send();
    },
  );

  // Delete. Staff-only; topluluk yazısız kalmasın diye son METİN kanalı
  // silinemez (sesli kanallar serbest). Mesajlar + wrapped_channel_keys +
  // invite_keys + join_pw_keys FK ON DELETE CASCADE ile gider; tepkiler
  // message_id FK'sız olduğundan (v14) rota katmanında açıkça temizlenir.
  app.delete('/channels/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const channel = getChannel(id);
    if (!channel) return reply.code(404).send({ error: 'kanal bulunamadı' });
    if (!isStaff(memberRole(channel.community_id, req.user.id))) {
      return reply.code(403).send({ error: 'sadece sahip veya admin silebilir' });
    }
    if (channel.type === 'text') {
      const others = db
        .prepare("SELECT COUNT(*) AS n FROM channels WHERE community_id = ? AND type = 'text' AND id != ?")
        .get(channel.community_id, id) as { n: number };
      if (others.n === 0) return reply.code(400).send({ error: 'son metin kanalı silinemez' });
    }
    const tx = db.transaction(() => {
      db.prepare(
        `DELETE FROM reactions WHERE scope = 'channel'
         AND message_id IN (SELECT id FROM messages WHERE channel_id = ?)`,
      ).run(id);
      db.prepare('DELETE FROM channels WHERE id = ?').run(id);
    });
    tx();
    // silinen sesli odada oturanların canlı bağlantısını düşür (istemciler
    // channel:deleted ile yerel durumlarını kendilerini kapatır)
    if (channel.type === 'voice') {
      hub.forgetVoiceChannel(channel.community_id, id);
      void closeVoiceRoom(channel);
    }
    hub.broadcast(channel.community_id, {
      type: 'channel:deleted',
      community_id: channel.community_id,
      channel_id: id,
    });
    return reply.code(204).send();
  });
}
