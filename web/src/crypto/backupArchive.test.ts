import { describe, expect, it } from 'vitest';
import { b64, randomBytes } from './bytes';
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
      const copy = { ...archive, [field]: field === 'created_at' ? 1 : `${String(archive[field]).slice(0, -1)}A` };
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
});
