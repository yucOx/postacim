import { knownIdentity } from '../lib/rotation';
import { create } from 'zustand';
import { b64 } from '../crypto/bytes';
import { headFingerprint, syncKeyLog, type KeyLogEntry, type KeyLogHead } from '../lib/keytransparency';
import { publishKeylogHead } from '../lib/keygossip';
import { acceptIdentityChange, approveRecoveredSignKey, dismissRecoveredSignKey, isApprovedRecoveredSignKey, isDismissedRecoveredSignKey, type IdentityChange } from '../lib/keyChange';
import { requestPqForceRekey } from '../lib/pqWindowRekey';

type RecoveryApproval = { accountId: string; key: string; changedAt: string };
const ownMismatch = 'sunucu kimliğinizi başka bir anahtarla yayınlıyor';
const noApprovals = { recoveryApproval: null, pendingRecoveryApprovals: [] };
type CheckArgs = Parameters<SecurityState['runKeyLogCheck']>;
let accountId: string | undefined;
let active: { pending: number; args: CheckArgs; done: Promise<void> } | undefined;

/** bütün eski anahtarlar onaylanınca kaydedilecek, zinciri doğrulanmış defter ucu */
let recoveredLedger: { head: KeyLogHead; independent: boolean } | null = null;
const ledgerState = ({ head, independent }: { head: KeyLogHead; independent: boolean }) =>
  ({ keylogHead: head, keylogStamp: headFingerprint(head), keylogUnavailable: !independent });

