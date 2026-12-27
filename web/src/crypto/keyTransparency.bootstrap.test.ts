import { beforeEach, describe, expect, it, vi } from 'vitest';
import { merkleRoot, verifyBootstrapPublicKeysDetailed } from './keyTransparency';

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

  it('global Merkle head failure rejects all keys', async () => {
    apiMock.mockResolvedValue({ tree_size: 1, root: 'f'.repeat(64) });
    const result = await verifyBootstrapPublicKeysDetailed({ user: 'key' });
    expect(result.verifiedPublicKeys).toEqual({});
    expect(result.unverifiedUserIds).toEqual([]);
    expect(result.ok).toBe(false);
  });
});
