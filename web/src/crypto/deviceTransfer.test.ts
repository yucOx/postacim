import { beforeAll, describe, expect, it } from 'vitest';
import { sodium, sodiumReady } from './sodium';
import { b64, randomBytes } from './bytes';
import { openIdentityBlob } from './identity';
import {
  deriveDeviceAuthKeypair,
  deriveDeviceKek,
  deriveLinkSas,
  generateDeviceSecret,
  openDeviceTransfer,
  sealDeviceTransfer,
  sealLinkedIdentityBlob,
  type DeviceTransferContext,
} from './deviceTransfer';

const context = (primary: Uint8Array, joinee: Uint8Array): DeviceTransferContext => ({
  userId: 'user-1', linkToken: 'link-token-1', primaryDeviceId: 'primary-1', deviceId: b64(new Uint8Array(16).fill(7)),
  joineeEphemeralPublicKey: joinee, primaryX25519PublicKey: primary, blobVersion: 1,
});

describe('device transfer envelope', () => {
  beforeAll(async () => { await sodiumReady; });

  it('seals and opens device_secret through ECDH', () => {
    const primary = sodium.crypto_box_keypair();
    const joinee = sodium.crypto_box_keypair();
    const ctx = context(primary.publicKey, joinee.publicKey);
    const secret = generateDeviceSecret();
    const envelope = sealDeviceTransfer(secret, primary.privateKey, ctx);
    expect(openDeviceTransfer(envelope, joinee.privateKey, ctx)).toEqual(secret);
    expect(envelope.envelope_nonce).toHaveLength(32);
  });

  it('rejects wrong ECDH key and tampered AAD/ciphertext', () => {
    const primary = sodium.crypto_box_keypair();
    const joinee = sodium.crypto_box_keypair();
    const wrong = sodium.crypto_box_keypair();
    const ctx = context(primary.publicKey, joinee.publicKey);
    const envelope = sealDeviceTransfer(generateDeviceSecret(), primary.privateKey, ctx);
    expect(() => openDeviceTransfer(envelope, wrong.privateKey, ctx)).toThrow();
    const aad = { ...envelope, envelope_aad: b64(randomBytes(24)) };
    expect(() => openDeviceTransfer(aad, joinee.privateKey, ctx)).toThrow();
    const ct = { ...envelope, envelope_ciphertext: b64(randomBytes(48)) };
    expect(() => openDeviceTransfer(ct, joinee.privateKey, ctx)).toThrow();
  });

  it('rejects altered nonce and context fields', () => {
    const primary = sodium.crypto_box_keypair();
    const joinee = sodium.crypto_box_keypair();
    const ctx = context(primary.publicKey, joinee.publicKey);
    const envelope = sealDeviceTransfer(generateDeviceSecret(), primary.privateKey, ctx);
    expect(() => openDeviceTransfer({ ...envelope, envelope_nonce: b64(randomBytes(24)) }, joinee.privateKey, ctx)).toThrow();
    expect(() => openDeviceTransfer(envelope, joinee.privateKey, { ...ctx, deviceId: b64(new Uint8Array(16).fill(8)) })).toThrow();
  });

  it('uses a fresh nonce for each seal', () => {
    const primary = sodium.crypto_box_keypair();
    const joinee = sodium.crypto_box_keypair();
    const ctx = context(primary.publicKey, joinee.publicKey);
    const first = sealDeviceTransfer(generateDeviceSecret(), primary.privateKey, ctx);
    const second = sealDeviceTransfer(generateDeviceSecret(), primary.privateKey, ctx);
    expect(second.envelope_nonce).not.toBe(first.envelope_nonce);
  });

  it('derivation is deterministic and domain-separated', () => {
    const secret = new Uint8Array(32).fill(9);
    const kek1 = deriveDeviceKek(secret, 'u', 'd');
    const kek2 = deriveDeviceKek(secret, 'u', 'd');
    expect(kek1).toEqual(kek2);
    expect(deriveDeviceKek(secret, 'u2', 'd')).not.toEqual(kek1);
    const auth1 = deriveDeviceAuthKeypair(secret, 'u', 'd');
    const auth2 = deriveDeviceAuthKeypair(secret, 'u', 'd');
    expect(auth1.publicKey).toEqual(auth2.publicKey);
    expect(auth1.privateKey).toEqual(auth2.privateKey);
    expect(auth1.publicKey).not.toEqual(sodium.crypto_box_keypair().publicKey);
  });

  it('rejects malformed secret lengths', () => {
    const primary = sodium.crypto_box_keypair();
    const joinee = sodium.crypto_box_keypair();
    const ctx = context(primary.publicKey, joinee.publicKey);
    expect(() => sealDeviceTransfer(new Uint8Array(31), primary.privateKey, ctx)).toThrow();
    expect(() => deriveDeviceKek(new Uint8Array(31), 'u', 'd')).toThrow();
    expect(() => deriveDeviceAuthKeypair(new Uint8Array(31), 'u', 'd')).toThrow();
  });

  it('derives identical deterministic four-emoji SAS for both peers', () => {
    const args = ['hash-hex', 'primary-1', 'device-1', b64(randomBytes(32)), b64(randomBytes(24)), b64(randomBytes(48)), b64(randomBytes(64))] as const;
    const first = deriveLinkSas(...args);
    expect(first).toEqual(deriveLinkSas(...args));
    expect(first).toHaveLength(4);
    expect(deriveLinkSas(...args.slice(0, -1), b64(randomBytes(64)))).not.toEqual(first);
  });

  it('rejects a blob opened with a different device_secret', () => {
    const identity = sodium.crypto_box_keypair();
    const sign = sodium.crypto_sign_keypair();
    const secret = generateDeviceSecret();
    const deviceId = b64(new Uint8Array(16).fill(17));
    const blob = sealLinkedIdentityBlob(secret, 'user-1', deviceId, identity.privateKey, sign.privateKey);
    expect(() => openIdentityBlob(blob, deriveDeviceKek(generateDeviceSecret(), 'user-1', deviceId))).toThrow();
  });
});
