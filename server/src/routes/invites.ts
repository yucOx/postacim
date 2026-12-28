import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import argon2 from 'argon2';
import { db } from '../db.js';
import { communityChannels, communityNeedsRekey, getCommunity, isStaff, memberRole } from '../lib/access.js';
import { hub } from '../ws/hub.js';

interface CreateInviteBody {
  target_user_id?: string;
  max_uses?: number;
  ttl_hours?: number;
  wrapped_keys: { channel_id: string; key_version: number; wrapped_key: string; signer_id?: string; signature?: string }[];
}
interface CompleteBody {
  wrapped_keys: { channel_id: string; key_version: number; wrapped_key: string; signer_id?: string; signature?: string }[];
  join_proof?: string;
  proof?: string;
}

// base58-style, no confusables
const CODE_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function genCode(len = 10): string {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length]!;
  return out;
}

const validSigner = (w: { signer_id?: unknown; signature?: unknown }, me: string): boolean => w.signer_id == null || (w.signer_id === me && typeof w.signature === 'string' && w.signature.length > 0);
const signFingerprint = (value: string | null): string | null => { if (!value) return null; const b = Buffer.from(value, 'base64'); return b.subarray(0, 8).toString('hex').replace(/(.{4})(?=.)/g, '$1 '); };

const validWrapped = (w: unknown): w is string =>
  typeof w === 'string' && w.length >= 48 && w.length <= 1024 && /^[A-Za-z0-9+/]+={0,2}$/.test(w);

interface InviteRow {
  id: string;
  community_id: string;
  code: string;
  target_user_id: string | null;
  max_uses: number | null;
  uses: number;
  expires_at: number | null;
  created_by: string;
}

type RedeemError = string;
function inviteUsable(invite: InviteRow, userId: string): RedeemError | null {
  if (invite.expires_at !== null && invite.expires_at < Date.now()) return 'davet süresi geçmiş';
  if (invite.max_uses !== null && invite.uses >= invite.max_uses) return 'davet kullanım limiti dolmuş';
  if (invite.target_user_id !== null && invite.target_user_id !== userId) {
    return 'bu davet sana ait değil';
  }
  if (db.prepare('SELECT 1 FROM bans WHERE community_id = ? AND user_id = ?').get(invite.community_id, userId)) {
    return 'bu topluluktan banlısın';
  }
  if (memberRole(invite.community_id, userId)) return 'zaten üyesin';
  // member was removed and keys not yet rotated — the invite would hand out
  // wrapped keys at the compromised version
  if (communityNeedsRekey(invite.community_id)) {
    return 'topluluk anahtarları yenileniyor — sonra tekrar dene';
  }
  return null;
}

