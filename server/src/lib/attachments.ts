import { config } from '../config.js';
import { db } from '../db.js';

// Şifreli dosya eki — sunucu tarafı yardımcıları. Zero-knowledge sözleşme:
// buradaki hiçbir kod `data` BLOB'unun içeriğine bakmaz; yalnız boyut ve
// kapsam metadata'sı işlenir, `data` asla loglanmaz.

export const maxAttachmentBytes = config.maxAttachmentMb * 1024 * 1024;

// istemci üretimi uuid (crypto.randomUUID biçimi — client_id ile aynı şablon)
export const ATTACHMENT_ID_RE = /^[0-9a-f-]{36}$/;

interface AttachmentRow {
  id: string;
  scope: 'ch' | 'dm' | 'gdm';
  channel_id: string;
  message_id: number;
  sender_id: string;
  size: number;
  data: Buffer;
}

// Prepared once — istek yolunda string-built SQL yok (messageDel deseni)
export const attachInsert = db.prepare(
  'INSERT INTO attachments(id, scope, channel_id, message_id, sender_id, size, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
);
/** "herkes için sil" kaskadı — mesaj tombstone'lanırken blob da düşer */
export const attachDeleteForMessage = db.prepare(
  'DELETE FROM attachments WHERE scope = ? AND message_id = ?',
);
export const attachGet = db.prepare(
  'SELECT id, scope, channel_id, message_id, sender_id, size, data FROM attachments WHERE id = ?',
);

export function getAttachment(id: string): AttachmentRow | undefined {
  return attachGet.get(id) as AttachmentRow | undefined;
}

// multipart/form-data alanları dize olarak gelir ('1' gibi); JSON gövdede
// zaten sayıdırlar. Sayısal mesaj alanlarını tek noktadan tiple — biçim
// bozuksa Number NaN üretir, mevcut doğrulama 400 ile reddeder.
const NUMERIC_FIELDS = ['key_version', 'sent_at_client', 'reply_to', 'expires_at'] as const;

export function coerceMultipartFields(body: Record<string, unknown>): void {
  for (const k of NUMERIC_FIELDS) {
    const v = body[k];
    if (typeof v === 'string' && v !== '') body[k] = Number(v);
  }
}

// multipart gönderimde `file` parçası Buffer olarak gövdeye iliştirilir
// (attachFieldsToBody: 'keyValues'); JSON gönderimde alan yoktur → null
export function attachedFileOf(body: Record<string, unknown>): Buffer | null {
  const f = (body as { file?: unknown }).file;
  return Buffer.isBuffer(f) ? f : null;
}
