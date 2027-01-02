import { describe, expect, it, vi } from 'vitest';
import { b64, randomBytes, unb64 } from './bytes';
import { ratchetRoot, rootCacheChainCount } from './message';
import { DH_STEP_MSGS, dhAnchor, newDhEphemeral } from './dhratchet';
import { decryptText, encryptText, messageMacKey, SIGN_CUTOVER_MS } from './message';
import { generateSignIdentity } from './identity';
import { sodiumReady, sodium } from './sodium';
const Y16 = Date.parse('2027-01-01T00:00:00Z');

await sodiumReady;

describe('v5 grup ortak MAC', () => {
  it('v6 sealed sender roundtrip extracts sender and rejects tamper', () => {
    vi.setSystemTime(new Date('2026-12-26T00:00:00Z'));
    const epoch = randomBytes(32);
    const dh = newDhEphemeral();
    const anchor = dhAnchor('ch', epoch);
    const enc = encryptText('v6-ch', 1, epoch, 'sealed', 'ch', undefined, false, { senderId: 'u1', index: 0 }, undefined, {
      dhPriv: dh.privateKey, dhPub: dh.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey,
    }, { deviceId: 'dev1', replySenderId: 'u2' });
    const opened = decryptText('v6-ch', 1, epoch, enc.nonce, enc.ciphertext, 'ch', undefined, undefined, undefined, { myPriv: anchor.privateKey }, ['u1']);
    expect(opened.body).toBe('sealed');
    expect(opened.sender_id).toBe('u1');
    expect(opened.reply_sender_id).toBe('u2');
    expect(enc.ciphertext).not.toContain('sender_id');
    const raw = unb64(enc.ciphertext);
    raw[raw.length - 1] ^= 1;
    expect(() => decryptText('v6-ch', 1, epoch, enc.nonce, b64(raw), 'ch', undefined, undefined, undefined, { myPriv: anchor.privateKey }, ['u1'])).toThrow();
    vi.useRealTimers();
  });
  it('roundtrip ve sender/device binding', () => {
    vi.setSystemTime(new Date('2026-12-25T00:00:00Z')); // v5 dönemi: cutover öncesi
    const epoch = randomBytes(32);
    const dh = newDhEphemeral();
    const anchor = dhAnchor('ch', epoch);
    const enc = encryptText('v5-ch', 1, epoch, 'v5', 'ch', { clientId: 'c', clientSentAt: 1 }, false, { senderId: 'u1', index: 0 }, undefined, {
      dhPriv: dh.privateKey, dhPub: dh.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey,
    }, { deviceId: 'dev1' });
    const out = decryptText('v5-ch', 1, epoch, enc.nonce, enc.ciphertext, 'ch', { clientId: 'c', clientSentAt: 1 }, 'u1', { signPublicKey: null, sentAt: Y16 }, { myPriv: anchor.privateKey });
    expect(out.body).toBe('v5');
    expect(out.device_id).toBe('dev1');
    expect(() => decryptText('v5-ch', 1, epoch, enc.nonce, enc.ciphertext, 'ch', { clientId: 'c', clientSentAt: 1 }, 'u2', { signPublicKey: null, sentAt: Y16 }, { myPriv: anchor.privateKey })).toThrow();
    vi.useRealTimers();
  });

  it('tampered MAC input is rejected', () => {
    const epoch = randomBytes(32);
    const dh = newDhEphemeral();
    const anchor = dhAnchor('ch', epoch);
    const enc = encryptText('v5-tamper', 1, epoch, 'x', 'ch', undefined, false, { senderId: 'u1', index: 0 }, undefined, { dhPriv: dh.privateKey, dhPub: dh.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey }, { deviceId: 'dev1' });
    const raw = unb64(enc.ciphertext);
    raw[raw.length - 1] ^= 1;
    expect(() => decryptText('v5-tamper', 1, epoch, enc.nonce, b64(raw), 'ch', undefined, 'u1', { signPublicKey: null, sentAt: Y16 }, { myPriv: anchor.privateKey })).toThrow();
  });

  it('MAC key is per-step and device-bound', () => {
    const epoch = randomBytes(32);
    expect(b64(messageMacKey(epoch, 'u', 'd', 0))).not.toBe(b64(messageMacKey(epoch, 'u', 'd', 1)));
    expect(b64(messageMacKey(epoch, 'u', 'd', 0))).not.toBe(b64(messageMacKey(epoch, 'u2', 'd', 0)));
  });

  it('aynı client binding kriptografik olarak açılır; replay kararı üst ReplayFilter katmanındadır', () => {
    vi.setSystemTime(new Date('2026-12-25T00:00:00Z')); // v5 dönemi: cutover öncesi
    const epoch = randomBytes(32);
    const dh = newDhEphemeral();
    const anchor = dhAnchor('ch', epoch);
    const enc = encryptText('v5-replay', 1, epoch, 'once', 'ch', { clientId: 'same', clientSentAt: 9 }, false, { senderId: 'u1', index: 0 }, undefined, { dhPriv: dh.privateKey, dhPub: dh.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey }, { deviceId: 'dev1' });
    const ctx = { signPublicKey: null, sentAt: Y16 };
    expect(decryptText('v5-replay', 1, epoch, enc.nonce, enc.ciphertext, 'ch', { clientId: 'same', clientSentAt: 9 }, 'u1', ctx, { myPriv: anchor.privateKey }).body).toBe('once');
    expect(decryptText('v5-replay', 1, epoch, enc.nonce, enc.ciphertext, 'ch', { clientId: 'same', clientSentAt: 9 }, 'u1', ctx, { myPriv: anchor.privateKey }).body).toBe('once');
  });

  it('DH step window dışı gönderim reddedilir', () => {
    const epoch = randomBytes(32);
    const dh = newDhEphemeral();
    const anchor = dhAnchor('ch', epoch);
    expect(() => encryptText('v5-window', 1, epoch, 'x', 'ch', undefined, false, { senderId: 'u1', index: DH_STEP_MSGS }, undefined, { dhPriv: dh.privateKey, dhPub: dh.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey }, { deviceId: 'dev1' })).toThrow();
  });

  it('v4 signed frame remains valid after Y16', () => {
    const epoch = randomBytes(32);
    const dh = newDhEphemeral();
    const anchor = dhAnchor('ch', epoch);
    const sign = generateSignIdentity();
    const enc = encryptText('v5-cutover', 1, epoch, 'v4', 'ch', undefined, false, { senderId: 'u1', index: 0 }, { signPrivateKey: sign.signPrivateKey }, { dhPriv: dh.privateKey, dhPub: dh.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey });
    expect(decryptText('v5-cutover', 1, epoch, enc.nonce, enc.ciphertext, 'ch', undefined, 'u1', { signPublicKey: [sign.signPublicKey], sentAt: Y16 - 1 }, { myPriv: anchor.privateKey }).body).toBe('v4');
    expect(decryptText('v5-cutover', 1, epoch, enc.nonce, enc.ciphertext, 'ch', undefined, 'u1', { signPublicKey: [sign.signPublicKey], sentAt: Y16 }, { myPriv: anchor.privateKey }).body).toBe('v4');
    expect(Y16).toBeGreaterThan(SIGN_CUTOVER_MS);
  });

  it('v4 ciphertext + v5 MAC alanı karışımı açılmaz', () => {
    const epoch = randomBytes(32);
    const dh = newDhEphemeral();
    const anchor = dhAnchor('ch', epoch);
    const sign = generateSignIdentity();
    const enc = encryptText('v5-mix', 1, epoch, 'v4', 'ch', undefined, false, { senderId: 'u1', index: 0 }, { signPrivateKey: sign.signPrivateKey }, { dhPriv: dh.privateKey, dhPub: dh.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey });
    const mixed = new Uint8Array([...unb64(enc.ciphertext), ...new Uint8Array(32)]);
    expect(() => decryptText('v5-mix', 1, epoch, enc.nonce, b64(mixed), 'ch', undefined, 'u1', { signPublicKey: [sign.signPublicKey], sentAt: Y16 - 1 }, { myPriv: anchor.privateKey })).toThrow();
  });
});

