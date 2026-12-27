import { describe, expect, it } from 'vitest';
import { b64, randomBytes, unb64 } from './bytes';
import { decryptText, encryptText, DecryptError } from './message';
import { dhAnchor, newDhEphemeral } from './dhratchet';
import { generateSignIdentity } from './identity';
import { sodiumReady } from './sodium';

await sodiumReady;

describe('K1 client sender policy', () => {
  it('rejects MAC sender mismatch for known rows and marks legacy candidate opens', () => {
    const epoch = randomBytes(32);
    const enc = encryptText('k1-v6', 1, epoch, 'x', 'ch', undefined, false, { senderId: 'alice', index: 0 }, undefined, undefined, { deviceId: 'dev' });
    expect(() => decryptText('k1-v6', 1, epoch, enc.nonce, enc.ciphertext, 'ch', undefined, 'carol')).toThrow(DecryptError);
    const legacy = decryptText('k1-v6', 1, epoch, enc.nonce, enc.ciphertext, 'ch', undefined, undefined, undefined, undefined, ['alice']);
    expect(legacy.body).toBe('x');
    expect(legacy.sender_unverified).toBe(true);
  });

  it('rejects unsigned known-sender v4, opens legacy candidate scan, and accepts signed v4 after 2027', () => {
    const epoch = randomBytes(32);
    const anchor = dhAnchor('ch', epoch);
    const eph = newDhEphemeral();
    const dh = { dhPriv: eph.privateKey, dhPub: eph.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey };
    const signed = generateSignIdentity();
    const frame = encryptText('k1-v4', 1, epoch, 'v4', 'ch', undefined, false, { senderId: 'alice', index: 0 }, { signPrivateKey: signed.signPrivateKey }, dh);
    const unsignedRaw = unb64(frame.ciphertext).slice(0, -64);
    expect(() => decryptText('k1-v4', 1, epoch, frame.nonce, b64(unsignedRaw), 'ch', undefined, 'alice', { signPublicKey: [signed.signPublicKey], sentAt: Date.parse('2028-01-01') }, { myPriv: anchor.privateKey })).toThrow(DecryptError);
    const legacy = decryptText('k1-v4', 1, epoch, frame.nonce, b64(unsignedRaw), 'ch', undefined, undefined, undefined, { myPriv: anchor.privateKey }, ['alice']);
    expect(legacy.sender_unverified).toBe(true);
    expect(decryptText('k1-v4', 1, epoch, frame.nonce, frame.ciphertext, 'ch', undefined, 'alice', { signPublicKey: [signed.signPublicKey], sentAt: Date.parse('2028-01-01') }, { myPriv: anchor.privateKey }).body).toBe('v4');
  });
});
