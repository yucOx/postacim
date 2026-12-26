import { describe, expect, it } from 'vitest';
import { generateIdentity, unwrapMyKey, wrapKeyFor } from '../crypto/identity';
import { b64, randomBytes } from '../crypto/bytes';
import { highestKeyEpoch } from './appStore';

describe('DM re-wrap recovery primitives', () => {
  it('wraps highest epoch to new identity and opens with new key', () => {
    const old = generateIdentity();
    const next = generateIdentity();
    const key = randomBytes(32);
    const current = highestKeyEpoch({ 1: randomBytes(32), 2: key });
    expect(current?.version).toBe(2);
    const sealed = wrapKeyFor(current!.key, b64(next.publicKey));
    expect(unwrapMyKey(sealed, next.publicKey, next.privateKey)).toEqual(key);
    expect(() => unwrapMyKey(sealed, old.publicKey, old.privateKey)).toThrow();
  });

  it('returns no epoch when local DM key store is stale or empty', () => {
    expect(highestKeyEpoch(undefined)).toBeNull();
    expect(highestKeyEpoch({})).toBeNull();
  });
});
