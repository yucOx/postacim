import { describe, expect, it } from 'vitest';
import { b64 } from '../crypto/bytes';
import { generateIdentity } from '../crypto/identity';
import { matchesIdentity } from './authStore';

describe('auth identity binding', () => {
  it('accepts matching private key even with device-bound account metadata', () => {
    const identity = generateIdentity();
    const user = { id: 'u', nick: 'n', public_key: b64(identity.publicKey), key_blob: '' };
    expect(matchesIdentity(user, identity.privateKey)).toBe(true);
  });

  it('rejects stale private key regardless of device-bound blob version', () => {
    const account = generateIdentity();
    const stale = generateIdentity();
    const user = { id: 'u', nick: 'n', public_key: b64(account.publicKey), key_blob: '' };
    expect(matchesIdentity(user, stale.privateKey)).toBe(false);
  });
});
