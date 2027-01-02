import { installBoundaries, type Boundary } from '../lib/rotation';
import { create } from 'zustand';
import { api, ApiError } from '../api/client';
import { invalidateCommunityAvatar } from '../lib/avatar';
import type { BootstrapCommunity } from '../api/types';
import { redecryptPending } from './dmChatStore';
import { useAuthStore } from './authStore';
import { b64, randomBytes } from '../crypto/bytes';
import { deriveKeys, newKdfSaltHex } from '../crypto/argon2';
import { generateIdentity, unwrapMyKey, wrapKeyFor, type VerifiedPublicKey } from '../crypto/identity';
import { sealJoinKey } from '../crypto/joinpw';
import { buildInviteLink, openInviteRecipient } from '../crypto/invite';
import { onServerEvent } from '../ws/socket';
import { getSignKeys, refreshSignKeys } from '../lib/signkeys';
import { bandFromIngest, ingestDhUpdate } from '../lib/dhupdate';
import {
  classifyKeylogHead,
  isValidIncomingHead,
  publishKeylogHead,
  verifyGossipSignature,
  registerGossipPublisher,
  startGossipLoop,
} from '../lib/keygossip';
import { useSecurityStore } from './securityStore';
import { useDeviceStore } from './deviceStore';
import { playSound } from '../lib/sound';
import { toast } from '../components/Toast';
import { translate as t } from '../lib/translate';
import { serverMsg } from '../lib/serverMsg';
import type { PqKeyPair } from '../crypto/pqEpoch';
import { verifyBootstrapPublicKeysDetailed } from '../crypto/keyTransparency';
import { fetchFullLog } from '../lib/keytransparency';
import { observeVerifiedIdentityKeys } from '../lib/keyChange';
import { isVerified } from '../lib/keypins';
import { signWrappedKey } from '../lib/keyenvelopes';
import { openGate, type EnvelopeGate, type GateEnvelope } from '../lib/envelopeGate';
import { createPqWindowGate, registerPqForceRekeyHandler, shouldRekeyWindow, type PqCompromiseSignal } from '../lib/pqWindowRekey';

export interface Channel {
  id: string;
  name: string;
  type: 'text' | 'voice';
  key_version: number;
  needs_rekey?: boolean;
  my_wrapped_key?: string | null;
}
export type Role = 'owner' | 'admin' | 'member';
export interface Member {
  id: string;
  nick: string;
  role: Role;
}
export interface Community {
  id: string;
  name: string;
  role: Role;
  avatar_updated_at?: number | null;
  members: Member[];
  channels: Channel[];
  pending_join_requests?: number;
  has_join_password?: boolean;
}

export interface FriendInfo {
  id: string;
  nick: string;
  public_key: string;
}
export interface FriendBrief {
  id: string;
  nick: string;
}
export interface DmInfo {
  rotation_pending?:boolean;
  approval_by?:string;
  id: string;
  peer: { id: string; nick: string };
  key_version: number;
  my_wrapped_key: string | null;
  last_message_at: number | null;
}
export interface GdmInfo {
  id: string;
  name: string;
  creator_id: string;
  key_version: number;
  members: { id: string; nick: string; public_key: string }[];
  my_wrapped_key: string | null;
  rotation_pending?: boolean;
  last_message_at: number | null;
}

export function highestKeyEpoch(epochs: Record<number, Uint8Array> | undefined): { version: number; key: Uint8Array } | null {
  const versions = epochs ? Object.keys(epochs).map(Number).filter(Number.isInteger) : [];
  const version = Math.max(...versions);
  const key = Number.isFinite(version) ? epochs?.[version] : undefined;
  return key ? { version, key } : null;
}

export async function rekeyStaffTextChannels(
  communities: { id: string; role: Role; channels: Pick<Channel, 'id' | 'type'>[] }[],
  rotate: (communityId: string, channelIds: string[]) => Promise<void>,
): Promise<void> {
  for (const community of communities) {
    if (community.role !== 'owner' && community.role !== 'admin') continue;
    const channelIds = community.channels.filter((channel) => channel.type === 'text').map((channel) => channel.id);
    if (channelIds.length) await rotate(community.id, channelIds);
  }
}

// channelId -> key_version -> raw channel key; epochs kept so rotated history stays readable
type KeyEpochs = Record<string, Record<number, Uint8Array>>;
type PqWindowState = { establishedAt: number; messageCount: number; epochVersion?: number };

interface AppState {
  loaded: boolean;
  view: 'community' | 'dm';
  communities: Community[];
  publicKeys: Record<string, string>;
  verifiedKeyFor: (userId: string, candidate?: string) => Promise<VerifiedPublicKey | null>;
  pqPublicKeys: Record<string, { device_id: string; pq_public_key: string }[]>;
  pqKeyPair: PqKeyPair | null;
  friends: FriendInfo[];
  friendIncoming: FriendBrief[];
  friendOutgoing: FriendBrief[];
  /** engellediğim kullanıcılar (karşı tarafın listesine biz bakamayız) */
  blocks: FriendBrief[];
  dms: DmInfo[];
  gdms: GdmInfo[];
  /** canlı WS varlığı (aktiflik) — friend + topluluk üyesi id'ler; sunucu
   *  presence:snapshot (register/arkadaşlık kabulü) + presence:update
   *  (ilk soket / son soket, grace'li) besler */
  online: Record<string, true>;
  /** yayın izleyicileri (WS stream_watch): channelId → yayıncı identity →
   *  izleyici user_id listesi. Sunucu yalnız metadata taşır — sayaç UI'ı
   *  CallStage CANLI rozeti + StreamWindow başlığı çizer (kendi id hariç). */
  streamWatchers: Record<string, Record<string, string[]>>;
  /** görünmez mod (Discord invisible) — herkeste çevrimdışı görünür */
  presenceHidden: boolean;
  torOnly: boolean;
  setPresenceHidden: (hidden: boolean) => Promise<void>;
  /** ek saklama süresi (gün; bootstrap'tan) — 0 = süresiz; kart yaş göstergesi */
  attachmentRetentionDays: number;
  dmChannelKeys: KeyEpochs;
  /** sunucudaki güncel anahtarı kabul edilmeyen sohbetler: okunur, yazılmaz */
  untrustedKeys: Record<string, true>;
  activeDmId: string | null;
  activeCommunityId: string | null;
  activeChannelId: string | null;
  channelKeys: KeyEpochs;
  pqWindowStates: Record<string, PqWindowState>;
  /** kabul bekleyen sunucu daveti (staff "üye ekle" → hedefte onay modalı) */
  pendingInvite: { code: string; communityName: string; fromNick: string } | null;
  setPendingInvite: (v: { code: string; communityName: string; fromNick: string } | null) => void;
  loadBootstrap: () => Promise<void>;
  activeCommunity: () => Community | null;
  activeChannel: () => Channel | null;
  selectCommunity: (id: string) => void;
  selectChannel: (id: string) => void;
  currentKey: (channelId: string) => Uint8Array | null;
  /** DM/grupta yeni içeriği şifreleyen anahtar; denetimden geçmediyse null */
  currentDmKey: (id: string) => { version: number; key: Uint8Array } | null;
  ensureChannelKey: (channelId: string) => Promise<Uint8Array>;
  rekeyAffected: (communityId: string, channelIds: string[]) => Promise<void>;
  rewrapDmKeyFor: (dmId: string, peerId: string, peerNewPublicKeyB64: string) => Promise<void>;
  rewrapSelfKey: (dmId: string) => Promise<void>;
  recordPqMessage: (channelId: string) => Promise<void>;
  forcePqRekey: (channelId?: string, userId?: string) => Promise<void>;
  createCommunity: (name: string) => Promise<void>;
  renameCommunity: (communityId: string, name: string) => Promise<void>;
  setCommunityAvatar: (communityId: string, dataUrl: string | null) => Promise<void>;
  createChannel: (communityId: string, name: string, type: 'text' | 'voice') => Promise<void>;
  renameChannel: (channelId: string, name: string) => Promise<void>;
  deleteChannel: (communityId: string, channelId: string) => Promise<void>;
  addMember: (communityId: string, nick: string) => Promise<string>;
  removeMember: (communityId: string, userId: string) => Promise<void>;
  banMember: (communityId: string, userId: string) => Promise<void>;
  setRole: (communityId: string, userId: string, makeAdmin: boolean) => Promise<void>;
  leaveCommunity: (communityId: string) => Promise<void>;
  deleteCommunity: (communityId: string) => Promise<void>;
  createInvite: (
    communityId: string,
    opts: { targetNick?: string; maxUses?: number; ttlHours?: number },
  ) => Promise<string>;
  setJoinPassword: (communityId: string, password: string) => Promise<void>;
  removeJoinPassword: (communityId: string) => Promise<void>;
  showDmHome: () => void;
  openDmChat: (dmId: string) => void;
  backToCommunity: () => void;
  sendFriendRequest: (nick: string) => Promise<void>;
  sendFriendRequestById: (userId: string) => Promise<void>;
  acceptFriend: (userId: string) => Promise<void>;
  declineFriend: (userId: string) => Promise<void>;
  unfriend: (userId: string) => Promise<void>;
  blockUser: (userId: string) => Promise<void>;
  unblockUser: (userId: string) => Promise<void>;
  reportUser: (userId: string, reason: 'spam' | 'harassment' | 'impersonation' | 'other') => Promise<void>;
  openDm: (userId: string) => Promise<void>;
  createGroupDm: (name: string, memberIds: string[]) => Promise<void>;
  addGdmMember: (gdmId: string, userId: string) => Promise<void>;
  leaveGdm: (gdmId: string) => Promise<void>;
  wireEvents: () => () => void;
}

