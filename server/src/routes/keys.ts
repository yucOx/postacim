import type { FastifyInstance } from 'fastify';
import argon2 from 'argon2';
import crypto from 'node:crypto';
import { db } from '../db.js';
import { consistencyProof, inclusionProof, merkleRoot } from '../lib/merkle.js';

const keyLogHashes = (treeSize?: number): string[] => {
  const rows = db.prepare('SELECT entry_hash FROM key_log ORDER BY id ASC' + (treeSize === undefined ? '' : ' LIMIT ?')).all(...(treeSize === undefined ? [] : [treeSize])) as { entry_hash: string }[];
  return rows.map((row) => row.entry_hash);
};

// Anahtar şeffaflığı: public key'ler append-only hash zincirinde (key_log).
// Amaç bir kötü sunucunun üye key'ini fark ettirmeden değiştirmesini
// imkânsız değil ama KANITSIZ kılmak — her değişim zincirde kalıcı bir iz
// bırakır, istemci çelişkiyi görür (web/src/lib/keytransparency.ts). Tehdit
// modeli README'de: sunucu key dağıtım noktası olduğundan MITM olabilir.
//
// DÜRÜST SINIR: bu tam anti-forking DEĞİLDİR — sunucu iki istemciye iki
// farklı zincir gösterebilir (view-splitting). Burada olan: zincir bütünlüğü
// + head'in bant dışı karşılaştırılması + kendi kaydı kontrolü. İstemciler
// arası gossip roadmap'te.

/** genesis — zincirin ilk prev_hash'i */
export const GENESIS_HASH = '0'.repeat(64);

/** entry_hash = sha256(prev_hash || '\x00' || user_id || '\x00' || public_key)
 *  — imza anahtarı varsa sonuna bir segment daha: prev ‖ '\0' ‖ user ‖ '\0'
 *  ‖ public ‖ '\0' ‖ sign_public. İstemci aynı formülü doğrulamak için
 *  kullanır, byte byte aynı olmalı. Eski satırlar (sign yok) eski formülle. */
export function entryHash(prevHash: string, userId: string, publicKey: string, signPublicKey?: string | null): string {
  const base = `${prevHash}\x00${userId}\x00${publicKey}`;
  return crypto
    .createHash('sha256')
    .update(signPublicKey ? `${base}\x00${signPublicKey}` : base)
    .digest('hex');
}

/** deftere bir satır ekle — sunucudaki TEK yazı yolu (INSERT). Kimlik public
 *  key'i hayat boyu değişmez; ileride key değişimi desteklenirse yeni satır
 *  yine buradan düşer (API versiyonlu, eski istemci kırılmaz). */
