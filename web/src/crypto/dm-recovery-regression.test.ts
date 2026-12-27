import { describe, expect, it } from 'vitest';
import { b64, randomBytes } from './bytes';
import { decryptText, encryptText } from './message';
import { dhAnchor, newDhEphemeral } from './dhratchet';
import { generateIdentity, openIdentityBlob, sealIdentityBlob, unwrapMyKey, wrapKeyFor } from './identity';
import { sodiumReady } from './sodium';

await sodiumReady;

describe('DM recovery after device-bound re-authentication', () => {
  it('keeps DM epoch and decrypts after v3 identity blob re-open', () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const epoch = randomBytes(32);
    const dmId = 'dm_reauth_regression';
    const deviceId = randomBytes(16);
    const kek = randomBytes(32);
    const blob = sealIdentityBlob(bob.privateKey, kek, undefined, deviceId);
    const reopened = openIdentityBlob(blob, kek);
    const sealedForBob = wrapKeyFor(epoch, b64(bob.publicKey));
    const bobEpoch = unwrapMyKey(sealedForBob, bob.publicKey, reopened.privateKey);
    expect(bobEpoch).toEqual(epoch);

    // DM anchor uses user ids in production. Fixed ids model deterministic
    // member ordering without involving auth/session state in this regression.
    const dmAnchor = dhAnchor('dm', epoch, ['alice', 'bob']);
    const eph = newDhEphemeral();
    const enc = encryptText(dmId, 1, epoch, 'Message A', 'dm', undefined, false,
      { senderId: 'alice', index: 0 }, undefined,
      { dhPriv: eph.privateKey, dhPub: eph.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: dmAnchor.publicKey },
      { deviceId: b64(deviceId) });
    const opened = decryptText(dmId, 1, bobEpoch, enc.nonce, enc.ciphertext, 'dm', undefined, undefined, undefined,
      { myPriv: dmAnchor.privateKey }, ['alice']);
    expect(opened.body).toBe('Message A');
  });
});
