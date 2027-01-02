import { epochSignKeys } from '../lib/rotation';
import { addRenewal, mergeRenewals, withArrivals, openChatMessage, onChatEvent } from './chatStore';
import type { FileDraft } from '../lib/fileshare';
import { create } from 'zustand';
import { api, apiMultipart } from '../api/client';
import type { ChatMessage } from '../api/types';
import { useAppStore } from './appStore';
import { useAuthStore } from './authStore';
import { useSecurityStore } from './securityStore';
import { shouldHoldOfflineMessage } from '../lib/keyChange';
import { type PlainMessage, encryptText, nextSendIndex, DecryptError, type MsgScope } from '../crypto/message';
import { dhAnchor } from '../crypto/dhratchet';
import { buildFileBody, encryptFile, newFileSecret } from '../lib/fileshare';
import { dhParamsFor, dmAnchorIds } from './dhstep';
import { ReplayFilter } from '../lib/replay';
import { notifyIncomingMessage } from '../lib/notify';
import { applyRemote, toggleMine, withReactions, type Reaction } from '../lib/reactions';
import { resolveSignKeys } from '../lib/signkeys';
import { ttlSeconds } from './ttlStore';
import { waitMessageDelay } from './messageDelayStore';
import { serverMsg } from '../lib/serverMsg';
import { b64 } from '../crypto/bytes';
import { createMessageCapability, getMessageCapability } from '../lib/messageCapability';

// dm_/gdm_ ids never collide with chatStore's channel ids — separate filter is safe
const replays = new ReplayFilter();
// "daha eski mesajlar" uçuşta mı — çift tık aynı sayfayı iki kez basmasın
const loadingOlder = new Set<string>();

// kalıcı çözümleme başarısızları — bkz. chatStore'daki aynı adlı set
const deadRows = new Set<string>();
const pendingRaw = new Map<string, ChatMessage>();
const rowKey = (raw: ChatMessage): string => `${raw.channel_id}:${raw.key_version}:${raw.id}`;

// partiler arası event-loop yield'i — bkz. chatStore'daki aynı yardımcı
async function mapBatched<T, R>(items: T[], fn: (x: T) => R | Promise<R>, batch = 8): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i++) {
    out.push(await fn(items[i]!));
    if (i % batch === batch - 1 && i < items.length - 1) await new Promise<void>((r) => setTimeout(r, 0));
  }
  return out;
}

// dm channel ids are prefixed dm_/gdm_ — the kind picks endpoint + AAD scope
const kindOf = (channelId: string): MsgScope => (channelId.startsWith('gdm_') ? 'gdm' : 'dm');
const baseOf = (channelId: string): string => (kindOf(channelId) === 'gdm' ? '/gdms' : '/dms');

function keyFor(channelId: string): { version: number; key: Uint8Array } | null {
  return useAppStore.getState().currentDmKey(channelId);
}

export interface DmDisplayMessage {
  id: number;
  channelId: string;
  senderId: string;
  nick: string;
  sentAt: number;
  /** client-generated AAD binding (replay hardening); absent on legacy rows */
  clientId?: string;
  clientSentAt?: number;
  body: string | null;
  /** tombstone: deleted for everyone — body is always null */
  deleted?: boolean;
  /** kaybolan mesaj TTL'i (ms epoch); absent = kapalı — sunucu metadata'sı */
  expiresAt?: number | null;
  /** düzenlenme damgası (ms epoch); absent = hiç düzenlenmemiş — display
   *  katmanı decrypt sonrası taşır (edited_at sunucu metadata'sı) */
  editedAt?: number;
  /** reply target (same DM/GDM); nick = target sender's nick */
  replyTo?: { id: number; nick: string } | null;
  /** grouped reaction chips as served by history / kept live by reaction:update */
  reactions: Reaction[];
  sealedSender?: boolean;
  senderUnverified?: boolean;
  system?: boolean;
}

