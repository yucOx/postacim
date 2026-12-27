import { db } from '../db.js';

// Kaybolan mesajlar — saatlik janitor süpürmesi. Süresi geçen satırlar v12
// tombstone mekanizmasına çevrilir: deleted=1, nonce/ciphertext NULL. deleted_by
// bilinçli olarak NULL kalır (insan silmedi); satır ve id kalır — history
// sayfalama ve tepki/yanıt çapaları bozulmaz. Yayın (WS message:deleted)
// YOK: çevrimiçi istemciler süreyi kendi render süpürmesiyle uygular,
// çevrimdışılar bir sonraki history çekiminde tombstone'u görür.
const TABLES = ['messages', 'dm_messages', 'gdm_messages'] as const;
const SCOPES: Record<(typeof TABLES)[number], 'ch' | 'dm' | 'gdm'> = {
  messages: 'ch',
  dm_messages: 'dm',
  gdm_messages: 'gdm',
};

const expireStmts = TABLES.map((t) =>
  db.prepare(
    `UPDATE ${t} SET deleted = 1, deleted_by = NULL, deleted_at = ?, nonce = NULL, ciphertext = NULL
     WHERE expires_at IS NOT NULL AND expires_at < ? AND deleted = 0`,
  ),
);

export function expireExpiredMessages(): number {
  const now = Date.now();
  let changed = 0;
  for (let i = 0; i < TABLES.length; i++) {
    const t = TABLES[i]!;
    // tombstone zarfı yok eder — önce bağlı ek blob'larını düşür ki
    // çözülemez ölü ağırlık kalmasın (dosya anahtarı zarfın içindeydi)
    const ids = db.prepare(`SELECT id FROM ${t} WHERE expires_at IS NOT NULL AND expires_at < ? AND deleted = 0`).all(now) as { id: number }[];
    for (let start = 0; start < ids.length; start += 500) {
      const batch = ids.slice(start, start + 500);
      const ph = batch.map(() => '?').join(',');
      db.prepare(`DELETE FROM attachments WHERE scope = ? AND message_id IN (${ph})`).run(SCOPES[t], ...batch.map((r) => r.id));
    }
    changed += expireStmts[i]!.run(now, now).changes;
  }
  return changed;
}
