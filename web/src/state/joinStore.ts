import { create } from 'zustand';
import { api } from '../api/client';
import { useAuthStore } from './authStore';
import { useAppStore } from './appStore';
import { b64, toHex } from '../crypto/bytes';
import { deriveKeys } from '../crypto/argon2';
import { sodiumReady } from '../crypto/sodium';
import { unsealWithEphemeral } from '../crypto/invite';
import { openJoinKey } from '../crypto/joinpw';
import { unwrapMyKey, wrapKeyFor } from '../crypto/identity';
import { signWrappedKey, verifyWrappedKey } from '../lib/keyenvelopes';
import { getSignKeys, refreshSignKeys } from '../lib/signkeys';

export interface SealedChannelKey {
  channel_id: string;
  key_version: number;
  wrapped_key: string;
  signer_id?: string | null;
  signature?: string | null;
}

interface RedeemInfo {
  community: { id: string; name: string };
  requires_password: boolean;
  join_kdf_salt?: string;
  wrapped_keys?: SealedChannelKey[];
  inviter_sign_key_fingerprint?: string | null;
  inviter_id?: string | null;
}

interface JoinState {
  status: 'idle' | 'loading' | 'needs_password' | 'ready' | 'joining' | 'joined';
  error: string | null;
  communityName: string | null;
  joinSalt: string | null;
  code: string | null;
  ephPriv: Uint8Array | null;
  sealedKeys: SealedChannelKey[] | null;
  keys: { channel_id: string; key_version: number; key: Uint8Array }[] | null;
  /** one-time proof from redeem-password; the server requires it on complete */
  joinProof: string | null;
  inviterSignKeyFingerprint: string | null;
  start: (code: string, ephPriv: Uint8Array | null) => Promise<void>;
  submitPassword: (password: string) => Promise<void>;
  complete: () => Promise<void>;
  reset: () => void;
}

const signFingerprint = (key: Uint8Array): string => toHex(key.slice(0, 8)).replace(/(.{4})(?=.)/g, '$1 ');

function verifyInviterEnvelopeFingerprint(keys: SealedChannelKey[], expected: string | null): boolean {
  return keys.every((key) => {
    if (!expected && !key.signer_id && !key.signature) return true;
    if (!expected && (!key.signer_id || !key.signature)) return false;
    if (!key.signer_id || !key.signature) return false;
    const signKeys = getSignKeys(key.signer_id);
    const recipient = useAuthStore.getState().user?.id;
    if (!recipient) return false;
    return Boolean(signKeys?.some((signKey) => signFingerprint(signKey) === expected && verifyWrappedKey({ ...key, recipient_user_id: recipient }, { memberIds: [key.signer_id!], verifiedSignKeys: [signKey] }) === 'valid'));
  });
}

function unwrapSealed(
  sealed: SealedChannelKey[],
  ephPriv: Uint8Array | null,
): { channel_id: string; key_version: number; key: Uint8Array }[] {
  const { publicKey, privateKey } = useAuthStore.getState();
  if (!publicKey || !privateKey) throw new Error('kimlik yok');
  // open invite → ephemeral half from the link; targeted invite → own identity
  return sealed.map((s) => ({
    channel_id: s.channel_id,
    key_version: s.key_version,
    key: ephPriv
      ? unsealWithEphemeral(s.wrapped_key, ephPriv)
      : unwrapMyKey(s.wrapped_key, publicKey, privateKey),
  }));
}