interface DmChatState {
  messages: Record<string, DmDisplayMessage[]>;
  hasMore: Record<string, boolean>;
  decrypting: Record<string, boolean>;
  sending: boolean;
  loadHistory: (dmId: string) => Promise<void>;
  loadOlder: (dmId: string) => Promise<void>;
  send: (dmId: string, body: string, replyTo?: number) => Promise<void>;
  /** dosya ekli mesaj: blob'u ayrı anahtarla şifrele + zarf gövdesini mevcut
   *  şifreleme yoluyla gönder (tek multipart POST) */
  sendWithFile: (
    dmId: string,
    file: FileDraft,
    replyTo?: number,
  ) => Promise<void>;
  /** kendi mesajını yeniden şifreleyip değiştirir — gönderen atfı korunur */
  editMessage: (dmId: string, messageId: number, body: string) => Promise<void>;
  /** optimistic own reaction toggle; server errors revert it */
  toggleReaction: (dmId: string, messageId: number, emoji: string, mine: boolean) => Promise<void>;
  addSystemLine: (dmId: string, body: string) => void;
  wire: () => () => void;
}

/** Paint the indicator before hydration and keep it visible through the worker batch. */
export async function runDecryptHydration<T>(
  setDecrypting: (value: boolean) => void,
  hydrate: () => Promise<T>,
): Promise<T> {
  setDecrypting(true);
  await new Promise((resolve) => setTimeout(resolve, 30));
  try {
    return await hydrate();
  } finally {
    setDecrypting(false);
  }
}

// reply/reactions metadata shared by every display shape
function metaOf(raw: ChatMessage): Pick<DmDisplayMessage, 'replyTo' | 'reactions'> {
  return {
    replyTo: raw.reply_to ? { id: raw.reply_to, nick: raw.reply_nick ?? '' } : null,
    reactions: (raw.reactions ?? []).map((r) => ({ ...r })),
  };
}

function senderCandidates(app: ReturnType<typeof useAppStore.getState>): string[] {
  const ids = new Set<string>();
  const me = useAuthStore.getState().user?.id;
  if (me) ids.add(me);
  for (const dm of app.dms) ids.add(dm.peer.id);
  for (const gdm of app.gdms) for (const member of gdm.members) ids.add(member.id);
  return [...ids];
}

function senderNick(app: ReturnType<typeof useAppStore.getState>, id: string): string {
  const me = useAuthStore.getState().user;
  if (me?.id === id) return me.nick;
  for (const dm of app.dms) if (dm.peer.id === id) return dm.peer.nick;
  for (const gdm of app.gdms) {
    const member = gdm.members.find((m) => m.id === id);
    if (member) return member.nick;
  }
  return id;
}

