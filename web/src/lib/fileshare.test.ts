// Şifreli dosya paylaşımı — istemci protokol testleri (lead karar 1/4/6).
// Kapsam: zarf kur/çöz (marker + JSON), dosya şifrele/çöz roundtrip, AAD
// bağlılığı (başka ek uuid'siyle açılamaz), istemci boyut reddi.
import { describe, expect, it } from 'vitest';
import { sodiumReady } from '../crypto/sodium';
import { unb64 } from '../crypto/bytes';
import { decryptText, encryptText } from '../crypto/message';
import {
  FILE_MARKER,
  MAX_ATTACHMENT_BYTES,
  buildFileBody,
  decryptFile,
  encryptFile,
  fileSnippet,
  fileTooLarge,
  newFileSecret,
  parseFileBody,
} from './fileshare';

await sodiumReady;

describe('dosya zarfı (marker + JSON)', () => {
  it('kur → çöz roundtrip: meta + anahtar birebir döner', () => {
    const { id, keyB64 } = newFileSecret();
    const body = buildFileBody({ id, name: 'foto.jpg', mime: 'image/jpeg', size: 1234 }, keyB64);
    expect(body.startsWith(FILE_MARKER)).toBe(true);
    const parsed = parseFileBody(body);
    expect(parsed).not.toBeNull();
    expect(parsed!.meta).toEqual({ id, name: 'foto.jpg', mime: 'image/jpeg', size: 1234 });
    expect(parsed!.key).toBe(keyB64);
  });

  it('zarf gövdesi mevcut mesaj şifreleme yolundan aynen geçer', () => {
    // gövde = send() şifreleme yoluyla taşınır: encryptText/decryptText roundtrip
    const key = new Uint8Array(32).fill(3);
    const { id, keyB64 } = newFileSecret();
    const body = buildFileBody({ id, name: 'a.bin', mime: 'application/octet-stream', size: 10 }, keyB64);
    const enc = encryptText('ch_1', 1, key, body, 'ch', { clientId: 'f-1', clientSentAt: 1 }, false, {
      senderId: 'u_1',
      index: 0,
    });
    const dec = decryptText('ch_1', 1, key, enc.nonce, enc.ciphertext, 'ch', { clientId: 'f-1', clientSentAt: 1 }, 'u_1');
    expect(dec.body.startsWith(FILE_MARKER)).toBe(true);
    expect(parseFileBody(dec.body)!.meta.id).toBe(id);
  });

  it('zarf olmayan gövde null döner; bozuk JSON null döner', () => {
    expect(parseFileBody('sadece metin')).toBeNull();
    expect(parseFileBody(FILE_MARKER + '{bozuk')).toBeNull();
    // alan eksik zarf (t !== 'file') da null
    expect(parseFileBody(FILE_MARKER + JSON.stringify({ t: 'msg', id: 'x' }))).toBeNull();
  });

  it('fileSnippet zarfta dosya adını, metinde metni döner', () => {
    const { id, keyB64 } = newFileSecret();
    expect(fileSnippet(buildFileBody({ id, name: 'rapor.pdf', mime: 'application/pdf', size: 5 }, keyB64))).toBe('rapor.pdf');
    expect(fileSnippet('merhaba')).toBe('merhaba');
  });
});

describe('dosya şifreleme (XChaCha20-Poly1305, AAD=file:<uuid>)', () => {
  it('roundtrip: çözülen baytlar girdiyle eşit', () => {
    const bytes = new Uint8Array(4096);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
    const { id, key } = newFileSecret();
    const blob = encryptFile(id, key, bytes);
    expect(blob.length).toBeGreaterThan(bytes.length); // nonce + MAC eklenir
    const out = decryptFile(id, key, blob);
    expect(Array.from(out)).toEqual(Array.from(bytes));
  });

  it('küçük ek ciphertext boyutu 256/1KiB/4KiB bucketına yuvarlanır', () => {
    const { id, key } = newFileSecret();
    for (const size of [1, 200, 800]) {
      const blob = encryptFile(id, key, new Uint8Array(size));
      expect([256, 1024, 4096]).toContain(blob.length);
      expect(decryptFile(id, key, blob).length).toBe(size);
    }
  });

  it('AAD bağlılığı: başka ek uuid ile açılamaz, yanlış anahtarla açılamaz', () => {
    const { id, key } = newFileSecret();
    const blob = encryptFile(id, key, new Uint8Array([1, 2, 3]));
    const other = newFileSecret();
    expect(() => decryptFile(other.id, key, blob)).toThrow();
    expect(() => decryptFile(id, other.key, blob)).toThrow();
  });

  it('bozuk/kısa blob reddedilir', () => {
    const { id, key } = newFileSecret();
    expect(() => decryptFile(id, key, new Uint8Array(8))).toThrow();
    const blob = encryptFile(id, key, new Uint8Array([9]));
    blob[blob.length - 1] ^= 0xff; // MAC boz
    expect(() => decryptFile(id, key, blob)).toThrow();
  });

  it('newFileSecret: uuid biçimi + 32B anahtar (b64 çözülünce)', () => {
    const { id, key, keyB64 } = newFileSecret();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(key.length).toBe(32);
    expect(unb64(keyB64).length).toBe(32);
  });
});

describe('istemci boyut reddi', () => {
  it('tavan üstü reddedilir, tavan ve altı geçer', () => {
    expect(fileTooLarge(new Uint8Array(MAX_ATTACHMENT_BYTES + 1))).toBe(true);
    expect(fileTooLarge(new Uint8Array(MAX_ATTACHMENT_BYTES))).toBe(false);
    expect(fileTooLarge(new Uint8Array(1024))).toBe(false);
  });
});

describe('voice notes', () => {
  const note = { seconds: 5, bars: Array(36).fill(20) };
  const meta = { id: 'voice', name: 'clip.webm', size: 12, mime: 'audio/webm;codecs=opus', note };
  it('keeps waveform and duration in the existing attachment envelope', () => {
    expect(parseFileBody(buildFileBody(meta, 'key'))?.meta).toEqual(meta);
  });
  it('treats invalid note metadata as a regular attachment', () => {
    for (const bad of [{ mime: 'text/html' }, { note: { ...note, seconds: 150 } },
      { note: { ...note, bars: [1] } }, { note: { ...note, bars: Array(36).fill(-1) } }]) {
      const file = parseFileBody(buildFileBody({ ...meta, ...bad }, 'key'));
      expect(file?.meta.id).toBe(meta.id);
      expect(file?.meta.note).toBeUndefined();
    }
  });
});