describe('root cache bounds', () => {
  it('caps cached chains so hostile senders cannot grow receiver RAM', async () => {
    await sodiumReady;
    const epochKey = randomBytes(32);
    for (let s = 0; s < 200; s++) ratchetRoot(epochKey, `spammer-${s}`, 0);
    expect(rootCacheChainCount()).toBeLessThanOrEqual(128);
    // düşürülen zincir geri getirildiğinde deterministik türetme çalışır
    expect(ratchetRoot(epochKey, 'spammer-0', 0)).toEqual(ratchetRoot(epochKey, 'spammer-0', 0));
  });
});

it('a backdated signed frame cannot cross an identity rotation', async () => {
  const {installBoundaries}=await import('../lib/rotation');
  const sign=generateSignIdentity();
  const next=generateSignIdentity();
  const epoch=randomBytes(32);
  const dh=newDhEphemeral();
  const anchor=dhAnchor('ch',epoch);
  const frame=(version:number, signer=sign)=>{
    const enc=encryptText('rot',version,epoch,'hello','ch',undefined,false,{senderId:'u1',index:0},
      {signPrivateKey:signer.signPrivateKey},{dhPriv:dh.privateKey,dhPub:dh.publicKey,dhStep:0,stepBase:0,peerStaticPub:anchor.publicKey});
    return decryptText('rot',version,epoch,enc.nonce,enc.ciphertext,'ch',undefined,'u1',
      {signPublicKey:[sign.signPublicKey,next.signPublicKey],sentAt:1},{myPriv:anchor.privateKey});
  };
  installBoundaries([{channel_id:'rot',user_id:'u1',sign_public_key:b64(sign.signPublicKey),max_version:1}]);
  try {
    expect(frame(1).body).toBe('hello');
    expect(()=>frame(2)).toThrow();
    expect(frame(2,next).body).toBe('hello');
  } finally { installBoundaries([]); }
});