function toDisplay(raw: ChatMessage): DmDisplayMessage | Promise<DmDisplayMessage> {
  const meta = metaOf(raw);
  const expiry = { expiresAt: raw.expires_at ?? undefined };
  const edited = { editedAt: raw.edited_at ?? undefined };
  // önbellekte kalıcı-failure olarak bilinen satır: taramayı hiç başlatma
  if (deadRows.has(rowKey(raw))) {
    return {
      id: raw.id,
      channelId: raw.channel_id,
      senderId: raw.sender_id ?? '',
      nick: raw.nick ?? '',
      sentAt: raw.sent_at,
      clientId: raw.client_id ?? undefined,
      clientSentAt: raw.sent_at_client ?? undefined,
      body: null,
      ...expiry,
      ...edited,
      ...meta,
    };
  }
  // tombstone row: the server kept the placeholder and wiped the content
  if (raw.deleted) {
    pendingRaw.delete(rowKey(raw));
    return {
      id: raw.id,
      channelId: raw.channel_id,
      senderId: raw.sender_id ?? '',
      nick: raw.nick ?? '',
      sentAt: raw.sent_at,
      clientId: raw.client_id ?? undefined,
      clientSentAt: raw.sent_at_client ?? undefined,
      body: null,
      deleted: true,
      ...expiry,
      ...edited,
      ...meta,
    };
  }
  const kind = kindOf(raw.channel_id);
  const app = useAppStore.getState();
  const key = useAppStore.getState().dmChannelKeys[raw.channel_id]?.[raw.key_version];
  // recompute the AAD binding: decrypt only succeeds when the server kept
  // both columns intact — a forged/dropped binding renders the body unreadable
  const bind =
    raw.client_id != null && raw.sent_at_client != null
      ? { clientId: raw.client_id, clientSentAt: raw.sent_at_client }
      : undefined;
  if (!key) {
    pendingRaw.set(rowKey(raw), raw);
    return {
      id: raw.id,
      channelId: raw.channel_id,
      senderId: raw.sender_id ?? '',
      nick: raw.nick ?? '',
      sentAt: raw.sent_at,
      clientId: raw.client_id ?? undefined,
      clientSentAt: raw.sent_at_client ?? undefined,
      body: null,
      ...expiry,
      ...edited,
      ...meta,
    };
  }
  try {
    // v4 okuma yolu (dm + gdm): alıcı private'ı başlıktaki ephemeral public ile
    // DH çıktısını üretir (stateless türetim). dm'de (ben, peer) sorted çifti
    // anchor'ı belirler (Faz 5b hotfix v2) — taraflar aynı çifti türetir, kendi
    // mesajımız da açılabilir; gdm'de epok çapası (klasik 5c).
    let myPriv: Uint8Array | null = null;
    if (kind === 'dm') {
      // çift [ben, peer] — sender_id DEĞİL: kendi mesajımızda sender=ben,
      // [ben, ben] çifti gönderim çapasından farklı çıkar (5b hotfix v2).
      // Gönderim yolu aynı dmAnchorIds'i kullanır — iki taraf asla ayrışmaz.
      const sorted = dmAnchorIds(raw.channel_id);
      if (sorted) myPriv = dhAnchor('dm', key, sorted).privateKey;
    } else if (key) {
      myPriv = dhAnchor(kind, key).privateKey;
    }
    const result = openChatMessage(
      raw.channel_id,
      raw.key_version,
      key,
      raw.nonce,
      raw.ciphertext,
      kind,
      bind,
      raw.sender_id ?? undefined,
      // Sealed satırda (sender yok) imza YOKTUR: sigCtx'i {signPublicKey:null,
      // sentAt} objesiyle geçmek DH branch'in imza-alt-döngüsünde "imza
      // zorunlu ama anahtar yok" THROW'una düşer ve sealed v6 DM'leri kalıcı
      // okunamaz yapar (2026-12-27 masaüstü/web bulgusu). İmzasız = undefined.
      raw.sender_id
        ? { signPublicKey: epochSignKeys(resolveSignKeys(raw.sender_id, useAuthStore.getState().user?.id, useAuthStore.getState().signPublicKey), raw.channel_id, raw.key_version), sentAt: raw.sent_at }
        : undefined,
      myPriv ? { myPriv } : undefined,
      senderCandidates(app),
      (candidateId: string) => epochSignKeys(resolveSignKeys(candidateId, useAuthStore.getState().user?.id, useAuthStore.getState().signPublicKey), raw.channel_id, raw.key_version),
    );
    return result instanceof Promise ? result.then(success, failure) : success(result);
  } catch (error) {
    return failure(error);
  }
  function success(opened: PlainMessage): DmDisplayMessage {
    pendingRaw.delete(rowKey(raw));
    const resolvedSender = raw.sender_id ?? opened.sender_id ?? '';
    return {
      id: raw.id,
      channelId: raw.channel_id,
      senderId: resolvedSender,
      nick: raw.nick ?? (opened.sender_id ? senderNick(app, opened.sender_id) : ''),
      sentAt: raw.sent_at,
      clientId: raw.client_id ?? undefined,
      clientSentAt: raw.sent_at_client ?? undefined,
      body: opened.body,
      sealedSender: opened.sender_id != null,
      senderUnverified: opened.sender_unverified,
      ...expiry,
      ...edited,
      ...meta,
      ...(raw.reply_to ? { replyTo: { id: raw.reply_to, nick: opened.reply_sender_id ? senderNick(app, opened.reply_sender_id) : raw.reply_nick ?? '' } } : {}),
    };
  }
  function failure(err: unknown): DmDisplayMessage {
    if (err instanceof DecryptError && err.permanent) {
      deadRows.add(rowKey(raw));
      pendingRaw.delete(rowKey(raw));
    } else if (err instanceof DecryptError) {
      pendingRaw.set(rowKey(raw), raw);
    }
    return {
      id: raw.id,
      channelId: raw.channel_id,
      senderId: raw.sender_id ?? '',
      nick: raw.nick ?? '',
      sentAt: raw.sent_at,
      clientId: raw.client_id ?? undefined,
      clientSentAt: raw.sent_at_client ?? undefined,
      body: null,
      ...expiry,
      ...edited,
      ...meta,
    };
  }
}

