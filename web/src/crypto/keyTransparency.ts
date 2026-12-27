import { api } from '../api/client';
import { concat, fromHex, toHex, unb64 } from './bytes';
import { openMetadata, sealMetadata } from './metadataIntegrity';
import { sodium, sodiumReady } from './sodium';
import { keyLogEntryHash } from './keyLogHash';

export interface MerkleHead {
  tree_size: number;
  root: string;
}

export interface MerkleCheckpoint extends MerkleHead {
  timestamp: number;
  server: string;
  ci_signature: string;
}

const STATE_KEY = 'pgv.keytransparency.state';
export const CHECKPOINT_PUBLIC_KEY_B64 = '6IlM454rTpNWmELw6GGSjxpsT+/WOhm14xfp8rGfOrE=';
export const CHECKPOINT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const CHECKPOINT_RAW_URL = 'https://raw.githubusercontent.com/yucOx/postacim/checkpoints/keylog-checkpoint.json';
const enc = new TextEncoder();

const sha256 = async (value: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', value as BufferSource));
const leafHash = async (entryHash: string): Promise<Uint8Array> =>
  sha256(concat(new Uint8Array([0]), fromHex(entryHash)));
const nodeHash = async (left: Uint8Array, right: Uint8Array): Promise<Uint8Array> =>
  sha256(concat(new Uint8Array([1]), left, right));

export async function merkleRoot(entryHashes: string[]): Promise<string> {
  if (!entryHashes.length) return toHex(await sha256(new Uint8Array()));
  const leaves: Uint8Array[] = [];
  for (const hash of entryHashes) leaves.push(await leafHash(hash));
  const root = async (items: Uint8Array[]): Promise<Uint8Array> => {
    if (items.length === 1) return items[0]!;
    let split = 1;
    while (split * 2 < items.length) split *= 2;
    return nodeHash(await root(items.slice(0, split)), await root(items.slice(split)));
  };
  return toHex(await root(leaves));
}

/** Recompute checkpoint root from the exact ledger prefix it claims to cover. */
export async function verifyMerklePrefixConsistency(entryHashes: string[], oldSize: number, oldRoot: string): Promise<boolean> {
  if (!Number.isInteger(oldSize) || oldSize < 0 || oldSize > entryHashes.length || !/^[0-9a-f]{64}$/.test(oldRoot)) return false;
  return (await merkleRoot(entryHashes.slice(0, oldSize))) === oldRoot;
}

async function localInclusionPath(entryHashes: string[], index: number): Promise<string[]> {
  if (entryHashes.length <= 1) return [];
  const split = 2 ** Math.floor(Math.log2(entryHashes.length - 1));
  if (index < split) return [...await localInclusionPath(entryHashes.slice(0, split), index), toHex(await merkleRootBytes(entryHashes.slice(split)))];
  return [...await localInclusionPath(entryHashes.slice(split), index - split), toHex(await merkleRootBytes(entryHashes.slice(0, split)))];
}

async function merkleRootBytes(entryHashes: string[]): Promise<Uint8Array> {
  if (entryHashes.length === 0) return sha256(new Uint8Array());
  if (entryHashes.length === 1) return leafHash(entryHashes[0]!);
  const split = 2 ** Math.floor(Math.log2(entryHashes.length - 1));
  return nodeHash(await merkleRootBytes(entryHashes.slice(0, split)), await merkleRootBytes(entryHashes.slice(split)));
}

export async function localInclusionProof(entryHashes: string[], index: number, treeSize = entryHashes.length): Promise<string[]> {
  if (!Number.isInteger(index) || !Number.isInteger(treeSize) || treeSize < 1 || treeSize > entryHashes.length || index < 0 || index >= treeSize) throw new RangeError('invalid Merkle inclusion index');
  return localInclusionPath(entryHashes.slice(0, treeSize), index);
}

export async function verifyInclusion(
  entryHash: string,
  index: number,
  treeSize: number,
  proof: string[],
  expectedRoot: string,
): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(entryHash) || !/^[0-9a-f]{64}$/.test(expectedRoot) || !Number.isInteger(index) || !Number.isInteger(treeSize) || treeSize < 1 || index < 0 || index >= treeSize) return false;
  let hash = await leafHash(entryHash);
  let fn = index;
  let sn = treeSize - 1;
  let cursor = 0;
  while (sn > 0) {
    const sibling = proof[cursor++];
    if (!sibling || !/^[0-9a-f]{64}$/.test(sibling)) return false;
    const siblingHash = fromHex(sibling);
    if ((fn & 1) === 1 || fn === sn) {
      hash = await nodeHash(siblingHash, hash);
      while ((fn & 1) === 0 && fn !== 0) { fn >>= 1; sn >>= 1; }
    } else {
      hash = await nodeHash(hash, siblingHash);
    }
    fn >>= 1;
    sn >>= 1;
  }
  return cursor === proof.length && toHex(hash) === expectedRoot;
}