export async function inviteRoutes(app: FastifyInstance): Promise<void> {
  const inviterFingerprint = (invite: InviteRow): string | null => signFingerprint((db.prepare('SELECT sign_public_key FROM users WHERE id = ?').get(invite.created_by) as { sign_public_key: string | null } | undefined)?.sign_public_key ?? null);
  db.exec(`CREATE TABLE IF NOT EXISTS invite_join_proofs (
    invite_id TEXT NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    proof_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (invite_id, user_id)
  )`);
  // --- create (owner/admin) ---
  app.post(
    '/communities/:id/invites',
    { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } },
    async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isStaff(memberRole(id, req.user.id))) {
      return reply.code(403).send({ error: 'sadece sahip veya admin davet üretebilir' });
    }
    if (communityNeedsRekey(id)) {
      return reply.code(409).send({ error: 'önce kanalların anahtarını yenile' });
    }
    const body = req.body as CreateInviteBody;
    const channels = communityChannels(id);
    const wrapped = body?.wrapped_keys;
    if (Array.isArray(wrapped) && wrapped.some((w) => w.signer_id != null && !validSigner(w, req.user.id))) return reply.code(403).send({ error: 'geçersiz imzalayan' });
    if (
      !Array.isArray(wrapped) ||
      new Set(wrapped.map((w) => w.channel_id)).size !== channels.length ||
      !channels.every((ch) =>
        wrapped.some(
          (w) => w.channel_id === ch.id && w.key_version === ch.key_version && validWrapped(w.wrapped_key) && validSigner(w, req.user.id),
        ),
      )
    ) {
      return reply.code(400).send({ error: 'sarılı anahtarlar tüm kanalları güncel sürümle kapsamalı' });
    }
    let targetNick: string | null = null;
    if (body.target_user_id !== undefined) {
      const target = db
        .prepare('SELECT id, nick FROM users WHERE id = ?')
        .get(body.target_user_id) as { id: string; nick: string } | undefined;
      if (!target) return reply.code(404).send({ error: 'hedef kullanıcı bulunamadı' });
      if (memberRole(id, target.id)) return reply.code(409).send({ error: 'hedef zaten üye' });
      if (db.prepare('SELECT 1 FROM bans WHERE community_id = ? AND user_id = ?').get(id, target.id)) {
        return reply.code(409).send({ error: 'hedef banlı' });
      }
      targetNick = target.nick;
    }
    const inviteId = crypto.randomUUID();
    const code = genCode();
    const maxUses =
      body.max_uses === undefined || body.max_uses === null
        ? null
        : Number.isInteger(body.max_uses) && (body.max_uses as number) >= 1
          ? (body.max_uses as number)
          : undefined;
    if (maxUses === undefined) return reply.code(400).send({ error: 'geçersiz kullanım limiti' });
    const ttl =
      body.ttl_hours === undefined || body.ttl_hours === null
        ? null
        : Number.isFinite(body.ttl_hours) && (body.ttl_hours as number) > 0
          ? Date.now() + (body.ttl_hours as number) * 3_600_000
          : undefined;
    if (ttl === undefined) return reply.code(400).send({ error: 'geçersiz süre' });
    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO invites(id, community_id, code, target_user_id, max_uses, uses, expires_at, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      ).run(inviteId, id, code, body.target_user_id ?? null, maxUses, ttl, req.user.id, Date.now());
      for (const w of wrapped) {
        db.prepare(
          'INSERT INTO invite_keys(invite_id, channel_id, key_version, wrapped_key, signer_id, signature) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(inviteId, w.channel_id, w.key_version, w.wrapped_key, w.signer_id ?? null, w.signature ?? null);
      }
    });
    tx();
    return reply.code(201).send({
      invite: {
        id: inviteId,
        code,
        target_nick: targetNick,
        max_uses: maxUses,
        uses: 0,
        expires_at: ttl,
      },
    });
  });

  app.get('/communities/:id/invites', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isStaff(memberRole(id, req.user.id))) {
      return reply.code(403).send({ error: 'yetkin yok' });
    }
    const rows = db
      .prepare(
        `SELECT i.id, i.code, i.target_user_id, u.nick AS target_nick, i.max_uses, i.uses, i.expires_at, i.created_at
         FROM invites i LEFT JOIN users u ON u.id = i.target_user_id
         WHERE i.community_id = ? ORDER BY i.created_at DESC`,
      )
      .all(id);
    return { invites: rows };
  });

  app.delete('/communities/:id/invites/:inviteId', async (req, reply) => {
    const { id, inviteId } = req.params as { id: string; inviteId: string };
    if (!isStaff(memberRole(id, req.user.id))) {
      return reply.code(403).send({ error: 'yetkin yok' });
    }
    const info = db
      .prepare('DELETE FROM invites WHERE id = ? AND community_id = ?')
      .run(inviteId, id);
    if (info.changes === 0) return reply.code(404).send({ error: 'davet bulunamadı' });
    return reply.code(204).send();
  });

  // --- redeem (step 1: peek, does NOT consume) ---
  app.get(
    '/invites/:code',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { code } = req.params as { code: string };
      const invite = db
        .prepare('SELECT * FROM invites WHERE code = ?')
        .get(code) as InviteRow | undefined;
      if (!invite) return reply.code(404).send({ error: 'davet bulunamadı' });
      const err = inviteUsable(invite, req.user.id);
      if (err) return reply.code(409).send({ error: err });
      const community = getCommunity(invite.community_id)!;
      // password-protected communities never hand out keys without the password proof
      const communityInfo = db
        .prepare('SELECT join_verifier FROM communities WHERE id = ?')
        .get(invite.community_id) as { join_verifier: string | null };
      if (communityInfo.join_verifier) {
        const salt = db
          .prepare('SELECT join_kdf_salt FROM communities WHERE id = ?')
          .get(invite.community_id) as { join_kdf_salt: string };
        return {
          community: { id: community.id, name: community.name },
          inviter_sign_key_fingerprint: inviterFingerprint(invite),
          requires_password: true,
          join_kdf_salt: salt.join_kdf_salt,
        };
      }
      const keys = db
        .prepare(
          `SELECT channel_id, key_version, wrapped_key, signer_id, signature FROM invite_keys WHERE invite_id = ?`,
        )
        .all(invite.id);
      return { community: { id: community.id, name: community.name }, inviter_sign_key_fingerprint: inviterFingerprint(invite), requires_password: false, wrapped_keys: keys };
    },
  );

  // --- redeem with password proof (pw-protected communities) ---
  app.post(
    '/invites/:code/redeem-password',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { code } = req.params as { code: string };
      const { auth_material } = (req.body ?? {}) as { auth_material?: string };
      if (typeof auth_material !== 'string' || auth_material.length !== 44) {
        return reply.code(400).send({ error: 'geçersiz kanıt' });
      }
      const invite = db
        .prepare('SELECT * FROM invites WHERE code = ?')
        .get(code) as InviteRow | undefined;
      if (!invite) return reply.code(404).send({ error: 'davet bulunamadı' });
      const err = inviteUsable(invite, req.user.id);
      if (err) return reply.code(409).send({ error: err });
      const community = getCommunity(invite.community_id)!;
      const row = db
        .prepare('SELECT join_kdf_salt, join_verifier FROM communities WHERE id = ?')
        .get(invite.community_id) as { join_kdf_salt: string | null; join_verifier: string | null };
      if (!row.join_verifier || !row.join_kdf_salt) {
        return reply.code(400).send({ error: 'bu topluluk şifre istemiyor' });
      }
      const ok = await argon2.verify(row.join_verifier, auth_material).catch(() => false);
      if (!ok) return reply.code(401).send({ error: 'katılım şifresi hatalı' });
      // pw set must still cover every channel at the current version
      const channels = communityChannels(invite.community_id);
      const keys = db
        .prepare(
          `SELECT k.channel_id, k.key_version, k.wrapped_key, k.signer_id, k.signature
           FROM join_pw_keys k JOIN channels ch ON ch.id = k.channel_id
           WHERE ch.community_id = ? AND k.key_version = ch.key_version`,
        )
        .all(invite.community_id);
      if (keys.length !== channels.length) {
        return reply.code(409).send({ error: 'şifre anahtarları yenilenmelidir — sahibine haber ver' });
      }
      const proof = crypto.randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO invite_join_proofs(invite_id, user_id, proof_hash, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT(invite_id, user_id) DO UPDATE SET proof_hash = excluded.proof_hash, expires_at = excluded.expires_at').run(
        invite.id, req.user.id, crypto.createHash('sha256').update(proof).digest('hex'), Date.now() + 10 * 60_000,
      );
      return { community: { id: community.id, name: community.name }, inviter_sign_key_fingerprint: inviterFingerprint(invite), wrapped_keys: keys, join_proof: proof };
    },
  );

  // --- complete (step 2: atomic consume + membership) ---
  app.post(
    '/invites/:code/complete',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { code } = req.params as { code: string };
      const body = req.body as CompleteBody;
      const invite = db
        .prepare('SELECT * FROM invites WHERE code = ?')
        .get(code) as InviteRow | undefined;
      if (!invite) return reply.code(404).send({ error: 'davet bulunamadı' });
      const err = inviteUsable(invite, req.user.id);
      if (err) return reply.code(409).send({ error: err });
      const channels = communityChannels(invite.community_id);
      const wrapped = body?.wrapped_keys;
      if (Array.isArray(wrapped) && wrapped.some((w) => w.signer_id != null && !validSigner(w, req.user.id))) return reply.code(403).send({ error: 'geçersiz imzalayan' });
      if (
        !Array.isArray(wrapped) ||
        new Set(wrapped.map((w) => w.channel_id)).size !== channels.length ||
        !channels.every((ch) =>
          wrapped.some(
            (w) => w.channel_id === ch.id && w.key_version === ch.key_version && validWrapped(w.wrapped_key) && validSigner(w, req.user.id),
          ),
        )
      ) {
        return reply.code(400).send({ error: 'sarılı anahtar seti eksik veya sürümü eski' });
      }
      const joinVerifier = (db.prepare('SELECT join_verifier FROM communities WHERE id = ?').get(invite.community_id) as { join_verifier: string | null } | undefined)?.join_verifier;
      const joinProof = body?.join_proof ?? body?.proof;
      let proofHash: string | null = null;
      if (joinVerifier && typeof joinProof !== 'string') return reply.code(403).send({ error: 'katılım şifresi kanıtı gerekli' });
      if (joinVerifier) {
        proofHash = crypto.createHash('sha256').update(joinProof!).digest('hex');
        const proof = db.prepare('SELECT 1 FROM invite_join_proofs WHERE invite_id = ? AND user_id = ? AND proof_hash = ? AND expires_at >= ?').get(invite.id, req.user.id, proofHash, Date.now());
        if (!proof) return reply.code(403).send({ error: 'katılım şifresi kanıtı geçersiz veya süresi dolmuş' });
      }
      const user = db
        .prepare('SELECT id, nick, public_key FROM users WHERE id = ?')
        .get(req.user.id) as { id: string; nick: string; public_key: string };
      const tx = db.transaction(() => {
        if (proofHash && db.prepare('DELETE FROM invite_join_proofs WHERE invite_id = ? AND user_id = ? AND proof_hash = ? AND expires_at >= ?').run(invite.id, req.user.id, proofHash, Date.now()).changes !== 1) {
          throw new Error('invite proof already consumed');
        }
        db.prepare(
          'INSERT INTO members(community_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)',
        ).run(invite.community_id, req.user.id, 'member', Date.now());
        for (const w of wrapped) {
          db.prepare(
            'INSERT INTO wrapped_channel_keys(channel_id, user_id, key_version, wrapped_key, signer_id, signature) VALUES (?, ?, ?, ?, ?, ?)',
          ).run(w.channel_id, req.user.id, w.key_version, w.wrapped_key, w.signer_id ?? null, w.signature ?? null);
        }
        db.prepare('UPDATE invites SET uses = uses + 1 WHERE id = ?').run(invite.id);
      });
      try {
        tx();
      } catch (error) {
        if (error instanceof Error && error.message === 'invite proof already consumed') {
          return reply.code(403).send({ error: 'katılım şifresi kanıtı geçersiz veya süresi dolmuş' });
        }
        throw error;
      }
      hub.joinCommunity(user.id, invite.community_id);
      hub.broadcast(invite.community_id, {
        type: 'community:member_added',
        community_id: invite.community_id,
        user: { id: user.id, nick: user.nick },
        public_key: user.public_key,
      });
      return reply.code(204).send();
    },
  );
}
