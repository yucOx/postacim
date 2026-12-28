import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { deriveKeys } from '../crypto/argon2';
import { randomBytes } from '../crypto/bytes';
import { generateIdentity, unwrapMyKey } from '../crypto/identity';
import { sealJoinKey } from '../crypto/joinpw';
import { sodiumReady } from '../crypto/sodium';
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

it('rejects invite envelope when inviter fingerprint does not match signed key', async () => {
  const identity = generateIdentity();
  useAuthStore.setState({ ...identity, user: { id: 'me', nick: 'Me', public_key: '', key_blob: '' } });
  vi.mocked(api).mockResolvedValueOnce({
    community: { id: 'community', name: 'Test' }, requires_password: false,
    inviter_sign_key_fingerprint: 'dead beef',
    wrapped_keys: [{ channel_id: 'channel', key_version: 1, wrapped_key: 'legacy', signer_id: 'inviter', signature: 'bad' }],
  });
  await useJoinStore.getState().start('signed-invite', null);
  expect(useJoinStore.getState().status).toBe('idle');
  expect(useJoinStore.getState().error).toContain('davet imza anahtarı');
});
