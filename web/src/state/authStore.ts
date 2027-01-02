import { suspendSocket } from '../ws/socket';
import { unwrapMyKey, wrapKeyFor } from '../crypto/identity';
import { identityHistory } from '../lib/rotation';
import { signWrappedKey } from '../lib/keyenvelopes';
import { resetSessionSecurity } from './securityStore';
import { create } from 'zustand';
import { api, ApiError } from '../api/client';
import type { AuthedUser } from '../api/types';
import { b64, unb64 } from '../crypto/bytes';
import { deriveKeys, newKdfSaltHex } from '../crypto/argon2';
import { deriveRecoveryKeys } from '../crypto/recovery';
import {
  generateDeviceId,
  generateIdentity,
  generateSignIdentity,
  openIdentityBlob,
  sealIdentityBlob,
  signPublicKeyFromPrivate,
} from '../crypto/identity';
import {
  browserWebAuthn,
  declineDeviceOffer,
  enrollDeviceUnlock as enrollDeviceUnlockRecord,
  refreshDeviceUnlockAm,
  savePersistentSession, loadPersistentSession, removePersistentSession,
  removeDeviceUnlockRecord,
  unlockWithPasskey,
  unwrapLinkedDeviceSecret,
  wrapLinkedDeviceSecret,
  type DeviceUnlock,
} from '../crypto/devicekey';
import { sodium, sodiumReady } from '../crypto/sodium';
import { serverMsg } from '../lib/serverMsg';
import { deriveDeviceAuthKeypair, deriveDeviceKek } from '../crypto/deviceTransfer';
import { clearDhKeyCaches } from '../crypto/dhratchet';
import { stopDecryptWorker } from '../crypto/message';
import { useProfileCoalesceStore } from './profileCoalesceStore';

// Discard the legacy plaintext cache on upgrade, even if /auth/me is offline.
try {
  sessionStorage.removeItem('pgv_unlock');
} catch {
  // Storage disabled.
}

const lockedKeys = {
  publicKey: null,
  privateKey: null,
  signPublicKey: null,
  signPrivateKey: null,
  deviceId: null,
  kek: null,
  authMaterial: null,
};

export function matchesIdentity(user: AuthedUser, privateKey: Uint8Array): boolean {
  return b64(sodium.crypto_scalarmult_base(privateKey)) === user.public_key;
}

export function runBootIdentityCheck(
  run: (userId: string, publicKey: Uint8Array, signPublicKey: Uint8Array | null) => Promise<void>,
  user: { id: string } | null,
  publicKey: Uint8Array | null,
  signPublicKey: Uint8Array | null,
): Promise<void> {
  return user && publicKey ? run(user.id, publicKey, signPublicKey) : Promise.resolve();
}

// shared tail of login / reauthenticate / restore: unwrap key_blob under the
// fresh KEK. A wrong password throws here, before any authed state is set.
function authedPatch(user: AuthedUser, kek: Uint8Array, am: Uint8Array | null) {
  const publicKey = unb64(user.public_key);
  let privateKey: Uint8Array;
  let signPrivateKey: Uint8Array | null;
  let deviceId: Uint8Array | null;
  try {
    const opened = openIdentityBlob(user.key_blob, kek);
    privateKey = opened.privateKey;
    // Linked-device blobs may intentionally use per-device X25519 keys. Primary
    // password login and re-authentication apply account matching below.
    signPrivateKey = opened.signPrivateKey;
    deviceId = opened.deviceId;
  } catch {
    throw new ApiError(401, 'şifre hatalı');
  }
  return {
    status: 'authed' as const,
    user: {
      id: user.id,
      nick: user.nick,
      avatar_updated_at: user.avatar_updated_at ?? null,
    },
    publicKey,
    privateKey,
    signPublicKey: signPrivateKey ? signPublicKeyFromPrivate(signPrivateKey) : null,
    signPrivateKey,
    deviceId,
    kek,
    authMaterial: am,
  };
}

async function validateLinkedIdentity(user: AuthedUser, deviceId: Uint8Array, privateKey: Uint8Array, signPrivateKey: Uint8Array | null): Promise<void> {
  if (!signPrivateKey) throw new Error('linked identity signing key missing');
  const devices = await api<{ devices: { id: string; x25519_public_key: string; ed25519_public_key: string | null }[] }>('/devices');
  const id = b64(deviceId);
  const device = devices.devices.find((d) => d.id === id);
  if (!device || device.x25519_public_key !== b64(sodium.crypto_scalarmult_base(privateKey)) || device.ed25519_public_key !== b64(signPublicKeyFromPrivate(signPrivateKey))) {
    throw new Error('linked identity mismatch');
  }
}

