import { describe, expect, it } from 'vitest';
import { generateIdentity, generateSignIdentity } from '../crypto/identity';
import { wrapKeyFor } from '../crypto/identity';
import { b64, randomBytes } from '../crypto/bytes';
import { sodiumReady } from '../crypto/sodium';
import { signWrappedKey, verifyWrappedKey } from './keyenvelopes';

await sodiumReady;

describe('wrapped key signatures', () => {
  it('signs exact envelope and verifies only for ledger member key', () => {
    const id = generateIdentity();
    const sign = generateSignIdentity();
    const key = randomBytes(32);
    const wrapped = wrapKeyFor(key, b64(id.publicKey));
    const env = signWrappedKey('ch', 2, 'alice', wrapped, 'alice', sign.signPrivateKey);
    expect(verifyWrappedKey({ ...env, channel_id: 'ch', key_version: 2 }, { memberIds: ['alice'], verifiedSignKeys: [sign.signPublicKey] })).toBe('valid');
    expect(verifyWrappedKey({ ...env, channel_id: 'ch', key_version: 3 }, { memberIds: ['alice'], verifiedSignKeys: [sign.signPublicKey] })).toBe('invalid');
    expect(verifyWrappedKey({ ...env, channel_id: 'ch', key_version: 2, signer_id: 'mallory' }, { memberIds: ['alice'], verifiedSignKeys: [sign.signPublicKey] })).toBe('invalid');
  });

  it('classifies unsigned as legacy for baseline pinning', () => {
    expect(verifyWrappedKey({ channel_id: 'ch', key_version: 1, wrapped_key: 'legacy' }, { memberIds: ['alice'], verifiedSignKeys: null })).toBe('legacy');
  });
});