const signedEnvelope = (channelId: string, version: number, recipient: string, wrappedKey: string): { user_id: string; wrapped_key: string; signer_id?: string; signature?: string } => {
  const auth = useAuthStore.getState();
  if (!auth.user?.id || !auth.signPrivateKey) return { user_id: recipient, wrapped_key: wrappedKey };
  return signWrappedKey(channelId, version, recipient, wrappedKey, auth.user.id, auth.signPrivateKey);
};

const announcedRenewals = new Set<string>();
let notifiedLogin: object|null=null;
const rotationInFlight = new Set<string>();
const announceRenewal = (scope: 'channel' | 'gdm', id: string, version: number, nick: string): void => {
  const key = `${scope}:${id}:${version}`;
  if (announcedRenewals.has(key)) return;
  announcedRenewals.add(key);
  const text = t('chat.keyRenewed', { nick });
  void (scope === 'channel' ? import('./chatStore') : import('./dmChatStore')).then((mod) => {
    const store = scope === 'channel' ? (mod as typeof import('./chatStore')).useChatStore : (mod as typeof import('./dmChatStore')).useDmChatStore;
    (store as { getState: () => { addSystemLine: (id: string, text: string) => void } }).getState().addSystemLine(id, text);
  });
};

const setKeyEpoch = (keys: KeyEpochs, channelId: string, version: number, key: Uint8Array): KeyEpochs => ({
  ...keys,
  [channelId]: { ...(keys[channelId] ?? {}), [version]: key },
});

/** stream_watch olayını izleyici haritasına uygular (wireEvents işleyicisi
 *  çağırır) — saf fonksiyon, appStore.test.ts doğrudan sınar. Girdiyi
 *  kopyalar; değişiklik yoksa aynı referansı döndürür. */
export function applyStreamWatch(
  map: Record<string, Record<string, string[]>>,
  e: { channel_id: string; streamer: string; watcher: string; on: boolean },
): Record<string, Record<string, string[]>> {
  const byStreamer = { ...(map[e.channel_id] ?? {}) };
  const cur = byStreamer[e.streamer] ?? [];
  const next = e.on
    ? cur.includes(e.watcher)
      ? cur
      : [...cur, e.watcher]
    : cur.filter((w) => w !== e.watcher);
  // içerik değişmedi (tekrar on / yoksa off) — aynı referans: abone bileşenler
  // gereksiz re-render yapmasın
  if (next.length === cur.length && next.every((w, i) => w === cur[i])) return map;
  if (next.length > 0) byStreamer[e.streamer] = next;
  else delete byStreamer[e.streamer];
  if (Object.keys(byStreamer).length === 0) {
    if (!(e.channel_id in map)) return map;
    const cleared = { ...map };
    delete cleared[e.channel_id];
    return cleared;
  }
  return { ...map, [e.channel_id]: byStreamer };
}

/** one bad envelope must only cost that conversation, never the whole boot */
const tryUnwrap = (wrapped: string, pub: Uint8Array, priv: Uint8Array): Uint8Array | null => {
  try {
    return unwrapMyKey(wrapped, pub, priv);
  } catch {
    return null;
  }
};

const signerKeysOf = (signerId: string | null | undefined): Uint8Array[] | null => {
  if (!signerId) return null;
  const auth = useAuthStore.getState();
  const published = getSignKeys(signerId);
  // kendi imzamız: eldeki anahtar + (yenilenmişse) defterdeki eskileri
  if (signerId === auth.user?.id && auth.signPublicKey) return [auth.signPublicKey, ...(published ?? [])];
  return published;
};

/** bootstrap satırındaki sarılı anahtar + imza alanları */
type EnvelopeRow = { my_wrapped_key?: string | null; signer_id?: string | null; signature?: string | null };
const envelopeOf = (row: EnvelopeRow): GateEnvelope | null =>
  row.my_wrapped_key ? { wrapped_key: row.my_wrapped_key, signer_id: row.signer_id, signature: row.signature } : null;

/** Tek kabul noktası: imza + sürüm denetiminden geçen anahtarı açar (envelopeGate). */
function openEnvelope(gate: EnvelopeGate, o: {
  channelId: string;
  version: number;
  envelope: GateEnvelope | null;
  members: { id: string; nick: string }[];
  dmPeerId?: string;
  known: Record<number, Uint8Array> | undefined;
  history?: boolean;
  scope?: 'channel' | 'gdm';
  /** sunucunun "güncel" dediği sürüm kabul edilmediğinde çağrılır */
  onReject?: () => void;
}): Uint8Array | null {
  const { user, publicKey, privateKey } = useAuthStore.getState();
  const reject = (): void => {
    useSecurityStore.getState().flagKeylogWarning('güvenilmez sohbet anahtarı reddedildi', o.channelId);
    o.onReject?.();
  };
  const latest = gate.latest(o.channelId, o.known);
  // Geri sarma: eski sürümün anahtarı elimizde olabilir (geçmişi okumak için),
  // ama yeni mesaj onunla şifrelenmez — atılan üye o anahtarı biliyor.
  const rollback = !o.history && latest !== null && o.version < latest;
  if (rollback) reject();
  const held = o.known?.[o.version];
  if (held) {
    // Bu oturumda açılmış dönem sunucudan geleni ezmez. Sohbeti kuran ya da
    // anahtarı yenileyen kişi zarfı hiç açmaz; onun kaydı burada tutulur.
    gate.remember(o.channelId, o.version, held);
    if (!o.history && !rollback) useSecurityStore.getState().noteKeyAccepted(o.channelId);
    return held;
  }
  if (!o.envelope || !user || !publicKey || !privateKey) return null;
  const key = tryUnwrap(o.envelope.wrapped_key, publicKey, privateKey);
  if (!key) return null;
  const verdict = gate.judge({
    channelId: o.channelId,
    version: o.version,
    envelope: o.envelope,
    key,
    held: o.known,
    memberIds: o.members.map((m) => m.id),
    dmPeerId: o.dmPeerId,
    signerKeys: signerKeysOf(o.envelope.signer_id),
    history: o.history,
  });
  if (!verdict.ok) {
    reject();
    return null;
  }
  gate.remember(o.channelId, o.version, key);
  if (!o.history) useSecurityStore.getState().noteKeyAccepted(o.channelId);
  if (verdict.advanced && o.scope && o.envelope.signer_id !== user.id) {
    const signer = o.members.find((m) => m.id === o.envelope!.signer_id);
    announceRenewal(o.scope, o.channelId, o.version, signer?.nick ?? '?');
    if (verdict.unknownSigner && o.envelope.signer_id) {
      useSecurityStore.getState().flagKeylogWarning('yeni imzalayan doğrulanamadı', o.envelope.signer_id);
    }
  }
  return key;
}

