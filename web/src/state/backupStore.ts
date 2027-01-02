import { create } from 'zustand';
import { api } from '../api/client';
import { b64, unb64 } from '../crypto/bytes';
import { deriveKeys, newKdfSaltHex } from '../crypto/argon2';
import { openIdentityBlob, sealIdentityBlob, signPublicKeyFromPrivate, unwrapMyKey, wrapKeyFor, generateDeviceId, type OpenedIdentity } from '../crypto/identity';
import { unlockWithPasskey, unwrapLinkedDeviceSecret, wrapLinkedDeviceSecret } from '../crypto/devicekey';
import { backupKeMatchesPassword, deriveBackupIdentityKek, openBackup, openBackupIdentityRewrapped, sealBackup, type BackupPayload } from '../crypto/backupArchive';
import { useAuthStore } from './authStore';
import { useAppStore } from './appStore';
import { useDeviceStore } from './deviceStore';
import { type PqKeyPair, wrapPqSecret } from '../crypto/pqEpoch';
import { sodium } from '../crypto/sodium';

interface RestoreResult {
  importedKeys: number;
  skippedOlderKeys: number;
  revokedDeviceIds: string[];
  linkedDeviceApprovalRequired: string[];
}

interface BackupState {
  busy: boolean;
  lastError: string | null;
  restoredDeviceSecrets: Record<string, Uint8Array>;
  exportBackup: (passphrase: string, opts?: { created_at?: number }) => Promise<string>;
  restoreToCurrentAccount: (passphrase: string, fileText: string) => Promise<RestoreResult>;
  restoreFreshRegister: (passphrase: string, nick: string, password: string, turnstileToken?: string, fileText?: string) => Promise<{ wrappedKeysNotImported: number }>;
  clearError: () => void;
}

export type BackupEpochKeys = Record<string, Record<number, Uint8Array>>;

const secretPrefix = 'pgv_device_secret_';
const equalBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const sameOpenedIdentity = (a: OpenedIdentity, b: OpenedIdentity): boolean =>
  equalBytes(a.privateKey, b.privateKey) &&
  ((a.signPrivateKey === null && b.signPrivateKey === null) ||
    (a.signPrivateKey !== null && b.signPrivateKey !== null && equalBytes(a.signPrivateKey, b.signPrivateKey)));

export function classifyRestoreDevices(devices: BackupPayload['devices'], activeIds: Set<string>): {
  revokedDeviceIds: string[];
  activeDevices: BackupPayload['devices'];
} {
  return {
    revokedDeviceIds: devices.filter((d) => !activeIds.has(d.device_id)).map((d) => d.device_id),
    activeDevices: devices.filter((d) => activeIds.has(d.device_id)),
  };
}

export function mergeBackupWrappedKeys(
  existing: BackupEpochKeys,
  wrappedKeys: BackupPayload['wrapped_keys'],
  publicKey: Uint8Array,
  privateKey: Uint8Array,
  expectedScope?: 'ch' | 'dm' | 'gdm',
): { keys: BackupEpochKeys; importedKeys: number; skippedOlderKeys: number } {
  const keys: BackupEpochKeys = { ...existing };
  let importedKeys = 0;
  let skippedOlderKeys = 0;
  for (const wrapped of wrappedKeys) {
    if (expectedScope && wrapped.scope !== expectedScope && !(expectedScope === 'dm' && wrapped.scope === 'gdm')) { skippedOlderKeys++; continue; }
    const target = keys[wrapped.channel_id] ?? {};
    if (target[wrapped.key_version]) { skippedOlderKeys++; continue; }
    keys[wrapped.channel_id] = { ...target, [wrapped.key_version]: unwrapMyKey(wrapped.wrapped_key, publicKey, privateKey) };
    importedKeys++;
  }
  return { keys, importedKeys, skippedOlderKeys };
}

export function validateBackupIdentity(
  payload: BackupPayload,
  accountId: string,
  accountPublicKey: Uint8Array,
  identityKek: Uint8Array,
  devices: { id: string; x25519_public_key: string; ed25519_public_key: string | null }[],
): void {
  if (payload.user_id !== accountId) throw new Error('backup identity mismatch');
  const opened = openIdentityBlob(payload.identity_blob, identityKek);
  const openedPublic = b64(sodium.crypto_scalarmult_base(opened.privateKey));
  const openedDeviceId = opened.deviceId;
  if (openedDeviceId) {
    const device = devices.find((d) => d.id === b64(openedDeviceId));
    if (!device || device.x25519_public_key !== openedPublic) throw new Error('backup identity mismatch');
    if (opened.signPrivateKey && device.ed25519_public_key !== b64(signPublicKeyFromPrivate(opened.signPrivateKey))) throw new Error('backup identity mismatch');
  } else if (b64(accountPublicKey) !== openedPublic) {
    throw new Error('backup identity mismatch');
  }
}

