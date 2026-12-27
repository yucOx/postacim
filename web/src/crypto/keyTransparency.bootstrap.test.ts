import { beforeEach, describe, expect, it, vi } from 'vitest';
import { localInclusionProof, merkleRoot, verifyBootstrapPublicKeysDetailed, verifyInclusion } from './keyTransparency';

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
  it('builds local audit paths identical to server roots without proof requests', async () => {
    const leaves = Array.from({ length: 5 }, (_, i) => i.toString(16).padStart(2, '0').repeat(32));
    const root = await merkleRoot(leaves);
    for (const index of [0, 2, 4]) {
      const proof = await localInclusionProof(leaves, index, leaves.length);
      expect(await verifyInclusion(leaves[index]!, index, leaves.length, proof, root)).toBe(true);
    }
  });

  it('verifies 40 bootstrap keys locally and never calls inclusion endpoint', async () => {
    const leaves = Array.from({ length: 40 }, (_, i) => i.toString(16).padStart(2, '0').repeat(32));
    const root = await merkleRoot(leaves);
    const entries = leaves.map((entry_hash, i) => ({ id: i + 1, user_id: `u${i}`, public_key: `k${i}`, entry_hash }));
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
    const leaf = '01'.repeat(32);
    const root = await merkleRoot([leaf]);
    apiMock.mockImplementation(async (url: string) => {
      if (url === '/keys/log/head') return { tree_size: 1, root };
      if (url.startsWith('/keys/log?')) return { entries: [{ id: 1, user_id: 'fresh', public_key: 'fresh-key', entry_hash: leaf }] };
      if (url.startsWith('/keys/log/proof/inclusion')) return { index: 0, tree_size: 1, leaf, root, proof: [] };
      throw new Error(`unexpected ${url}`);
    });
    const result = await verifyBootstrapPublicKeysDetailed({ fresh: 'fresh-key', legacy: 'legacy-key' });
    expect(result.ok).toBe(false);
    expect(result.verifiedPublicKeys).toEqual({ fresh: 'fresh-key' });
    expect(result.unverifiedUserIds).toEqual(['legacy']);
  });

  it('marks only bootstrap key with corrupted or absent entry as unverified', async () => {
    const leaves = ['01'.repeat(32), '02'.repeat(32)];
    const root = await merkleRoot(leaves);
    apiMock.mockImplementation(async (url: string) => {
      if (url === '/keys/log/head') return { tree_size: 2, root };
      if (url.startsWith('/keys/log?')) return { entries: [
        { id: 1, user_id: 'good', public_key: 'good-key', entry_hash: leaves[0] },
        { id: 2, user_id: 'bad', public_key: 'different-key', entry_hash: leaves[1] },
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
