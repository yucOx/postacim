import { create } from 'zustand';
import { b64 } from '../crypto/bytes';
import { headFingerprint, syncKeyLog, type KeyLogHead } from '../lib/keytransparency';
import { publishKeylogHead } from '../lib/keygossip';
import { acceptIdentityChange, type IdentityChange } from '../lib/keyChange';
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
  flagIdentityChange: (change: IdentityChange, nick?: string) => void;
  isIdentityChanged: (userId: string) => boolean;
  clearIdentityChange: (userId: string) => void;
  reverifyIdentity: (userId: string) => void;
  runKeyLogCheck: (userId: string, publicKey: Uint8Array) => Promise<void>;
  flagDhUpdateRejected: (code: 'bad-signature', channelId?: string) => void;
  flagKeylogFork: (code: string) => void;
  flagKeylogWarning: (code: string) => void;
  clearKeylogFork: () => void;
}

export const useSecurityStore = create<SecurityState>((set, get) => ({
  keylogHead: null,
  keylogStamp: null,
  keylogWarning: null,
  dhUpdateWarning: null,
  keylogForkWarning: null,
  identityChanges: {},
  identityChangeWarning: null,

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
    // konsola da düş: gözlemci, imzalı-geçersiz duyuru yayını fark etsin
    console.error('dh_update duyurusu reddedildi:', code);
    set({ dhUpdateWarning: code });
    requestPqForceRekey({ channelId });
  },

  flagKeylogWarning: (code) => {
    console.error('anahtar defteri doğrulama uyarısı:', code);
    set({ keylogWarning: code });
  },

  flagKeylogFork: (code) => {
    // konsola da düş: gözlemci, view-splitting olasılığını fark etsin
    console.error('anahtar defteri fork uyarısı:', code);
    if (get().keylogForkWarning === code) return;
    set({ keylogForkWarning: code });
    requestPqForceRekey();
  },

  clearKeylogFork: () => set({ keylogForkWarning: null }),

  runKeyLogCheck: async (userId, publicKey) => {
    try {
      const r = await syncKeyLog({ myUserId: userId, myPublicKeyB64: b64(publicKey) });
      if (r.ok) {
        set({ keylogHead: r.head, keylogStamp: headFingerprint(r.head), keylogWarning: null, keylogForkWarning: null });
        // JIT tetikleyici: doğrulanmış yeni head var — hemen bir gossip
        // yayını, aynı topluluktaki diğer istemciler periyot beklememiş olur
        publishKeylogHead();
      } else {
        // çelişki — konsola da düş: sunucu kanıtı değiştirmiş olabilir
        console.error('anahtar defteri uyarısı:', r.warning);
        set({ keylogWarning: r.warning });
        requestPqForceRekey();
      }
    } catch {
      // ağ hatası — uyarı üretme, sonraki boot yine dener
    }
  },
}));

if (typeof window !== 'undefined') {
  window.addEventListener('postacim:identity-reverified', (event) => {
    const userId = (event as CustomEvent<{ userId?: string }>).detail?.userId;
    if (userId) useSecurityStore.getState().reverifyIdentity(userId);
  });
}
