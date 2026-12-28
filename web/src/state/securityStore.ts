import { create } from 'zustand';
import { b64 } from '../crypto/bytes';
import { fetchFullLog, headFingerprint, syncKeyLog, type KeyLogHead } from '../lib/keytransparency';
import { publishKeylogHead } from '../lib/keygossip';
import { acceptIdentityChange, approveRecoveredSignKey, dismissRecoveredSignKey, isApprovedRecoveredSignKey, isDismissedRecoveredSignKey, type IdentityChange } from '../lib/keyChange';
import { requestPqForceRekey } from '../lib/pqWindowRekey';

// Anahtar defteri doğrulamasının UI yansıması: head damga olarak profilde
// durur, çelişki kırmızı uyarı olarak Shell'in en üstünde. Ağ/sunucu hatası
// güvenlik çelişkisi değildir — sessiz geçilir; yalnız doğrulama HATASI
// uyarı üretir.
interface SecurityState {
  /** defterin son kaydı — profilde 'anahtar defteri damgası' olarak gösterilir */
  keylogHead: KeyLogHead | null;
  /** damganın gözle okunur hali (entry_hash ilk 16 hex, 4'lü gruplu) */
  keylogStamp: string | null;
  /** defter ya da checkpoint'e ulaşılamadı — alarm değil, nötr 'doğrulanamadı' notu */
  keylogUnavailable: boolean;
  /** zincir / own-key çelişkisi — boş değilse kırmızı uyarı */
  keylogWarning: string | null;
  /** dh_update self-update duyurusu imza doğrulamasını geçemedi (Faz 5d) —
   *  kırmızı bant; yalnız 'bad-signature' tetikler (bkz. dhupdate.bandFromIngest) */
  dhUpdateWarning: string | null;
  /** Faz 6: başka bir istemci farklı anahtar defteri head'i gördü —
   *  gözlemsel fork kanıtı. 'view-splitting' olasılığı. Daha düşük panik
   *  tonu (zincir bozulmasıyla karışmasın diye ayrı alan) */
  keylogForkWarning: string | null;
  identityChanges: Record<string, IdentityChange>;
  identityChangeWarning: string | null;
  recoveryApproval: { accountId: string; key: string; changedAt: string } | null;
  approveRecoveryKey: () => void;
  rejectRecoveryKey: () => void;
  flagIdentityChange: (change: IdentityChange, nick?: string) => void;
  isIdentityChanged: (userId: string) => boolean;
  clearIdentityChange: (userId: string) => void;
  reverifyIdentity: (userId: string) => void;
  runKeyLogCheck: (userId: string, publicKey: Uint8Array, signPublicKey?: Uint8Array | null) => Promise<void>;
  flagDhUpdateRejected: (code: 'bad-signature', channelId?: string) => void;
  flagKeylogFork: (code: string) => void;
  flagKeylogWarning: (code: string) => void;
  clearKeylogFork: () => void;
}

export const useSecurityStore = create<SecurityState>((set, get) => ({
  keylogHead: null,
  keylogStamp: null,
  keylogUnavailable: false,
  keylogWarning: null,
  dhUpdateWarning: null,
  keylogForkWarning: null,
  identityChanges: {},
  identityChangeWarning: null,
  recoveryApproval: null,
  approveRecoveryKey: () => {
    const item = get().recoveryApproval;
    if (!item) return;
    approveRecoveredSignKey(item.accountId, item.key);
    set({ recoveryApproval: null, keylogWarning: null });
  },
  rejectRecoveryKey: () => {
    const item = get().recoveryApproval;
    if (!item) return;
    dismissRecoveredSignKey(item.accountId, item.key);
    set({ recoveryApproval: null });
  },

  flagIdentityChange: (change, nick) => {
    let fresh = false;
    set((state) => {
      const key = `${change.userId}:${change.old}:${change.new}`;
      if (Object.values(state.identityChanges).some((item) => `${item.userId}:${item.old}:${item.new}` === key)) return state;
      fresh = true;
      const name = nick || change.userId;
      return {
        identityChanges: { ...state.identityChanges, [change.userId]: change },
        identityChangeWarning: name,
      };
    });
    if (fresh) requestPqForceRekey({ userId: change.userId });
  },

  isIdentityChanged: (userId): boolean => Boolean(get().identityChanges[userId]),
  clearIdentityChange: (userId) => set((state) => {
    const next = { ...state.identityChanges };
    delete next[userId];
    return { identityChanges: next, identityChangeWarning: Object.keys(next).length ? state.identityChangeWarning : null };
  }),

  reverifyIdentity: (userId) => {
    const change = get().identityChanges[userId];
    if (change) acceptIdentityChange(userId, change.new);
    get().clearIdentityChange(userId);
  },

  flagDhUpdateRejected: (code, channelId) => {
    set({ dhUpdateWarning: code });
    requestPqForceRekey({ channelId });
  },

  flagKeylogWarning: (code) => {
    set({ keylogWarning: code });
  },

  flagKeylogFork: (code) => {
    if (get().keylogForkWarning === code) return;
    set({ keylogForkWarning: code });
    requestPqForceRekey();
  },

  clearKeylogFork: () => set({ keylogForkWarning: null }),

  runKeyLogCheck: async (userId, publicKey, signPublicKey) => {
    try {
      const r = await syncKeyLog({ myUserId: userId, myPublicKeyB64: b64(publicKey), mySignPublicKeyB64: signPublicKey ? b64(signPublicKey) : undefined });
      if (r.ok) {
        set({ keylogHead: r.head, keylogStamp: headFingerprint(r.head), keylogUnavailable: !r.independent, keylogWarning: null, keylogForkWarning: null });
        // JIT tetikleyici: doğrulanmış yeni head var — hemen bir gossip
        // yayını, aynı topluluktaki diğer istemciler periyot beklememiş olur
        publishKeylogHead();
      } else {
        // no forced rekey here: new keys would be wrapped to the same doubted ledger
        let recoveryApproval: SecurityState['recoveryApproval'] = null;
        try {
          const recovered = localStorage.getItem(`postacim.recovered:${userId}`) === '1';
          if (recovered) {
            const entries = (await fetchFullLog()).entries.filter((e) => e.user_id === userId && e.sign_public_key);
            const own = entries.at(-1);
            const live = signPublicKey ? b64(signPublicKey) : null;
            if (own?.sign_public_key && live && own.sign_public_key !== live && !isApprovedRecoveredSignKey(userId, own.sign_public_key)) {
              if (!isDismissedRecoveredSignKey(userId, own.sign_public_key)) {
                recoveryApproval = { accountId: userId, key: own.sign_public_key, changedAt: new Date(own.created_at).toLocaleDateString() };
              }
            }
            if (own?.sign_public_key && isApprovedRecoveredSignKey(userId, own.sign_public_key)) {
              set({ keylogWarning: null, recoveryApproval: null });
              return;
            }
          }
        } catch { /* retain keylog warning if ledger detail unavailable */ }
        set({ keylogWarning: r.warning, recoveryApproval });
      }
    } catch {
      set({ keylogUnavailable: true });
    }
  },
}));

if (typeof window !== 'undefined') {
  window.addEventListener('postacim:identity-reverified', (event) => {
    const userId = (event as CustomEvent<{ userId?: string }>).detail?.userId;
    if (userId) useSecurityStore.getState().reverifyIdentity(userId);
  });
}
