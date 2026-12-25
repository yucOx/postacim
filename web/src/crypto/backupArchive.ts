import { argon2id } from 'hash-wasm';
import { b64, concat, fromHex, randomBytes, unb64 } from './bytes';
import { deriveKeys, newKdfSaltHex } from './argon2';
import { sodium, sodiumReady } from './sodium';
import { openIdentityBlob, type OpenedIdentity } from './identity';

const enc = new TextEncoder();
const dec = new TextDecoder();
const MAGIC = 'PGVBACKUP';
const VERSION = 1;
const SCHEMA_VERSION = 1;
const AEAD_TAG_BYTES = 16;

export const BACKUP_KDF_PARAMS = {
  algorithm: 'argon2id',
  parallelism: 1,
  iterations: 2,
  memorySize: 19_456, // 19 MiB, hash-wasm uses KiB
  hashLength: 32,
} as const;

export interface BackupDevice {
  device_id: string;
  device_secret: string;
  pq_secret?: string;
}

export interface BackupWrappedKey {
  channel_id: string;
  key_version: number;
  scope: string;
  wrapped_key: string;
}

export interface BackupPayload {
  schema_version: 1;
  user_id: string;
  nick: string;
  created_at: number;
  identity_blob: string;
  identity_rewrapped?: { blob: string };
  devices: BackupDevice[];
  wrapped_keys: BackupWrappedKey[];
}

interface BackupHeader {
  magic: typeof MAGIC;
  version: 1;
  kdf: typeof BACKUP_KDF_PARAMS & { salt: string };
  created_at: number;
  nonce: string;
}

export interface BackupEnvelope extends BackupHeader {
  ciphertext: string;
  tag: string;
  metadata_mac: string;
}

export class BackupArchiveError extends Error {
  constructor() {
    super('invalid backup archive or passphrase');
    this.name = 'BackupArchiveError';
  }
}

const canonical = (value: unknown): string => JSON.stringify(value);
const domainKey = (label: string, kek: Uint8Array): Uint8Array =>
  sodium.crypto_generichash(32, concat(enc.encode(label), kek), null);

export async function deriveBackupKek(passphrase: string, saltHex: string): Promise<Uint8Array> {
  const out = await argon2id({
    password: passphrase,
    salt: fromHex(saltHex),
    ...BACKUP_KDF_PARAMS,
    outputType: 'binary',
  });
  return out;
}

const deriveSubkeys = (kek: Uint8Array): { encKey: Uint8Array; macKey: Uint8Array } => ({
  encKey: domainKey('postacim/backup-enc/v1', kek),
  macKey: domainKey('postacim/backup-mac/v1', kek),
});

export async function deriveBackupIdentityKek(passphrase: string, saltHex: string): Promise<Uint8Array> {
  const kek = await deriveBackupKek(passphrase, saltHex);
  return domainKey('postacim/backup-identity/v1', deriveSubkeys(kek).encKey);
}

const headerForMac = (header: BackupHeader): string => canonical(header);
const macInput = (header: BackupHeader, ciphertext: string, tag: string): Uint8Array =>
  enc.encode(`${headerForMac(header)}${ciphertext}${tag}`);

const validPayload = (value: unknown): value is BackupPayload => {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<BackupPayload>;
  return p.schema_version === SCHEMA_VERSION &&
    typeof p.user_id === 'string' && typeof p.nick === 'string' &&
    Number.isInteger(p.created_at) && typeof p.identity_blob === 'string' &&
    (p.identity_rewrapped === undefined || (typeof p.identity_rewrapped === 'object' && typeof p.identity_rewrapped.blob === 'string')) &&
    Array.isArray(p.devices) && p.devices.every((d) => d && typeof d.device_id === 'string' && typeof d.device_secret === 'string' && (d.pq_secret === undefined || typeof d.pq_secret === 'string')) &&
    Array.isArray(p.wrapped_keys) && p.wrapped_keys.every((k) => k && typeof k.channel_id === 'string' && Number.isInteger(k.key_version) && typeof k.scope === 'string' && typeof k.wrapped_key === 'string');
};

const validHeader = (value: unknown): value is BackupEnvelope => {
  if (!value || typeof value !== 'object') return false;
  const e = value as Partial<BackupEnvelope>;
  const kdf = e.kdf as Partial<typeof BACKUP_KDF_PARAMS> & { salt?: string } | undefined;
  return e.magic === MAGIC && e.version === VERSION && typeof e.created_at === 'number' &&
    typeof e.nonce === 'string' && typeof e.ciphertext === 'string' && typeof e.tag === 'string' &&
    typeof e.metadata_mac === 'string' && kdf?.algorithm === BACKUP_KDF_PARAMS.algorithm &&
    kdf.parallelism === BACKUP_KDF_PARAMS.parallelism && kdf.iterations === BACKUP_KDF_PARAMS.iterations &&
    kdf.memorySize === BACKUP_KDF_PARAMS.memorySize && kdf.hashLength === BACKUP_KDF_PARAMS.hashLength &&
    typeof kdf.salt === 'string' && /^[0-9a-f]{32}$/i.test(kdf.salt);
};

