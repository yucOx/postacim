import crypto from 'node:crypto';

const sha256 = (value: Uint8Array): Buffer => crypto.createHash('sha256').update(value).digest();
const leafHash = (entryHash: string): Buffer => sha256(Buffer.concat([Buffer.from([0]), Buffer.from(entryHash, 'hex')]));
const nodeHash = (left: Buffer, right: Buffer): Buffer => sha256(Buffer.concat([Buffer.from([1]), left, right]));
const largestPowerOfTwoLessThan = (size: number): number => {
  let power = 1;
  while (power * 2 < size) power *= 2;
  return power;
};

const rootBytes = (entryHashes: string[]): Buffer => {
  if (entryHashes.length === 0) return sha256(Buffer.alloc(0));
  if (entryHashes.length === 1) return leafHash(entryHashes[0]!);
  const split = largestPowerOfTwoLessThan(entryHashes.length);
  return nodeHash(rootBytes(entryHashes.slice(0, split)), rootBytes(entryHashes.slice(split)));
};

/** RFC 6962 Merkle Tree Hash. Input values are 32-byte key_log hashes in hex. */
export function merkleRoot(entryHashes: string[]): string {
  return rootBytes(entryHashes).toString('hex');
}

const inclusionPath = (entryHashes: string[], index: number): Buffer[] => {
  if (entryHashes.length <= 1) return [];
  const split = largestPowerOfTwoLessThan(entryHashes.length);
  if (index < split) return [...inclusionPath(entryHashes.slice(0, split), index), rootBytes(entryHashes.slice(split))];
  return [...inclusionPath(entryHashes.slice(split), index - split), rootBytes(entryHashes.slice(0, split))];
};

/** Returns bottom-up sibling hashes for leaf index in first treeSize leaves. */
export function inclusionProof(entryHashes: string[], index: number, treeSize = entryHashes.length): string[] {
  if (!Number.isInteger(index) || !Number.isInteger(treeSize) || index < 0 || treeSize < 1 || index >= treeSize || treeSize > entryHashes.length) {
    throw new RangeError('invalid Merkle inclusion index');
  }
  return inclusionPath(entryHashes.slice(0, treeSize), index).map((hash) => hash.toString('hex'));
}

const consistencyPath = (oldSize: number, entryHashes: string[]): Buffer[] => {
  const newSize = entryHashes.length;
  // RFC 6962 rule 1: when the old tree is a complete subtree its root is the
  // proof's first element — the verifier seeds its old-chain with it. The
  // previous includeRoot=false branch dropped it and the RFC-correct client
  // rejected every proof.
  if (oldSize === newSize) return [rootBytes(entryHashes)];
  if (oldSize === 0) return [];
  const split = largestPowerOfTwoLessThan(newSize);
  if (oldSize <= split) {
    return [...consistencyPath(oldSize, entryHashes.slice(0, split)), rootBytes(entryHashes.slice(split))];
  }
  return [...consistencyPath(oldSize - split, entryHashes.slice(split)), rootBytes(entryHashes.slice(0, split))];
};

/** RFC 6962 consistency proof, returned oldest-subtree first. */
export function consistencyProof(entryHashes: string[], oldSize: number, newSize = entryHashes.length): string[] {
  if (!Number.isInteger(oldSize) || !Number.isInteger(newSize) || oldSize < 0 || oldSize > newSize || newSize > entryHashes.length) {
    throw new RangeError('invalid Merkle consistency size');
  }
  if (oldSize === 0 || oldSize === newSize) return [];
  return consistencyPath(oldSize, entryHashes.slice(0, newSize)).map((hash) => hash.toString('hex'));
}