export async function verifyConsistency(
  oldRoot: string,
  newRoot: string,
  oldSize: number,
  newSize: number,
  proof: string[],
): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(oldRoot) || !/^[0-9a-f]{64}$/.test(newRoot) || !Number.isInteger(oldSize) || !Number.isInteger(newSize) || oldSize < 0 || oldSize > newSize || newSize < 1) return false;
  if (oldSize === 0) return true;
  if (oldSize === newSize) return oldRoot === newRoot && proof.length === 0;
  if (!proof.length || proof.some((hash) => !/^[0-9a-f]{64}$/.test(hash))) return false;
  let fn = oldSize - 1;
  let sn = newSize - 1;
  let cursor = 0;
  let first = fromHex(proof[cursor++]!);
  let second = first;
  while ((fn & 1) === 1) { fn >>= 1; sn >>= 1; }
  while (cursor < proof.length) {
    if (sn === 0) return false;
    const sibling = fromHex(proof[cursor++]!);
    if ((fn & 1) === 1 || fn === sn) {
      first = await nodeHash(sibling, first);
      second = await nodeHash(sibling, second);
      while ((fn & 1) === 0 && fn !== 0) { fn >>= 1; sn >>= 1; }
    } else {
      second = await nodeHash(second, sibling);
    }
    fn >>= 1;
    sn >>= 1;
  }
  return toHex(first) === oldRoot && toHex(second) === newRoot;
}

export function loadKtState(): MerkleHead | null {
  if (typeof localStorage === 'undefined') return null;
  return openMetadata<MerkleHead>(localStorage.getItem(STATE_KEY), () => localStorage.removeItem(STATE_KEY));
}

export function saveKtState(state: MerkleHead): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(STATE_KEY, sealMetadata(state));
}

export function clearKtState(): void {
  try { localStorage.removeItem(STATE_KEY); } catch { /* storage disabled */ }
}

export const canonicalCheckpoint = (checkpoint: MerkleCheckpoint): string =>
  JSON.stringify({ tree_size: checkpoint.tree_size, root: checkpoint.root, timestamp: checkpoint.timestamp, server: checkpoint.server });

export async function verifyCheckpointSignature(checkpoint: MerkleCheckpoint, publicKeyB64 = CHECKPOINT_PUBLIC_KEY_B64): Promise<boolean> {
  try {
    await sodiumReady;
    return sodium.crypto_sign_verify_detached(
      unb64(checkpoint.ci_signature),
      enc.encode(canonicalCheckpoint(checkpoint)),
      unb64(publicKeyB64),
    );
  } catch { return false; }
}

export async function fetchCheckpoint(): Promise<MerkleCheckpoint | null> {
  const response = await fetch(`${CHECKPOINT_RAW_URL}?t=${Date.now()}`, { cache: 'no-store' }).catch(() => null);
  if (!response?.ok) return null;
  const candidate = await response.json() as Partial<MerkleCheckpoint>;
  if (!Number.isInteger(candidate.tree_size) || typeof candidate.root !== 'string' || typeof candidate.timestamp !== 'number' || typeof candidate.server !== 'string' || typeof candidate.ci_signature !== 'string') throw new Error('malformed checkpoint');
  // stale = our CI is late, not proof of an attack: treat it like 'unreachable'
  if (Date.now() - candidate.timestamp > CHECKPOINT_MAX_AGE_MS) return null;
  return candidate as MerkleCheckpoint;
}

