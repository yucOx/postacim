import { describe, expect, it } from 'vitest';
import { b64, randomBytes } from '../crypto/bytes';
import { generateIdentity, openIdentityBlob, sealIdentityBlob, wrapKeyFor } from '../crypto/identity';
import { sodiumReady } from '../crypto/sodium';
import { buildFreshRegisterMaterial, buildFreshRegisterMaterialFromOpened, classifyRestoreDevices, mergeBackupWrappedKeys, validateBackupIdentity } from './backupStore';
import { deriveKeys } from '../crypto/argon2';
import type { BackupPayload } from '../crypto/backupArchive';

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

  it('does not auto-register revoked devices', () => {
    const devices = [
      { device_id: 'active', device_secret: b64(randomBytes(32)) },
      { device_id: 'revoked', device_secret: b64(randomBytes(32)) },
    ];
    const result = classifyRestoreDevices(devices, new Set(['active']));
    expect(result.activeDevices.map((d) => d.device_id)).toEqual(['active']);
    expect(result.revokedDeviceIds).toEqual(['revoked']);
  });
});
