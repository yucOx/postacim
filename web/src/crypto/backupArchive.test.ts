import { describe, expect, it } from 'vitest';
import { b64, randomBytes, unb64 } from './bytes';
import { sodiumReady } from './sodium';
import { deriveKeys } from './argon2';
import { generateIdentity, openIdentityBlob, sealIdentityBlob } from './identity';
import {
  openBackup,
  openBackupIdentityRewrapped,
  deriveBackupIdentityKek,
  backupKeMatchesPassword,
  sealBackup,
  validatePassphrasePolicy,
  type BackupPayload,
} from './backupArchive';

const payload = (): BackupPayload => ({
  schema_version: 1,
  user_id: 'user-1',
  nick: 'alice',
  created_at: 1700000000000,
  identity_blob: b64(randomBytes(96)),
  devices: [{ device_id: 'device-1', device_secret: b64(randomBytes(32)), pq_secret: b64(randomBytes(2400)) }],
  wrapped_keys: [{ channel_id: 'ch-1', key_version: 2, scope: 'ch', wrapped_key: b64(randomBytes(64)) }],
});

describe('encrypted backup archive', () => {
  it('roundtrips payload', async () => {
    await sodiumReady;
    const p = payload();
    expect(await openBackup(await sealBackup(p, 'correct horse battery staple'), 'correct horse battery staple')).toEqual(p);
  });

  it.each(['wrong passphrase', 'not-the-passphrase'])('rejects %s', async (passphrase) => {
    const archive = await sealBackup(payload(), 'correct horse battery staple');
    await expect(openBackup(archive, passphrase)).rejects.toThrow('invalid backup archive or passphrase');
  });

  it('rejects tampered ciphertext, nonce, header and metadata MAC', async () => {
    const archive = JSON.parse(await sealBackup(payload(), 'correct horse battery staple')) as Record<string, unknown>;
    for (const field of ['ciphertext', 'nonce', 'created_at', 'metadata_mac']) {
      // ilk harf kesin değişsin: sona sabit 'A' yazmak, harf zaten 'A' ise hiçbir şeyi bozmuyordu
      const value = String(archive[field]);
      const copy = { ...archive, [field]: field === 'created_at' ? 1 : `${value[0] === 'A' ? 'B' : 'A'}${value.slice(1)}` };
      await expect(openBackup(JSON.stringify(copy), 'correct horse battery staple')).rejects.toThrow();
    }
  });

  it('rejects old archive versions', async () => {
    const archive = JSON.parse(await sealBackup(payload(), 'correct horse battery staple')) as Record<string, unknown>;
    archive.version = 0;
    await expect(openBackup(JSON.stringify(archive), 'correct horse battery staple')).rejects.toThrow();
  });

  it('enforces passphrase policy', () => {
    expect(validatePassphrasePolicy('abcdefghijkl')).toBe(true);
    expect(validatePassphrasePolicy('one two three four')).toBe(true);
    expect(validatePassphrasePolicy('12345678')).toBe(false);
    expect(validatePassphrasePolicy('short')).toBe(false);
  });

  it('rejects passphrase matching account password material', async () => {
    const account = await deriveKeys('account-password', '00112233445566778899aabbccddeeff');
    expect(await backupKeMatchesPassword('account-password', account.authMaterial, '00112233445566778899aabbccddeeff')).toBe(true);
    expect(await backupKeMatchesPassword('different-backup-passphrase', account.authMaterial, '00112233445566778899aabbccddeeff')).toBe(false);
  });

  it('does not expose private field values in sealed output', async () => {
    const archive = await sealBackup(payload(), 'correct horse battery staple');
    expect(archive).not.toContain('privateKey');
    expect(archive).not.toContain('device_secret');
    expect(archive).not.toContain('wrapped_key');
  });

  it('handles a large wrapped-key payload', async () => {
    const p = payload();
    p.wrapped_keys = Array.from({ length: 120 }, (_, i) => ({
      channel_id: `ch-${i}`, key_version: 1, scope: 'ch', wrapped_key: b64(randomBytes(96)),
    }));
    const archive = await sealBackup(p, 'correct horse battery staple');
    expect((await openBackup(archive, 'correct horse battery staple')).wrapped_keys).toHaveLength(120);
  });

  it('opens optional identity_rewrapped with archive-derived key', async () => {
    const identity = generateIdentity();
    const saltHex = '00112233445566778899aabbccddeeff';
    const identityKek = await deriveBackupIdentityKek('correct horse battery staple', saltHex);
    const p = payload();
    p.identity_rewrapped = { blob: sealIdentityBlob(identity.privateKey, identityKek) };
    const archive = await sealBackup(p, 'correct horse battery staple', { saltHex });
    const openedPayload = await openBackup(archive, 'correct horse battery staple');
    const opened = await openBackupIdentityRewrapped(archive, 'correct horse battery staple', openedPayload);
    expect(Array.from(opened.privateKey)).toEqual(Array.from(identity.privateKey));
  });

  it('rejects every mutable envelope field independently', async () => {
    const passphrase = 'correct horse battery staple';
    const source = JSON.parse(await sealBackup(payload(), passphrase, { saltHex: '00112233445566778899aabbccddeeff', created_at: 1700000000000 })) as Record<string, any>;
    const mutations: Array<[string, (archive: Record<string, any>) => void]> = [
      ['magic', (a) => { a.magic = 'NOT-PGVBACKUP'; }],
      ['version', (a) => { a.version = 2; }],
      ['kdf.algorithm', (a) => { a.kdf = { ...a.kdf, algorithm: 'scrypt' }; }],
      ['kdf.parallelism', (a) => { a.kdf = { ...a.kdf, parallelism: 2 }; }],
      ['kdf.iterations', (a) => { a.kdf = { ...a.kdf, iterations: 3 }; }],
      ['kdf.memorySize', (a) => { a.kdf = { ...a.kdf, memorySize: 19457 }; }],
      ['kdf.hashLength', (a) => { a.kdf = { ...a.kdf, hashLength: 31 }; }],
      ['kdf.salt', (a) => { a.kdf = { ...a.kdf, salt: '10112233445566778899aabbccddeeff' }; }],
      ['created_at', (a) => { a.created_at += 1; }],
      ['nonce', (a) => { const n = unb64(a.nonce); n[0] ^= 1; a.nonce = b64(n); }],
      ['ciphertext', (a) => { const c = unb64(a.ciphertext); c[0] ^= 1; a.ciphertext = b64(c); }],
      ['tag', (a) => { const t = unb64(a.tag); t[0] ^= 1; a.tag = b64(t); }],
      ['metadata_mac', (a) => { const m = unb64(a.metadata_mac); m[0] ^= 1; a.metadata_mac = b64(m); }],
    ];
    for (const [name, mutate] of mutations) {
      const copy = JSON.parse(JSON.stringify(source)) as Record<string, any>;
      mutate(copy);
      await expect(openBackup(JSON.stringify(copy), passphrase), name).rejects.toThrow('invalid backup archive or passphrase');
    }
  });

  it('rejects sampled ciphertext byte mutations', async () => {
    const passphrase = 'correct horse battery staple';
    const source = JSON.parse(await sealBackup(payload(), passphrase)) as Record<string, any>;
    const bytes = unb64(source.ciphertext);
    // AEAD herhangi bir ct mutasyonunu garanti reddeder; tam matris Argon2id
    // türetimi tekrarlarıyla 30 sn'yi aşar — ilk/son + aralıklı örnekleme
    const positions = [...new Set([0, bytes.length - 1, ...Array.from({ length: 10 }, (_, k) => Math.floor(((k + 1) * bytes.length) / 11))])];
    for (const i of positions) {
      const copy = JSON.parse(JSON.stringify(source)) as Record<string, any>;
      const mutated = unb64(copy.ciphertext);
      mutated[i] ^= 1;
      copy.ciphertext = b64(mutated);
      await expect(openBackup(JSON.stringify(copy), passphrase)).rejects.toThrow();
    }
  });

  it('fails closed for 100 random serialized bit flips', async () => {
    const passphrase = 'correct horse battery staple';
    const source = await sealBackup(payload(), passphrase);
    const bytes = new TextEncoder().encode(source);
    for (let i = 0; i < 100; i++) {
      const mutated = bytes.slice();
      const offset = (randomBytes(2)[0] * 256 + randomBytes(2)[1]) % mutated.length;
      mutated[offset] ^= 1 << (i % 8);
      const text = new TextDecoder().decode(mutated);
      await expect(openBackup(text, passphrase)).rejects.toThrow('invalid backup archive or passphrase');
    }
  });

  it('keeps encryption and MAC domains separate', async () => {
    const passphrase = 'correct horse battery staple';
    const archive = JSON.parse(await sealBackup(payload(), passphrase)) as Record<string, any>;
    const swapped = { ...archive, metadata_mac: archive.tag };
    await expect(openBackup(JSON.stringify(swapped), passphrase)).rejects.toThrow('invalid backup archive or passphrase');
  });

  it('does not cross-open archives made with different passphrases', async () => {
    const one = await sealBackup(payload(), 'correct horse battery staple', { saltHex: '00112233445566778899aabbccddeeff', created_at: 1700000000000 });
    const two = await sealBackup(payload(), 'another correct horse battery staple', { saltHex: '00112233445566778899aabbccddeeff', created_at: 1700000000000 });
    expect(one).not.toBe(two);
    await expect(openBackup(one, 'another correct horse battery staple')).rejects.toThrow();
    await expect(openBackup(two, 'correct horse battery staple')).rejects.toThrow();
  });
});