// passkey açılışının ortak kuyruğu — private key cihaz blob'undan gelir.
// kek null: şifre değiştirme / kurtarma şifreden yeniden türettiği için
// bu akış KEK'siz de çalışır; KEK'i RAM'de tutmama kararımız da bozulmaz.
function deviceAuthedPatch(user: AuthedUser, u: DeviceUnlock) {
  return {
    status: 'authed' as const,
    user: {
      id: user.id,
      nick: user.nick,
      avatar_updated_at: user.avatar_updated_at ?? null,
    },
    publicKey: unb64(user.public_key),
    privateKey: u.privateKey,
    signPublicKey: u.signPrivateKey ? signPublicKeyFromPrivate(u.signPrivateKey) : null,
    signPrivateKey: u.signPrivateKey,
    deviceId: u.deviceId,
    kek: null,
    authMaterial: unb64(u.authMaterial),
  };
}

interface AuthState {
  // needs_password: session cookie alive but the KEK died with the old tab
  status: 'loading' | 'anonymous' | 'needs_password' | 'authed';
  user: { id: string; nick: string; avatar_updated_at: number | null } | null;
  publicKey: Uint8Array | null;
  privateKey: Uint8Array | null;
  /** Ed25519 gönderen-atfı anahtarları — v1 blob/cihaz kaydı yoksa null,
   *  ensureSignIdentity üretip yayınlar */
  signPublicKey: Uint8Array | null;
  signPrivateKey: Uint8Array | null;
  /** Faz 7: 16B device UUID (v3 blob). v1/v2 blob'lu hesaplar null → primary
   *  alias (per-cihaz DH step state + fingerprint namespace). */
  deviceId: Uint8Array | null;
  kek: Uint8Array | null;
  // şifre türevi auth material — RAM'de, kek ile aynı ömür. Cihaz kilidi
  // kurulurken blob'a sarılmak için lazım; asla plaintext persist edilmez.
  authMaterial: Uint8Array | null;
  register: (
    nick: string,
    password: string,
    recoveryWords?: string[],
    turnstileToken?: string,
  ) => Promise<void>;
  login: (nick: string, password: string, turnstileToken?: string) => Promise<void>;
  loginLinked: (nick: string, userId: string, deviceId: Uint8Array, deviceSecret: Uint8Array) => Promise<void>;
  /** imza anahtarı eksikse üret + /keys/sign ile yayınla (key_blob v2 rewrap
   *  KEK varken yapılır; cihaz kilidi yolu yalnız yayınlar, sk cihaz blob'unda) */
  ensureSignIdentity: () => Promise<void>;
  /** login ekranındaki "passkey ile aç" butonu — başarısızsa false, hata gösterilmez */
  unlockWithDevice: (turnstileToken?: string) => Promise<boolean>;
  /** "bu cihazda hatırla" — passkey üret + kimliği cihaz KEK'i ile sar */
  enrollDeviceUnlock: () => Promise<void>;
  /** profil: cihaz kilidini kaldır — teklif de bir daha çıkmaz */
  removeDeviceUnlock: () => Promise<void>;
  persistentSession: boolean;
  setPersistentSession: (enabled: boolean) => Promise<void>;
  lock: () => Promise<void>;
  reauthenticate: (password: string) => Promise<void>;
  changePassword: (oldPassword: string, newPassword: string) => Promise<void>;
  getAccountLockStatus: () => Promise<{ configured: boolean; locked_until: number | null; attempts: number }>;
  setupAccountLock: (pin: string, password: string) => Promise<void>;
  changeAccountPin: (oldPin: string, newPin: string) => Promise<void>;
  removeAccountLock: (pin: string) => Promise<void>;
  rotateIdentity: (oldWords:string[],newPassword:string,newWords:string[])=>Promise<void>;
  setupRecovery: (recoveryWords: string[], pin?: string, oldWords?:string[]) => Promise<void | number>;
  recoverLogin: (nick: string, recoveryWords: string[], newPassword: string) => Promise<void>;
  logout: () => Promise<void>;
  /** oturum sunucuda öldü (401 / WS 4003) — api çağrısı yapmadan giriş ekranına dön */
  expireSession: () => void;
  restore: () => Promise<void>;
  /** upload a processed avatar data URL; bumps the local timestamp. */
  setAvatar: (dataUrl: string) => Promise<void>;
  clearAvatar: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'loading',
  user: null,
  ...lockedKeys,
  persistentSession: false,

