import { describe, expect, it } from 'vitest';
import { randomBytes } from './bytes';
import { decapsulatePq, encapsulatePq, epochKeyFromDhOnly, epochKeyFromHybrid, generatePqKeyPair, PQ_CIPHERTEXT_BYTES, PQ_PUBLIC_KEY_BYTES } from './pqEpoch';

describe('ML-KEM-768 hybrid epoch', () => {
  it('encapsulate/decapsulate roundtrip', () => {
    const pair = generatePqKeyPair();
    const box = encapsulatePq(pair.publicKey);
    expect(pair.publicKey).toHaveLength(PQ_PUBLIC_KEY_BYTES);
    expect(box.ciphertext).toHaveLength(PQ_CIPHERTEXT_BYTES);
    expect(Array.from(decapsulatePq(pair.secretKey, box.ciphertext))).toEqual(Array.from(box.sharedSecret));
  });

  it('wrong secret key does not reproduce shared secret', () => {
    const pair = generatePqKeyPair();
    const wrong = generatePqKeyPair();
    const box = encapsulatePq(pair.publicKey);
    expect(Array.from(decapsulatePq(wrong.secretKey, box.ciphertext))).not.toEqual(Array.from(box.sharedSecret));
  });

  it('combiner is deterministic and binds context', () => {
    const dh = randomBytes(32);
    const pq = randomBytes(32);
    const a = epochKeyFromHybrid(dh, pq, 'ch-1', 4, ['u1', 'dev1']);
    expect(Array.from(a)).toEqual(Array.from(epochKeyFromHybrid(dh, pq, 'ch-1', 4, ['u1', 'dev1'])));
    expect(Array.from(a)).not.toEqual(Array.from(epochKeyFromHybrid(randomBytes(32), pq, 'ch-1', 4, ['u1', 'dev1'])));
    expect(Array.from(a)).not.toEqual(Array.from(epochKeyFromHybrid(dh, pq, 'ch-2', 4, ['u1', 'dev1'])));
  });

  it('DH or PQ changes alter combined epoch', () => {
    const dh = randomBytes(32);
    const pq = randomBytes(32);
    const baseline = epochKeyFromHybrid(dh, pq, 'ch', 1);
    expect(Array.from(baseline)).not.toEqual(Array.from(epochKeyFromHybrid(randomBytes(32), pq, 'ch', 1)));
    expect(Array.from(baseline)).not.toEqual(Array.from(epochKeyFromHybrid(dh, randomBytes(32), 'ch', 1)));
  });

  it('PQ-less fallback is domain-separated from hybrid mode', () => {
    const dh = randomBytes(32);
    expect(Array.from(epochKeyFromDhOnly(dh, 'ch', 1))).not.toEqual(Array.from(epochKeyFromHybrid(dh, randomBytes(32), 'ch', 1)));
  });

  it('rejects malformed public key and ciphertext before KEM call', () => {
    expect(() => encapsulatePq(new Uint8Array(PQ_PUBLIC_KEY_BYTES - 1))).toThrow();
    const pair = generatePqKeyPair();
    expect(() => decapsulatePq(pair.secretKey, new Uint8Array(PQ_CIPHERTEXT_BYTES - 1))).toThrow();
  });
});