export async function buildFreshRegisterMaterial(payload: BackupPayload, sourceKek: Uint8Array, password: string): Promise<{
  kdf_salt: string;
  auth_material: string;
  public_key: string;
  sign_public_key?: string;
  key_blob: string;
}> {
  return buildFreshRegisterMaterialFromOpened(openIdentityBlob(payload.identity_blob, sourceKek), password);
}

export async function buildFreshRegisterMaterialFromOpened(opened: OpenedIdentity, password: string): Promise<{
  kdf_salt: string;
  auth_material: string;
  public_key: string;
  sign_public_key?: string;
  key_blob: string;
}> {
  const kdf_salt = newKdfSaltHex();
  const next = await deriveKeys(password, kdf_salt);
  const publicKey = sodium.crypto_scalarmult_base(opened.privateKey);
  return {
    kdf_salt,
    auth_material: b64(next.authMaterial),
    public_key: b64(publicKey),
    ...(opened.signPrivateKey ? { sign_public_key: b64(signPublicKeyFromPrivate(opened.signPrivateKey)) } : {}),
    // Fresh register creates a new primary alias. Old device_id is not copied.
    key_blob: sealIdentityBlob(opened.privateKey, next.kek, opened.signPrivateKey ?? undefined),
  };
}

function identityMatchesCurrentAccount(payload: BackupPayload): void {
  const auth = useAuthStore.getState();
  if (!auth.user || auth.user.id !== payload.user_id || !auth.kek) throw new Error('backup identity mismatch');
  if (!auth.publicKey) throw new Error('backup identity mismatch');
  try {
    validateBackupIdentity(payload, auth.user.id, auth.publicKey, auth.kek, useDeviceStore.getState().devices);
  } catch {
    throw new Error('Bu yedek eski kimlik içindir veya bu hesaba ait değil.');
  }
}

const collectDeviceSecrets = async (): Promise<Map<string, Uint8Array>> => {
  const out = new Map<string, Uint8Array>();
  const unlock = await unlockWithPasskey().catch(() => null);
  if (!unlock?.deviceKek) return out;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(secretPrefix)) continue;
    try {
      const deviceId = unb64(key.slice(secretPrefix.length));
      const secret = unwrapLinkedDeviceSecret(deviceId, unlock.deviceKek);
      if (secret) out.set(b64(deviceId), secret);
    } catch { /* malformed local record is skipped */ }
  }
  return out;
};