  register: async (nick, password, recoveryWords, turnstileToken) => {
    await sodiumReady;
    const kdfSalt = newKdfSaltHex();
    const { authMaterial, kek } = await deriveKeys(password, kdfSalt);
    const identity = generateIdentity();
    const sign = generateSignIdentity();
    const deviceId = generateDeviceId();
    // second wrap of the identity under the recovery phrase — losing the
    // password no longer loses the account (v2 payload: imza anahtarı da içinde)
    let recovery: { kdf_salt: string; auth_material: string; blob: string } | undefined;
    if (recoveryWords?.length === 12) {
      const recSalt = newKdfSaltHex();
      const rec = await deriveRecoveryKeys(recoveryWords, recSalt);
      recovery = {
        kdf_salt: recSalt,
        auth_material: b64(rec.authMaterial),
        blob: sealIdentityBlob(identity.privateKey, rec.kek, sign.signPrivateKey, deviceId),
      };
    }
    const res = await api<{ user: { id: string; nick: string } }>(
      '/auth/register',
      {
        method: 'POST',
        body: {
          nick,
          kdf_salt: kdfSalt,
          auth_material: b64(authMaterial),
          public_key: b64(identity.publicKey),
          sign_public_key: b64(sign.signPublicKey),
          device_id: b64(deviceId), // Faz 7: cihaz tekil kimliği
          key_blob: sealIdentityBlob(identity.privateKey, kek, sign.signPrivateKey, deviceId),
          ...(recovery ? { recovery } : {}),
          ...(turnstileToken ? { turnstile_token: turnstileToken } : {}),
        },
      },
    );
    set({
      status: 'authed',
      user: { id: res.user.id, nick: res.user.nick, avatar_updated_at: null },
      publicKey: identity.publicKey,
      privateKey: identity.privateKey,
      signPublicKey: sign.signPublicKey,
      signPrivateKey: sign.signPrivateKey,
      deviceId,
      kek,
      authMaterial,
    });
  },

  ensureSignIdentity: async () => {
    const s = get();
    if (!s.user || s.signPrivateKey || !s.privateKey || !s.authMaterial) return;
    const sign = generateSignIdentity();
    const body: Record<string, string> = {
      sign_public_key: b64(sign.signPublicKey),
      auth_material: b64(s.authMaterial),
    };
    // KEK hâlâ RAM'deyse key_blob v3'e yeniden sarılır — imza private key +
    // deviceId birlikte; cihaz kilidi yolu bunu atlar (sk cihaz blob'una
    // enroll ile girer).
    if (s.kek) {
      body.key_blob = sealIdentityBlob(
        s.privateKey,
        s.kek,
        sign.signPrivateKey,
        s.deviceId ?? undefined,
      );
    }
    await api('/keys/sign', { method: 'POST', body });
    set({ signPublicKey: sign.signPublicKey, signPrivateKey: sign.signPrivateKey });
  },

  login: async (nick, password, turnstileToken) => {
    await sodiumReady;
    const params = await api<{ kdf_salt: string }>(
      `/auth/kdf-params?nick=${encodeURIComponent(nick)}`,
    );
    const { authMaterial, kek } = await deriveKeys(password, params.kdf_salt);
    const res = await api<{ user: AuthedUser }>('/auth/login', {
      method: 'POST',
      body: {
        nick,
        auth_material: b64(authMaterial),
        ...(turnstileToken ? { turnstile_token: turnstileToken } : {}),
      },
    });
    const patch = authedPatch(res.user, kek, authMaterial);
    // Password login is primary-account recovery. A device-bound blob must
    // still contain the account identity used to seal DM keys. Linked-device
    // login has its separate loginLinked path and is not changed here.
    if (!matchesIdentity(res.user, patch.privateKey)) throw new ApiError(401, 'kimlik anahtarı uyuşmuyor');
    set(patch);
    await get().ensureSignIdentity();
    window.dispatchEvent(new CustomEvent('postacim:fresh-login', { detail: { userId: res.user.id, nick: res.user.nick } }));
  },

