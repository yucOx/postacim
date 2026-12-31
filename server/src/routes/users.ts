import type { FastifyInstance } from 'fastify';
import argon2 from 'argon2';
import { db } from '../db.js';
import { revokeAllSessions } from '../auth/sessions.js';
import { areFriends, removeFriend } from '../lib/social.js';
import { hub } from '../ws/hub.js';
import { verifyAccountPin } from '../auth/accountLock.js';
import { communityChannels } from '../lib/access.js';
import { closeVoiceRoom } from '../livekit.js';
import { gdmMemberIds } from './gdms.js';

export async function userRoutes(app: FastifyInstance): Promise<void> {
  // aktiflik tercihi (Discord "görünmez"): hidden=true iken sunucu bu
  // kullanıcının canlı WS varlığını yayınlamaz — herkeste çevrimdışı görünür
  app.post(
    '/users/me/presence',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { hidden } = (req.body ?? {}) as { hidden?: unknown };
      if (typeof hidden !== 'boolean') return reply.code(400).send({ error: 'hidden boolean olmalı' });
      db.prepare('UPDATE users SET presence_hidden = ? WHERE id = ?').run(hidden ? 1 : 0, req.user.id);
      hub.setPresenceHidden(req.user.id, hidden);
      return { hidden };
    },
  );

  // --- Engelleme (blok) ---
  // Blok tek yönlü kayıt, çift yönlü etki: engelli çift arasında arkadaşlık
  // isteği gönderilemez, DM açılamaz, açık DM'e yazılamaz. Blok anında
  // arkadaşlık düşer, iki yöndeki bekleyen istekler silinir (engellenenin
  // isteği otomatik reddedilmiş olur). Topluluk ve grup DM kapsamı bilinçli
  // olarak etkilenmez — orada moderation araçları (ban/kick) geçerli.
  app.post(
    '/users/:id/block',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const target = db.prepare('SELECT 1 FROM users WHERE id = ?').get(id);
      if (!target) return reply.code(404).send({ error: 'kullanıcı bulunamadı' });
      if (id === req.user.id) return reply.code(400).send({ error: 'kendini engelleyemezsin' });
      const wasFriends = areFriends(req.user.id, id);
      const tx = db.transaction(() => {
        // tekrar blok idempotent — satır zaten varsa yalnız yan etkiler tazelenir
        db.prepare(
          'INSERT OR IGNORE INTO user_blocks(user_id, blocked_id, created_at) VALUES (?, ?, ?)',
        ).run(req.user.id, id, Date.now());
        db.prepare(
          'DELETE FROM friend_requests WHERE (from_user = ? AND to_user = ?) OR (from_user = ? AND to_user = ?)',
        ).run(req.user.id, id, id, req.user.id);
        removeFriend(req.user.id, id);
      });
      tx();
      // arkadaşlık düştiyse karşı tarafın listesi WS ile tazelensin
      if (wasFriends) hub.sendToUser(id, { type: 'friend:removed', user_id: req.user.id });
      return reply.code(204).send();
    },
  );

  app.delete('/users/:id/block', async (req, reply) => {
    const { id } = req.params as { id: string };
    const info = db
      .prepare('DELETE FROM user_blocks WHERE user_id = ? AND blocked_id = ?')
      .run(req.user.id, id);
    if (info.changes === 0) return reply.code(404).send({ error: 'böyle bir engel yok' });
    return reply.code(204).send();
  });

  app.get('/users/me/blocks', async (req) => ({
    blocks: db
      .prepare(
        `SELECT b.blocked_id AS id, u.nick, b.created_at FROM user_blocks b
         JOIN users u ON u.id = b.blocked_id WHERE b.user_id = ? ORDER BY b.created_at`,
      )
      .all(req.user.id),
  }));

  // --- Raporlama ---
  // Zero-knowledge sınırları: rapor YALNIZ metadata taşır — kim, kimi, sabit
  // neden enum'u, zaman. Serbest metin yoktur; mesaj içeriği E2EE olduğundan
  // zaten sunucuya hiç gelmemiştir, rapor gövdesinde de taşınmaz.
  app.post(
    '/users/:id/report',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { reason } = (req.body ?? {}) as { reason?: string };
      const REASONS = new Set(['spam', 'harassment', 'impersonation', 'other']);
      if (typeof reason !== 'string' || !REASONS.has(reason)) {
        return reply.code(400).send({ error: 'geçersiz rapor nedeni' });
      }
      if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) {
        return reply.code(404).send({ error: 'kullanıcı bulunamadı' });
      }
      if (id === req.user.id) return reply.code(400).send({ error: 'kendini raporlayamazsın' });
      db.prepare(
        'INSERT INTO reports(reporter_id, reported_id, reason, created_at) VALUES (?, ?, ?, ?)',
      ).run(req.user.id, id, reason, Date.now());
      return reply.code(204).send();
    },
  );

  // public key of any user — the client derives a safety number from it so two
  // peers can detect a server swapping identity keys, out-of-band
  app.get(
    '/users/:id/pubkey',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const row = db.prepare('SELECT public_key FROM users WHERE id = ?').get(id) as
        | { public_key: string }
        | undefined;
      if (!row) return reply.code(404).send({ error: 'kullanıcı bulunamadı' });
      return { public_key: row.public_key };
    },
  );

  // permanent self-deletion, single transaction. Authored message ROWS are
  // deleted, not tombstoned — a tombstone would keep pointing at a wiped
  // identity, and only the content was ever theirs.
  app.delete(
    '/users/me',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const uid = req.user.id;
      const authMaterial = (req.body as { auth_material?: unknown } | undefined)?.auth_material;
      if (typeof authMaterial !== 'string' || authMaterial.length !== 44) {
        return reply.code(403).send({ error: 'kimlik bilgisi gerekli' });
      }
      const account = db.prepare('SELECT verifier FROM users WHERE id = ?').get(uid) as { verifier: string } | undefined;
      const validAuth = account && await argon2.verify(account.verifier, authMaterial).catch(() => false);
      if (!validAuth) return reply.code(403).send({ error: 'kimlik bilgisi hatalı' });
      const checked = await verifyAccountPin(uid, (req.body as { pin?: string } | undefined)?.pin);
      if (checked.configured && !checked.ok) {
        return reply.code(checked.locked ? 429 : 403).send({ error: checked.locked ? 'PIN geçici olarak kilitli' : 'PIN gerekli' });
      }
      const del = db.transaction(() => {
        db.prepare('DELETE FROM messages WHERE sender_id = ?').run(uid);
        db.prepare('DELETE FROM dm_messages WHERE sender_id = ?').run(uid);
        db.prepare('DELETE FROM gdm_messages WHERE sender_id = ?').run(uid);
        // gönderdiği eklerin mesaj satırları gitti — blob'lar yetim kalmasın
        db.prepare('DELETE FROM attachments WHERE sender_id = ?').run(uid);

        // DM channels exist only between the two participants — the whole
        // channel (its messages and wrapped keys) goes with the account
        const dmIds = 'SELECT id FROM dm_channels WHERE user_a = ? OR user_b = ?';
        db.prepare(`DELETE FROM dm_keys WHERE channel_id IN (${dmIds})`).run(uid, uid);
        db.prepare(`DELETE FROM dm_messages WHERE channel_id IN (${dmIds})`).run(uid, uid);
        // karşı tarafın bu DM'lerdeki ekleri de kanalla birlikte öldü
        db.prepare(`DELETE FROM attachments WHERE scope = 'dm' AND channel_id IN (${dmIds})`).run(uid, uid);
        db.prepare('DELETE FROM dm_channels WHERE user_a = ? OR user_b = ?').run(uid, uid);

        // Capture current versions before membership is removed. Empty groups
        // cascade their pending row when deleted below.
        const groups = db.prepare(`
          INSERT OR REPLACE INTO gdm_rotation_pending(channel_id, key_version, departed_user_id)
          SELECT g.id, g.key_version, m.user_id FROM gdm_channels g
          JOIN gdm_members m ON m.channel_id = g.id WHERE m.user_id = ?
          RETURNING channel_id
        `).all(uid) as { channel_id: string }[];

        // group DMs: drop membership + keys; groups they created hand the
        // creator role to the earliest remaining member (or die with them)
        db.prepare('DELETE FROM gdm_keys WHERE user_id = ?').run(uid);
        db.prepare('DELETE FROM gdm_members WHERE user_id = ?').run(uid);
        const created = db
          .prepare('SELECT id FROM gdm_channels WHERE creator_id = ?')
          .all(uid) as { id: string }[];
        for (const g of created) {
          const next = db
            .prepare('SELECT user_id FROM gdm_members WHERE channel_id = ? ORDER BY added_at')
            .get(g.id) as { user_id: string } | undefined;
          if (next) {
            db.prepare('UPDATE gdm_channels SET creator_id = ? WHERE id = ?').run(next.user_id, g.id);
          } else {
            db.prepare('DELETE FROM gdm_messages WHERE channel_id = ?').run(g.id);
            db.prepare("DELETE FROM attachments WHERE scope = 'gdm' AND channel_id = ?").run(g.id);
            db.prepare('DELETE FROM gdm_keys WHERE channel_id = ?').run(g.id);
            db.prepare('DELETE FROM gdm_channels WHERE id = ?').run(g.id);
          }
        }

        // invites they minted; targeted invites pointing at them detach
        db.prepare('DELETE FROM invites WHERE created_by = ?').run(uid);
        db.prepare('UPDATE invites SET target_user_id = NULL WHERE target_user_id = ?').run(uid);

        // owned communities: the whole community goes (members, channels →
        // messages, bans, invites and all wrapped/join keys cascade)
        db.prepare('DELETE FROM communities WHERE owner_id = ?').run(uid);

        // As on member removal, freeze surviving channels and retire invites
        // carrying the old keys before user deletion cascades memberships.
        const joined = 'SELECT community_id FROM members WHERE user_id = ?';
        const communities = db.prepare(joined).all(uid) as { community_id: string }[];
        db.prepare(`UPDATE channels SET needs_rekey = 1 WHERE community_id IN (${joined})`).run(uid);
        db.prepare(`DELETE FROM invites WHERE community_id IN (${joined})`).run(uid);

        // tepkiler message_id FK'suz (scope'lu id'ler tablolar arası çakışır) —
        // yukarıda hard-silinen mesajlara takılı kalan yetim satırları süpür.
        // Kullanıcının kendi tepkileri user_id FK cascade'i ile zaten gider.
        db.prepare(
          "DELETE FROM reactions WHERE scope = 'channel' AND message_id NOT IN (SELECT id FROM messages)",
        ).run();
        db.prepare(
          "DELETE FROM reactions WHERE scope = 'dm' AND message_id NOT IN (SELECT id FROM dm_messages)",
        ).run();
        db.prepare(
          "DELETE FROM reactions WHERE scope = 'gdm' AND message_id NOT IN (SELECT id FROM gdm_messages)",
        ).run();

        // identity, keys, avatar, sessions (friend/friend-request/membership/
        // ban/join-request/session rows cascade from here)
        revokeAllSessions(uid);
        db.prepare('DELETE FROM users WHERE id = ?').run(uid);
        return { groups, communities };
      });
      // Only wake connected members after the new bootstrap state commits.
      const { groups, communities } = del();
      for (const { channel_id } of groups) {
        for (const member of gdmMemberIds(channel_id)) {
          hub.sendToUser(member, { type: 'gdm:updated', channel_id });
        }
      }
      for (const { community_id } of communities) {
        const channels = communityChannels(community_id);
        hub.leaveCommunity(uid, community_id);
        for (const channel of channels) {
          if (channel.type !== 'voice') continue;
          hub.broadcast(community_id, { type: 'voice:frozen', channel_id: channel.id });
          void closeVoiceRoom(channel);
        }
        hub.broadcast(community_id, {
          type: 'community:member_removed', community_id, user_id: uid,
          affected_channel_ids: channels.map((channel) => channel.id),
        });
      }
      return { ok: true };
    },
  );
}