export async function verifyHead(
  head: MerkleHead,
  checkpoint?: MerkleCheckpoint | null,
  verifySig: (cp: MerkleCheckpoint) => Promise<boolean> | boolean = verifyCheckpointSignature,
): Promise<{ ok: true } | { ok: false; warning: string }> {
  if (!Number.isInteger(head.tree_size) || head.tree_size < 0 || !/^[0-9a-f]{64}$/.test(head.root)) return { ok: false, warning: 'anahtar defteri Merkle head biçimi geçersiz' };
  if (checkpoint) {
    const checkpointFresh = Number.isInteger(checkpoint.timestamp) && checkpoint.timestamp <= Date.now() && Date.now() - checkpoint.timestamp <= CHECKPOINT_MAX_AGE_MS;
    if (!checkpointFresh || !await verifySig(checkpoint)) {
      return { ok: false, warning: 'anahtar defteri imzalı checkpoint ile uyuşmuyor' };
    }
    // checkpoint ZEMİN: günlük CI koşumları arasında defter sağlıklı biçimde
    // büyür — katı eşitlik şart değil (2026-12-27 bulgusu: ilk gerçek
    // kullanıcı re-login'i log'u 79→80 büyütünce herkese bandı bastı).
    // geride = geri sarma (alarm), aynı boy + farklı root = fork (alarm),
    // ileride = checkpoint konumundan head'e Merkle consistency kanıtı;
    // eski kök checkpoint köküne eşit olmalı.
    if (checkpoint.tree_size === head.tree_size) {
      if (checkpoint.root !== head.root) return { ok: false, warning: 'anahtar defteri imzalı checkpoint ile uyuşmuyor' };
    } else if (checkpoint.tree_size < head.tree_size) {
      // a failed request throws: 'could not check', callers must not alarm
      const proof = await api<{ old_size: number; new_size: number; old_root: string; new_root: string; proof: string[] }>(`/keys/log/proof/consistency?old=${checkpoint.tree_size}&new=${head.tree_size}`);
      if (proof.old_size !== checkpoint.tree_size || proof.new_size !== head.tree_size || proof.old_root !== checkpoint.root || proof.new_root !== head.root || !await verifyConsistency(checkpoint.root, head.root, checkpoint.tree_size, head.tree_size, proof.proof)) {
        return { ok: false, warning: 'anahtar defteri imzalı checkpoint ile uyuşmuyor' };
      }
    } else {
      return { ok: false, warning: 'anahtar defteri imzalı checkpoint ile uyuşmuyor' };
    }
  }
  const stored = loadKtState();
  if (!stored) { saveKtState(head); return { ok: true }; }
  if (head.tree_size < stored.tree_size) return { ok: false, warning: 'anahtar defteri eski Merkle epokuna döndü' };
  if (head.tree_size === stored.tree_size) return stored.root === head.root ? { ok: true } : { ok: false, warning: 'anahtar defteri Merkle root çelişkisi' };
  const proof = await api<{ old_size: number; new_size: number; old_root: string; new_root: string; proof: string[] }>(`/keys/log/proof/consistency?old=${stored.tree_size}&new=${head.tree_size}`);
  if (proof.old_size !== stored.tree_size || proof.new_size !== head.tree_size || proof.old_root !== stored.root || proof.new_root !== head.root || !await verifyConsistency(stored.root, head.root, stored.tree_size, head.tree_size, proof.proof)) {
    return { ok: false, warning: 'anahtar defteri Merkle consistency proof doğrulanamadı' };
  }
  saveKtState(head);
  return { ok: true };
}

export async function verifyInclusionEntry(
  entryHash: string,
  index: number,
  head: MerkleHead,
): Promise<boolean> {
  const proof = await api<{ index: number; tree_size: number; leaf: string; root: string; proof: string[] }>(`/keys/log/proof/inclusion?index=${index}&tree_size=${head.tree_size}`);
  return proof.index === index && proof.tree_size === head.tree_size && proof.leaf === entryHash && proof.root === head.root && verifyInclusion(entryHash, index, head.tree_size, proof.proof, head.root);
}