  loginLinked: async (nick, userId, deviceId, deviceSecret) => {
    try {
      await sodiumReady;
      const deviceIdB64 = b64(deviceId);
      const challengeRes = await api<{ challenge: string }>(
        `/auth/device-challenge?nick=${encodeURIComponent(nick)}&device_id=${encodeURIComponent(deviceIdB64)}`,
      );
      const auth = deriveDeviceAuthKeypair(deviceSecret, userId, deviceIdB64);
      const proofMessage = new TextEncoder().encode(['postacim/device-auth/v1', challengeRes.challenge, userId, deviceIdB64].join('\x00'));
      const proof = b64(sodium.crypto_sign_detached(proofMessage, auth.privateKey));
      const res = await api<{ user: AuthedUser; device_id: string }>('/auth/login', {
        method: 'POST',
        body: { nick, device_id: deviceIdB64, challenge: challengeRes.challenge, device_proof: proof },
      });
      if (res.user.id !== userId) throw new Error('linked user mismatch');
      const kek = deriveDeviceKek(deviceSecret, res.user.id, deviceIdB64);
      const patch = authedPatch(res.user, kek, null);
      if (res.device_id !== deviceIdB64 || !patch.deviceId || b64(patch.deviceId) !== deviceIdB64) throw new Error('linked session device mismatch');
      await validateLinkedIdentity(res.user, patch.deviceId, patch.privateKey, patch.signPrivateKey);
      set(patch);
      try {
        const unlock = await unlockWithPasskey();
        if (unlock?.deviceKek) wrapLinkedDeviceSecret(deviceId, deviceSecret, unlock.deviceKek);
      } catch {
        // Optional device lock unavailable. Session remains valid and secret is not persisted.
      }
    } catch (error) {
      await api('/auth/logout', { method: 'POST' }).catch(() => {});
      set({ status: 'anonymous', user: null, ...lockedKeys });
      throw error;
    }
  },

  // passkey ile aç (login ekranı butonu). Cihaz blob'u çözülünce iki yol:
  // cookie canlıysa (needs_password) /auth/me + kayıttaki private key; cookie
  // ölüyse kayıttaki auth_material ile /auth/login. Başarısızlıkta false —
  // kullanıcı şifresiyle her zaman girebilir, hata gösterilmez.
  unlockWithDevice: async (turnstileToken) => {
    await sodiumReady;
    const u = await unlockWithPasskey();
    if (!u) return false;
    if (get().status === 'needs_password') {
      const me = await api<{ user: AuthedUser }>('/auth/me');
      if (!matchesIdentity(me.user, u.privateKey)) return false;
      set(deviceAuthedPatch(me.user, u));
      await get().ensureSignIdentity();
      return true;
    }
    const res = await api<{ user: AuthedUser }>('/auth/login', {
      method: 'POST',
      body: {
        nick: u.nick,
        auth_material: u.authMaterial,
        ...(turnstileToken ? { turnstile_token: turnstileToken } : {}),
      },
    });
    if (!matchesIdentity(res.user, u.privateKey)) return false;
    set(deviceAuthedPatch(res.user, u));
    await get().ensureSignIdentity();
    return true;
  },

  enrollDeviceUnlock: async () => {
    await sodiumReady;
    const { user, privateKey, signPrivateKey, deviceId, authMaterial } = get();
    if (!user || !privateKey || !authMaterial) throw new Error(serverMsg('giriş yapılmamış'));
    await enrollDeviceUnlockRecord(
      browserWebAuthn,
      user,
      authMaterial,
      privateKey,
      signPrivateKey,
      deviceId,
    );
  },

  removeDeviceUnlock: async () => {
    await removeDeviceUnlockRecord();
    // kullanıcı bilinçli kaldırdı — tekrar teklif etme
    declineDeviceOffer();
  },

