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
      'acaa04663a8547a2f70c60cc18f9378796b13c4f9a08f70d6adae662365b30c6',
      '28fb81e496897e0ce886f08602392e9239b65c659041e5202163e58ad898f444',
      '1da033bf8927ed69376d91533748494f7f5e88c20603dede2afc9bfd43d46f17',
    ]);
  });

  it('rejects invalid proof sizes', () => {
    expect(() => inclusionProof(leaves, -1, 4)).toThrow();
    expect(() => inclusionProof(leaves, 4, 4)).toThrow();
    expect(() => consistencyProof(leaves, 0, 5)).not.toThrow();
    expect(() => consistencyProof(leaves, 4, 3)).toThrow();
  });
});