export interface BootstrapKeyVerification {
  ok: boolean;
  /** Per-user failures do not invalidate keys that have valid inclusion proofs. */
  verifiedPublicKeys: Record<string, string>;
  unverifiedUserIds: string[];
  /** network/429/5xx: nothing was checked, nothing was contradicted */
  unavailable?: boolean;
  warning?: string;
}

export async function verifyBootstrapPublicKeysDetailed(publicKeys: Record<string, string>): Promise<BootstrapKeyVerification> {
  if (Object.keys(publicKeys).length === 0) return { ok: true, verifiedPublicKeys: {}, unverifiedUserIds: [] };
  try {
    const head = await api<{ tree_size?: number; root?: string }>('/keys/log/head');
    if (!Number.isInteger(head.tree_size) || typeof head.root !== 'string') {
      return { ok: false, verifiedPublicKeys: {}, unverifiedUserIds: [], warning: 'sunucunun Merkle head yanıtı eksik' };
    }
    const verified = await verifyHead({ tree_size: head.tree_size as number, root: head.root }, await fetchCheckpoint());
    if (!verified.ok) return { ok: false, verifiedPublicKeys: {}, unverifiedUserIds: [], warning: verified.warning };
    const entries: { id: number; user_id: string; public_key: string; sign_public_key?: string | null; prev_hash?: string; entry_hash: string }[] = [];
    let after = 0;
    for (;;) {
      const page = await api<{ entries: typeof entries }>(`/keys/log?after=${after}&limit=500`);
      if (!page.entries.length) break;
      entries.push(...page.entries);
      after = page.entries[page.entries.length - 1]!.id;
      if (page.entries.length < 500) break;
    }
    // someone may register between the head and the log request
    if (entries.length > (head.tree_size as number)) entries.length = head.tree_size as number;
    if (entries.length !== head.tree_size || entries.some((entry, index) => entry.id !== index + 1 || typeof entry.prev_hash !== 'string')) {
      return { ok: false, verifiedPublicKeys: {}, unverifiedUserIds: [], warning: 'anahtar defteri kayıtları eksik veya kopuk' };
    }
    for (const entry of entries) {
      if (await keyLogEntryHash(entry.prev_hash!, entry.user_id, entry.public_key, entry.sign_public_key) !== entry.entry_hash) {
        return { ok: false, verifiedPublicKeys: {}, unverifiedUserIds: [], warning: 'anahtar defteri kaydının hash\'i doğrulanamıyor' };
      }
    }
    const merkleHead: MerkleHead = { tree_size: head.tree_size as number, root: head.root };
    const verifiedPublicKeys: Record<string, string> = {};
    const unverifiedUserIds: string[] = [];
    for (const [userId, publicKey] of Object.entries(publicKeys)) {
      const userRows = entries.filter((candidate) => candidate.user_id === userId);
      const entry = userRows[userRows.length - 1];
      if (!entry || entry.public_key !== publicKey) {
        unverifiedUserIds.push(userId);
        continue;
      }
      try {
        const index = entries.indexOf(entry);
        const proof = await localInclusionProof(entries.map((candidate) => candidate.entry_hash), index, merkleHead.tree_size);
        const included = await verifyInclusion(entry.entry_hash, index, merkleHead.tree_size, proof, merkleHead.root);
        if (included) verifiedPublicKeys[userId] = publicKey;
        else unverifiedUserIds.push(userId);
      } catch {
        unverifiedUserIds.push(userId);
      }
    }
    return {
      ok: unverifiedUserIds.length === 0,
      verifiedPublicKeys,
      unverifiedUserIds,
      ...(unverifiedUserIds.length ? { warning: 'bazı kullanıcı anahtarları Merkle inclusion kanıtıyla doğrulanamadı' } : {}),
    };
  } catch {
    return { ok: false, unavailable: true, verifiedPublicKeys: {}, unverifiedUserIds: [], warning: 'anahtar defteri doğrulaması başarısız' };
  }
}

export async function verifyBootstrapPublicKeys(publicKeys: Record<string, string>): Promise<boolean> {
  return (await verifyBootstrapPublicKeysDetailed(publicKeys)).ok;
}