  // needs_password path: the cookie session is still valid, only this tab's
  // KEK is gone. Re-derive it from the password and unwrap the same key_blob;
  // no new login, so nothing server-side changes on a wrong password.
  reauthenticate: async (password) => {
    await sodiumReady;
    const nick = get().user?.nick;
    if (!nick) throw new Error(serverMsg('giriş yapılmamış'));
    const params = await api<{ kdf_salt: string }>(
      `/auth/kdf-params?nick=${encodeURIComponent(nick)}`,
    );
    const { kek, authMaterial } = await deriveKeys(password, params.kdf_salt);
    const me = await api<{ user: AuthedUser }>('/auth/me');
    const patch = authedPatch(me.user, kek, authMaterial);
    if (!matchesIdentity(me.user, patch.privateKey)) throw new ApiError(401, 'kimlik anahtarı uyuşmuyor');
    set(patch);
    await get().ensureSignIdentity();
  },

  // Password change re-wraps the identity blob under the new KEK. Channel keys
  // are untouched: they are sealed to the X25519 identity, not the password.
  changePassword: async (oldPassword, newPassword) => {
    await sodiumReady;
    const nick = get().user?.nick;
    const { publicKey, privateKey, signPrivateKey, deviceId } = get();
    if (!nick || !publicKey || !privateKey) throw new Error(serverMsg('giriş yapılmamış'));
    const params = await api<{ kdf_salt: string }>(
      `/auth/kdf-params?nick=${encodeURIComponent(nick)}`,
    );
    const old = await deriveKeys(oldPassword, params.kdf_salt);
    const newSalt = newKdfSaltHex();
    const next = await deriveKeys(newPassword, newSalt);
    await api('/auth/password', {
      method: 'POST',
      body: {
        old_auth_material: b64(old.authMaterial),
        new_kdf_salt: newSalt,
        new_auth_material: b64(next.authMaterial),
        new_key_blob: sealIdentityBlob(
          privateKey,
          next.kek,
          signPrivateKey ?? undefined,
          deviceId ?? undefined,
        ),
      },
    });
    set({ kek: next.kek, authMaterial: next.authMaterial });
    // cihaz kilidi kaydındaki eski auth_material ölür — varsa yeniden sar
    await refreshDeviceUnlockAm(browserWebAuthn, b64(next.authMaterial));
  },

  getAccountLockStatus: async () => api<{ configured: boolean; locked_until: number | null; attempts: number }>('/auth/lock/status', { method: 'POST' }),

  setupAccountLock: async (pin, password) => {
    const nick = get().user?.nick;
    if (!nick) throw new Error(serverMsg('giriş yapılmamış'));
    const params = await api<{ kdf_salt: string }>(`/auth/kdf-params?nick=${encodeURIComponent(nick)}`);
    const { authMaterial } = await deriveKeys(password, params.kdf_salt);
    await api('/auth/lock', { method: 'POST', body: { pin, auth_material: b64(authMaterial) } });
  },

  changeAccountPin: async (oldPin, newPin) => {
    await api('/auth/lock', { method: 'POST', body: { old_pin: oldPin, pin: newPin } });
  },

  removeAccountLock: async (pin) => {
    await api('/auth/lock', { method: 'DELETE', body: { pin } });
  },

