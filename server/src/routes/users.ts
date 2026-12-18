import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import { revokeAllSessions } from '../auth/sessions.js';
import { hub } from '../ws/hub.js';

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
    async (req) => {
      const uid = req.user.id;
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
      });
      del();
      return { ok: true };
    },
  );
}