function unwrapBootstrap(
  gate: EnvelopeGate,
  untrusted: Record<string, true>,
  communities: BootstrapCommunity[],
  existingKeys: KeyEpochs,
): { communities: Community[]; keys: KeyEpochs } {
  const { publicKey, privateKey } = useAuthStore.getState();
  if (!publicKey || !privateKey) throw new Error(serverMsg('kimlik yok'));
  // merge: existing epochs survive, latest version (re)unwrapped — rotated history stays readable
  const keys: KeyEpochs = { ...existingKeys };
  const out: Community[] = communities.map((c) => ({
    ...c,
    channels: c.channels.map((ch) => {
      const k = openEnvelope(gate, {
        channelId: ch.id,
        version: ch.key_version,
        envelope: envelopeOf(ch as EnvelopeRow),
        members: c.members,
        known: keys[ch.id],
        scope: 'channel',
        onReject: () => { untrusted[ch.id] = true; },
      });
      if (k) keys[ch.id] = { ...(keys[ch.id] ?? {}), [ch.key_version]: k };
      return { ...ch, my_wrapped_key: undefined };
    }),
  }));
  return { communities: out, keys };
}

export const useAppStore = create<AppState>((set, get) => {
  const pqWindowGate = createPqWindowGate();
  // Shell may rewire events during a session. Keep notices until logout or account switch.
  const notifiedReporters = new Set<string>();
  function showPeerReportOnce(memberId: string) {
    if (notifiedReporters.has(memberId)) return;
    if (!notifiedReporters.size) {
      const unsubscribe = useAuthStore.subscribe((next, prev) => {
        if (next.user?.id === prev.user?.id) return;
        notifiedReporters.clear();
        unsubscribe();
      });
    }
    notifiedReporters.add(memberId);
    toast.info(t('shell.keylogPeerReport'));
  }
  // drop a community from local state: used by self-leave, delete, and the
  // member_removed broadcast. Falls back to the first remaining community,
  // or to the DM home when none are left.
  const dropCommunity = (id: string): void => {
    const state = get();
    const communities = state.communities.filter((c) => c.id !== id);
    const activeWasIn = state.activeCommunityId === id;
    const first = communities[0];
    set({
      communities,
      activeCommunityId: activeWasIn ? (first?.id ?? null) : state.activeCommunityId,
      activeChannelId: activeWasIn
        ? (first?.channels.find((c) => c.type === 'text')?.id ?? null)
        : state.activeChannelId,
      view: activeWasIn && communities.length === 0 ? 'dm' : state.view,
    });
  };
  // kanal adını yerelde güncelle (WS channel:renamed + kendi PATCH yanında)
  const renameChannelLocal = (channelId: string, name: string): void => {
    set({
      communities: get().communities.map((c) =>
        c.channels.some((ch) => ch.id === channelId)
          ? { ...c, channels: c.channels.map((ch) => (ch.id === channelId ? { ...ch, name } : ch)) }
          : c,
      ),
    });
  };
  // kanalı yerelden düşür (WS channel:deleted + kendi DELETE yanında); aktifse
  // aynı topluluğun ilk yazı odasına düşün — sunucu son metin kanalını silmeyi
  // reddettiği için normalde her zaman vardır (savunmacı boşluk: seçim temiz)
  const dropChannelLocal = (communityId: string, channelId: string): void => {
    const state = get();
    const com = state.communities.find((c) => c.id === communityId);
    if (!com) return;
    const channels = com.channels.filter((ch) => ch.id !== channelId);
    const communities = state.communities.map((c) => (c.id === communityId ? { ...c, channels } : c));
    if (state.activeChannelId !== channelId) {
      set({ communities });
      return;
    }
    const fallback = channels.find((ch) => ch.type === 'text') ?? channels[0];
    set({ communities, activeChannelId: fallback?.id ?? null });
  };
  const triggerPqRekey = async (channelId: string, force = false): Promise<void> => {
    const state = get();
    const current = state.pqWindowStates[channelId];
    if (!force && (!current || !shouldRekeyWindow(current.establishedAt, current.messageCount, Date.now()))) return;
    if (!pqWindowGate.tryStart(channelId)) return;
    try {
      const community = get().communities.find((c) => c.channels.some((ch) => ch.id === channelId));
      if (!community || !['owner', 'admin'].includes(community.role)) {
        toast.info(t('settings.devices.rekeyRequired'));
        return;
      }
      await get().rekeyAffected(community.id, [channelId]);
      set((s) => ({
        pqWindowStates: {
          ...s.pqWindowStates,
          [channelId]: { establishedAt: Date.now(), messageCount: 0 },
        },
      }));
    } catch {
      toast.error(t('chat.rekeyFailed'));
    } finally {
      pqWindowGate.finish(channelId);
    }
  };
  registerPqForceRekeyHandler((signal: PqCompromiseSignal) => {
    const ids = signal.channelId
      ? [signal.channelId]
      : signal.userId
        ? [
            ...get().dms.filter((d) => d.peer.id === signal.userId).map((d) => d.id),
            ...get().gdms.filter((g) => g.members.some((m) => m.id === signal.userId)).map((g) => g.id),
            ...get().communities.flatMap((c) => c.members.some((m) => m.id === signal.userId)
              ? c.channels.map((ch) => ch.id) : []),
          ]
        : [
            ...get().dms.map((d) => d.id),
            ...get().gdms.map((g) => g.id),
            ...get().communities.flatMap((c) => c.channels.map((ch) => ch.id)),
          ];
    for (const id of new Set(ids)) void triggerPqRekey(id, true);
  });
  return ({
  loaded: false,
  // default landing: mektuplar (friends/DM home) — communities open via route
  view: 'dm',
  communities: [],
  publicKeys: {},
  verifiedKeyFor: async (userId, candidate) => {
    const known = get().publicKeys[userId];
    if (known) return known;
    const fallback = candidate ?? get().friends.find((f) => f.id === userId)?.public_key ?? get().gdms.flatMap((g) => g.members).find((m) => m.id === userId)?.public_key;
    if (!fallback) return null;
    const result = await verifyBootstrapPublicKeysDetailed({ [userId]: fallback });
    if (!result.verifiedPublicKeys[userId]) return null;
    set((state) => ({ publicKeys: { ...state.publicKeys, [userId]: fallback } }));
    return fallback;
  },
  pqPublicKeys: {},
  pqKeyPair: null,
  friends: [],
  friendIncoming: [],
  friendOutgoing: [],
  blocks: [],
  dms: [],
  gdms: [],
  online: {},
  streamWatchers: {},
  presenceHidden: false,
  torOnly: false,
  attachmentRetentionDays: 0,
  dmChannelKeys: {},
  untrustedKeys: {},
  activeDmId: null,
  activeCommunityId: null,
  activeChannelId: null,
  channelKeys: {},
  pqWindowStates: {},
  pendingInvite: null,
  setPendingInvite: (v) => set({ pendingInvite: v }),

  rewrapDmKeyFor: async (dmId, peerId, peerNewPublicKeyB64) => {
    const dm = get().dms.find((item) => item.id === dmId);
    if (!dm || dm.peer.id !== peerId) throw new Error(serverMsg('DM bulunamadı'));
    const current = highestKeyEpoch(get().dmChannelKeys[dmId]);
    if (!current) throw new Error(serverMsg('DM anahtarı yok'));
    await api(`/channels/${dmId}/wrapped-keys`, {
      method: 'POST',
      body: { wrapped_keys: [signedEnvelope(dmId, current.version, peerId, wrapKeyFor(current.key, peerNewPublicKeyB64))] },
    });
    redecryptPending(dmId);
  },

  rewrapSelfKey: async (dmId) => {
    const dm = get().dms.find((item) => item.id === dmId);
    const auth = useAuthStore.getState();
    if (!dm || !auth.user || !auth.publicKey) throw new Error(serverMsg('DM anahtarı yok'));
    const current = highestKeyEpoch(get().dmChannelKeys[dmId]);
    if (!current) throw new Error(serverMsg('DM anahtarı yok'));
    await api(`/channels/${dmId}/wrapped-keys`, {
      method: 'POST',
      body: { key_version:current.version, wrapped_keys: [signedEnvelope(dmId, current.version, auth.user.id, wrapKeyFor(current.key, b64(auth.publicKey)))] },
    });
  },

  recordPqMessage: async (channelId) => {
    const now = Date.now();
    const channelVersion = get().communities.flatMap((c) => c.channels).find((c) => c.id === channelId)?.key_version
      ?? get().dms.find((d) => d.id === channelId)?.key_version
      ?? get().gdms.find((g) => g.id === channelId)?.key_version;
    const current = get().pqWindowStates[channelId] ?? { establishedAt: now, messageCount: 0, epochVersion: channelVersion };
    const next = { ...current, messageCount: current.messageCount + 1 };
    set((s) => ({ pqWindowStates: { ...s.pqWindowStates, [channelId]: next } }));
    if (shouldRekeyWindow(next.establishedAt, next.messageCount, now)) await triggerPqRekey(channelId);
  },

  forcePqRekey: async (channelId, userId) => {
    if (channelId) return triggerPqRekey(channelId, true);
    const ids = userId
      ? [...get().dms.filter((d) => d.peer.id === userId).map((d) => d.id), ...get().gdms.filter((g) => g.members.some((m) => m.id === userId)).map((g) => g.id)]
      : [...get().dms.map((d) => d.id), ...get().gdms.map((g) => g.id)];
    await Promise.all([...new Set(ids)].map((id) => triggerPqRekey(id, true)));
  },

  // görünmez mod: iyimser set — sunucu reddederse eski değere dön
  setPresenceHidden: async (hidden) => {
    const prev = get().presenceHidden;
    set({ presenceHidden: hidden });
    try {
      await api('/users/me/presence', { method: 'POST', body: { hidden } });
    } catch (err) {
      set({ presenceHidden: prev });
      throw err;
    }
  },

  loadBootstrap: async () => {
    const data = await api<{
      communities: BootstrapCommunity[];
      rotation_boundaries?:Boundary[];
      recovery?:{enabled:number;ready_at:number|null};
      my_key_history?: { channel_id: string; key_version: number; wrapped_key: string; signer_id?: string | null; signature?: string | null }[];
      public_keys: Record<string, string>;
      friends: { friends: FriendInfo[]; incoming: FriendBrief[]; outgoing: FriendBrief[] };
      blocks?: FriendBrief[];
      dms?: DmInfo[];
      gdms?: GdmInfo[];
      devices?: import('./deviceStore').DeviceInfo[];
      presence_hidden?: boolean | number;
      attachment_retention_days?: number;
      tor_only?: boolean;
      pq_public_keys?: Record<string, { device_id: string; pq_public_key: string }[]>;
    }>('/bootstrap');
    // imza anahtarı haritası defterden beslenir — yeni üye/kayıt sonrası tazele
    await refreshSignKeys();
    installBoundaries(data.rotation_boundaries ?? []);
    const login=useAuthStore.getState().user;
    if (login && notifiedLogin!==login && data.recovery) {
      notifiedLogin=login;
      if (data.recovery.ready_at) toast.info('Kurtarma ifadesi değişikliği bekliyor. '+new Date(data.recovery.ready_at).toLocaleString());
      else if (!data.recovery.enabled) toast.info('Güvenlik ayarlarından kurtarma kelimelerinizi oluşturun.');
    }
    if (data.devices) useDeviceStore.setState({ devices: data.devices });
    // buradan gate.commit()'e kadar await yok: kayıt tek seferde okunup yazılır
    const gate = openGate(useAuthStore.getState().user?.id ?? 'anonymous');
    const untrustedKeys: Record<string, true> = {};
    const { communities, keys } = unwrapBootstrap(gate, untrustedKeys, data.communities, get().channelKeys);
    // DM/GDM keys: unwrap into a separate epoch map (ids never collide: dm_/gdm_ prefixes)
    const { publicKey, privateKey } = useAuthStore.getState();
    if (!publicKey || !privateKey) throw new Error(serverMsg('kimlik yok'));
    const dmKeys: KeyEpochs = { ...get().dmChannelKeys };
    const recoveredDmIds: string[] = [];
    const dms: DmInfo[] = (data.dms ?? []).map((d) => {
      const fresh = !dmKeys[d.id]?.[d.key_version];
      const k = openEnvelope(gate, {
        channelId: d.id,
        version: d.key_version,
        envelope: envelopeOf(d as EnvelopeRow),
        members: [],
        dmPeerId: d.peer.id,
        known: dmKeys[d.id],
        onReject: () => { untrustedKeys[d.id] = true; },
      });
      if (k) {
        if (fresh && !d.rotation_pending && !d.approval_by) recoveredDmIds.push(d.id);
        dmKeys[d.id] = { ...(dmKeys[d.id] ?? {}), [d.key_version]: k };
      }
      return { ...d, my_wrapped_key: null };
    });
    const pubKeys = { ...data.public_keys };
    const gdms: GdmInfo[] = (data.gdms ?? []).map((g) => {
      const k = openEnvelope(gate, {
        channelId: g.id,
        version: g.key_version,
        envelope: envelopeOf(g as EnvelopeRow),
        members: g.members,
        known: dmKeys[g.id],
        scope: 'gdm',
        onReject: () => { untrustedKeys[g.id] = true; },
      });
      if (k) dmKeys[g.id] = { ...(dmKeys[g.id] ?? {}), [g.key_version]: k };
      for (const m of g.members) pubKeys[m.id] ??= m.public_key;
      return { ...g, my_wrapped_key: null };
    });
    // older epochs of the caller; keys already in memory win
    for (const h of data.my_key_history ?? []) {
      const map = h.channel_id.startsWith('gdm_') || h.channel_id.startsWith('dm_') ? dmKeys : keys;
      const k = openEnvelope(gate, {
        channelId: h.channel_id,
        version: h.key_version,
        envelope: h,
        members: [],
        known: map[h.channel_id],
        history: true,
      });
      if (k) map[h.channel_id] = { ...(map[h.channel_id] ?? {}), [h.key_version]: k };
    }
    gate.rememberPeople([
      ...communities.flatMap((c) => c.members.map((m) => m.id)),
      ...gdms.flatMap((g) => g.members.map((m) => m.id)),
      ...dms.map((d) => d.peer.id),
    ]);
    gate.commit();
    for (const friend of data.friends.friends) pubKeys[friend.id] ??= friend.public_key;
    for (const community of communities) for (const member of community.members) {
      const candidate = (member as Member & { public_key?: string }).public_key;
      if (candidate) pubKeys[member.id] ??= candidate;
    }
    const prevActiveChannel = get().activeChannelId;
    const keyVerification = await verifyBootstrapPublicKeysDetailed(pubKeys);
    const inclusionOk = keyVerification.ok;
    if (!inclusionOk && !keyVerification.unavailable) {
      const message = keyVerification.unverifiedUserIds.length
        ? `${keyVerification.warning ?? 'bazı kullanıcı anahtarları doğrulanamadı'}: ${keyVerification.unverifiedUserIds.join(', ')}`
        : (keyVerification.warning ?? 'bootstrap public key inclusion proof doğrulanamadı');
      useSecurityStore.getState().flagKeylogWarning(message);
    }
    if (Object.keys(keyVerification.verifiedPublicKeys).length) {
      const peerIds = new Set<string>();
      for (const dm of dms) peerIds.add(dm.peer.id);
      for (const gdm of gdms) for (const member of gdm.members) peerIds.add(member.id);
      for (const community of communities) for (const member of community.members) peerIds.add(member.id);
      const verifiedIds = new Set([...peerIds].filter((id) => isVerified(id)));
      if (verifiedIds.size) {
        try {
          const { entries } = await fetchFullLog();
          const changes = observeVerifiedIdentityKeys(entries, verifiedIds);
          const names = new Map<string, string>();
          for (const dm of dms) names.set(dm.peer.id, dm.peer.nick);
          for (const gdm of gdms) for (const member of gdm.members) names.set(member.id, member.nick);
          for (const community of communities) for (const member of community.members) names.set(member.id, member.nick);
          for (const change of changes) useSecurityStore.getState().flagIdentityChange(change, names.get(change.userId));
        } catch {
          // Key-log pipeline already verified bootstrap. A transient full-log fetch
          // failure must not make bootstrap unavailable; next bootstrap retries.
        }
      }
    }
    const now = Date.now();
    const previousWindows = get().pqWindowStates;
    const nextWindows: Record<string, PqWindowState> = { ...previousWindows };
    for (const community of communities) {
      for (const channel of community.channels) {
        const old = previousWindows[channel.id];
        if (!old || old.epochVersion !== channel.key_version) {
          nextWindows[channel.id] = { establishedAt: now, messageCount: 0, epochVersion: channel.key_version };
        }
      }
    }
    for (const dm of dms) {
      const old = previousWindows[dm.id];
      if (!old || old.epochVersion !== dm.key_version) {
        nextWindows[dm.id] = { establishedAt: now, messageCount: 0, epochVersion: dm.key_version };
      }
    }
    for (const gdm of gdms) {
      const old = previousWindows[gdm.id];
      if (!old || old.epochVersion !== gdm.key_version) {
        nextWindows[gdm.id] = { establishedAt: now, messageCount: 0, epochVersion: gdm.key_version };
      }
    }
    set({
      loaded: true,
      communities,
      // could not check ≠ caught cheating: keep what was verified earlier
      publicKeys: keyVerification.unavailable ? get().publicKeys : keyVerification.verifiedPublicKeys,
      pqPublicKeys: data.pq_public_keys ?? {},
      friends: data.friends.friends,
      friendIncoming: data.friends.incoming,
      friendOutgoing: data.friends.outgoing,
      blocks: data.blocks ?? [],
      dms,
      gdms,
      dmChannelKeys: dmKeys,
      channelKeys: keys,
      untrustedKeys,
      presenceHidden: !!data.presence_hidden,
      torOnly: data.tor_only === true,
      attachmentRetentionDays: data.attachment_retention_days ?? 0,
      pqWindowStates: nextWindows,
    });
    for (const c of communities) {
      const pending=c.channels.filter(ch=>ch.needs_rekey).map(ch=>ch.id);
      if (!pending.length || !['owner','admin'].includes(c.role) || rotationInFlight.has(c.id) || !inclusionOk) continue;
      rotationInFlight.add(c.id);
      void get().rekeyAffected(c.id,pending).then(()=>get().loadBootstrap())
        .catch(()=>toast.error(t('chat.rekeyFailed'))).finally(()=>rotationInFlight.delete(c.id));
    }
    const me=useAuthStore.getState().user?.id;
    for (const d of dms) {
      const peer=keyVerification.verifiedPublicKeys[d.peer.id];
      if (!me || !peer || !d.rotation_pending || rotationInFlight.has(d.id)) continue;
      rotationInFlight.add(d.id);
      const version=d.key_version+1;
      const key=randomBytes(32);
      const wrapped_keys=[signedEnvelope(d.id,version,me,wrapKeyFor(key,b64(publicKey))),
        signedEnvelope(d.id,version,d.peer.id,wrapKeyFor(key,peer))];
      void api(`/dms/${d.id}/rotate`,{method:'POST',body:{key_version:version,wrapped_keys}})
        .catch(err=>{if (!(err instanceof ApiError && err.status===409)) throw err;})
        .then(()=>get().loadBootstrap()).catch(()=>toast.error(t('chat.rekeyFailed')))
        .finally(()=>rotationInFlight.delete(d.id));
    }
    // First remaining member to bootstrap owns pending post-leave rotation.
    for (const gdm of gdms) {
      if (!gdm.rotation_pending || rotationInFlight.has(gdm.id) || keyVerification.unavailable) continue;
      if (!get().currentDmKey(gdm.id)) continue;
      rotationInFlight.add(gdm.id);
      void (async () => {
        try {
          const nextVersion = gdm.key_version + 1;
          const newKey = randomBytes(32);
          const wrappedKeys = await Promise.all(gdm.members.map(async (m) => {
            const recipientKey = m.id === useAuthStore.getState().user?.id ? b64(publicKey) : await get().verifiedKeyFor(m.id, m.public_key);
            if (!recipientKey) throw new Error('grup üyesi anahtarı doğrulanamadı');
            return signedEnvelope(gdm.id, nextVersion, m.id, wrapKeyFor(newKey, recipientKey));
          }));
          await api(`/gdms/${gdm.id}/rotate`, { method: 'POST', body: { key_version: nextVersion, wrapped_keys: wrappedKeys } });
          set({ dmChannelKeys: setKeyEpoch(get().dmChannelKeys, gdm.id, nextVersion, newKey) });
          await get().loadBootstrap();
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) await get().loadBootstrap();
          else toast.error(t('chat.rekeyFailed'));
        } finally {
          rotationInFlight.delete(gdm.id);
        }
      })();
    }
    redecryptPending();
    for (const dmId of recoveredDmIds) void get().rewrapSelfKey(dmId).catch(() => undefined);
    // keep selection if still valid, otherwise pick first text channel of first
    // community — yalnız kullanıcı DAHA ÖNCE bir kanal seçtiyse: DM-öncelikli
    // kullanıcının seçimi (null) her bootstrap'ta hayali toplulukla
    // dolduruluyordu, rayda seçilmemiş topluluk vurgulanıyordu
    const stillThere = communities.some((c) => c.channels.some((ch) => ch.id === prevActiveChannel));
    if (prevActiveChannel && !stillThere) {
      const first = communities[0];
      const firstText = first?.channels.find((ch) => ch.type === 'text');
      set({ activeCommunityId: first?.id ?? null, activeChannelId: firstText?.id ?? null });
    } else if (prevActiveChannel && stillThere && !get().activeCommunityId) {
      const com = communities.find((c) => c.channels.some((ch) => ch.id === prevActiveChannel));
      set({ activeCommunityId: com?.id ?? null });
    }
  },

  activeCommunity: () => get().communities.find((c) => c.id === get().activeCommunityId) ?? null,
  activeChannel: () => {
    for (const c of get().communities) {
      const ch = c.channels.find((x) => x.id === get().activeChannelId);
      if (ch) return ch;
    }
    return null;
  },

  selectCommunity: (id) => {
    const com = get().communities.find((c) => c.id === id);
    set({
      view: 'community',
      activeDmId: null,
      activeCommunityId: id,
      activeChannelId: com?.channels.find((c) => c.type === 'text')?.id ?? null,
    });
  },

  selectChannel: (id) => {
    const parent = get().communities.find((c) => c.channels.some((ch) => ch.id === id));
    if (!parent) return;
    set({ view: 'community', activeDmId: null, activeChannelId: id, activeCommunityId: parent.id });
  },

  currentKey: (channelId) => {
    const epochs = get().channelKeys[channelId];
    if (!epochs || get().untrustedKeys[channelId]) return null;
    let version = -1;
    for (const ch of get().communities) {
      const found = ch.channels.find((c) => c.id === channelId);
      if (found) version = found.key_version;
    }
    return epochs[version] ?? null;
  },

  currentDmKey: (id) => {
    const { dms, gdms, dmChannelKeys, untrustedKeys } = get();
    const version = (dms.find((d) => d.id === id) ?? gdms.find((g) => g.id === id))?.key_version;
    const key = version === undefined || untrustedKeys[id] ? undefined : dmChannelKeys[id]?.[version];
    return key ? { version: version!, key } : null;
  },

  ensureChannelKey: async (channelId) => {
    const existing = get().currentKey(channelId);
    if (existing) return existing;
    // Tek yol bootstrap: imza ve sürüm denetimi orada. Ayrı uçtan ham anahtar
    // almak reddedilmiş bir anahtarı geri kabul ettirirdi (K11).
    await get().loadBootstrap();
    const key = get().currentKey(channelId);
    if (!key) throw new Error(serverMsg('sohbet anahtarı doğrulanamadı'));
    return key;
  },

  // Shared kick/ban tail: refresh (member already gone server-side), then seal a
  // fresh key per affected channel to every remaining member.
  rekeyAffected: async (communityId, channelIds) => {
    await get().loadBootstrap();
    for (const channelId of channelIds) {
      // İmza sürüm numarasını kapsar; sunucu sürümü kendisi seçerse aynı anda
      // yenileyen iki yetkilinin (ya da iki sekmenin) imzası tutmaz ve kanal
      // herkese kapanır. Sürüm istekte gider, geride kalan 409 alır.
      for (let attempt = 0; attempt < 3; attempt++) {
        const { publicKeys, communities } = get();
        const com = communities.find((c) => c.id === communityId);
        const channel = com?.channels.find((c) => c.id === channelId);
        if (!com || !channel) break;
        // Sunucu yedekten dönmüşse cihazların bildiği sürümün de önüne geç;
        // yoksa yeni anahtar "aynı sürüm, farklı anahtar" diye reddedilir.
        const known = openGate(useAuthStore.getState().user?.id ?? 'anonymous').latest(channelId, get().channelKeys[channelId]) ?? 0;
        const nextVersion = Math.max(channel.key_version, known) + 1;
        const newKey = randomBytes(32);
        const wrappedKeys = com.members.map((m) => {
          const pk = publicKeys[m.id];
          if (!pk) throw new Error(`${m.nick} için açık anahtar yok`);
          return signedEnvelope(channelId, nextVersion, m.id, wrapKeyFor(newKey, pk));
        });
        try {
          await api(`/channels/${channelId}/rotate`, {
            method: 'POST',
            body: { key_version: nextVersion, wrapped_keys: wrappedKeys },
          });
          break;
        } catch (err) {
          if (!(err instanceof ApiError) || err.status !== 409) throw err;
          await get().loadBootstrap();
          const fresh = get().communities.find((c) => c.id === communityId)?.channels.find((c) => c.id === channelId);
          // başkası bizden sonraki üyelik durumuyla yeniledi: kilit kalktıysa iş bitti
          if (!fresh || !(fresh as { needs_rekey?: boolean }).needs_rekey) break;
        }
      }
      // own epoch map updates via the channel:rotated → loadBootstrap handler
    }
  },

  createCommunity: async (name) => {
    const { publicKey } = useAuthStore.getState();
    if (!publicKey) throw new Error(serverMsg('kimlik yok'));
    const defaults: { name: string; type: 'text' | 'voice' }[] = [
      { name: 'genel', type: 'text' },
      { name: 'Genel Ses', type: 'voice' },
    ];
    // imza kanal kimliğini kapsar, bu yüzden kimliği istemci üretir
    const generated = defaults.map((d) => ({ ...d, id: crypto.randomUUID(), key: randomBytes(32) }));
    const res = await api<{
      community: { id: string };
      channels: { id: string; key_version: number }[];
    }>('/communities', {
      method: 'POST',
      body: {
        name,
        channels: generated.map((c) => ({
          id: c.id,
          name: c.name,
          type: c.type,
          ...signedEnvelope(c.id, 1, useAuthStore.getState().user!.id, wrapKeyFor(c.key, b64(publicKey))),
        })),
      },
    });
    let keys = get().channelKeys;
    res.channels.forEach((ch, i) => {
      keys = setKeyEpoch(keys, ch.id, ch.key_version, generated[i]!.key);
    });
    set({ channelKeys: keys });
    await get().loadBootstrap();
    set({ activeCommunityId: res.community.id });
  },

  // Ad/fotoğraf düz sunucu metadata'sı — kanal anahtarlarına dokunmaz;
  // sunucu üyelere community:renamed / community:avatar yayınlar (bizim
  // tarafımızda loadBootstrap yeniler).
  renameCommunity: async (communityId, name) => {
    await api(`/communities/${communityId}`, { method: 'PATCH', body: { name } });
    await get().loadBootstrap();
  },
  setCommunityAvatar: async (communityId, dataUrl) => {
    await api(`/communities/${communityId}/avatar`, {
      method: 'PATCH',
      body: dataUrl ? { data_url: dataUrl } : { clear: true },
    });
    invalidateCommunityAvatar(communityId);
    await get().loadBootstrap();
  },

  createChannel: async (communityId, name, type) => {
    const { publicKeys } = get();
    const com = get().communities.find((c) => c.id === communityId);
    if (!com) throw new Error(serverMsg('topluluk bulunamadı'));
    const key = randomBytes(32);
    const newId = crypto.randomUUID();
    const wrappedKeys = com.members.map((m) => {
      const pk = publicKeys[m.id];
      if (!pk) throw new Error(`${m.nick} için anahtar yok — sayfayı yenile`);
      return signedEnvelope(newId, 1, m.id, wrapKeyFor(key, pk));
    });
    const res = await api<{ channel: { id: string; key_version: number } }>(
      `/communities/${communityId}/channels`,
      { method: 'POST', body: { channel_id: newId, name, type, wrapped_keys: wrappedKeys } },
    );
    set({ channelKeys: setKeyEpoch(get().channelKeys, res.channel.id, res.channel.key_version, key) });
    await get().loadBootstrap();
    set({ activeChannelId: res.channel.id });
  },

  // Kanal adı düz metadata — anahtarlara dokunmaz; diğer istemciler
  // channel:renamed ile, biz anında yerel set ile görüyoruz (idempotent).
  renameChannel: async (channelId, name) => {
    await api(`/channels/${channelId}`, { method: 'PATCH', body: { name } });
    renameChannelLocal(channelId, name.trim());
  },

  deleteChannel: async (communityId, channelId) => {
    await api(`/channels/${channelId}`, { method: 'DELETE' });
    // WS channel:deleted düşürür; bağlantı kısa kopuksa da yerel garanti
    dropChannelLocal(communityId, channelId);
  },

  addMember: async (communityId, nick) => {
    const target = await api<{ id: string; nick: string; public_key: string }>(
      `/users/lookup?nick=${encodeURIComponent(nick)}`,
    );
    const com = get().communities.find((c) => c.id === communityId);
    if (!com) throw new Error(serverMsg('topluluk bulunamadı'));
    const verifiedTargetKey = await get().verifiedKeyFor(target.id, target.public_key);
    if (!verifiedTargetKey) throw new Error('üye anahtarı doğrulanamadı');
    const wrapped = [];
    for (const ch of com.channels) {
      const key = await get().ensureChannelKey(ch.id);
      wrapped.push({ channel_id: ch.id, key_version: ch.key_version, ...signedEnvelope(ch.id, ch.key_version, target.id, wrapKeyFor(key, verifiedTargetKey)) });
    }
    // server turns this into a targeted invite + WS prompt for the target —
    // membership lands only when THEY accept (consent)
    await api(`/communities/${communityId}/members`, {
      method: 'POST',
      body: { user_id: target.id, wrapped_keys: wrapped },
    });
    return target.nick;
    // member_added broadcast fires when the target accepts (their complete)
  },

  // Owner/admin flow: remove on the server, then rekey every affected channel by
  // sealing a fresh key to each remaining member. Old epochs stay decryptable.
  removeMember: async (communityId, userId) => {
    const res = await api<{ affected_channel_ids: string[] }>(
      `/communities/${communityId}/members/${userId}`,
      { method: 'DELETE' },
    );
    await get().rekeyAffected(communityId, res.affected_channel_ids);
  },

  // Ban = kick (server-side, incl. wrapped-key purge) + ban row + rekey.
  banMember: async (communityId, userId) => {
    const res = await api<{ affected_channel_ids: string[] }>(
      `/communities/${communityId}/bans`,
      { method: 'POST', body: { user_id: userId } },
    );
    await get().rekeyAffected(communityId, res.affected_channel_ids);
  },

  setRole: async (communityId, userId, makeAdmin) => {
    await api(`/communities/${communityId}/admins${makeAdmin ? '' : `/${userId}`}`, {
      method: makeAdmin ? 'POST' : 'DELETE',
      ...(makeAdmin ? { body: { user_id: userId } } : {}),
    });
    // roles_updated event refreshes bootstrap
  },

  // Self-leave: the server freezes channels + kills invites; remaining staff
  // see the rekey locks. The member_removed broadcast also drops it locally.
  leaveCommunity: async (communityId) => {
    await api(`/communities/${communityId}/leave`, { method: 'POST' });
    dropCommunity(communityId);
  },

  deleteCommunity: async (communityId) => {
    await api(`/communities/${communityId}`, { method: 'DELETE' });
    dropCommunity(communityId);
  },

  // Open invite: keys sealed to an ephemeral keypair whose private half lives in
  // the link (never on the server) → owner can be offline when it is redeemed.
  // Targeted invite: sealed straight to the target's identity key.
  createInvite: async (communityId, opts) => {
    const com = get().communities.find((c) => c.id === communityId);
    if (!com) throw new Error(serverMsg('topluluk bulunamadı'));
    let target: { id: string; public_key: string } | null = null;
    if (opts.targetNick) {
      target = await api<{ id: string; public_key: string }>(
        `/users/lookup?nick=${encodeURIComponent(opts.targetNick)}`,
      );
      const verifiedTargetKey = await get().verifiedKeyFor(target.id, target.public_key);
      if (!verifiedTargetKey) throw new Error('davet anahtarı doğrulanamadı');
      target.public_key = verifiedTargetKey;
    }
    const eph = opts.targetNick ? null : generateIdentity();
    const wrappedKeys = [];
    for (const ch of com.channels) {
      const key = await get().ensureChannelKey(ch.id);
      const sealTo = eph ? b64(eph.publicKey) : target!.public_key;
      wrappedKeys.push({ channel_id: ch.id, key_version: ch.key_version, ...signedEnvelope(ch.id, ch.key_version, eph ? openInviteRecipient(eph.publicKey) : target!.id, wrapKeyFor(key, sealTo)) });
    }
    const res = await api<{ invite: { id: string; code: string } }>(
      `/communities/${communityId}/invites`,
      {
        method: 'POST',
        body: {
          ...(target ? { target_user_id: target.id } : {}),
          max_uses: opts.maxUses,
          ttl_hours: opts.ttlHours,
          wrapped_keys: wrappedKeys,
        },
      },
    );
    const link = buildInviteLink(res.invite.code, eph ? eph.privateKey : undefined, useAuthStore.getState().signPublicKey ?? undefined);
    // only the client can rebuild open-invite links; keep them per-browser
    const stored = JSON.parse(localStorage.getItem('pgv_invite_links') ?? '{}') as Record<string, string>;
    stored[res.invite.id] = link;
    localStorage.setItem('pgv_invite_links', JSON.stringify(stored));
    return link;
  },

  // Join password: Argon2id gives proof (server verifier) + JW (key wrap);
  // channel keys leave sealed under JW — the password itself never leaves.
  setJoinPassword: async (communityId, password) => {
    const com = get().communities.find((c) => c.id === communityId);
    if (!com) throw new Error(serverMsg('topluluk bulunamadı'));
    const kdfSalt = newKdfSaltHex();
    const { authMaterial, kek } = await deriveKeys(password, kdfSalt);
    const wrappedKeys = [];
    for (const ch of com.channels) {
      const key = await get().ensureChannelKey(ch.id);
      wrappedKeys.push({ channel_id: ch.id, key_version: ch.key_version, wrapped_key: sealJoinKey(key, kek) });
    }
    await api(`/communities/${communityId}/join-password`, {
      method: 'POST',
      body: { kdf_salt: kdfSalt, verifier_input: b64(authMaterial), wrapped_keys: wrappedKeys },
    });
    await get().loadBootstrap();
  },

  removeJoinPassword: async (communityId) => {
    await api(`/communities/${communityId}/join-password`, { method: 'DELETE' });
    await get().loadBootstrap();
  },

  showDmHome: () => set({ view: 'dm', activeDmId: null }),
  openDmChat: (dmId) => set({ view: 'dm', activeDmId: dmId }),
  backToCommunity: () => {
    const state = get();
    const first = state.communities[0];
    set({
      view: 'community',
      activeDmId: null,
      activeCommunityId: state.activeCommunityId ?? first?.id ?? null,
      activeChannelId:
        state.activeChannelId ??
        first?.channels.find((c) => c.type === 'text')?.id ??
        null,
    });
  },

  sendFriendRequest: async (nick) => {
    await api('/friends/requests', { method: 'POST', body: { nick } });
    await get().loadBootstrap();
  },
  sendFriendRequestById: async (userId) => {
    await api('/friends/requests', { method: 'POST', body: { user_id: userId } });
    await get().loadBootstrap();
  },
  acceptFriend: async (userId) => {
    await api(`/friends/requests/${userId}/accept`, { method: 'POST' });
    await get().loadBootstrap();
  },
  declineFriend: async (userId) => {
    await api(`/friends/requests/${userId}/decline`, { method: 'POST' });
    await get().loadBootstrap();
  },
  unfriend: async (userId) => {
    await api(`/friends/${userId}`, { method: 'DELETE' });
    await get().loadBootstrap();
  },

  // Engelleme: sunucu arkadaşlığı düşürür, bekleyen istekleri siler, DM'i
  // iki yön için kilitler (topluluk/grup DM kapsamı etkilenmez). bootstrap
  // tazelemesi listeleri + engel rozetlerini anında günceller.
  blockUser: async (userId) => {
    await api(`/users/${userId}/block`, { method: 'POST' });
    await get().loadBootstrap();
  },
  unblockUser: async (userId) => {
    await api(`/users/${userId}/block`, { method: 'DELETE' });
    await get().loadBootstrap();
  },
  // Rapor yalnız metadata taşır (kim, kimi, sabit neden) — içerik yok.
  reportUser: async (userId, reason) => {
    await api(`/users/${userId}/report`, { method: 'POST', body: { reason } });
  },

  // DM open: idempotent; new pair → key sealed to both identities by the opener.
  openDm: async (userId) => {
    const existing = get().dms.find((d) => d.peer.id === userId);
    if (existing) {
      set({ view: 'dm', activeDmId: existing.id });
      return;
    }
    const { publicKey } = useAuthStore.getState();
    const friend = get().friends.find((f) => f.id === userId);
    if (!publicKey || !friend) throw new Error(serverMsg('arkadaş bulunamadı'));
    const verifiedFriendKey = await get().verifiedKeyFor(friend.id, friend.public_key);
    if (!verifiedFriendKey) throw new Error('arkadaş anahtarı doğrulanamadı');
    const key = randomBytes(32);
    const newId = `dm_${crypto.randomUUID()}`;
    const res = await api<{ channel: { id: string; existing: boolean } }>('/dms', {
      method: 'POST',
      body: {
        channel_id: newId,
        user_id: userId,
        wrapped_keys: [
          signedEnvelope(newId, 1, userId, wrapKeyFor(key, verifiedFriendKey)),
          signedEnvelope(newId, 1, useAuthStore.getState().user!.id, wrapKeyFor(key, b64(publicKey))),
        ],
      },
    });
    if (!res.channel.existing) {
      set({ dmChannelKeys: setKeyEpoch(get().dmChannelKeys, res.channel.id, 1, key) });
    }
    await get().loadBootstrap();
    set({ view: 'dm', activeDmId: res.channel.id });
  },

  // Group DM: creator seals one v1 key to every picked friend + self.
  createGroupDm: async (name, memberIds) => {
    const { publicKey } = useAuthStore.getState();
    const me = useAuthStore.getState().user?.id;
    const friends = get().friends.filter((f) => memberIds.includes(f.id));
    if (!publicKey || !me || friends.length !== memberIds.length) throw new Error(serverMsg('arkadaşlar bulunamadı'));
    const key = randomBytes(32);
    const verifiedFriends = await Promise.all(friends.map(async (f) => ({ f, key: await get().verifiedKeyFor(f.id, f.public_key) })));
    if (verifiedFriends.some((x) => !x.key)) throw new Error('arkadaş anahtarı doğrulanamadı');
    const newId = `gdm_${crypto.randomUUID()}`;
    const wrappedKeys = verifiedFriends.map(({ f, key: verifiedKey }) => signedEnvelope(newId, 1, f.id, wrapKeyFor(key, verifiedKey!)));
    wrappedKeys.push(signedEnvelope(newId, 1, me, wrapKeyFor(key, b64(publicKey))));
    const res = await api<{ channel: { id: string } }>('/gdms', {
      method: 'POST',
      body: { channel_id: newId, name, member_ids: memberIds, wrapped_keys: wrappedKeys },
    });
    set({ dmChannelKeys: setKeyEpoch(get().dmChannelKeys, res.channel.id, 1, key) });
    await get().loadBootstrap();
    set({ view: 'dm', activeDmId: res.channel.id });
  },

  // Member add = rekey: new key for everyone (new member can't read history).
  addGdmMember: async (gdmId, userId) => {
    const gdm = get().gdms.find((g) => g.id === gdmId);
    const friend = get().friends.find((f) => f.id === userId);
    if (!gdm || !friend) throw new Error(serverMsg('grup/arkadaş bulunamadı'));
    if (!get().currentDmKey(gdmId)) throw new Error(serverMsg('grup anahtarı yok'));
    const newKey = randomBytes(32);
    const nextVersion = gdm.key_version + 1;
    const all = [...gdm.members.map((m) => ({ id: m.id, pub: m.public_key })), { id: friend.id, pub: friend.public_key }];
    const verifiedAll = await Promise.all(all.map(async (m) => ({ ...m, verified: await get().verifiedKeyFor(m.id, m.pub) })));
    if (verifiedAll.some((m) => !m.verified)) throw new Error('grup üyesi anahtarı doğrulanamadı');
    const wrappedKeys = verifiedAll.map((m) => signedEnvelope(gdmId, nextVersion, m.id, wrapKeyFor(newKey, m.verified!)));
    await api(`/gdms/${gdmId}/members`, {
      method: 'POST',
      body: { user_id: userId, key_version: nextVersion, wrapped_keys: wrappedKeys },
    });
    set({ dmChannelKeys: setKeyEpoch(get().dmChannelKeys, gdmId, nextVersion, newKey) });
    await get().loadBootstrap();
  },

  // Leaving only removes membership; remaining clients rotate on bootstrap.
  leaveGdm: async (gdmId) => {
    const gdm = get().gdms.find((g) => g.id === gdmId);
    if (!gdm) return;
    await api(`/gdms/${gdmId}/leave`, { method: 'POST' });
    if (get().activeDmId === gdmId) set({ activeDmId: null });
    await get().loadBootstrap();
  },

  wireEvents: () => {
    // Faz 6 — gossip publisher kaydı + periyodik loop başlat.
    // Üye olunan topluluklar bootstrap'ten gelir (yeni topluluk eklendikçe
    // güncellenir). Head securityStore'dan okunur (syncKeyLog sonrası).
    const userId = useAuthStore.getState().user?.id;
    if (userId) {
      registerGossipPublisher({
        userId,
        communities: () => get().communities.map((c) => c.id),
        head: () => useSecurityStore.getState().keylogHead,
        signPrivateKey: useAuthStore.getState().signPrivateKey,
      });
      startGossipLoop();
      // JIT: ilk publish bir sonraki periyotu beklemeden — boot senkronundan
      // sonra aynı topluluktaki diğer istemciler hemen fark etsin
      publishKeylogHead();
    }
    // unsub döndürür — Shell remount'ta handler katlanmasın
    return onServerEvent((e) => {
      const me = useAuthStore.getState().user?.id;
      if (e.type === 'community:member_added') {
        void get().loadBootstrap();
      } else if (e.type === 'community:invite') {
        // staff "üye ekle" → hedefte onay modalı (davet kabul edilmeden
        // üyelik basılmaz). Chime: davetin geldiğini haber versin.
        const inv = e as unknown as { code: string; community_name: string; from_nick: string };
        get().setPendingInvite({ code: inv.code, communityName: inv.community_name, fromNick: inv.from_nick });
        playSound('invite');
        toast.info(t('toast.communityInvite', { name: inv.community_name, nick: inv.from_nick }));
      } else if (e.type === 'community:member_removed') {
        if (e.user_id === me) {
          dropCommunity(e.community_id as string);
        } else {
          void get().loadBootstrap();
        }
      } else if (e.type === 'community:deleted') {
        dropCommunity(e.community_id as string);
      } else if (e.type === 'channel:renamed') {
        renameChannelLocal(e.channel_id as string, e.name as string);
      } else if (e.type === 'channel:deleted') {
        dropChannelLocal(e.community_id as string, e.channel_id as string);
      } else if (e.type === 'friend_request:new') {
        // yeni arkadaşlık isteği — payload: { user: { id, nick } }
        playSound('friend');
        const from = (e as unknown as { user?: { nick?: string } }).user?.nick ?? '?';
        toast.info(t('toast.friendRequest', { nick: from }));
        void get().loadBootstrap();
      } else if (e.type==='auth:recovery_updated') {
        toast.info(e.ready_at ? 'Kurtarma ifadesi değişikliği bekliyor. '+new Date(Number(e.ready_at)).toLocaleString() : 'Kurtarma ifadesi değişti.');
      } else if (e.type === 'friend:new') {
        // kabul edildi — payload: { user: { id, nick } } (karşı taraf)
        playSound('friend');
        const nick = (e as unknown as { user?: { nick?: string } }).user?.nick ?? '?';
        toast.success(t('toast.friendAdded', { nick }));
        void get().loadBootstrap();
      } else if (
        e.type === 'channel:created' ||
        e.type === 'channel:rotated' ||
        e.type === 'community:renamed' ||
        e.type === 'community:avatar' ||
        e.type === 'community:roles_updated' ||
        e.type === 'join_request:new' ||
        e.type === 'community:join_password' ||
        e.type === 'friend:removed' ||
        e.type === 'identity:rotated' || e.type === 'dm:updated' ||
        e.type === 'dm:new' ||
        e.type === 'gdm:new' ||
        e.type === 'gdm:updated'
      ) {
        void get().loadBootstrap();
      } else if (e.type === 'presence:snapshot') {
        // aktiflik: register/arkadaşlık kabulü anlık görüntüsü — mevcut
        // haritayı komple değiştir (bayat true'lar birikmesin)
        const list = (e as unknown as { online?: string[] }).online ?? [];
        const next: Record<string, true> = {};
        for (const id of list) next[id] = true;
        set({ online: next });
      } else if (e.type === 'presence:update') {
        const p = e as unknown as { user_id: string; online: boolean };
        if (p.user_id === me) return;
        const next = { ...get().online };
        if (p.online) next[p.user_id] = true;
        else delete next[p.user_id];
        set({ online: next });
      } else if (e.type === 'stream_watch') {
        // yayın izleyici sinyali — aynı kanalın ses üyelerine sunucudan gelir;
        // haritayı güncelle, sayaç UI'ı (CANLI rozeti + StreamWindow) okur
        const d = e as unknown as { channel_id: string; streamer: string; watcher: string; on: boolean };
        set((s) => ({ streamWatchers: applyStreamWatch(s.streamWatchers, d) }));
      } else if (e.type === 'dh_update') {
        // self-update duyurusu (Faz 5c): Ed25519 doğrulaması + TOFU pin.
        // Faz 5d: imza REDDİ kırmızı güvenlik bandına bağlanır; malformed /
        // bilinmeyen gönderen sessizce düşer (çöp frame bandı spam'lemesin).
        const d = e as unknown as { channel_id: string; payload: string; from: string };
        const r = ingestDhUpdate(d.from, d.channel_id, d.payload, getSignKeys(d.from), { senderId: d.from });
        const band = bandFromIngest(r);
        if (band) useSecurityStore.getState().flagDhUpdateRejected(band, d.channel_id);
      } else if (e.type === 'keylog_head') {
        // Faz 6 — istemci-arası head gossip. Savunmacı ön kontrol
        // (sunucu da doğrular ama biz bağımsız kalırız). Kendi head'imiz
        // yoksa sessiz (kendi senkronumuzun sonucunu bekliyoruz).
        if (!isValidIncomingHead(e)) return;
        if (e.from === me) return; // kendi yayınımız — yankı yok
        const sec = useSecurityStore.getState();
        const myHead = sec.keylogHead;
        const action = classifyKeylogHead(myHead, e);
        if (action.kind === 'fork') {
          // A signature identifies the member, but cannot prove what the server sent.
          if (!verifyGossipSignature(e, getSignKeys(e.from))) return;
          showPeerReportOnce(e.from);
        }
        // Only independent verification of our own ledger can raise an alarm.
        if (action.kind === 'fork' || action.kind === 'sync') {
          const auth = useAuthStore.getState();
          if (auth.user && auth.publicKey) {
            void sec.runKeyLogCheck(auth.user.id, auth.publicKey, auth.signPublicKey);
          }
        }
      } else if (e.type === 'session:new') {
        const d = e as unknown as { label: string; time: number };
        toast.info(t('settings.sessions.new', { label: d.label, time: new Date(d.time).toLocaleString() }));
      } else if (e.type === 'device:qr_claimed' || e.type === 'device:qr_approved') {
        window.dispatchEvent(new CustomEvent(`pgv:${e.type.replace(':', '-')}`, { detail: e }));
      } else if (e.type === 'device:link_completed') {
        // Primary'a joinee'in başarıyla eklendiği bildirimi. Listeyi tazele.
        void get().loadBootstrap();
      } else if (e.type === 'device:revoked') {
        const d = e as unknown as { device_id: string };
        useDeviceStore.setState((s) => ({
          devices: s.devices.filter((dev) => dev.id !== d.device_id),
        }));
        const current = useAuthStore.getState().deviceId;
        if (current && b64(current) === d.device_id) useAuthStore.getState().expireSession();
      } else if (e.type === 'device:rekey_required') {
        const revoked = e as unknown as { device_id: string };
        const current = useAuthStore.getState().deviceId;
        // Server broadcasts to every session; only rotate when another device
        // was revoked. Staff owns channel rotation, other communities wait for
        // their owner/admin to take the next action.
        if (!current || b64(current) !== revoked.device_id) {
          void (async () => {
            try {
              await rekeyStaffTextChannels(get().communities, get().rekeyAffected);
              toast.info(t('settings.devices.rekeyDone'));
            } catch {
              toast.info(t('settings.devices.rekeyRequired'));
            }
          })();
        }
      }
    });
  },
}) });