  // attach a recovery phrase to a logged-in account (old accounts)
  rotateIdentity: async (oldWords,newPassword,newWords) => {
    await sodiumReady;
    const {user,authMaterial,signPublicKey}=get();
    if (!user || !authMaterial) throw new Error('Önce şifrenizle giriş yapın');
    if (oldWords.length!==12 || newWords.length!==12 || oldWords.join(' ')===newWords.join(' ')) throw new Error('Yeni 12 kelime gerekli');
    if (newPassword.length<6) throw new Error('Şifre çok kısa');
    const nick=user.nick;
    const query=encodeURIComponent(nick);
    const {kdf_salt}=await api<{kdf_salt:string}>(`/auth/kdf-params?nick=${query}`);
    const check=await deriveKeys(newPassword,kdf_salt);
    if (sodium.memcmp(check.authMaterial,authMaterial)) throw new Error('Yeni şifreniz eskisinden farklı olmalı');
    const {recovery_salt}=await api<{recovery_salt:string}>(`/auth/recovery-params?nick=${query}`);
    const old=await deriveRecoveryKeys(oldWords,recovery_salt);
    const proof=b64(old.authMaterial);
    const unlock=await api<{recovery_blob:string;public_key:string}>('/auth/recover/unlock',{
      method:'POST',body:{nick,current_identity_only:true,recovery_auth_material:proof}
    });
    const opened=openIdentityBlob(unlock.recovery_blob,old.kek);
    const pub=sodium.crypto_scalarmult_base(opened.privateKey);
    if (b64(pub)!==unlock.public_key) throw new Error('Bu yedek eski kimlik içindir');
    const identity=generateIdentity();
    const sign=generateSignIdentity();
    const deviceId=generateDeviceId();
    const salt=newKdfSaltHex();
    const next=await deriveKeys(newPassword,salt);
    const recSalt=newKdfSaltHex();
    const rec=await deriveRecoveryKeys(newWords,recSalt);
    const resume=suspendSocket();
    try {
    for (let attempt=0;;attempt++) {
      const snapshot=await api<{expected_versions:Record<string,number>;epochs:{channel_id:string;key_version:number;wrapped_key:string}[]}>('/auth/rotation-epochs');
      const epochs=snapshot.epochs.map(({channel_id,key_version,wrapped_key})=>{
        const key=unwrapMyKey(wrapped_key,pub,opened.privateKey);
        const wrapped=wrapKeyFor(key,b64(identity.publicKey));
        return {channel_id,key_version,...signWrappedKey(channel_id,key_version,user.id,wrapped,user.id,sign.signPrivateKey)};
      });
      const history=[...identityHistory(unlock.public_key),{publicKey:unlock.public_key,signKey:signPublicKey ? b64(signPublicKey) : null,versions:snapshot.expected_versions}];
      const seal=(kek:Uint8Array)=>sealIdentityBlob(identity.privateKey,kek,sign.signPrivateKey,deviceId,history);
      try {
        const res=await api<{user:AuthedUser}>('/auth/rotate-identity',{method:'POST',body:{
          new_device_id:b64(deviceId),recovery_auth_material:proof,new_public_key:b64(identity.publicKey),new_sign_public_key:b64(sign.signPublicKey),
          new_kdf_salt:salt,new_auth_material:b64(next.authMaterial),new_key_blob:seal(next.kek),
          new_recovery_salt:recSalt,new_recovery_verifier:b64(rec.authMaterial),new_recovery_blob:seal(rec.kek),
          expected_versions:snapshot.expected_versions,epochs
        }});
        resetSessionSecurity();
        clearDhKeyCaches();
        stopDecryptWorker();
        set({...authedPatch(res.user,next.kek,next.authMaterial),persistentSession:false});
        for (let i=localStorage.length-1;i>=0;i--) {
          const key=localStorage.key(i);
          if (key?.startsWith('pgv_device_secret_')) localStorage.removeItem(key);
        }
        localStorage.removeItem('pgv_keep_session');
        sessionStorage.removeItem('pgv:device-link');
        await Promise.all([removeDeviceUnlockRecord(),removePersistentSession()]);
        return;
      } catch (e) {
        if (!(e instanceof ApiError && e.status===409 && attempt<3)) throw e;
      }
    }
    } finally { resume(); }
  },

  setupRecovery: async (recoveryWords, pin, oldWords) => {
    await sodiumReady;
    const { privateKey, signPrivateKey, deviceId, authMaterial } = get();
    if (!privateKey || !authMaterial) throw new Error(serverMsg('giriş yapılmamış'));
    if (recoveryWords.length !== 12) throw new Error(serverMsg('ifade 12 kelime olmalı'));
    const recSalt = newKdfSaltHex();
    const rec = await deriveRecoveryKeys(recoveryWords, recSalt);
    let proof:string|undefined;
    if (oldWords?.length) {
      const {recovery_salt}=await api<{recovery_salt:string}>(`/auth/recovery-params?nick=${encodeURIComponent(get().user!.nick)}`);
      proof=b64((await deriveRecoveryKeys(oldWords,recovery_salt)).authMaterial);
    }
    const result=await api<{ready_at:number}|undefined>('/auth/recovery', {
      method: 'POST',
      body: {
        kdf_salt: recSalt,
        auth_material: b64(rec.authMaterial),
        recovery_auth_material:proof,
        current_auth_material: b64(authMaterial),
        ...(pin ? { pin } : {}),
        blob: sealIdentityBlob(
          privateKey,
          rec.kek,
          signPrivateKey ?? undefined,
          deviceId ?? undefined,
        ),
      },
    });
    return result?.ready_at;
  },

