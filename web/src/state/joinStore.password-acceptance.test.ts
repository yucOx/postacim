import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { deriveKeys } from '../crypto/argon2';
import { b64, randomBytes } from '../crypto/bytes';
import { generateIdentity, generateSignIdentity, unwrapMyKey, wrapKeyFor } from '../crypto/identity';
import { openInviteRecipient } from '../crypto/invite';
import { sealJoinKey } from '../crypto/joinpw';
import { sodiumReady } from '../crypto/sodium';
import { signWrappedKey } from '../lib/keyenvelopes';
import { useAppStore } from './appStore';
import { useAuthStore } from './authStore';
import { useJoinStore } from './joinStore';

vi.mock('../api/client', () => ({ api: vi.fn() }));
vi.mock('../crypto/argon2', () => ({ deriveKeys: vi.fn(), newKdfSaltHex: vi.fn() }));
await sodiumReady;
const initialApp = useAppStore.getState();
const initialAuth = useAuthStore.getState();
afterEach(() => {
  useJoinStore.getState().reset();
  useAppStore.setState(initialApp, true);
  useAuthStore.setState(initialAuth, true);
  vi.resetAllMocks();
});

it('K9: password redemption stores proof and completes with opened keys and empty sealedKeys', async () => {
  const identity = generateIdentity();
  const derived = { kek: randomBytes(32), authMaterial: randomBytes(32) };
  const epoch = randomBytes(32);
  const older = randomBytes(32);
  const loadBootstrap = vi.fn(async () => {});
  useAuthStore.setState(identity);
  useAppStore.setState({ channelKeys: { channel: { 1: older } }, loadBootstrap });
  vi.mocked(deriveKeys).mockResolvedValue(derived);
  // Protocol fixture only; no real invite or customer proof.
  const proof = 'acceptance-join-proof';
  vi.mocked(api).mockImplementation(async (url) => {
    if (url === '/invites/password-invite') return { community: { id: 'community', name: 'Test' }, requires_password: true, join_kdf_salt: 'ab'.repeat(16) };
    if (url === '/invites/password-invite/redeem-password') return { community: { id: 'community', name: 'Test' }, join_proof: proof,
      wrapped_keys: [{ channel_id: 'channel', key_version: 2, wrapped_key: sealJoinKey(epoch, derived.kek) }] };
    if (url === '/invites/password-invite/complete') return {};
    throw new Error(`unexpected API route: ${url}`);
  });
  await useJoinStore.getState().start('password-invite', null);
  expect(useJoinStore.getState()).toMatchObject({ status: 'needs_password', sealedKeys: [], joinProof: null });
  await useJoinStore.getState().submitPassword('test-only-password');
  expect(useJoinStore.getState()).toMatchObject({ status: 'ready', error: null, joinProof: proof, sealedKeys: [],
    keys: [{ channel_id: 'channel', key_version: 2, key: epoch }] });
  expect(deriveKeys).toHaveBeenCalledWith('test-only-password', 'ab'.repeat(16));
  await useJoinStore.getState().complete();
  expect(useJoinStore.getState()).toMatchObject({ status: 'joined', error: null });
  const request = vi.mocked(api).mock.calls.find(([url]) => url === '/invites/password-invite/complete')![1]!;
  expect(request.method).toBe('POST');
  expect(request.body).toMatchObject({ join_proof: proof, wrapped_keys: [{ channel_id: 'channel', key_version: 2 }] });
  const body = request.body as { wrapped_keys: { wrapped_key: string }[] };
  expect(unwrapMyKey(body.wrapped_keys[0]!.wrapped_key, identity.publicKey, identity.privateKey)).toEqual(epoch);
  expect(useAppStore.getState().channelKeys.channel).toEqual({ 1: older, 2: epoch });
  expect(loadBootstrap).toHaveBeenCalledOnce();
  useJoinStore.getState().reset();
  expect(useJoinStore.getState().joinProof).toBeNull();
});

describe('invite envelopes', () => {
  const identity = generateIdentity();
  const inviter = generateSignIdentity();
  const eph = generateIdentity();
  const epochKey = randomBytes(32);
  const sealed = wrapKeyFor(epochKey, b64(eph.publicKey));
  const signed = { channel_id: 'channel', key_version: 1, ...signWrappedKey('channel', 1, openInviteRecipient(eph.publicKey), sealed, 'inviter', inviter.signPrivateKey) };
  const peek = async (key: object, signPub: Uint8Array | null) => {
    useJoinStore.getState().reset();
    useAuthStore.setState({ ...identity, user: { id: 'me', nick: 'Me', public_key: '', key_blob: '' } });
    vi.mocked(api).mockImplementation(async (url) => {
      if (url === '/invites/code') return { community: { id: 'community', name: 'Test' }, requires_password: false, wrapped_keys: [key] };
      throw new Error(`unexpected API route: ${url}`);
    });
    await useJoinStore.getState().start('code', eph.privateKey, signPub);
    return useJoinStore.getState();
  };

  it('accepts keys signed by the inviter named in the link', async () => {
    expect(await peek(signed, inviter.signPublicKey)).toMatchObject({ status: 'ready', error: null });
  });

  it('refuses a swapped key, a stripped signature or another signer', async () => {
    const swapped = wrapKeyFor(randomBytes(32), b64(eph.publicKey));
    const ghost = generateSignIdentity();
    for (const key of [
      { ...signed, wrapped_key: swapped },
      { channel_id: 'channel', key_version: 1, wrapped_key: swapped },
      { channel_id: 'channel', key_version: 1, ...signWrappedKey('channel', 1, openInviteRecipient(eph.publicKey), swapped, 'inviter', ghost.signPrivateKey) },
    ]) {
      expect(await peek(key, inviter.signPublicKey)).toMatchObject({ status: 'idle', error: expect.stringContaining('davet imza anahtarı') });
    }
  });

  it('still opens links created before signatures existed', async () => {
    expect(await peek({ channel_id: 'channel', key_version: 1, wrapped_key: sealed }, null)).toMatchObject({ status: 'ready', error: null });
  });
});
