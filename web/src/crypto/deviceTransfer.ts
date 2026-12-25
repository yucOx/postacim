import { sodium } from './sodium';
import { b64, concat, randomBytes, unb64 } from './bytes';
import { sealIdentityBlob, type SignIdentity } from './identity';
import { SAS_POOL } from '../lib/sas';

const TRANSFER_LABEL = 'postacim/device-transfer/v1';
const KEK_LABEL = 'postacim/device-kek/v1';
const AUTH_LABEL = 'postacim/device-auth/v1';
const VERSION = 1;
const DEVICE_SECRET_BYTES = 32;
const DEVICE_ID_BYTES = 16;
const X25519_BYTES = 32;
const NONCE_BYTES = 24;

export interface DeviceTransferContext {
  userId: string;
  linkToken: string;
  primaryDeviceId: string;
  deviceId: string;
  joineeEphemeralPublicKey: Uint8Array;
  primaryX25519PublicKey: Uint8Array;
  blobVersion?: number;
}

export interface DeviceTransferEnvelope {
  version: 1;
  primary_device_id: string;
  device_id: string;
  ephemeral_pub: string;
  envelope_nonce: string;
  envelope_ciphertext: string;
  envelope_aad: string;
}

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const contextBytes = (ctx: DeviceTransferContext): Uint8Array => concat(
  text(ctx.userId), text(ctx.linkToken), text(ctx.primaryDeviceId), text(ctx.deviceId),
  ctx.joineeEphemeralPublicKey, ctx.primaryX25519PublicKey, text(String(ctx.blobVersion ?? VERSION)),
);
const derivationBytes = (label: string, secret: Uint8Array, userId: string, deviceId: string): Uint8Array =>
  concat(text(label), secret, text(userId), text(deviceId));
const hash32 = (input: Uint8Array): Uint8Array => sodium.crypto_generichash(32, input, null);

function checkKey(value: Uint8Array, length: number, name: string): void {
  if (value.length !== length) throw new Error(`invalid ${name}`);
}

/** Generate one-time secret carried only inside the authenticated transfer envelope. */
export const generateDeviceSecret = (): Uint8Array => randomBytes(DEVICE_SECRET_BYTES);

/** Build AAD and encrypt device_secret under ECDH-derived transfer KEK. */
export function sealDeviceTransfer(
  deviceSecret: Uint8Array,
  primaryX25519PrivateKey: Uint8Array,
  context: DeviceTransferContext,
): DeviceTransferEnvelope {
  checkKey(deviceSecret, DEVICE_SECRET_BYTES, 'device secret');
  checkKey(primaryX25519PrivateKey, X25519_BYTES, 'primary private key');
  checkKey(context.joineeEphemeralPublicKey, X25519_BYTES, 'joinee ephemeral public key');
  checkKey(context.primaryX25519PublicKey, X25519_BYTES, 'primary public key');
  const shared = sodium.crypto_scalarmult(primaryX25519PrivateKey, context.joineeEphemeralPublicKey);
  const transferKey = hash32(concat(text(TRANSFER_LABEL), shared, text(context.userId), text(context.primaryDeviceId), text(context.deviceId)));
  const aad = contextBytes(context);
  const nonce = sodium.randombytes_buf(NONCE_BYTES);
  const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(deviceSecret, aad, null, nonce, transferKey);
  return {
    version: VERSION,
    primary_device_id: context.primaryDeviceId,
    device_id: context.deviceId,
    ephemeral_pub: b64(context.joineeEphemeralPublicKey),
    envelope_nonce: b64(nonce),
    envelope_ciphertext: b64(ciphertext),
    envelope_aad: b64(aad),
  };
}

/** Open transfer envelope on joinee. Throws on wrong ECDH key, AAD or ciphertext. */
export function openDeviceTransfer(
  envelope: DeviceTransferEnvelope,
  joineeEphemeralPrivateKey: Uint8Array,
  context: DeviceTransferContext,
): Uint8Array {
  if (envelope.version !== VERSION || envelope.device_id !== context.deviceId || envelope.primary_device_id !== context.primaryDeviceId) {
    throw new Error('invalid transfer envelope');
  }
  checkKey(joineeEphemeralPrivateKey, X25519_BYTES, 'joinee ephemeral private key');
  checkKey(context.joineeEphemeralPublicKey, X25519_BYTES, 'joinee ephemeral public key');
  checkKey(context.primaryX25519PublicKey, X25519_BYTES, 'primary public key');
  const nonce = unb64(envelope.envelope_nonce);
  const ciphertext = unb64(envelope.envelope_ciphertext);
  const aad = contextBytes(context);
  const suppliedAad = unb64(envelope.envelope_aad);
  if (nonce.length !== NONCE_BYTES || suppliedAad.length !== aad.length || suppliedAad.some((v, i) => v !== aad[i])) {
    throw new Error('invalid transfer aad');
  }
  const primaryEphemeralShared = sodium.crypto_scalarmult(joineeEphemeralPrivateKey, context.primaryX25519PublicKey);
  const transferKey = hash32(concat(text(TRANSFER_LABEL), primaryEphemeralShared, text(context.userId), text(context.primaryDeviceId), text(context.deviceId)));
  const secret = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, ciphertext, aad, nonce, transferKey);
  checkKey(secret, DEVICE_SECRET_BYTES, 'device secret');
  return secret;
}

export const deriveDeviceKek = (deviceSecret: Uint8Array, userId: string, deviceId: string): Uint8Array => {
  checkKey(deviceSecret, DEVICE_SECRET_BYTES, 'device secret');
  return hash32(derivationBytes(KEK_LABEL, deviceSecret, userId, deviceId));
};

export const deriveDeviceAuthKeypair = (deviceSecret: Uint8Array, userId: string, deviceId: string) => {
  checkKey(deviceSecret, DEVICE_SECRET_BYTES, 'device secret');
  const seed = hash32(derivationBytes(AUTH_LABEL, deviceSecret, userId, deviceId));
  return sodium.crypto_sign_seed_keypair(seed);
};

export function sealLinkedIdentityBlob(
  deviceSecret: Uint8Array,
  userId: string,
  deviceId: string,
  privateKey: Uint8Array,
  signPrivateKey: Uint8Array,
): string {
  return sealIdentityBlob(privateKey, deriveDeviceKek(deviceSecret, userId, deviceId), signPrivateKey, unb64(deviceId));
}

/** Four-emoji SAS shared by primary and joinee after QR approval. */
export function deriveLinkSas(
  inviteTokenHash: string,
  primaryDeviceId: string,
  deviceId: string,
  joineeEphemeralPub: string,
  envelopeNonce: string,
  envelopeCiphertext: string,
  envelopeAad: string,
): string[] {
  const digest = hash32(concat(
    text('postacim/device-link-sas/v1'),
    text(inviteTokenHash), text(primaryDeviceId), text(deviceId),
    text(joineeEphemeralPub), text(envelopeNonce), text(envelopeCiphertext), text(envelopeAad),
  ));
  return Array.from(digest.slice(0, 4), (byte) => SAS_POOL[byte % SAS_POOL.length]!);
}

export { DEVICE_ID_BYTES, NONCE_BYTES, TRANSFER_LABEL, KEK_LABEL, AUTH_LABEL };