  // "forgot password": phrase proves ownership; identity survives, password resets
  recoverLogin: async (nick, recoveryWords, newPassword) => {
    await sodiumReady;
    if (recoveryWords.length !== 12) throw new Error(serverMsg('ifade 12 kelime olmalı'));
    // no local 404 branch: the server hands a pseudo-salt to unknown nicks and
    // fails at verify, so wrong nick / no phrase / wrong phrase are identical
    const params = await api<{ recovery_salt: string }>(
      `/auth/recovery-params?nick=${encodeURIComponent(nick)}`,
    );
    const rec = await deriveRecoveryKeys(recoveryWords, params.recovery_salt);
    const proof = b64(rec.authMaterial);
    const unlock = await api<{ recovery_blob: string; public_key: string }>(
      '/auth/recover/unlock',
      { method: 'POST', body: { nick, current_identity_only:true, recovery_auth_material: proof } },
    );
    const opened = openIdentityBlob(unlock.recovery_blob, rec.kek);
    const privateKey = opened.privateKey;
    const public_key=b64(sodium.crypto_scalarmult_base(privateKey));
    if (public_key!==unlock.public_key) throw new Error('Bu yedek eski kimlik içindir');
    // v1/v2 kurtarma blob'u imza anahtarı + deviceId taşımaz; yeni cihaz
    // kimliği üretilir (cihazı bu cihazla sınırlar — kullanıcı diğer
    // cihazlarını linking ile ekleyebilir).
    const deviceId = opened.deviceId ?? generateDeviceId();
    const newSalt = newKdfSaltHex();
    const next = await deriveKeys(newPassword, newSalt);
    const res = await api<{ user: AuthedUser }>('/auth/recover/finish', {
      method: 'POST',
      body: {
        nick, public_key,
        recovery_auth_material: proof,
        new_kdf_salt: newSalt,
        new_auth_material: b64(next.authMaterial),
        new_key_blob: sealIdentityBlob(privateKey, next.kek, opened.signPrivateKey ?? undefined, deviceId),
      },
    });
    set({
      status: 'authed',
      user: {
        id: res.user.id,
        nick: res.user.nick,
        avatar_updated_at: res.user.avatar_updated_at ?? null,
      },
      publicKey: unb64(res.user.public_key),
      privateKey,
      signPublicKey: opened.signPrivateKey ? signPublicKeyFromPrivate(opened.signPrivateKey) : null,
      signPrivateKey: opened.signPrivateKey ?? null,
      deviceId,
      kek: next.kek,
      authMaterial: next.authMaterial,
    });
    // v1 kurtarma blob'u imza anahtarını taşımaz → yeni imza kimliği üretilip
    // yayınlanır (deftere yeni satır düşer — key değişimi kanıtlı)
    await get().ensureSignIdentity();
    // şifre sıfırlandı: cihaz kilidi kaydındaki eski auth_material ölür
    await refreshDeviceUnlockAm(browserWebAuthn, b64(next.authMaterial));
  },

  setPersistentSession: async (enabled) => {
    if (!enabled) {
      localStorage.removeItem('pgv_keep_session');
      await removePersistentSession();
      set({ persistentSession: false });
      return;
    }
    const { user, authMaterial, privateKey, signPrivateKey, deviceId } = get();
    if (!user || !authMaterial || !privateKey) throw new Error('kimlik anahtarı hazır değil');
    await savePersistentSession({ userId: user.id, nick: user.nick, am: b64(authMaterial), pk: b64(privateKey), ...(signPrivateKey ? { sk: b64(signPrivateKey) } : {}), ...(deviceId ? { did: b64(deviceId) } : {}) });
    localStorage.setItem('pgv_keep_session', '1');
    set({ persistentSession: true });
  },

  lock: async () => {
    await removePersistentSession();
    localStorage.removeItem('pgv_keep_session');
    get().expireSession();
  },

  logout: async () => {
    resetSessionSecurity();
    try { sessionStorage.removeItem('pgv:device-link'); } catch { /* storage disabled */ }
    await removePersistentSession();
    localStorage.removeItem('pgv_keep_session');
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    clearDhKeyCaches();
    stopDecryptWorker();
    // cihaz kilidi kaydı bilinçli olarak kalır — login ekranındaki passkey
    // butonu ona bağlı; RAM'deki anahtarlar temizlenir
    set({
      status: 'anonymous',
      user: null,
      ...lockedKeys,
    });
  },

