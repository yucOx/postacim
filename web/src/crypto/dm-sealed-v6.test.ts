import { describe, expect, it, vi } from 'vitest';
import { randomBytes } from './bytes';
import { decryptText, encryptText } from './message';
import { dhAnchor, newDhEphemeral } from './dhratchet';
import { generateSignIdentity } from './identity';
import { sodiumReady } from './sodium';

/** Regression: sealed-sender v6 DH mesajı — server satırında gönderen YOK
 *  ('__sealed__' → NULL normalize). DH decrypt yolu senderId ararken
 *  sealed satırları atlıyordu; aday taraması ile açılır (2026-12-27). */
describe('sealed v6 + DH ratchet', () => {
  it('sender bilinmeyen (sealed) satır, aday taramasıyla açılır', async () => {
    await sodiumReady;
    vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
    const epoch = randomBytes(32);
    const dh = newDhEphemeral();
    const anchor = dhAnchor('dm', epoch, ['u-alice', 'u-bob'].sort());
    const enc = encryptText('ch', 1, epoch, 'sealed v6 govde', 'ch', { clientId: 'c', clientSentAt: 1 }, false, { senderId: 'u-bob', index: 0 }, undefined, {
      dhPriv: dh.privateKey, dhPub: dh.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey,
    }, undefined);
    // server satırı: sender_id NULL (sealed) — istemci senderCandidates ile tarar
    // store sözleşmesi: sealed satırda (sender yok) sigCtx UNDEFINED geçilir —
    // {signPublicKey:null, sentAt} objesi geçmek DH branch'in imza-alt-döngüsünde
    // "imzasız v4 cutover sonrası" THROW'una düşer ve zarf kalıcı okunamaz olur
    // (2026-12-27 bulgusu; düzeltme dmChatStore çağrı noktasında).
    const opened = decryptText('ch', 1, epoch, enc.nonce, enc.ciphertext, 'ch', { clientId: 'c', clientSentAt: 1 }, undefined, undefined, { myPriv: anchor.privateKey }, ['u-alice', 'u-bob']);
    expect(opened.body).toBe('sealed v6 govde');
  });

  it('İMZALI sealed v6 + DH: alıcı adayın sign pub ile doğrular (masaüstü vakası)', async () => {
    await sodiumReady;
    vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
    const epoch = randomBytes(32);
    const dh = newDhEphemeral();
    const anchor = dhAnchor('dm', epoch, ['u-alice', 'u-bob'].sort());
    const signer = generateSignIdentity();
    // SignIdentity: signPublicKey/signPrivateKey alanları
    const enc = encryptText('ch', 1, epoch, 'imzali govde', 'ch', { clientId: 'c', clientSentAt: 1 }, false, { senderId: 'u-bob', index: 0 }, { signPrivateKey: signer.signPrivateKey }, {
      dhPriv: dh.privateKey, dhPub: dh.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey,
    }, undefined);
    // masaüstü store çağrısı: senderId yok (sealed), sigCtx yok, candidateSignKeys DI
    const opened = decryptText('ch', 1, epoch, enc.nonce, enc.ciphertext, 'ch', { clientId: 'c', clientSentAt: 1 }, undefined, undefined, { myPriv: anchor.privateKey }, ['u-alice', 'u-bob'], (cand) => (cand === 'u-bob' ? [signer.signPublicKey] : null));
    expect(opened.body).toBe('imzali govde');
    expect(opened.sender_id).toBe('u-bob');
  });
});