export const useBackupStore = create<BackupState>((set) => ({
  busy: false,
  lastError: null,
  restoredDeviceSecrets: {},

  exportBackup: async (passphrase, opts = {}) => {
    set({ busy: true, lastError: null });
    try {
      const auth = useAuthStore.getState();
      const app = useAppStore.getState();
      if (!auth.user) throw new Error('backup requires an authenticated account');
      if (auth.authMaterial) {
        const params = await api<{ kdf_salt: string }>(`/auth/kdf-params?nick=${encodeURIComponent(auth.user.nick)}`);
        if (await backupKeMatchesPassword(passphrase, auth.authMaterial, params.kdf_salt)) {
          throw new Error('backup passphrase must differ from account password');
        }
      }
      const me = await api<{ user: { key_blob: string } }>('/auth/me');
      const secrets = await collectDeviceSecrets();
      const devices = [...secrets.entries()].map(([device_id, secret]) => ({
        device_id,
        device_secret: b64(secret),
        ...(app.pqKeyPair && auth.deviceId && b64(auth.deviceId) === device_id
          ? { pq_secret: b64(app.pqKeyPair.secretKey) } : {}),
      }));
      if (!auth.publicKey) throw new Error('backup identity mismatch');
      const backupPublicKey = b64(auth.publicKey);
      const wrapped_keys = [
        ...Object.entries(app.channelKeys).flatMap(([channel_id, epochs]) => Object.entries(epochs).map(([key_version, key]) => ({ channel_id, key_version: Number(key_version), scope: 'ch', wrapped_key: wrapKeyFor(key, backupPublicKey) }))),
        ...Object.entries(app.dmChannelKeys).flatMap(([channel_id, epochs]) => Object.entries(epochs).map(([key_version, key]) => ({ channel_id, key_version: Number(key_version), scope: channel_id.startsWith('gdm_') ? 'gdm' : 'dm', wrapped_key: wrapKeyFor(key, backupPublicKey) }))),
      ];
      if (!auth.privateKey) throw new Error('backup identity mismatch');
      const saltHex = newKdfSaltHex();
      const identityKek = await deriveBackupIdentityKek(passphrase, saltHex);
      const identityRewrapped = sealIdentityBlob(
        auth.privateKey,
        identityKek,
        auth.signPrivateKey ?? undefined,
        auth.deviceId ?? generateDeviceId(),
      );
      const payload: BackupPayload = {
        schema_version: 1,
        user_id: auth.user.id,
        nick: auth.user.nick,
        created_at: opts.created_at ?? Date.now(),
        identity_blob: me.user.key_blob,
        identity_rewrapped: { blob: identityRewrapped },
        devices,
        wrapped_keys,
      };
      return await sealBackup(payload, passphrase, { ...opts, saltHex });
    } catch (error) {
      set({ lastError: error instanceof Error ? error.message : 'backup failed' });
      throw error;
    } finally {
      set({ busy: false });
    }
  },

  restoreToCurrentAccount: async (passphrase, fileText) => {
    set({ busy: true, lastError: null });
    try {
      const payload = await openBackup(fileText, passphrase);
      identityMatchesCurrentAccount(payload);
      const auth = useAuthStore.getState();
      const app = useAppStore.getState();
      const devices = useDeviceStore.getState().devices;
      const activeIds = new Set(devices.filter((d) => !d.revoked_at).map((d) => d.id));
      const classified = classifyRestoreDevices(payload.devices, activeIds);
      const revokedDeviceIds = classified.revokedDeviceIds;
      const approval = revokedDeviceIds.filter((id) => payload.devices.some((d) => d.device_id === id));
      const restoredDeviceSecrets: Record<string, Uint8Array> = {};
      const unlock = await unlockWithPasskey().catch(() => null);
      for (const device of classified.activeDevices) {
        const deviceSecret = unb64(device.device_secret);
        restoredDeviceSecrets[device.device_id] = deviceSecret;
        if (unlock?.deviceKek) {
          wrapLinkedDeviceSecret(unb64(device.device_id), deviceSecret, unlock.deviceKek);
        }
        if (device.pq_secret && auth.deviceId && b64(auth.deviceId) === device.device_id) {
          const pqSecret = unb64(device.pq_secret);
          if (app.pqKeyPair && !equalBytes(pqSecret, app.pqKeyPair.secretKey)) throw new Error('backup PQ secret mismatch');
          const publicKey = app.pqPublicKeys[auth.user?.id ?? '']?.find((p) => p.device_id === device.device_id)?.pq_public_key;
          if (unlock?.deviceKek) wrapPqSecret(device.device_id, pqSecret, unlock.deviceKek);
          if (!app.pqKeyPair && publicKey) useAppStore.setState({ pqKeyPair: { publicKey: unb64(publicKey), secretKey: pqSecret } });
        }
      }
      if (!auth.publicKey || !auth.privateKey) throw new Error('backup identity mismatch');
      const channelWrapped = payload.wrapped_keys.filter((wrapped) => wrapped.scope === 'ch');
      const dmWrapped = payload.wrapped_keys.filter((wrapped) => wrapped.scope !== 'ch');
      const channelMerge = mergeBackupWrappedKeys(app.channelKeys, channelWrapped, auth.publicKey, auth.privateKey, 'ch');
      const dmMerge = mergeBackupWrappedKeys(app.dmChannelKeys, dmWrapped, auth.publicKey, auth.privateKey, 'dm');
      useAppStore.setState({ channelKeys: channelMerge.keys, dmChannelKeys: dmMerge.keys });
      set({ restoredDeviceSecrets, lastError: null });
      return { importedKeys: channelMerge.importedKeys + dmMerge.importedKeys, skippedOlderKeys: channelMerge.skippedOlderKeys + dmMerge.skippedOlderKeys, revokedDeviceIds, linkedDeviceApprovalRequired: approval };
    } catch (error) {
      set({ lastError: error instanceof Error ? error.message : 'backup restore failed' });
      throw error;
    } finally {
      set({ busy: false });
    }
  },

  restoreFreshRegister: async (passphrase, nick, password, turnstileToken, fileText) => {
    set({ busy: true, lastError: null });
    try {
      if (!fileText) throw new Error('fresh restore archive is required');
      const payload = await openBackup(fileText, passphrase);
      const sourceKek = useAuthStore.getState().kek;
      let sourceIdentity: OpenedIdentity | null = null;
      if (sourceKek) sourceIdentity = openIdentityBlob(payload.identity_blob, sourceKek);
      let archiveIdentity: OpenedIdentity | null = null;
      if (payload.identity_rewrapped) archiveIdentity = await openBackupIdentityRewrapped(fileText, passphrase, payload);
      if (sourceIdentity && archiveIdentity && !sameOpenedIdentity(sourceIdentity, archiveIdentity)) {
        throw new Error('backup identity mismatch');
      }
      const identity = sourceIdentity ?? archiveIdentity;
      if (!identity) throw new Error('bu arşiv offline restore desteklemiyor');
      const material = await buildFreshRegisterMaterialFromOpened(identity, password);
      await api('/auth/register-from-backup', {
        method: 'POST',
        body: { nick, ...material, ...(turnstileToken ? { turnstile_token: turnstileToken } : {}) },
      });
      await useAuthStore.getState().login(nick, password, turnstileToken);
      return { wrappedKeysNotImported: payload.wrapped_keys.length };
    } catch (error) {
      set({ lastError: error instanceof Error ? error.message : 'fresh backup restore failed' });
      throw error;
    } finally {
      set({ busy: false });
    }
  },

  clearError: () => set({ lastError: null }),
}));
