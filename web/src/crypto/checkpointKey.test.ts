import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createPublicKey } from 'node:crypto';
import { CHECKPOINT_PUBLIC_KEY_B64 } from './keyTransparency';

/** Rotasyon sürüklenme testi: istemciye gömülü checkpoint public key'i ile
 *  repodaki PEM aynı anahtar olmalı. Keypair rotasyonu ÜÇ kopyayı birlikte
 *  döndürmek zorunda: GH secret + scripts/checkpoint-public-key.pem + bu
 *  sabit. Eksik dönerse CI kırmızı basar — canlıda istemci doğrulaması
 *  kör kalmasın (2026-12-27 bulgusu). */
describe('checkpoint public key rotasyon hizası', () => {
  it('gömülü sabit = repo PEM raw anahtarı', () => {
    const pem = readFileSync('scripts/checkpoint-public-key.pem', 'utf8');
    const raw = createPublicKey(pem).export({ type: 'spki', format: 'der' }).subarray(-32);
    expect(CHECKPOINT_PUBLIC_KEY_B64).toBe(raw.toString('base64'));
  });
});
