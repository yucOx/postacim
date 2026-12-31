import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../api/client';
import { b64, randomBytes } from '../crypto/bytes';
import { generateIdentity, generateSignIdentity, wrapKeyFor } from '../crypto/identity';
import { generatePqKeyPair, pqPublicKeyB64 } from '../crypto/pqEpoch';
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
const deviceId = randomBytes(16);
const advertisedKeys = Object.fromEntries(['me', 'peer', 'new'].map((id) => [
  id,
  [{ device_id: b64(id === 'me' ? deviceId : randomBytes(16)), pq_public_key: pqPublicKeyB64(generatePqKeyPair()) }],
]));
const bootstrap = (pending: boolean) => ({
  pq_public_keys: advertisedKeys,
  communities: [], public_keys: {}, friends: { friends: [], incoming: [], outgoing: [] }, dms: [],
  gdms: [{ id: 'gdm_test', name: 'test', creator_id: 'me', key_version: 4, rotation_pending: pending,
    members: [{ id: 'me', nick: 'me', public_key: b64(me.publicKey) }, { id: 'peer', nick: 'peer', public_key: b64(peer.publicKey) }],
    my_wrapped_key: wrapKeyFor(randomBytes(32), b64(me.publicKey)), last_message_at: null }],
});

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ ...useAuthStore.getState(), deviceId, user: { id: 'me', nick: 'me', public_key: b64(me.publicKey), key_blob: '' }, publicKey: me.publicKey, privateKey: me.privateKey, signPrivateKey: sign.signPrivateKey, signPublicKey: sign.signPublicKey });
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
    expect(body).not.toHaveProperty('pq_ciphertexts');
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

describe('production requests with advertised PQ keys', () => {
  const friend = { id: 'new', nick: 'new', public_key: b64(generateIdentity().publicKey) };

  beforeEach(() => {
    const data = {
      ...bootstrap(false),
      public_keys: { me: b64(me.publicKey), peer: b64(peer.publicKey), new: friend.public_key },
      friends: { friends: [friend], incoming: [], outgoing: [] },
      communities: [{
        id: 'community', name: 'test', role: 'owner',
        members: [{ id: 'me', nick: 'me', role: 'owner' }],
        channels: [{ id: 'channel', name: 'test', type: 'text', key_version: 2 }],
      }],
    };
    vi.mocked(api).mockImplementation(async (path) => path === '/bootstrap' ? data : undefined);
  });

  it('does not publish a PQ key on bootstrap', async () => {
    await useAppStore.getState().loadBootstrap();
    expect(vi.mocked(api).mock.calls.map(([path]) => path)).not.toContain('/devices/me/pq-key');
  });

  it('omits PQ ciphertexts on channel rotation', async () => {
    await useAppStore.getState().rekeyAffected('community', ['channel']);
    const body = vi.mocked(api).mock.calls.find(([path]) => path === '/channels/channel/rotate')?.[1]?.body;
    expect(body).toMatchObject({ key_version: 3, wrapped_keys: [{ user_id: 'me' }] });
    expect(body).not.toHaveProperty('pq_ciphertexts');
  });

  it('omits PQ ciphertexts when adding a group member', async () => {
    await useAppStore.getState().loadBootstrap();
    await useAppStore.getState().addGdmMember('gdm_test', friend.id);
    const body = vi.mocked(api).mock.calls.find(([path]) => path === '/gdms/gdm_test/members')?.[1]?.body;
    expect(body).toMatchObject({ user_id: friend.id, key_version: 5 });
    expect(body).toHaveProperty('wrapped_keys.length', 3);
    expect(body).not.toHaveProperty('pq_ciphertexts');
  });
});
