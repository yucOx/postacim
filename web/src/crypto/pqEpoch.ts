import { ml_kem768 } from '@noble/post-quantum/ml-kem';
import { sodium } from './sodium';
import { b64, unb64 } from './bytes';

const enc = new TextEncoder();
const H = (data: Uint8Array): Uint8Array => sodium.crypto_generichash(32, data, null);
const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
};
const le64 = (value: number): Uint8Array => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(value), true);
  return out;
};

export const PQ_PUBLIC_KEY_BYTES = 1184;
export const PQ_SECRET_KEY_BYTES = 2400;
export const PQ_CIPHERTEXT_BYTES = 1088;

export interface PqKeyPair { publicKey: Uint8Array; secretKey: Uint8Array }
export interface PqEncapsulation { ciphertext: Uint8Array; sharedSecret: Uint8Array }

export function generatePqKeyPair(): PqKeyPair {
  const pair = ml_kem768.keygen();
  return { publicKey: pair.publicKey, secretKey: pair.secretKey };
}

export function encapsulatePq(publicKey: Uint8Array): PqEncapsulation {
  if (publicKey.length !== PQ_PUBLIC_KEY_BYTES) throw new Error('invalid ML-KEM-768 public key');
  const result = ml_kem768.encapsulate(publicKey);
  return { ciphertext: result.cipherText, sharedSecret: result.sharedSecret };
}

export function decapsulatePq(secretKey: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  if (secretKey.length !== PQ_SECRET_KEY_BYTES || ciphertext.length !== PQ_CIPHERTEXT_BYTES) throw new Error('invalid ML-KEM-768 material');
  return ml_kem768.decapsulate(ciphertext, secretKey);
}

/** Build opaque per-device ciphertexts for a rekey frame. */
export function encapsulateForDevices(publicKeys: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [deviceId, encoded] of Object.entries(publicKeys)) {
    out[deviceId] = b64(encapsulatePq(unb64(encoded)).ciphertext);
  }
  return out;
}

export function pqPublicKeyB64(pair: PqKeyPair): string {
  return b64(pair.publicKey);
}

/** Missing own entry is a failed PQ rekey, distinct from legacy field absence. */
export function decapsulateForDevice(
  ciphertexts: Record<string, string> | undefined,
  deviceId: string,
  secretKey: Uint8Array,
): Uint8Array | null {
  if (!ciphertexts || typeof ciphertexts !== 'object') return null;
  const encoded = ciphertexts[deviceId];
  if (typeof encoded !== 'string') throw new Error('PQ rekey does not include this device');
  return decapsulatePq(secretKey, unb64(encoded));
}

export function epochKeyFromHybrid(
  dhOut: Uint8Array,
  pqShared: Uint8Array,
  channelId: string,
  epoch: number,
  bindings: string[] = [],
): Uint8Array {
  if (dhOut.length !== 32 || pqShared.length !== 32) throw new Error('invalid hybrid secret');
  return H(cat(
    enc.encode('postacim/epoch-kdf/v5'),
    dhOut,
    pqShared,
    enc.encode(channelId),
    le64(epoch),
    ...bindings.map((value) => enc.encode(value)),
  ));
}

export function epochKeyFromDhOnly(dhOut: Uint8Array, channelId: string, epoch: number, bindings: string[] = []): Uint8Array {
  return epochKeyFromHybrid(dhOut, new Uint8Array(32), channelId, epoch, ['pq-fallback', ...bindings]);
}

export const encodePqPublicKey = (key: Uint8Array): string => {
  if (key.length !== PQ_PUBLIC_KEY_BYTES) throw new Error('invalid ML-KEM-768 public key');
  return b64(key);
};

export interface PqDeviceSecretStorage {
  /** Caller supplies devicekey/passkey wrapping. Plaintext secret never enters storage. */
  wrapped: string;
  deviceId: string;
}

const pqSecretStorageKey = (deviceId: string): string => `pgv_pq_secret_${deviceId}`;

/** Persistent PQ secret storage uses the same transient device KEK model as linked secrets. */
export function wrapPqSecret(deviceId: string, secretKey: Uint8Array, deviceKek: Uint8Array): void {
  if (secretKey.length !== PQ_SECRET_KEY_BYTES || deviceKek.length !== 32) throw new Error('invalid PQ secret');
  const nonce = sodium.randombytes_buf(24);
  const aad = `pq-device-secret-v1:${deviceId}`;
  const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(secretKey, aad, null, nonce, deviceKek);
  localStorage.setItem(pqSecretStorageKey(deviceId), b64(cat(nonce, ciphertext)));
}

export function unwrapPqSecret(deviceId: string, deviceKek: Uint8Array): Uint8Array | null {
  if (deviceKek.length !== 32) return null;
  try {
    const raw = localStorage.getItem(pqSecretStorageKey(deviceId));
    if (!raw) return null;
    const bytes = unb64(raw);
    const opened = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, bytes.slice(24), `pq-device-secret-v1:${deviceId}`, bytes.slice(0, 24), deviceKek);
    return opened.length === PQ_SECRET_KEY_BYTES ? opened : null;
  } catch { return null; }
}