// Runs on the exact entries syncKeyLog just verified. Fetching the ledger again
// here turned a dropped connection into a red identity alarm.
function recoveryState(accountId: string, publicKey: string, live: string, entries: KeyLogEntry[]) {
  const blocked = { ...noApprovals, keylogWarning: ownMismatch };
  const own = entries.filter((row) => row.user_id === accountId);
  const last = own.at(-1);
  if (last?.sign_public_key !== live || last.public_key !== publicKey) {
    return { ...blocked, keylogWarning: ownMismatch + ' — yeniden giriş yapın' };
  }
  const pending = new Map<string, RecoveryApproval>();
  for (const row of own) {
    if (knownIdentity(publicKey,row)) continue;
    if (row.public_key !== publicKey) return blocked;
    const key = row.sign_public_key;
    if (!key || key === live || pending.has(key) || isApprovedRecoveredSignKey(accountId, key)) continue;
    if (isDismissedRecoveredSignKey(accountId, key)) return blocked;
    pending.set(key, { accountId, key, changedAt: new Date(row.created_at).toLocaleDateString() });
  }
  const pendingRecoveryApprovals = [...pending.values()];
  return { pendingRecoveryApprovals, recoveryApproval: pendingRecoveryApprovals[0] ?? null, keylogWarning: null };
}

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
  recoveryApproval: RecoveryApproval | null;
  pendingRecoveryApprovals: RecoveryApproval[];
  unseenSignerWarning: string | null;
  untrustedKeyWarning: string | null;
  approveRecoveryKey: () => void;
  rejectRecoveryKey: () => void;
  flagIdentityChange: (change: IdentityChange, nick?: string) => void;
  isIdentityChanged: (userId: string) => boolean;
  clearIdentityChange: (userId: string) => void;
  reverifyIdentity: (userId: string) => void;
  runKeyLogCheck: (userId: string, publicKey: Uint8Array, signPublicKey?: Uint8Array | null) => Promise<void>;
  flagDhUpdateRejected: (code: 'bad-signature', channelId?: string) => void;
  flagKeylogFork: (code: string) => void;
  flagKeylogWarning: (code: string, subjectId?: string) => void;
  notifiedSigners: ReadonlySet<string>;
  dismissUnseenSigner: () => void;
  pendingChannels: ReadonlySet<string>;
  noteKeyAccepted: (channelId: string) => void;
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
  ...noApprovals,
  unseenSignerWarning: null,
  untrustedKeyWarning: null,
  approveRecoveryKey: () => {
    const item = get().recoveryApproval;
    if (!item) return;
    approveRecoveredSignKey(item.accountId, item.key);
    if (!isApprovedRecoveredSignKey(item.accountId, item.key)) {
      set({ keylogWarning: ownMismatch });
      return;
    }
    const pendingRecoveryApprovals = get().pendingRecoveryApprovals.slice(1);
    set({
      pendingRecoveryApprovals,
      recoveryApproval: pendingRecoveryApprovals[0] ?? null,
      ...(!pendingRecoveryApprovals.length && recoveredLedger ? ledgerState(recoveredLedger) : {}),
    });
    if (!pendingRecoveryApprovals.length && recoveredLedger) publishKeylogHead();
  },
  rejectRecoveryKey: () => {
    const item = get().recoveryApproval;
    if (!item) return;
    dismissRecoveredSignKey(item.accountId, item.key);
    set({ ...noApprovals, keylogWarning: ownMismatch });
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
    if (change) acceptIdentityChange(change);
    get().clearIdentityChange(userId);
  },

  flagDhUpdateRejected: (code, channelId) => {
    set({ dhUpdateWarning: code });
    requestPqForceRekey({ channelId });
  },

  notifiedSigners: new Set(),
  dismissUnseenSigner: () => set({ unseenSignerWarning: null }),
  pendingChannels: new Set(),
  noteKeyAccepted: (channelId) => {
    if (!get().pendingChannels.has(channelId)) return;
    const pendingChannels = new Set(get().pendingChannels);
    pendingChannels.delete(channelId);
    set({ pendingChannels, untrustedKeyWarning: pendingChannels.size ? get().untrustedKeyWarning : null });
  },

  flagKeylogWarning: (code, subjectId = code) => {
    // Envelope notices arrive via the existing appStore warning callback.
    if (code === 'yeni imzalayan doğrulanamadı') {
      if (get().notifiedSigners.has(subjectId)) return;
      set({ unseenSignerWarning: code, notifiedSigners: new Set(get().notifiedSigners).add(subjectId) });
    } else if (code === 'güvenilmez sohbet anahtarı reddedildi') {
      set({ untrustedKeyWarning: code, pendingChannels: new Set(get().pendingChannels).add(subjectId) });
    } else {
      set({ keylogWarning: code });
    }
  },

  flagKeylogFork: (code) => {
    if (get().keylogForkWarning === code) return;
    set({ keylogForkWarning: code });
    requestPqForceRekey();
  },

  clearKeylogFork: () => set({ keylogForkWarning: null }),

  runKeyLogCheck: (...args) => {
    if (accountId !== undefined && accountId !== args[0]) resetSessionSecurity();
    accountId = args[0];
    if (active) {
      active.pending++;
      active.args = args;
      return active.done;
    }

    // One trailing pass per burst. Only session changes invalidate a result.
    const run = { pending: 0, args, done: Promise.resolve() };
    active = run;
    async function check([userId, publicKey, signPublicKey]: CheckArgs) {
      const encryption = b64(publicKey);
      const live = signPublicKey ? b64(signPublicKey) : undefined;
      try {
        const r = await syncKeyLog({ myUserId: userId, myPublicKeyB64: encryption, mySignPublicKeyB64: live });
        if (active !== run) return;
        if (r.ok) {
          set({ ...noApprovals, ...ledgerState(r) });
          publishKeylogHead();
        } else if (r.verified && live) {
          const state = recoveryState(userId, encryption, live, r.verified.entries);
          recoveredLedger = state.keylogWarning ? null : r.verified;
          const complete = recoveredLedger && !state.pendingRecoveryApprovals.length;
          set({ ...state, ...(complete ? ledgerState(r.verified) : {}), keylogWarning: state.keylogWarning ?? get().keylogWarning });
          if (complete) publishKeylogHead();
        } else {
          set({ ...noApprovals, keylogWarning: r.warning });
        }
      } catch {
        if (active === run) set({ keylogUnavailable: true });
      }
    }
    async function drain() {
      try {
        do {
          run.pending = 0;
          await check(run.args);
        } while (active === run && run.pending > 0);
      } finally {
        if (active === run) active = undefined;
      }
    }
    run.done = drain();
    return run.done;
  },
}));

if (typeof window !== 'undefined') {
  window.addEventListener('postacim:identity-reverified', (event) => {
    const userId = (event as CustomEvent<{ userId?: string }>).detail?.userId;
    if (userId) useSecurityStore.getState().reverifyIdentity(userId);
  });
}

export function resetSessionSecurity(): void {
  active = undefined;
  accountId = undefined;
  recoveredLedger = null;
  useSecurityStore.setState(useSecurityStore.getInitialState(), true);
}
