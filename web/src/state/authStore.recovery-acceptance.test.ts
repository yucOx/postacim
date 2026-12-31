import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { deriveKeys } from '../crypto/argon2';
import { b64, randomBytes } from '../crypto/bytes';
import { refreshDeviceUnlockAm } from '../crypto/devicekey';
import { generateDeviceId, generateIdentity, generateSignIdentity, openIdentityBlob, sealIdentityBlob } from '../crypto/identity';
import { deriveRecoveryKeys } from '../crypto/recovery';
import { sodiumReady } from '../crypto/sodium';
import { useAuthStore } from './authStore';

vi.mock('../api/client', () => ({ api: vi.fn() }));
vi.mock('../crypto/argon2', () => ({ deriveKeys: vi.fn(), newKdfSaltHex: () => 'ab'.repeat(16) }));
vi.mock('../crypto/recovery', () => ({ deriveRecoveryKeys: vi.fn() }));
vi.mock('../crypto/devicekey', async (original) => ({
  ...await original<typeof import('../crypto/devicekey')>(), refreshDeviceUnlockAm: vi.fn(async () => {}),
}));

await sodiumReady;
const initial = useAuthStore.getState();
afterEach(() => { useAuthStore.setState(initial, true); vi.resetAllMocks(); });

it('K4/O6: recoverLogin preserves recovered signing identity in memory and password blob', async () => {
  const identity = generateIdentity();
  const sign = generateSignIdentity();
  const deviceId = generateDeviceId();
  const recovery = { kek: randomBytes(32), authMaterial: randomBytes(32) };
  const next = { kek: randomBytes(32), authMaterial: randomBytes(32) };
  const words = Array(12).fill('acceptance'); // KDF boundary mocked; no real recovery phrase.
  const blob = sealIdentityBlob(identity.privateKey, recovery.kek, sign.signPrivateKey, deviceId);
  vi.mocked(deriveRecoveryKeys).mockResolvedValue(recovery);
  vi.mocked(deriveKeys).mockResolvedValue(next);
  vi.mocked(api).mockImplementation(async (url) => {
    if (url === '/auth/recovery-params?nick=Recovery%20Test') return { recovery_salt: 'cd'.repeat(16) };
    if (url === '/auth/recover/unlock') return { recovery_blob: blob, public_key: b64(identity.publicKey) };
    if (url === '/auth/recover/finish') return { user: { id: 'recovery-user', nick: 'Recovery Test', public_key: b64(identity.publicKey) } };
    throw new Error(`unexpected API route: ${url}`);
  });
  useAuthStore.setState({ signPrivateKey: null, signPublicKey: null, status: 'anonymous' });
  // Real recoverLogin, blob open/seal, public-key derivation and ensureSignIdentity.
  await useAuthStore.getState().recoverLogin('Recovery Test', words, 'test-only-new-password');
  expect(useAuthStore.getState()).toMatchObject({ status: 'authed', privateKey: identity.privateKey,
    publicKey: identity.publicKey, signPrivateKey: sign.signPrivateKey, signPublicKey: sign.signPublicKey, deviceId });
  const finish = vi.mocked(api).mock.calls.find(([url]) => url === '/auth/recover/finish')![1]!;
  const body = finish.body as { new_key_blob: string };
  expect(openIdentityBlob(body.new_key_blob, next.kek)).toMatchObject({ privateKey: identity.privateKey, signPrivateKey: sign.signPrivateKey, deviceId });
  expect(deriveRecoveryKeys).toHaveBeenCalledWith(words, 'cd'.repeat(16));
  expect(deriveKeys).toHaveBeenCalledWith('test-only-new-password', 'ab'.repeat(16));
  expect(vi.mocked(api).mock.calls.map(([url]) => url)).toEqual([
    '/auth/recovery-params?nick=Recovery%20Test', '/auth/recover/unlock', '/auth/recover/finish',
  ]); // No replacement signing-key registration.
  expect(refreshDeviceUnlockAm).toHaveBeenCalledOnce();
});

it('password login sets no recovery marker', async () => {
  const identity = generateIdentity();
  const kek = randomBytes(32);
  vi.mocked(deriveKeys).mockResolvedValue({ kek, authMaterial: randomBytes(32) });
  vi.mocked(api).mockResolvedValueOnce({ kdf_salt: 'ab'.repeat(16) }).mockResolvedValueOnce({ user: {
    id: 'login-user', nick: 'Login', public_key: b64(identity.publicKey),
    key_blob: sealIdentityBlob(identity.privateKey, kek, generateSignIdentity().signPrivateKey, generateDeviceId()),
  } });
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', { setItem });
  vi.stubGlobal('window', new EventTarget());
  try {
    await useAuthStore.getState().login('Login', 'test-only-password');
    expect(useAuthStore.getState().status).toBe('authed');
    expect(setItem).not.toHaveBeenCalledWith('postacim.recovered:login-user', expect.anything());
  } finally {
    vi.unstubAllGlobals();
  }
});
