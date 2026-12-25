import { describe, expect, it } from 'vitest';
import { dedupeIdentityChanges, detectIdentityChanges, shouldBlockIdentityCall, shouldHoldOfflineMessage } from './keyChange';

describe('identity key changes', () => {
  const entry = (user_id: string, sign_public_key: string) => ({ user_id, sign_public_key });
  it('detects changed verified key and ignores same/unverified peers', () => {
    expect(detectIdentityChanges(
      [entry('u1', 'new'), entry('u2', 'same'), entry('u3', 'new')],
      { u1: { signPublicKey: 'old', verified: true }, u2: { signPublicKey: 'same', verified: true }, u3: { signPublicKey: 'old', verified: false } },
    )).toEqual([{ userId: 'u1', old: 'old', new: 'new' }]);
  });
  it('uses latest entry and deduplicates notification changes', () => {
    const change = { userId: 'u', old: 'a', new: 'b' };
    const result = dedupeIdentityChanges(new Set(), [change, change]);
    expect(result.fresh).toEqual([change]);
    expect(dedupeIdentityChanges(result.keys, [change]).fresh).toEqual([]);
    expect(detectIdentityChanges([entry('u', 'b'), entry('u', 'c')], { u: { signPublicKey: 'a', verified: true } })[0]?.new).toBe('c');
  });
  it('holds queued DM while identity is changed', () => {
    expect(shouldHoldOfflineMessage('u', new Set(['u']))).toBe(true);
    expect(shouldHoldOfflineMessage('v', new Set(['u']))).toBe(false);
  });
  it('blocks DM call for changed peer', () => {
    expect(shouldBlockIdentityCall('u', new Set(['u']))).toBe(true);
    expect(shouldBlockIdentityCall('v', new Set(['u']))).toBe(false);
  });
});
