import { describe, expect, it } from 'vitest';
import { sasEmoji, sasEmojiPair, SAS_POOL } from './sas';
import { b64 } from '../crypto/bytes';

/** deterministik anahtar üretici — n → 32 bayt, tohum her n'de farklı */
const key = (seed: number): Uint8Array => {
  const u = new Uint8Array(32);
  for (let i = 0; i < 32; i++) u[i]! = (seed * 31 + i * 7 + 11) % 256;
  return u;
};

describe('SAS_POOL', () => {
  it('tam 64 emoji ve hepsi birbirinden farklı', () => {
    expect(SAS_POOL).toHaveLength(64);
    expect(new Set(SAS_POOL).size).toBe(64);
  });
});

describe('sasEmoji', () => {
  it('deterministik — aynı anahtar aynı diziyi üretir', async () => {
    const k = b64(key(1));
    expect(await sasEmoji(k)).toEqual(await sasEmoji(k));
  });

  it('çıktı havuzdan gelir, uzunluk count parametresini izler', async () => {
    const seven = await sasEmoji(b64(key(2)));
    expect(seven).toHaveLength(7);
    for (const e of seven) expect(SAS_POOL).toContain(e);

    const four = await sasEmoji(b64(key(2)), 4);
    expect(four).toHaveLength(4);
    // özet aynı → ilk 4 emoji yedişli dizinin öneki
    expect(four).toEqual(seven.slice(0, 4));
  });

  it('farklı anahtarlar (ortalama) farklı diziler üretir', async () => {
    const seqs = new Set<string>();
    for (let n = 0; n < 32; n++) seqs.add((await sasEmoji(b64(key(n)))).join(''));
    expect(seqs.size).toBe(32);
  });

  it('dağılım kabaca düzgün — SHA-256 baytları havuzu dengeli örnekler', async () => {
    // 200 anahtar × 7 emoji = 1400 seçim; beklenen ortalama ≈ 22/emoji.
    // Kabaca eşik: her emoji en az 5, en çok 45 kez (SHA-256 tekdüzeliğinde
    // güvenli bant; deterministik girdi olduğundan test flaky olmaz).
    const counts = new Map<string, number>();
    for (let n = 100; n < 300; n++) {
      for (const e of await sasEmoji(b64(key(n)))) {
        counts.set(e, (counts.get(e) ?? 0) + 1);
      }
    }
    expect(counts.size).toBe(SAS_POOL.length);
    for (const c of counts.values()) {
      expect(c).toBeGreaterThanOrEqual(5);
      expect(c).toBeLessThanOrEqual(45);
    }
  });
});

describe('sasEmojiPair', () => {
  const keyA = key(1);
  const keyB = key(2);
  const signA = key(3);
  const signB = key(4);

  it('sıra-invariant — iki taraf aynı diziyi hesaplar', async () => {
    expect(await sasEmojiPair(keyA, keyB)).toEqual(await sasEmojiPair(keyB, keyA));
  });

  it('imza anahtarları eklenirse damga gibi SAS da değişir', async () => {
    const v1 = await sasEmojiPair(keyA, keyB);
    const v2 = await sasEmojiPair(keyA, keyB, signA, signB);
    expect(v1).not.toEqual(v2);
    // ve genişletilmiş girdi de sıra-invariant
    expect(await sasEmojiPair(keyA, keyB, signA, signB)).toEqual(
      await sasEmojiPair(keyB, keyA, signB, signA),
    );
  });

  it('deterministik ve anahtar-duyarlı', async () => {
    expect(await sasEmojiPair(keyA, keyB)).toEqual(await sasEmojiPair(keyA, keyB));
    expect(await sasEmojiPair(keyA, keyB)).not.toEqual(await sasEmojiPair(keyA, key(5)));
  });
});