// Yalnız hâlâ ekranda bekleyen satırları aç; WS bildirimi ve replay filtresi tekrar çalışmaz.
export function redecryptPending(channelId?: string): void {
  if (!pendingRaw.size) return;
  const { messages, decrypting } = useDmChatStore.getState();
  const { dmChannelKeys } = useAppStore.getState();
  const indexes = new Map<string, Map<number, number>>();
  const updates: typeof messages = {};
  for (const [key, raw] of pendingRaw) {
    const id = raw.channel_id;
    if (channelId && id !== channelId) continue;
    const list = messages[id] ?? [];
    let positions = indexes.get(id);
    if (!positions) {
      positions = new Map(list.map((m, i) => [m.id, i]));
      indexes.set(id, positions);
    }
    const index = positions.get(raw.id);
    if (index === undefined) {
      // mapBatched henüz satırı store'a yazmamış olabilir.
      if (!decrypting[id] && !loadingOlder.has(id)) pendingRaw.delete(key);
      continue;
    }
    const current = list[index]!;
    if (current.deleted || current.body !== null || current.clientId !== (raw.client_id ?? undefined)) {
      pendingRaw.delete(key);
      continue;
    }
    if (!dmChannelKeys[id]?.[raw.key_version]) continue;
    const opened = toDisplay(raw);
    if (opened instanceof Promise) {
      void opened.then(display => {
        if (display.body === null) return;
        useDmChatStore.setState(state => {
          const latest = state.messages[id];
          const position = latest?.findIndex(row => row.id === raw.id) ?? -1;
          const row = latest?.[position];
          if (!row || row.deleted || row.body !== null || row.clientId !== current.clientId) return state;
          const next = [...latest!];
          next[position] = { ...display, reactions: row.reactions };
          return { messages: { ...state.messages, [id]: next } };
        });
      });
      continue;
    }
    if (opened.body === null) continue;
    const next = (updates[id] ??= [...list]);
    next[index] = { ...opened, reactions: current.reactions };
  }
  if (Object.keys(updates).length) useDmChatStore.setState({ messages: { ...messages, ...updates } });
}

const insertSorted = (list: DmDisplayMessage[], m: DmDisplayMessage): DmDisplayMessage[] => {
  if (list.some((x) => x.id === m.id)) return list;
  if (list.length === 0 || m.id > (list[list.length - 1]!.id)) return [...list, m];
  const next = [...list, m];
  next.sort((a, b) => a.sentAt - b.sentAt || a.id - b.id);
  return next;
};

// tombstone push: keep the row (UI renders "silindi"), drop the body.
// caller guarantees the channel list is loaded.
const markDeleted = (list: DmDisplayMessage[], id: number): DmDisplayMessage[] =>
  list.map((m) => (m.id === id ? { ...m, body: null, deleted: true } : m));

// düzenleme yansıması: satır yerinde kalır, gövde + damga güncellenir.
// WS olayı da aynı veriyi taşır — ikisi de idempotent.
const markEdited = (list: DmDisplayMessage[], id: number, body: string, editedAt: number): DmDisplayMessage[] =>
  list.map((m) => (m.id === id ? { ...m, body, editedAt } : m));

