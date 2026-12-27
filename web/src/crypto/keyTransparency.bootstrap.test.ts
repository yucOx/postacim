import { beforeEach, describe, expect, it, vi } from 'vitest';
import { localInclusionProof, merkleRoot, verifyBootstrapPublicKeysDetailed, verifyInclusion } from './keyTransparency';
import { entryHash, GENESIS_HASH } from '../lib/keytransparency';

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock('../api/client', () => ({ api: apiMock }));

beforeEach(() => {
  apiMock.mockReset();
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
});

describe('bootstrap key inclusion diagnostics', () => {
  it('rejects swapped-key hash and a non-latest attacker row', async () => {
    const first = await entryHash(GENESIS_HASH, 'victim', 'victim-key');
    const swapped = { id: 1, user_id: 'victim', public_key: 'attacker-key', prev_hash: GENESIS_HASH, entry_hash: first };
    const second = await entryHash(first, 'victim', 'attacker-key');
    const restore = await entryHash(second, 'victim', 'victim-key');
    const rows = [swapped, { id: 2, user_id: 'victim', public_key: 'attacker-key', prev_hash: first, entry_hash: second }, { id: 3, user_id: 'victim', public_key: 'victim-key', prev_hash: second, entry_hash: restore }];
    const root = await merkleRoot(rows.map((r) => r.entry_hash));
    apiMock.mockImplementation(async (url: string) => {
      if (url === '/keys/log/head') return { tree_size: 3, root };
      if (url.startsWith('/keys/log?')) return { entries: rows };
      throw new Error(`unexpected ${url}`);
    });
    expect((await verifyBootstrapPublicKeysDetailed({ victim: 'victim-key' })).ok).toBe(false);
    expect((await verifyBootstrapPublicKeysDetailed({ victim: 'attacker-key' })).ok).toBe(false);
  });
  it('builds local audit paths identical to server roots without proof requests', async () => {
    const leaves = Array.from({ length: 5 }, (_, i) => i.toString(16).padStart(2, '0').repeat(32));
    const root = await merkleRoot(leaves);
    for (const index of [0, 2, 4]) {
      const proof = await localInclusionProof(leaves, index, leaves.length);
      expect(await verifyInclusion(leaves[index]!, index, leaves.length, proof, root)).toBe(true);
    }
  });

  it('verifies 40 bootstrap keys locally and never calls inclusion endpoint', async () => {
    const entries: { id: number; user_id: string; public_key: string; prev_hash: string; entry_hash: string }[] = [];
    let prev_hash = GENESIS_HASH;
    for (let i = 0; i < 40; i++) {
      const public_key = `k${i}`;
      const entry_hash = await entryHash(prev_hash, `u${i}`, public_key);
      entries.push({ id: i + 1, user_id: `u${i}`, public_key, prev_hash, entry_hash });
      prev_hash = entry_hash;
    }
    const leaves = entries.map((e) => e.entry_hash);
    const root = await merkleRoot(leaves);
    apiMock.mockImplementation(async (url: string) => {
      if (url === '/keys/log/head') return { tree_size: 40, root };
      if (url.startsWith('/keys/log?')) return { entries: url.includes('after=0') ? entries : [] };
      throw new Error(`unexpected proof request ${url}`);
    });
    const result = await verifyBootstrapPublicKeysDetailed(Object.fromEntries(entries.map((e) => [e.user_id, e.public_key])));
    expect(result.ok).toBe(true);
    expect(Object.keys(result.verifiedPublicKeys)).toHaveLength(40);
    expect(apiMock.mock.calls.some(([url]) => String(url).includes('/proof/inclusion'))).toBe(false);
  });
  it('keeps valid key and reports only legacy/unverifiable user', async () => {
    const leaf = await entryHash(GENESIS_HASH, 'fresh', 'fresh-key');
    const root = await merkleRoot([leaf]);
    apiMock.mockImplementation(async (url: string) => {
      if (url === '/keys/log/head') return { tree_size: 1, root };
      if (url.startsWith('/keys/log?')) return { entries: [{ id: 1, user_id: 'fresh', public_key: 'fresh-key', prev_hash: GENESIS_HASH, entry_hash: leaf }] };
      if (url.startsWith('/keys/log/proof/inclusion')) return { index: 0, tree_size: 1, leaf, root, proof: [] };
      throw new Error(`unexpected ${url}`);
    });
    const result = await verifyBootstrapPublicKeysDetailed({ fresh: 'fresh-key', legacy: 'legacy-key' });
    expect(result.ok).toBe(false);
    expect(result.verifiedPublicKeys).toEqual({ fresh: 'fresh-key' });
    expect(result.unverifiedUserIds).toEqual(['legacy']);
  });

  it('marks only bootstrap key with corrupted or absent entry as unverified', async () => {
    const first = await entryHash(GENESIS_HASH, 'good', 'good-key');
    const second = await entryHash(first, 'bad', 'different-key');
    const leaves = [first, second];
    const root = await merkleRoot(leaves);
    apiMock.mockImplementation(async (url: string) => {
      if (url === '/keys/log/head') return { tree_size: 2, root };
      if (url.startsWith('/keys/log?')) return { entries: [
        { id: 1, user_id: 'good', public_key: 'good-key', prev_hash: GENESIS_HASH, entry_hash: leaves[0] },
        { id: 2, user_id: 'bad', public_key: 'different-key', prev_hash: leaves[0], entry_hash: leaves[1] },
      ] };
      throw new Error(`unexpected proof request ${url}`);
    });
    const result = await verifyBootstrapPublicKeysDetailed({ good: 'good-key', bad: 'bad-key' });
    expect(result.verifiedPublicKeys).toEqual({ good: 'good-key' });
    expect(result.unverifiedUserIds).toEqual(['bad']);
  });

  it('global Merkle head failure rejects all keys', async () => {
    apiMock.mockResolvedValue({ tree_size: 1, root: 'f'.repeat(64) });
    const result = await verifyBootstrapPublicKeysDetailed({ user: 'key' });
    expect(result.verifiedPublicKeys).toEqual({});
    expect(result.unverifiedUserIds).toEqual([]);
    expect(result.ok).toBe(false);
  });
});
