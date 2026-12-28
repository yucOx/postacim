import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../api/client';
import { b64, randomBytes } from '../crypto/bytes';
import { generateIdentity, generateSignIdentity, wrapKeyFor } from '../crypto/identity';
import { sodiumReady } from '../crypto/sodium';
import { useAppStore } from './appStore';
import { useAuthStore } from './authStore';

vi.mock('../api/client', () => {
  class MockApiError extends Error { constructor(public status: number, message = '') { super(message); } }
  return { api: vi.fn(), ApiError: MockApiError };
});
vi.mock('../lib/signkeys', () => ({ refreshSignKeys: vi.fn() }));
vi.mock('../crypto/keyTransparency', () => ({ verifyBootstrapPublicKeysDetailed: async (keys: Record<string, string>) => ({ ok: true, verifiedPublicKeys: keys, unverifiedUserIds: [] }) }));

await sodiumReady;

const me = generateIdentity();
const sign = generateSignIdentity();
const peer = generateIdentity();
const bootstrap = (pending: boolean) => ({
  communities: [], public_keys: {}, friends: { friends: [], incoming: [], outgoing: [] }, dms: [],
  gdms: [{ id: 'gdm_test', name: 'test', creator_id: 'me', key_version: 4, rotation_pending: pending,
    members: [{ id: 'me', nick: 'me', public_key: b64(me.publicKey) }, { id: 'peer', nick: 'peer', public_key: b64(peer.publicKey) }],
    my_wrapped_key: wrapKeyFor(randomBytes(32), b64(me.publicKey)), last_message_at: null }],
});

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ ...useAuthStore.getState(), user: { id: 'me', nick: 'me', public_key: b64(me.publicKey), key_blob: '' }, publicKey: me.publicKey, privateKey: me.privateKey, signPrivateKey: sign.signPrivateKey, signPublicKey: sign.signPublicKey });
  useAppStore.setState({ ...useAppStore.getState(), loaded: false, gdms: [], dmChannelKeys: {}, publicKeys: {} });
});

describe('GDM post-leave bootstrap rotation', () => {
  it('submits exactly once with next version and signed envelopes', async () => {
    vi.mocked(api).mockImplementation(async (path) => path === '/bootstrap' ? bootstrap(true) : undefined);
    await useAppStore.getState().loadBootstrap();
    await vi.waitFor(() => expect(vi.mocked(api).mock.calls.filter(([p]) => p.endsWith('/rotate'))).toHaveLength(1));
    await vi.waitFor(() => expect(vi.mocked(api).mock.calls.filter(([p]) => p === '/bootstrap').length).toBeGreaterThan(1));
    const call = vi.mocked(api).mock.calls.find(([p]) => p.endsWith('/rotate'))!;
    const body = call[1]!.body as { key_version: number; wrapped_keys: { signer_id?: string; signature?: string }[] };
    expect(body.key_version).toBe(5);
    expect(body.wrapped_keys).toHaveLength(2);
    expect(body.wrapped_keys.every((w) => w.signer_id === 'me' && !!w.signature)).toBe(true);
  });

  it('reloads after 409 without a second rotation or thrown error', async () => {
    let rotations = 0;
    useAppStore.setState({ dmChannelKeys: { gdm_test: { 4: randomBytes(32) } } });
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === '/bootstrap') return bootstrap(true);
      rotations++;
      throw new ApiError(409, 'conflict');
    });
    await expect(useAppStore.getState().loadBootstrap()).resolves.toBeUndefined();
    await vi.waitFor(() => expect(rotations).toBe(1));
  });

  it('does not rotate when bootstrap has no pending marker', async () => {
    vi.mocked(api).mockResolvedValue(bootstrap(false));
    await useAppStore.getState().loadBootstrap();
    expect(vi.mocked(api).mock.calls.some(([p]) => p.endsWith('/rotate'))).toBe(false);
  });
});
