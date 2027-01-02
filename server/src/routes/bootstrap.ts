import { activateRecovery } from './rotation.js';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { db } from '../db.js';
import { communityChannels, communityMembers, type Role } from '../lib/access.js';
import { blockedIds } from '../lib/social.js';
import { friendsPayload } from './friends.js';
import { dmsPayload } from './dms.js';
import { gdmPayload } from './gdms.js';
import { deviceList, pqDeviceListForUsers } from './devices.js';

interface BootstrapCommunity {
  id: string;
  name: string;
  role: import('../lib/access.js').Role;
  avatar_updated_at: number | null;
  members: { id: string; nick: string; role: import('../lib/access.js').Role }[];
  channels: {
    id: string;
    name: string;
    type: 'text' | 'voice';
    key_version: number;
    my_wrapped_key: string | null; signer_id?: string | null; signature?: string | null;
  }[];
  pending_join_requests: number;
  has_join_password: boolean;
}

// One call hydrates the whole app: communities, members, channels and the
// caller's latest wrapped key per channel. Only sealed boxes leave the server.
export async function bootstrapRoutes(app: FastifyInstance): Promise<void> {
  app.get('/bootstrap', async (req) => {
    const communities = db
      .prepare(
        `SELECT c.id, c.name, c.avatar_updated_at, m.role FROM communities c
         JOIN members m ON m.community_id = c.id
         WHERE m.user_id = ? ORDER BY c.created_at`,
      )
      .all(req.user.id) as { id: string; name: string; avatar_updated_at: number | null; role: Role }[];

    const myKeys = db
      .prepare(
        `SELECT w.channel_id, w.key_version, w.wrapped_key, w.signer_id, w.signature
         FROM wrapped_channel_keys w
         JOIN channels ch ON ch.id = w.channel_id
         WHERE w.user_id = ? AND w.key_version = ch.key_version`,
      )
      .all(req.user.id) as { channel_id: string; key_version: number; wrapped_key: string; signer_id: string | null; signature: string | null }[];
    const keyByChannel = new Map(myKeys.map((k) => [k.channel_id, k]));

    const publicKeys: Record<string, string> = {};
    const pqUserIds = new Set<string>([req.user.id]);
    const result: BootstrapCommunity[] = communities.map((c) => {
      const members = communityMembers(c.id);
      const staff = c.role === 'owner' || c.role === 'admin';
      const pending = staff
        ? (
            db
              .prepare("SELECT COUNT(*) AS n FROM join_requests WHERE community_id = ? AND status = 'pending'")
              .get(c.id) as { n: number }
          ).n
        : 0;
      const hasJoinPassword = !!(
        db
          .prepare('SELECT join_verifier FROM communities WHERE id = ?')
          .get(c.id) as { join_verifier: string | null }
      ).join_verifier;
      return {
        ...c,
        members: members.map((m) => {
          publicKeys[m.id] = m.public_key;
          pqUserIds.add(m.id);
          return { id: m.id, nick: m.nick, role: m.role };
        }),
        channels: communityChannels(c.id).map((ch) => ({
          id: ch.id,
          name: ch.name,
          type: ch.type,
          key_version: ch.key_version,
          needs_rekey: !!ch.needs_rekey,
          my_wrapped_key: keyByChannel.get(ch.id)?.wrapped_key ?? null, signer_id: keyByChannel.get(ch.id)?.signer_id ?? null, signature: keyByChannel.get(ch.id)?.signature ?? null,
        })),
        pending_join_requests: pending,
        has_join_password: hasJoinPassword,
      };
    });

    const dms = dmsPayload(req.user.id);
    const gdms = gdmPayload(req.user.id);
    for (const dm of dms) pqUserIds.add(dm.peer.id);
    for (const gdm of gdms) for (const member of gdm.members) pqUserIds.add(member.id);

    // the caller's own older epochs, so history survives a reload after a rotation (includes DMs per Design A §12)
    const history = db.prepare(
      `SELECT w.channel_id, w.key_version, w.wrapped_key, w.signer_id, w.signature FROM wrapped_channel_keys w JOIN channels ch ON ch.id = w.channel_id
       JOIN members m ON m.community_id = ch.community_id AND m.user_id = w.user_id WHERE w.user_id = ? AND w.key_version < ch.key_version
       UNION ALL SELECT k.channel_id, k.key_version, k.wrapped_key, k.signer_id, k.signature FROM gdm_keys k JOIN gdm_channels g ON g.id = k.channel_id
       JOIN gdm_members gm ON gm.channel_id = k.channel_id AND gm.user_id = k.user_id WHERE k.user_id = ? AND k.key_version < g.key_version
       UNION ALL SELECT dk.channel_id, dk.key_version, dk.wrapped_key, dk.signer_id, dk.signature FROM dm_keys dk JOIN dm_channels d ON d.id = dk.channel_id
       WHERE dk.user_id = ? AND (d.user_a = ? OR d.user_b = ?) AND dk.key_version < d.key_version`,
    ).all(req.user.id, req.user.id, req.user.id, req.user.id, req.user.id);

    const rotationBoundaries = db.prepare(
      `SELECT r.channel_id, r.user_id, r.sign_public_key, r.max_version
       FROM key_rotation_epochs r
       WHERE r.channel_id IN (
         SELECT ch.id FROM channels ch JOIN members m ON m.community_id = ch.community_id WHERE m.user_id = ?
         UNION ALL SELECT g.id FROM gdm_channels g JOIN gdm_members gm ON gm.channel_id = g.id WHERE gm.user_id = ?
         UNION ALL SELECT d.id FROM dm_channels d WHERE d.user_a = ? OR d.user_b = ?
       )`,
    ).all(req.user.id, req.user.id, req.user.id, req.user.id) as {
      channel_id: string;
      user_id: string;
      sign_public_key: string;
      max_version: number;
    }[];

    activateRecovery(req.user.nick);
    const recovery=db.prepare('SELECT recovery_salt IS NOT NULL AS enabled,pending_recovery_ready_at AS ready_at FROM users WHERE id=?').get(req.user.id);
    return {
      recovery,
      my_key_history: history,
      rotation_boundaries: rotationBoundaries,
      communities: result,
      public_keys: publicKeys,
      friends: friendsPayload(req.user.id),
      // engellenenler — istemci DM bandı/soluk satır ve ayarlar listesi için
      blocks: blockedIds(req.user.id).map((id) => {
        const u = db.prepare('SELECT nick FROM users WHERE id = ?').get(id) as { nick: string };
        return { id, nick: u.nick };
      }),
      dms,
      gdms,
      devices: deviceList(req.user.id),
      // ML-KEM public keys are per-device and omitted for legacy/PQ-less devices.
      pq_public_keys: pqDeviceListForUsers([...pqUserIds]),
      // ek saklama süresi (gün; 0 = süresiz) — istemci kalan süre göstergesi
      // ve "süresi doldu" görünümü için okur (kota'lar sırlı değil ama gerek yok)
      attachment_retention_days: config.attachmentRetentionDays,
      tor_only: config.torOnly,
      presence_hidden: !!(
        db.prepare('SELECT presence_hidden FROM users WHERE id = ?').get(req.user.id) as
          | { presence_hidden: number }
          | undefined
      )?.presence_hidden,
    };
  });
}
