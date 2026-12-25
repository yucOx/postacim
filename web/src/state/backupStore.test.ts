import { describe, expect, it } from 'vitest';
import { b64, randomBytes } from '../crypto/bytes';
import { generateIdentity, generateSignIdentity, openIdentityBlob, sealIdentityBlob, wrapKeyFor } from '../crypto/identity';
import { sodiumReady } from '../crypto/sodium';
import { buildFreshRegisterMaterial, buildFreshRegisterMaterialFromOpened, classifyRestoreDevices, mergeBackupWrappedKeys, validateBackupIdentity } from './backupStore';
import { deriveKeys } from '../crypto/argon2';
import { openBackup, sealBackup, type BackupPayload } from '../crypto/backupArchive';

describe('backup restore state', () => {
  it('rejects identity mismatch before importing keys', async () => {
    await sodiumReady;
    const identity = generateIdentity();
    const kek = randomBytes(32);
    const base: BackupPayload = {
      schema_version: 1, user_id: 'user-1', nick: 'alice', created_at: 1,
      identity_blob: sealIdentityBlob(identity.privateKey, kek), devices: [], wrapped_keys: [],
    };
    expect(() => validateBackupIdentity(base, 'user-1', identity.publicKey, kek, [])).not.toThrow();
    expect(() => validateBackupIdentity(base, 'user-1', randomBytes(32), kek, [])).toThrow('backup identity mismatch');
  });

  it('re-wraps imported identity with fresh password KEK and drops old device id', async () => {
    await sodiumReady;
    const identity = generateIdentity();
    const signing = generateSignIdentity();
    const sourceKek = randomBytes(32);
    const payload: BackupPayload = {
      schema_version: 1, user_id: 'user-1', nick: 'alice', created_at: 1,
      identity_blob: sealIdentityBlob(identity.privateKey, sourceKek), devices: [], wrapped_keys: [],
    };
    const material = await buildFreshRegisterMaterial(payload, sourceKek, 'new-password');
    const next = await deriveKeys('new-password', material.kdf_salt);
    const opened = openIdentityBlob(material.key_blob, next.kek);
    expect(material.public_key).toBe(b64(identity.publicKey));
    expect(opened.deviceId).toBeNull();
    expect(b64(opened.privateKey)).toBe(b64(identity.privateKey));
  });

  it('builds fresh-register material from an archive identity without source session KEK', async () => {
    await sodiumReady;
    const identity = generateIdentity();
    const material = await buildFreshRegisterMaterialFromOpened({ privateKey: identity.privateKey, signPrivateKey: null, deviceId: null }, 'new-password');
    const next = await deriveKeys('new-password', material.kdf_salt);
    const opened = openIdentityBlob(material.key_blob, next.kek);
    expect(material.public_key).toBe(b64(identity.publicKey));
    expect(b64(opened.privateKey)).toBe(b64(identity.privateKey));
  });

  it('imports missing wrapped epochs and keeps current epochs', () => {
    const identity = generateIdentity();
    const current = randomBytes(32);
    const old = randomBytes(32);
    const wrapped = [
      { channel_id: 'ch-1', key_version: 1, scope: 'ch', wrapped_key: wrapKeyFor(old, b64(identity.publicKey)) },
      { channel_id: 'ch-1', key_version: 2, scope: 'ch', wrapped_key: wrapKeyFor(current, b64(identity.publicKey)) },
    ];
    const result = mergeBackupWrappedKeys({ 'ch-1': { 2: current } }, wrapped, identity.publicKey, identity.privateKey);
    expect(result.importedKeys).toBe(1);
    expect(result.skippedOlderKeys).toBe(1);
    expect(result.keys['ch-1']![1]).toEqual(old);
    expect(result.keys['ch-1']![2]).toEqual(current);
  });

  it('scope hedefi ile uyuşmayan wrapped key içe aktarılmaz', () => {
    const identity = generateIdentity();
    const wrapped = [{ channel_id: 'dm-1', key_version: 1, scope: 'dm', wrapped_key: wrapKeyFor(randomBytes(32), b64(identity.publicKey)) }];
    const result = mergeBackupWrappedKeys({}, wrapped, identity.publicKey, identity.privateKey, 'ch');
    expect(result.importedKeys).toBe(0);
    expect(result.skippedOlderKeys).toBe(1);
  });

  it('does not auto-register revoked devices', () => {
    const devices = [
      { device_id: 'active', device_secret: b64(randomBytes(32)) },
      { device_id: 'revoked', device_secret: b64(randomBytes(32)) },
    ];
    const result = classifyRestoreDevices(devices, new Set(['active']));
    expect(result.activeDevices.map((d) => d.device_id)).toEqual(['active']);
    expect(result.revokedDeviceIds).toEqual(['revoked']);
  });

  it('rejects identity rewrap bound to an unknown device', async () => {
    await sodiumReady;
    const identity = generateIdentity();
    const signing = generateSignIdentity();
    const kek = randomBytes(32);
    const wrongDeviceId = randomBytes(16);
    const payload: BackupPayload = {
      schema_version: 1, user_id: 'user-1', nick: 'alice', created_at: 1,
      identity_blob: sealIdentityBlob(identity.privateKey, kek, signing.signPrivateKey, wrongDeviceId), devices: [], wrapped_keys: [],
    };
    expect(() => validateBackupIdentity(payload, 'user-1', identity.publicKey, kek, [])).toThrow('backup identity mismatch');
  });

  it('preserves logical payload across export and restore sealing', async () => {
    const p: BackupPayload = {
      schema_version: 1, user_id: 'user-1', nick: 'alice', created_at: 1,
      identity_blob: 'identity', devices: [], wrapped_keys: [],
    };
    const first = await sealBackup(p, 'correct horse battery staple', { saltHex: '00112233445566778899aabbccddeeff', created_at: 1 });
    const second = await sealBackup(p, 'correct horse battery staple', { saltHex: '00112233445566778899aabbccddeeff', created_at: 1 });
    expect(first).not.toBe(second);
    await expect(openBackup(first, 'correct horse battery staple')).resolves.toEqual(p);
    await expect(openBackup(second, 'correct horse battery staple')).resolves.toEqual(p);
  });
});