export function validatePassphrasePolicy(passphrase: string): boolean {
  if (typeof passphrase !== 'string' || /^\d{6,8}$/.test(passphrase)) return false;
  const words = passphrase.trim().split(/\s+/).filter(Boolean).length;
  return passphrase.length >= 12 || words >= 4;
}

export async function backupKeMatchesPassword(
  passphrase: string,
  authMaterial: Uint8Array | string,
  kdfSalt: string,
): Promise<boolean> {
  await sodiumReady;
  const derived = await deriveKeys(passphrase, kdfSalt);
  const expected = typeof authMaterial === 'string' ? unb64(authMaterial) : authMaterial;
  return expected.length === derived.authMaterial.length && sodium.memcmp(expected, derived.authMaterial);
}

export async function sealBackup(payload: BackupPayload, passphrase: string, opts: { created_at?: number; saltHex?: string } = {}): Promise<string> {
  await sodiumReady;
  if (!validatePassphrasePolicy(passphrase) || !validPayload(payload)) throw new BackupArchiveError();
  const salt = opts.saltHex ?? newKdfSaltHex();
  if (!/^[0-9a-f]{32}$/i.test(salt)) throw new BackupArchiveError();
  const kek = await deriveBackupKek(passphrase, salt);
  const { encKey, macKey } = deriveSubkeys(kek);
  const header: BackupHeader = {
    magic: MAGIC,
    version: VERSION,
    kdf: { ...BACKUP_KDF_PARAMS, salt },
    created_at: opts.created_at ?? Date.now(),
    nonce: b64(sodium.randombytes_buf(24)),
  };
  const aad = headerForMac(header);
  const encrypted = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    enc.encode(canonical(payload)), aad, null, unb64(header.nonce), encKey,
  );
  const ciphertext = b64(encrypted.slice(0, encrypted.length - AEAD_TAG_BYTES));
  const tag = b64(encrypted.slice(encrypted.length - AEAD_TAG_BYTES));
  const metadata_mac = b64(sodium.crypto_generichash(32, macInput(header, ciphertext, tag), macKey));
  return JSON.stringify({ ...header, ciphertext, tag, metadata_mac });
}

export async function openBackupIdentityRewrapped(
  envelopeText: string,
  passphrase: string,
  payload: BackupPayload,
): Promise<OpenedIdentity> {
  if (!payload.identity_rewrapped?.blob) throw new BackupArchiveError();
  let envelope: unknown;
  try { envelope = JSON.parse(envelopeText); } catch { throw new BackupArchiveError(); }
  const salt = (envelope as { kdf?: { salt?: unknown } })?.kdf?.salt;
  if (typeof salt !== 'string') throw new BackupArchiveError();
  const identityKek = await deriveBackupIdentityKek(passphrase, salt);
  try {
    return openIdentityBlob(payload.identity_rewrapped.blob, identityKek);
  } catch {
    throw new BackupArchiveError();
  }
}

export async function openBackup(envelopeText: string, passphrase: string): Promise<BackupPayload> {
  try {
    await sodiumReady;
    const parsed = JSON.parse(envelopeText) as unknown;
    if (!validHeader(parsed)) throw new BackupArchiveError();
    const envelope = parsed as BackupEnvelope;
    const header: BackupHeader = {
      magic: envelope.magic,
      version: envelope.version,
      kdf: envelope.kdf,
      created_at: envelope.created_at,
      nonce: envelope.nonce,
    };
    const kek = await deriveBackupKek(passphrase, envelope.kdf.salt);
    const { encKey, macKey } = deriveSubkeys(kek);
    const expectedMac = sodium.crypto_generichash(32, macInput(header, envelope.ciphertext, envelope.tag), macKey);
    const actualMac = unb64(envelope.metadata_mac);
    if (actualMac.length !== expectedMac.length || !sodium.memcmp(actualMac, expectedMac)) throw new BackupArchiveError();
    const combined = concat(unb64(envelope.ciphertext), unb64(envelope.tag));
    const plain = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null, combined, headerForMac(header), unb64(envelope.nonce), encKey,
    );
    const payload = JSON.parse(dec.decode(plain)) as unknown;
    if (!validPayload(payload)) throw new BackupArchiveError();
    return payload;
  } catch {
    throw new BackupArchiveError();
  }
}