  // oturum zaten ölü — sunucuya logout isteği anlamsız; RAM temizliği yeter
  expireSession: () => {
    resetSessionSecurity();
    try { sessionStorage.removeItem('pgv:device-link'); } catch { /* storage disabled */ }
    clearDhKeyCaches();
    stopDecryptWorker();
    set({
      status: 'anonymous',
      user: null,
      ...lockedKeys,
    });
  },

  // Reload requires a matching device unlock or a local password prompt.
  restore: async () => {
    let me: { user: AuthedUser };
    try {
      me = await api<{ user: AuthedUser }>('/auth/me');
    } catch {
      get().expireSession();
      return;
    }
    const { kek, authMaterial } = get();
    if (localStorage.getItem('pgv_keep_session') === '1') {
      const persisted = await loadPersistentSession();
      if (persisted && persisted.authMaterial && persisted.privateKey && matchesIdentity(me.user, persisted.privateKey)) {
        const next = deviceAuthedPatch(me.user, persisted);
        set({ ...next, persistentSession: true });
        await get().ensureSignIdentity();
        return;
      }
      await removePersistentSession();
    }
    if (kek && get().user?.id === me.user.id) {
      await sodiumReady;
      try {
        const next = authedPatch(me.user, kek, authMaterial);
        set(next);
        if (next.deviceId) await validateLinkedIdentity(me.user, next.deviceId, next.privateKey, next.signPrivateKey);
        await get().ensureSignIdentity();
        return;
      } catch {
        get().expireSession();
        return;
      }
    }
    // cihaz kilidi: kayıt VARSA passkey promptu çıkar — şifre SORULMAZ.
    // Passkey silinmişse / kullanıcı vazgeçmişse / PRF yoksa null döner
    // ve mevcut şifre akışı (needs_password) devralır, hata gösterilmez.
    await sodiumReady;
    const u = await unlockWithPasskey();
    if (u && matchesIdentity(me.user, u.privateKey)) {
      try {
        if (u.deviceId) {
          const secret = unwrapLinkedDeviceSecret(u.deviceId, u.deviceKek);
          if (secret) {
            const linkedKek = deriveDeviceKek(secret, me.user.id, b64(u.deviceId));
            const linked = authedPatch(me.user, linkedKek, null);
            if (!linked.deviceId || b64(linked.deviceId) !== b64(u.deviceId)) throw new Error('linked device mismatch');
            await validateLinkedIdentity(me.user, linked.deviceId, linked.privateKey, linked.signPrivateKey);
            set(linked);
            return;
          }
        }
        const next = deviceAuthedPatch(me.user, u);
        set(next);
        if (next.deviceId) await validateLinkedIdentity(me.user, next.deviceId, next.privateKey, next.signPrivateKey);
        await get().ensureSignIdentity();
        return;
      } catch {
        get().expireSession();
        return;
      }
    }
    if (u?.deviceKek) {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith('pgv_device_secret_')) continue;
        try {
          const did = unb64(key.slice('pgv_device_secret_'.length));
          const secret = unwrapLinkedDeviceSecret(did, u.deviceKek);
          if (!secret) continue;
          const linkedKek = deriveDeviceKek(secret, me.user.id, b64(did));
          const next = authedPatch(me.user, linkedKek, null);
          set(next);
          await validateLinkedIdentity(me.user, did, next.privateKey, next.signPrivateKey);
          return;
        } catch { /* try next device record */ }
      }
    }
    set({
      ...lockedKeys,
      status: 'needs_password',
      user: {
        id: me.user.id,
        nick: me.user.nick,
        avatar_updated_at: me.user.avatar_updated_at ?? null,
      },
    });
  },

  setAvatar: async (dataUrl) => {
    await useProfileCoalesceStore.getState().schedule('avatar', () => api('/users/me/avatar', { method: 'PATCH', body: { data_url: dataUrl } }));
    set((s) => (s.user ? { user: { ...s.user, avatar_updated_at: Date.now() } } : s));
  },

  clearAvatar: async () => {
    await useProfileCoalesceStore.getState().schedule('avatar', () => api('/users/me/avatar', { method: 'PATCH', body: { clear: true } }));
    set((s) => (s.user ? { user: { ...s.user, avatar_updated_at: null } } : s));
  },
}));