export const useDmChatStore = create<DmChatState>((set, get) => ({
  messages: {},
  hasMore: {},
  decrypting: {},
  sending: false,
  addSystemLine: (dmId, body) => set((s) => ({
    messages: { ...s.messages, [dmId]: addRenewal(dmId, body, s.messages[dmId] ?? []) },
  })),

  loadHistory: async (dmId) => {
    const known = new Set((get().messages[dmId] ?? []).map((m) => m.id));
    await runDecryptHydration(
      (value) => set((s) => ({ decrypting: { ...s.decrypting, [dmId]: value } })),
      async () => {
        const res = await api<{ messages: ChatMessage[]; has_more: boolean }>(`${baseOf(dmId)}/${dmId}/messages?limit=50`);
        // full reload replaces the list — rebuild the replay set so re-served
        // history is not flagged as injected duplicates
        replays.reset(dmId);
        const filtered = res.messages.filter((m) => !(m.client_id && replays.check(dmId, m.client_id)));
        const keys = useAppStore.getState().dmChannelKeys;
        const display = await mapBatched(filtered, toDisplay);
        set((s) => ({
          messages: {
            ...s.messages,
            [dmId]: mergeRenewals(dmId, withArrivals(display, s.messages[dmId] ?? [], known), s.messages[dmId] ?? []),
          },
          hasMore: { ...s.hasMore, [dmId]: res.has_more },
        }));
        if (keys !== useAppStore.getState().dmChannelKeys) redecryptPending(dmId);
      },
    );
  },

  loadOlder: async (dmId) => {
    if (loadingOlder.has(dmId)) return;
    const list = get().messages[dmId] ?? [];
    const oldest = list.find((m) => !m.system)?.id;
    if (!oldest) return;
    loadingOlder.add(dmId);
    try {
      const res = await api<{ messages: ChatMessage[]; has_more: boolean }>(
        `${baseOf(dmId)}/${dmId}/messages?before=${oldest}&limit=50`,
      );
      const filtered = res.messages.filter((m) => !(m.client_id && replays.check(dmId, m.client_id)));
      const keys = useAppStore.getState().dmChannelKeys;
      const older = await mapBatched(filtered, toDisplay);
      set((s) => ({
        messages: {
          ...s.messages,
          [dmId]: [...older, ...(s.messages[dmId] ?? [])].sort((a, b) => a.sentAt - b.sentAt),
        },
        hasMore: { ...s.hasMore, [dmId]: res.has_more },
      }));
      if (keys !== useAppStore.getState().dmChannelKeys) redecryptPending(dmId);
    } finally {
      loadingOlder.delete(dmId);
    }
  },

  send: async (dmId, body, replyTo) => {
    const peerId = useAppStore.getState().dms.find((dm) => dm.id === dmId)?.peer.id;
    if (peerId && shouldHoldOfflineMessage(peerId, new Set(Object.keys(useSecurityStore.getState().identityChanges)))) {
      throw new Error('verified identity changed — verification required');
    }
    await waitMessageDelay();
    let keyInfo = keyFor(dmId);
    if (!keyInfo) {
      // refetch bootstrap (peer may have opened/rekeyed first) then retry once
      await useAppStore.getState().loadBootstrap();
      keyInfo = keyFor(dmId);
      if (!keyInfo) throw new Error(serverMsg('DM anahtarı yok'));
    }
    const senderId = useAuthStore.getState().user?.id;
    if (!senderId) throw new Error(serverMsg('oturum yok'));
    // gönderen atfı: imza anahtarı yoksa üretip yayınla (eski hesap ilk mesajda)
    let signPrivateKey = useAuthStore.getState().signPrivateKey;
    if (!signPrivateKey) {
      await useAuthStore.getState().ensureSignIdentity();
      signPrivateKey = useAuthStore.getState().signPrivateKey;
    }
    if (!signPrivateKey) throw new Error(serverMsg('imza anahtarı yok'));
    // replay hardening: client id rides the AAD and the body as one logical message
    const clientId = crypto.randomUUID();
    const capability = createMessageCapability(clientId);
    const clientSentAt = Date.now();
    const replySenderId = replyTo ? get().messages[dmId]?.find((m) => m.id === replyTo)?.senderId : undefined;
    const ttl = ttlSeconds(dmId);
    // ratchet index'i per (channel, key_version) sayaçtan tüketilir; v4 DH adımı
    // kararı bu index üzerinden verilir (step_base = adımın ilk index'i)
    const index = nextSendIndex(dmId, keyInfo.version);
    const dh = await dhParamsFor(dmId, kindOf(dmId), keyInfo.version, keyInfo.key, index);
    const enc = encryptText(dmId, keyInfo.version, keyInfo.key, body, kindOf(dmId), { clientId, clientSentAt }, false, {
      senderId,
      index,
    }, { signPrivateKey }, dh, { deviceId: useAuthStore.getState().deviceId ? b64(useAuthStore.getState().deviceId!) : 'primary', replySenderId });
    set({ sending: true });
    try {
      await api(`${baseOf(dmId)}/${dmId}/messages`, {
        method: 'POST',
        body: {
          key_version: keyInfo.version,
          ...enc,
          client_id: clientId,
          sent_at_client: clientSentAt,
          capability,
          // kaybolan mesajlar: seçili TTL varsa expires_at body'ye eklenir
          // (AAD dışı sunucu metadata'sı)
          ...(ttl > 0 ? { expires_at: Date.now() + ttl * 1000 } : {}),
          ...(replyTo ? { reply_to: replyTo } : {}),
        },
      });
      await useAppStore.getState().recordPqMessage(dmId);
    } finally {
      set({ sending: false });
    }
  },

  // dosya ekli gönderim — send() ile birebir aynı anahtar/imza/ratchet yolu;
  // farklar: gövde = file zarfı (marker'lı), POST = multipart (dm/gdm ucu
  // kindOf ile seçilir). Dosya anahtarı gövdenin içinde gider.
  sendWithFile: async (dmId, file, replyTo) => {
    const peerId = useAppStore.getState().dms.find((dm) => dm.id === dmId)?.peer.id;
    if (peerId && shouldHoldOfflineMessage(peerId, new Set(Object.keys(useSecurityStore.getState().identityChanges)))) {
      throw new Error('verified identity changed — verification required');
    }
    await waitMessageDelay();
    let keyInfo = keyFor(dmId);
    if (!keyInfo) {
      await useAppStore.getState().loadBootstrap();
      keyInfo = keyFor(dmId);
      if (!keyInfo) throw new Error(serverMsg('DM anahtarı yok'));
    }
    const senderId = useAuthStore.getState().user?.id;
    if (!senderId) throw new Error(serverMsg('oturum yok'));
    let signPrivateKey = useAuthStore.getState().signPrivateKey;
    if (!signPrivateKey) {
      await useAuthStore.getState().ensureSignIdentity();
      signPrivateKey = useAuthStore.getState().signPrivateKey;
    }
    if (!signPrivateKey) throw new Error(serverMsg('imza anahtarı yok'));
    // dosya kendi sırrıyla şifrelenir; zarf gövdesi send() gövdesi yerine konur
    const secret = newFileSecret();
    const blob = encryptFile(secret.id, secret.key, file.bytes);
    const body = buildFileBody(
      { id: secret.id, name: file.name, mime: file.mime, size: file.bytes.length, note: file.note },
      secret.keyB64,
    );
    const clientId = crypto.randomUUID();
    const capability = createMessageCapability(clientId);
    const clientSentAt = Date.now();
    const replySenderId = replyTo ? get().messages[dmId]?.find((m) => m.id === replyTo)?.senderId : undefined;
    const ttl = ttlSeconds(dmId);
    const index = nextSendIndex(dmId, keyInfo.version);
    const dh = await dhParamsFor(dmId, kindOf(dmId), keyInfo.version, keyInfo.key, index);
    const enc = encryptText(dmId, keyInfo.version, keyInfo.key, body, kindOf(dmId), { clientId, clientSentAt }, false, {
      senderId,
      index,
    }, { signPrivateKey }, dh, { deviceId: useAuthStore.getState().deviceId ? b64(useAuthStore.getState().deviceId!) : 'primary', replySenderId });
    set({ sending: true });
    try {
      await apiMultipart(`${baseOf(dmId)}/${dmId}/messages`, {
        key_version: keyInfo.version,
        nonce: enc.nonce,
        ciphertext: enc.ciphertext,
        client_id: clientId,
        sent_at_client: clientSentAt,
        ...(ttl > 0 ? { expires_at: Date.now() + ttl * 1000 } : {}),
        ...(replyTo ? { reply_to: replyTo } : {}),
        attachment_id: secret.id,
      }, { name: 'blob', bytes: blob });
      await useAppStore.getState().recordPqMessage(dmId);
    } finally {
      set({ sending: false });
    }
  },

  // düzenleme: gövdeyi mevcut şifreleme yoluyla yeniden şifrele + imzala,
  // PATCH ile aynı satırı değiştir. Kripto yolu send() ile birebir aynı —
  // yalnızca yeni bir clientId bağlanır (düzenlenmiş blob eski AAD ile açılamaz)
  editMessage: async (dmId, messageId, body) => {
    let keyInfo = keyFor(dmId);
    if (!keyInfo) {
      // bootstrap tazele (peer önce açmış/yeniden anahtarlamış olabilir)
      await useAppStore.getState().loadBootstrap();
      keyInfo = keyFor(dmId);
      if (!keyInfo) throw new Error(serverMsg('DM anahtarı yok'));
    }
    const senderId = useAuthStore.getState().user?.id;
    if (!senderId) throw new Error(serverMsg('oturum yok'));
    let signPrivateKey = useAuthStore.getState().signPrivateKey;
    if (!signPrivateKey) {
      await useAuthStore.getState().ensureSignIdentity();
      signPrivateKey = useAuthStore.getState().signPrivateKey;
    }
    if (!signPrivateKey) throw new Error(serverMsg('imza anahtarı yok'));
    // her düzenleme mantıksal yeni payload: taze bağ (replay filtresi + AAD)
    const clientId = crypto.randomUUID();
    const original = get().messages[dmId]?.find((m) => m.id === messageId);
    const capability = original?.sealedSender ? getMessageCapability(original.clientId) : null;
    const clientSentAt = Date.now();
    const index = nextSendIndex(dmId, keyInfo.version);
    const dh = await dhParamsFor(dmId, kindOf(dmId), keyInfo.version, keyInfo.key, index);
    const enc = encryptText(dmId, keyInfo.version, keyInfo.key, body, kindOf(dmId), { clientId, clientSentAt }, false, {
      senderId,
      index,
    }, { signPrivateKey }, dh, { deviceId: useAuthStore.getState().deviceId ? b64(useAuthStore.getState().deviceId!) : 'primary' });
    set({ sending: true });
    try {
      const res = await api<{ edited_at: number }>(`/messages/${kindOf(dmId)}/${dmId}/${messageId}`, {
        method: 'PATCH',
        body: {
          key_version: keyInfo.version,
          ...enc,
          client_id: clientId,
          sent_at_client: clientSentAt,
          capability,
        },
      });
      // anında yerel yansıma — WS olayı aynı veriyi idempotent taşır
      set((s) => ({
        messages: {
          ...s.messages,
          [dmId]: markEdited(s.messages[dmId] ?? [], messageId, body, res.edited_at),
        },
      }));
    } finally {
      set({ sending: false });
    }
  },

  // optimistic own toggle; a server rejection (rate limit, rights) reverts it
  toggleReaction: async (dmId, messageId, emoji, mine) => {
    const list = get().messages[dmId];
    if (!list?.some((m) => m.id === messageId)) return;
    const reactionsOf = (l: DmDisplayMessage[]): Reaction[] =>
      l.find((m) => m.id === messageId)?.reactions ?? [];
    set((s) => ({
      messages: {
        ...s.messages,
        [dmId]: withReactions(s.messages[dmId] ?? [], messageId, toggleMine(reactionsOf(s.messages[dmId] ?? []), emoji)),
      },
    }));
    try {
      if (mine) {
        await api(`${baseOf(dmId)}/${dmId}/messages/${messageId}/reactions?emoji=${encodeURIComponent(emoji)}`, {
          method: 'DELETE',
        });
      } else {
        await api(`${baseOf(dmId)}/${dmId}/messages/${messageId}/reactions`, { method: 'POST', body: { emoji } });
      }
    } catch {
      // rare (rate limit, rights) — double-toggle is an involution: restores
      set((s) => ({
        messages: {
          ...s.messages,
          [dmId]: withReactions(
            s.messages[dmId] ?? [],
            messageId,
            toggleMine(reactionsOf(s.messages[dmId] ?? []), emoji),
          ),
        },
      }));
    }
  },

  wire: () => {
    const onMsg = async (raw: ChatMessage): Promise<void> => {
      // replayed ciphertext arrives as a fresh row id with a seen client id — drop it
      if (raw.client_id && replays.check(raw.channel_id, raw.client_id)) return;
      const result = toDisplay(raw);
      const display = result instanceof Promise ? await result : result;
      set((s) => ({
        messages: { ...s.messages, [raw.channel_id]: insertSorted(s.messages[raw.channel_id] ?? [], display) },
      }));
      // notification for background DMs (never for own messages sent from another tab).
      // Sekme arkadayken açık sohbet "okundu" sayılmamalı — habersiz kalma:
      // gizli sekmede aktif kanala gelen mesaj da bildirir.
      const app = useAppStore.getState();
      const activeVisible =
        app.activeDmId === raw.channel_id && document.visibilityState === 'visible';
      if (!activeVisible && display.senderId !== useAuthStore.getState().user?.id) {
        const title =
          app.dms.find((d) => d.id === raw.channel_id)?.peer.nick ??
          app.gdms.find((g) => g.id === raw.channel_id)?.name ??
          serverMsg('özel mesaj');
        // mention flag: decrypted body names us (case-insensitive) — louder chime
        const myNick = useAuthStore.getState().user?.nick;
        const mention =
          !!myNick && display.body !== null && display.body.toLowerCase().includes(myNick.toLowerCase());
        notifyIncomingMessage({ channelId: raw.channel_id, title, nick: display.nick, mention });
      }
    };
    // unsub döndürür — Shell remount'ta handler katlanmasın
    return onChatEvent(async (e) => {
      const me = useAuthStore.getState().user?.id;
      if (e.type === 'dm:message') return onMsg(e.message as ChatMessage);
      else if (e.type === 'gdm:message') return onMsg(e.message as ChatMessage);
      // düzenlenen mesaj: tam satır gelir — çöz, yerelde değiştir. Tepkiler
      // yerel kalır ("me" bayrağı alıcıya özgü, olay taşımaz); tekrar enjeksiyon
      // yeni client_id üzerinden replay filtresine düşer
      else if (e.type === 'message:edited') {
        const ed = e as unknown as { channel_id: string; message: ChatMessage };
        if (!ed.channel_id.startsWith('dm_') && !ed.channel_id.startsWith('gdm_')) return;
        const raw = ed.message;
        if (raw.client_id && replays.check(raw.channel_id, raw.client_id)) return;
        const result = toDisplay(raw);
        const display = result instanceof Promise ? await result : result;
        set((s) => {
          const cur = s.messages[raw.channel_id];
          if (!cur) return s; // sohbet yüklü değil — history çekimi güncelini getirir
          const idx = cur.findIndex((m) => m.id === raw.id);
          if (idx === -1) return s;
          const next = [...cur];
          next[idx] = { ...display, reactions: cur[idx]!.reactions };
          return { messages: { ...s.messages, [raw.channel_id]: next } };
        });
      }
      // live reaction chips from others (own toggles applied optimistically)
      else if (e.type === 'reaction:update') {
        const ru = e as unknown as {
          scope: string;
          channel_id: string;
          message_id: number;
          emoji: string;
          action: 'add' | 'remove';
          user_id: string;
        };
        if (ru.scope !== 'dm' && ru.scope !== 'gdm') return;
        if (ru.user_id === me) return; // own toggle: optimistic already applied
        set((s) => {
          const cur = s.messages[ru.channel_id];
          if (!cur) return s;
          return {
            messages: {
              ...s.messages,
              [ru.channel_id]: withReactions(
                cur,
                ru.message_id,
                applyRemote(cur.find((m) => m.id === ru.message_id)?.reactions ?? [], ru.emoji, ru.action),
              ),
            },
          };
        });
      }
      // community-channel ids belong to chatStore (its wire handles those)
      else if (e.type === 'message:deleted') {
        const d = e as unknown as { channel_id: string; id: number };
        if (!d.channel_id.startsWith('dm_') && !d.channel_id.startsWith('gdm_')) return;
        set((s) => {
          const cur = s.messages[d.channel_id];
          if (!cur) return s; // channel not loaded — history fetch shows the tombstone
          return { messages: { ...s.messages, [d.channel_id]: markDeleted(cur, d.id) } };
        });
      }
    });
  },
}));
