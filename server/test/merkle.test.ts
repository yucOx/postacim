import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { consistencyProof, inclusionProof, merkleRoot } from '../src/lib/merkle';

const leaves = ['00', '01', '02', '03', '04'].map((byte) => byte.repeat(32));

describe('RFC 6962 Merkle tree', () => {
  it('matches fixed roots for empty through four leaves', () => {
    expect(merkleRoot([])).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(merkleRoot(leaves.slice(0, 1))).toBe('7f9c9e31ac8256ca2f258583df262dbc7d6f68f2a03043d5c99a4ae5a7396ce9');
    expect(merkleRoot(leaves.slice(0, 2))).toBe('28fb81e496897e0ce886f08602392e9239b65c659041e5202163e58ad898f444');
    expect(merkleRoot(leaves.slice(0, 3))).toBe('ba8d94b7fbcecae7b81c4c80574fe24734a6917bf9c1ecd66ff3e0c34ead4620');
    expect(merkleRoot(leaves.slice(0, 4))).toBe('fdea52008cdae79fa8bf806261959e23f5e11681646a2fa2bc9b5e56b32030a2');
  });

  it('returns an inclusion proof for a leaf', () => {
    const proof = inclusionProof(leaves, 2, 4);
    expect(proof).toEqual([
      'acaa04663a8547a2f70c60cc18f9378796b13c4f9a08f70d6adae662365b30c6',
      '28fb81e496897e0ce886f08602392e9239b65c659041e5202163e58ad898f444',
    ]);
  });

  it('returns consistency proof for 3 to 5 leaves', () => {
    expect(consistencyProof(leaves, 3, 5)).toEqual([
      'cba8c596120bdb69debbd923d92cba948bde7c7d06a465a1bb7d98d3116038fa',
      'acaa04663a8547a2f70c60cc18f9378796b13c4f9a08f70d6adae662365b30c6',
      '28fb81e496897e0ce886f08602392e9239b65c659041e5202163e58ad898f444',
      '1da033bf8927ed69376d91533748494f7f5e88c20603dede2afc9bfd43d46f17',
    ]);
  });

  // RFC 6962 §2.1.2 verifier — istemcinin (web/src/crypto/keyTransparency.ts)
  // doğrulayıcısıyla aynı algoritma; üretim ile doğrulama burada kilitlenir
  const verifyConsistency = (oldRoot: string, newRoot: string, m: number, n: number, proof: string[]): boolean => {
    if (m === 0) return true;
    if (m === n) return oldRoot === newRoot && proof.length === 0;
    const H = (l: string, r: string): string => {
      const c = crypto.createHash('sha256');
      c.update(Buffer.from([1]));
      c.update(Buffer.from(l, 'hex'));
      c.update(Buffer.from(r, 'hex'));
      return c.digest('hex');
    };
    let fn = m - 1;
    let sn = n - 1;
    let cursor = 0;
    let first = proof[cursor]!;
    let second = first;
    cursor++;
    while ((fn & 1) === 1) {
      fn >>= 1;
      sn >>= 1;
    }
    while (cursor < proof.length) {
      const sib = proof[cursor++]!;
      if ((fn & 1) === 1 || fn === sn) {
        first = H(sib, first);
        second = H(sib, second);
        while ((fn & 1) === 0 && fn !== 0) {
          fn >>= 1;
          sn >>= 1;
        }
      } else {
        second = H(second, sib);
      }
      fn >>= 1;
      sn >>= 1;
    }
    return first === oldRoot && second === newRoot;
  };

  it('consistency proofs verify for every size pair through five leaves', () => {
    for (let n = 1; n <= 5; n++) {
      for (let m = 1; m <= n; m++) {
        const proof = consistencyProof(leaves, m, n);
        const ok = verifyConsistency(merkleRoot(leaves.slice(0, m)), merkleRoot(leaves.slice(0, n)), m, n, proof);
        expect(ok, `${m}→${n}`).toBe(true);
      }
    }
  });

  it('rejects invalid proof sizes', () => {
    expect(() => inclusionProof(leaves, -1, 4)).toThrow();
    expect(() => inclusionProof(leaves, 4, 4)).toThrow();
    expect(() => consistencyProof(leaves, 0, 5)).not.toThrow();
    expect(() => consistencyProof(leaves, 4, 3)).toThrow();
  });
});
