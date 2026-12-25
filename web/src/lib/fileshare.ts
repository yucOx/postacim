// Şifreli dosya paylaşımı — istemci tarafı protokolü (lead karar 1).
//
// Model: dosya için rastgele 32B anahtar üretilir; blob XChaCha20-Poly1305
// ile AAD=`file:<uuid>` altında şifrelenir (nonce ‖ ct olarak taşınır).
// Anahtar + meta, MEVCUT mesaj gövdesi şifreleme yolunun içine bir JSON zarf
// olarak konur — gövde metni `\u0000pgvfile:` marker'ı ile başlar. Erişim
// kontrolü mesajla birebir: mesajı okuyabilen herkes dosyayı da çözer;
// yeni anahtar dağıtım makinesi yok, rekey semantiği mesaj semantiğidir.
import { validNote, type VoiceNote } from './voiceNote';
import { sodium } from '../crypto/sodium';
import { b64, concat, randomBytes, unb64 } from '../crypto/bytes';
import type { MsgScope } from '../crypto/message';
import { apiRaw } from '../api/client';

export const FILE_MARKER = '\u0000pgvfile:';

// sunucu tavanıyla aynı default (env PGV_MAX_ATTACHMENT_MB) — istemci de
// reddeder, sunucu 413'le savunur
export const MAX_ATTACHMENT_MB = 8;
export const MAX_ATTACHMENT_BYTES = MAX_ATTACHMENT_MB * 1024 * 1024;
const BUCKETS = [256, 1024, 4096] as const;
const PAD_MAGIC = 0x50475650;
const PAD_HEADER = 8;

export function attachmentBucketSize(total: number): number {
  for (const bucket of BUCKETS) if (total <= bucket) return bucket;
  return Math.ceil(total / 4096) * 4096;
}

export function encryptedAttachmentSize(plainBytes: number): number {
  return attachmentBucketSize(24 + 16 + PAD_HEADER + plainBytes);
}

export function fileTooLarge(bytes: Uint8Array): boolean {
  return bytes.length > MAX_ATTACHMENT_BYTES;
}

export type FileDraft = { name: string; mime: string; bytes: Uint8Array; note?: VoiceNote };

export interface FileMeta {
  note?: VoiceNote;
  /** istemci üretimi uuid — ek indirme anahtarı (GET /<scope>/attachments/:id) */
  id: string;
  name: string;
  mime: string;
  size: number;
}

// marker + JSON zarfı — şifrelemeden ÖNCE plaintext gövdesi olarak kurulur
export function buildFileBody(meta: FileMeta, keyB64: string): string {
  return FILE_MARKER + JSON.stringify({ t: 'file', id: meta.id, key: keyB64, name: meta.name, mime: meta.mime, size: meta.size, note: meta.note });
}

/** marker'lı gövdeyi çözer: meta + dosya anahtarı (b64). Zarfsa null. */
export function parseFileBody(body: string): { meta: FileMeta; key: string } | null {
  if (!body.startsWith(FILE_MARKER)) return null;
  try {
    const v = JSON.parse(body.slice(FILE_MARKER.length)) as {
      t?: string; id?: unknown; key?: unknown; name?: unknown; mime?: unknown; size?: unknown; note?: unknown;
    };
    if (
      v.t !== 'file' ||
      typeof v.id !== 'string' || v.id.length === 0 ||
      typeof v.key !== 'string' || v.key.length === 0 ||
      typeof v.name !== 'string' ||
      typeof v.mime !== 'string' ||
      typeof v.size !== 'number'
    ) {
      return null;
    }
    const meta: FileMeta = { id: v.id, name: v.name, mime: v.mime, size: v.size };
    if (validNote(v.note, v.mime)) meta.note = v.note;
    return { meta, key: v.key };
  } catch {
    return null;
  }
}

/** yanıt/alıntı gibi kısa gösterimlerde zarfın okunur hâli — dosya adı */
export function fileSnippet(body: string): string {
  const parsed = parseFileBody(body);
  return parsed ? parsed.meta.name : body;
}

// XChaCha20-Poly1305 sabitleri (message.ts'teki SIG_LEN deseni)
const NONCE_LEN = 24;
const TAG_LEN = 16;

/** blob = nonce(24) ‖ ct — AAD dosya uuid'sine bağlı, başka ekte açılamaz */
export function encryptFile(id: string, key: Uint8Array, bytes: Uint8Array): Uint8Array {
  const nonce = randomBytes(NONCE_LEN);
  const target = attachmentBucketSize(NONCE_LEN + TAG_LEN + PAD_HEADER + bytes.length);
  const plain = new Uint8Array(target - NONCE_LEN - TAG_LEN);
  new DataView(plain.buffer).setUint32(0, PAD_MAGIC, true);
  new DataView(plain.buffer).setUint32(4, bytes.length, true);
  plain.set(bytes, PAD_HEADER);
  if (plain.length > PAD_HEADER + bytes.length) plain.set(randomBytes(plain.length - PAD_HEADER - bytes.length), PAD_HEADER + bytes.length);
  const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plain, `file:${id}`, null, nonce, key);
  return concat(nonce, ct);
}

/** çözemezse (yanlış anahtar/AAD/bozuk bayt) fırlatır — AAD doğrulaması MAC'te */
export function decryptFile(id: string, key: Uint8Array, blob: Uint8Array): Uint8Array {
  if (blob.length < NONCE_LEN + TAG_LEN) throw new Error('bozuk ek verisi');
  const plain = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
    null,
    blob.subarray(NONCE_LEN),
    `file:${id}`,
    blob.subarray(0, NONCE_LEN),
    key,
  );
  if (plain.length >= PAD_HEADER && new DataView(plain.buffer, plain.byteOffset, plain.byteLength).getUint32(0, true) === PAD_MAGIC) {
    const size = new DataView(plain.buffer, plain.byteOffset, plain.byteLength).getUint32(4, true);
    if (size > plain.length - PAD_HEADER) throw new Error('bozuk ek verisi');
    return plain.slice(PAD_HEADER, PAD_HEADER + size);
  }
  return plain;
}

// dm_/gdm_ kanal id'leri kapsamı kendisi taşır (MsgDelete ile aynı kural)
export const scopeOf = (channelId: string): MsgScope =>
  channelId.startsWith('gdm_') ? 'gdm' : channelId.startsWith('dm_') ? 'dm' : 'ch';

/** GET + çöz + AAD doğrula → çözülmüş Blob (mime zarftan) */
export async function downloadAttachment(scope: MsgScope, meta: FileMeta, key: string): Promise<Blob> {
  const res = await apiRaw(`/${scope}/attachments/${encodeURIComponent(meta.id)}`);
  const blob = new Uint8Array(await res.arrayBuffer());
  const pt = decryptFile(meta.id, unb64(key), blob);
  return new Blob([pt.buffer as ArrayBuffer], { type: meta.mime });
}

/** yeni ek için uuid + 32B dosya anahtarı (b64) üret */
export function newFileSecret(): { id: string; key: Uint8Array; keyB64: string } {
  const id = crypto.randomUUID();
  const key = randomBytes(32);
  return { id, key, keyB64: b64(key) };
}
