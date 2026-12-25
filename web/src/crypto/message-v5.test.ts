import { describe, expect, it } from 'vitest';
import { b64, randomBytes, unb64 } from './bytes';
import { dhAnchor, newDhEphemeral } from './dhratchet';
import { decryptText, encryptText, messageMacKey, V5_CUTOVER_MS } from './message';
import { sodiumReady, sodium } from './sodium';

await sodiumReady;

describe('v5 grup ortak MAC', () => {
  it('roundtrip ve sender/device binding', () => {
    const epoch = randomBytes(32);
    const dh = newDhEphemeral();
    const anchor = dhAnchor('ch', epoch);
    const enc = encryptText('v5-ch', 1, epoch, 'v5', 'ch', { clientId: 'c', clientSentAt: 1 }, false, { senderId: 'u1', index: 0 }, undefined, {
      dhPriv: dh.privateKey, dhPub: dh.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey,
    }, { deviceId: 'dev1' });
    const out = decryptText('v5-ch', 1, epoch, enc.nonce, enc.ciphertext, 'ch', { clientId: 'c', clientSentAt: 1 }, 'u1', { signPublicKey: null, sentAt: V5_CUTOVER_MS }, { myPriv: anchor.privateKey });
    expect(out.body).toBe('v5');
    expect(out.device_id).toBe('dev1');
    expect(() => decryptText('v5-ch', 1, epoch, enc.nonce, enc.ciphertext, 'ch', { clientId: 'c', clientSentAt: 1 }, 'u2', { signPublicKey: null, sentAt: V5_CUTOVER_MS }, { myPriv: anchor.privateKey })).toThrow();
  });

  it('tampered MAC input is rejected', () => {
    const epoch = randomBytes(32);
    const dh = newDhEphemeral();
    const anchor = dhAnchor('ch', epoch);
    const enc = encryptText('v5-tamper', 1, epoch, 'x', 'ch', undefined, false, { senderId: 'u1', index: 0 }, undefined, { dhPriv: dh.privateKey, dhPub: dh.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey }, { deviceId: 'dev1' });
    const raw = unb64(enc.ciphertext);
    raw[raw.length - 1] ^= 1;
    expect(() => decryptText('v5-tamper', 1, epoch, enc.nonce, b64(raw), 'ch', undefined, 'u1', { signPublicKey: null, sentAt: V5_CUTOVER_MS }, { myPriv: anchor.privateKey })).toThrow();
  });

  it('MAC key is per-step and device-bound', () => {
    const epoch = randomBytes(32);
    expect(b64(messageMacKey(epoch, 'u', 'd', 0))).not.toBe(b64(messageMacKey(epoch, 'u', 'd', 1)));
    expect(b64(messageMacKey(epoch, 'u', 'd', 0))).not.toBe(b64(messageMacKey(epoch, 'u2', 'd', 0)));
  });
});