export function appendKeyLog(userId: string, publicKey: string, signPublicKey?: string | null, rotatedAt?: number | null): void {
  const head = db
    .prepare('SELECT entry_hash FROM key_log ORDER BY id DESC LIMIT 1')
    .get() as { entry_hash: string } | undefined;
  const prev = head?.entry_hash ?? GENESIS_HASH;
  db.prepare(
    'INSERT INTO key_log(user_id, public_key, sign_public_key, prev_hash, entry_hash, created_at, rotated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(userId, publicKey, signPublicKey ?? null, prev, entryHash(prev, userId, publicKey, signPublicKey), Date.now(), rotatedAt ?? null);
}

/** bu özellikten önce kaydolmuş hesaplar için de birer satır — 'kendi kaydı'
 *  kontrolü herkes için çalışsın. Boot'ta çağrılır; eksiği olan kalmayınca
 *  no-op. Yine de sadece ekler. */
export function backfillKeyLog(): void {
  const rows = db
    .prepare(
      'SELECT id, public_key FROM users WHERE id NOT IN (SELECT user_id FROM key_log) ORDER BY created_at',
    )
    .all() as { id: string; public_key: string }[];
  for (const u of rows) appendKeyLog(u.id, u.public_key);
}

export async function keyRoutes(app: FastifyInstance): Promise<void> {
  // Defter herkes tarafından okunabilir (kdf-params public — bu da öyle
  // olsun; giriş yapmamış istemci de zinciri doğrulayabilsin). after/limit
  // sayfalı; head her sayfada güncel.
  app.get(
    '/keys/log',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      // Transparency responses must not be served from a stale browser or
      // intermediary cache. Stale heads weaken checkpoint/fork detection.
      reply.header('Cache-Control', 'no-store');
      const q = req.query as { after?: string; limit?: string };
      const after = Math.max(0, Number.parseInt(q.after ?? '0', 10) || 0);
      const parsed = Number.parseInt(q.limit ?? '200', 10);
      const limit = Math.min(500, Math.max(1, Number.isNaN(parsed) ? 200 : parsed));
      const entries = db
        .prepare(
          'SELECT id, user_id, public_key, sign_public_key, prev_hash, entry_hash, created_at, rotated_at FROM key_log WHERE id > ? ORDER BY id ASC LIMIT ?',
        )
        .all(after, limit);
      const head = (db
        .prepare('SELECT id, entry_hash FROM key_log ORDER BY id DESC LIMIT 1')
        .get() as { id: number; entry_hash: string } | undefined) ?? null;
      return { entries, head };
    },
  );

  // Bant dışı denetim noktası (checkpoint): CI günlük olarak bu ucu çekip
  // repoya yazar (keylog-checkpoint.json); istemci açılışta kendi doğruladığı
  // zincirle karşılaştırır (keytransparency.ts verifyAgainstCheckpoint).
  // View-splitting savunması — kötü sunucu tek-online kurgana farklı defter
  // gösterse bile repodaki checkpoint'le çelişir. Public: yalnız hash/sayı.
  app.get(
    '/keys/log/head',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (_req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const row = db
        .prepare('SELECT id, entry_hash FROM key_log ORDER BY id DESC LIMIT 1')
        .get() as { id: number; entry_hash: string } | undefined;
      const count = (db.prepare('SELECT COUNT(*) AS n FROM key_log').get() as { n: number }).n;
      const hashes = keyLogHashes();
      return { head: row ? { id: row.id, entry_hash: row.entry_hash } : null, count, tree_size: hashes.length, root: merkleRoot(hashes) };
    },
  );

  app.get(
    '/keys/log/proof/inclusion',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const query = req.query as { index?: string; tree_size?: string };
      const index = Number.parseInt(query.index ?? '', 10);
      const requestedSize = query.tree_size === undefined ? undefined : Number.parseInt(query.tree_size, 10);
      const hashes = keyLogHashes();
      const treeSize = requestedSize ?? hashes.length;
      if (!Number.isInteger(index) || !Number.isInteger(treeSize) || treeSize < 1 || treeSize > hashes.length || index < 0 || index >= treeSize) {
        return reply.code(400).send({ error: 'geçersiz Merkle inclusion parametresi' });
      }
      return { index, tree_size: treeSize, leaf: hashes[index], root: merkleRoot(hashes.slice(0, treeSize)), proof: inclusionProof(hashes, index, treeSize) };
    },
  );

  app.get(
    '/keys/log/proof/consistency',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const query = req.query as { old?: string; new?: string };
      const oldSize = Number.parseInt(query.old ?? '', 10);
      const hashes = keyLogHashes();
      const newSize = query.new === undefined ? hashes.length : Number.parseInt(query.new, 10);
      if (!Number.isInteger(oldSize) || !Number.isInteger(newSize) || oldSize < 0 || oldSize > newSize || newSize > hashes.length) {
        return reply.code(400).send({ error: 'geçersiz Merkle consistency parametresi' });
      }
      return { old_size: oldSize, new_size: newSize, old_root: merkleRoot(hashes.slice(0, oldSize)), new_root: merkleRoot(hashes.slice(0, newSize)), proof: consistencyProof(hashes, oldSize, newSize) };
    },
  );

  // Bu özellikten önce kaydolmuş hesaplar imza anahtarını buradan yayınlar:
  // Ed25519 public key deftere yazılır; KEK hâlâ RAM'deyken key_blob da v2'ye
  // yeniden sarılır. auth_material her durumda doğrulanır — yalnız çerez
  // ele geçirmiş bir oturum, mağdurun adına imza anahtarı yayınlayamaz.
  app.post(
    '/keys/sign',
    {
      config: { rateLimit: { max: 5, timeWindow: '1 hour' } },
      schema: {
        body: {
          type: 'object',
          required: ['sign_public_key', 'auth_material'],
          additionalProperties: false,
          properties: {
            sign_public_key: { type: 'string', minLength: 44, maxLength: 44 },
            key_blob: { type: 'string', minLength: 48, maxLength: 1024 },
            auth_material: { type: 'string', minLength: 44, maxLength: 44 },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as { sign_public_key: string; key_blob?: string; auth_material: string };
      const row = db
        .prepare('SELECT verifier, public_key FROM users WHERE id = ?')
        .get(req.user.id) as { verifier: string; public_key: string } | undefined;
      if (!row) return reply.code(404).send({ error: 'kullanıcı bulunamadı' });
      const ok = await argon2.verify(row.verifier, body.auth_material).catch(() => false);
      if (!ok) return reply.code(401).send({ error: 'şifre doğrulanamadı' });
      if (!db.prepare('SELECT 1 FROM users WHERE id=? AND verifier=? AND public_key=?').get(req.user.id,row.verifier,row.public_key)) return reply.code(409).send({error:'hesap değişti'});
      const tx = db.transaction(() => {
        if (body.key_blob) {
          db.prepare('UPDATE users SET sign_public_key = ?, key_blob = ? WHERE id = ?').run(
            body.sign_public_key,
            body.key_blob,
            req.user.id,
          );
        } else {
          db.prepare('UPDATE users SET sign_public_key = ? WHERE id = ?').run(body.sign_public_key, req.user.id);
        }
        // Keep QR/device approval verification in sync with account sign key.
        // Recovery-phrase sessions have no sessionDeviceId, so fall back to
        // this account's active primary device.
        const device = req.sessionDeviceId
          ? db.prepare('SELECT id FROM users_devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL').get(req.sessionDeviceId, req.user.id) as { id: string } | undefined
          : db.prepare('SELECT id FROM users_devices WHERE user_id = ? AND is_primary = 1 AND revoked_at IS NULL ORDER BY linked_at LIMIT 1').get(req.user.id) as { id: string } | undefined;
        if (device) db.prepare('UPDATE users_devices SET ed25519_public_key = ? WHERE id = ?').run(body.sign_public_key, device.id);
        appendKeyLog(req.user.id, row.public_key, body.sign_public_key);
      });
      tx();
      return reply.code(204).send();
    },
  );
}