export const useJoinStore = create<JoinState>((set, get) => ({
  status: 'idle',
  error: null,
  communityName: null,
  joinSalt: null,
  code: null,
  ephPriv: null,
  sealedKeys: null,
  keys: null,
  joinProof: null,
  inviterSignKeyFingerprint: null,

  start: async (code, ephPriv) => {
    await sodiumReady;
    set({ status: 'loading', error: null, code, ephPriv, sealedKeys: null, keys: null, joinProof: null, communityName: null });
    try {
      const info = await api<RedeemInfo>(`/invites/${encodeURIComponent(code)}`);
      if (info.requires_password) {
        set({
          status: 'needs_password',
          communityName: info.community.name,
          joinSalt: info.join_kdf_salt ?? null,
          sealedKeys: [],
        });
        return;
      }
      await refreshSignKeys();
      const inviteKeys = info.wrapped_keys ?? [];
      const fingerprint = info.inviter_sign_key_fingerprint ?? null;
      if (!verifyInviterEnvelopeFingerprint(inviteKeys, fingerprint)) throw new Error('davet imza anahtarı doğrulanamadı');
      set({ communityName: info.community.name, sealedKeys: inviteKeys, inviterSignKeyFingerprint: fingerprint, status: 'ready' });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'davet okunamadı', status: 'idle' });
    }
  },

  // Password gate: derive proof + JW, exchange proof for the JW-sealed keys.
  submitPassword: async (password) => {
    const { code, joinSalt } = get();
    if (!code || !joinSalt) return;
    set({ error: null });
    try {
      const { authMaterial, kek } = await deriveKeys(password, joinSalt);
      const res = await api<{ community: { id: string; name: string }; wrapped_keys: SealedChannelKey[]; join_proof: string; inviter_sign_key_fingerprint?: string | null }>(
        `/invites/${encodeURIComponent(code)}/redeem-password`,
        { method: 'POST', body: { auth_material: b64(authMaterial) } },
      );
      const keys = res.wrapped_keys.map((w) => ({
        channel_id: w.channel_id,
        key_version: w.key_version,
        key: openJoinKey(w.wrapped_key, kek),
      }));
      set({ keys, joinProof: res.join_proof, inviterSignKeyFingerprint: res.inviter_sign_key_fingerprint ?? null, communityName: res.community.name, status: 'ready' });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'şifre doğrulanamadı' });
    }
  },

  complete: async () => {
    const { code, sealedKeys, ephPriv, joinProof } = get();
    // password joins carry their keys in `keys`; sealedKeys stays empty there
    if (!code || (!sealedKeys?.length && !get().keys?.length)) return;
    set({ status: 'joining', error: null });
    try {
      const keys = get().keys ?? unwrapSealed(sealedKeys ?? [], ephPriv);
      set({ keys });
      const { publicKey } = useAuthStore.getState();
      if (!publicKey) throw new Error('kimlik yok');
      await api(`/invites/${encodeURIComponent(code)}/complete`, {
        method: 'POST',
        body: {
          wrapped_keys: keys.map((k) => {
            const auth = useAuthStore.getState();
            const wrapped = wrapKeyFor(k.key, b64(publicKey));
            if (!auth.user?.id || !auth.signPrivateKey) return { channel_id: k.channel_id, key_version: k.key_version, wrapped_key: wrapped };
            return { channel_id: k.channel_id, key_version: k.key_version, ...signWrappedKey(k.channel_id, k.key_version, auth.user.id, wrapped, auth.user.id, auth.signPrivateKey) };
          }),
          ...(joinProof ? { join_proof: joinProof } : {}),
        },
      });
      // seed own key epochs so history decrypts immediately
      const app = useAppStore.getState();
      let epochs = app.channelKeys;
      for (const k of keys) {
        epochs = {
          ...epochs,
          [k.channel_id]: { ...(epochs[k.channel_id] ?? {}), [k.key_version]: k.key },
        };
      }
      useAppStore.setState({ channelKeys: epochs });
      await app.loadBootstrap();
      set({ status: 'joined' });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'katılım tamamlanamadı', status: 'ready' });
    }
  },

  reset: () =>
    set({
      status: 'idle',
      error: null,
      communityName: null,
      joinSalt: null,
      code: null,
      ephPriv: null,
      sealedKeys: null,
      keys: null,
      joinProof: null,
      inviterSignKeyFingerprint: null,
    }),
}));
