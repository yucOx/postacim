import { epochSignKeys } from '../lib/rotation';
import type { FileDraft } from '../lib/fileshare';
import { create } from 'zustand';
import { api, apiMultipart, ApiError } from '../api/client';
import type { ChatMessage } from '../api/types';
import { useAppStore } from './appStore';
import { useAuthStore } from './authStore';
import { decryptInWorker, type PlainMessage, decryptText, encryptText, nextSendIndex, DecryptError } from '../crypto/message';
import { dhAnchor } from '../crypto/dhratchet';
import { buildFileBody, encryptFile, newFileSecret } from '../lib/fileshare';
import { dhParamsFor } from './dhstep';
import { ReplayFilter } from '../lib/replay';
import { notifyIncomingMessage } from '../lib/notify';
import { applyRemote, toggleMine, withReactions, type Reaction } from '../lib/reactions';
import { refreshSignKeys, resolveSignKeys } from '../lib/signkeys';
import { ttlSeconds } from './ttlStore';
import { waitMessageDelay } from './messageDelayStore';
import { onServerEvent, type ServerEvent } from '../ws/socket';
import { serverMsg } from '../lib/serverMsg';
import { b64 } from '../crypto/bytes';
import { createMessageCapability, getMessageCapability } from '../lib/messageCapability';

// Some hosts expose window without Web Workers. Share one worker whenever available.
export function openChatMessage(...args: Parameters<typeof decryptText>) {
  if (typeof Worker !== 'function') return decryptText(...args);
  return decryptInWorker(() => new Worker(new URL('../crypto/message.worker.ts', import.meta.url), { type: 'module' }), ...args);
}

// Preserve socket order across worker responses so a later delete or edit
// cannot be overtaken by an earlier decryption.
export function onChatEvent(handle: (event: ServerEvent) => Promise<void>) {
  if (typeof Worker !== 'function') return onServerEvent(handle);
  let active = true;
  let queue = Promise.resolve();
  const unsubscribe = onServerEvent(event => {
    queue = queue.then(() => active ? handle(event) : undefined).catch(() => {
      // Skip the failed event so later events still run in order.
    });
  });
  return () => { active = false; unsubscribe(); };
}

// server replay sightings for this session; channel ids never collide with dmChatStore's
const replays = new ReplayFilter();
// "daha eski mesajlar" uçuşta mı — çift tık aynı sayfayı iki kez basmasın
const loadingOlder = new Set<string>();

// kalıcı çözümleme başarısızları (çapa öncesi v4 satırlar, bozuk kayıtlar):
// Anahtar satır bazlı: mesaj içeriği değişmez, sonuç da değişmez.
const deadRows = new Set<string>();
const rowKey = (raw: ChatMessage): string => `${raw.channel_id}:${raw.key_version}:${raw.id}`;

// tek seferde 50 satır çözümlemek ana thread'i saniyelerce blokluyordu;
// partiler arası event-loop yield'i tarayıcıya nefes aldırır
async function mapBatched<T, R>(items: T[], fn: (x: T) => R | Promise<R>, batch = 8): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i++) {
    out.push(await fn(items[i]!));
    if (i % batch === batch - 1 && i < items.length - 1) await new Promise<void>((r) => setTimeout(r, 0));
  }
  return out;
}

export interface DisplayMessage {
  id: number;
  channelId: string;
  senderId: string;
  nick: string;
  sentAt: number;
  /** client-generated AAD binding (replay hardening); absent on legacy rows */
  clientId?: string;
  clientSentAt?: number;
  /** null = ciphertext we cannot decrypt (missing epoch key) */
  body: string | null;
  /** tombstone: deleted for everyone — body is always null */
  deleted?: boolean;
  /** kaybolan mesaj TTL'i (ms epoch); absent = kapalı — sunucu metadata'sı */
  expiresAt?: number | null;
  /** düzenlenme damgası (ms epoch); absent = hiç düzenlenmemiş — display
   *  katmanı decrypt sonrası taşır (edited_at sunucu metadata'sı) */
  editedAt?: number;
  /** reply target in the same channel; nick = target sender's nick */
  replyTo?: { id: number; nick: string } | null;
  /** grouped reaction chips as served by history / kept live by reaction:update */
  reactions: Reaction[];
  sealedSender?: boolean;
  senderUnverified?: boolean;
  system?: boolean;
  renewalOwner?: string;
}

export function lastRealMessageId(messages: readonly Pick<DisplayMessage, 'id' | 'system'>[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (!message.system && message.id > 0) return message.id;
  }
  return 0;
}

interface ChatState {
  messages: Record<string, DisplayMessage[]>;
  hasMore: Record<string, boolean>;
  sending: boolean;
  /** message id -> arrival time (own messages only); drives the fresh-postmark stamp */
  sealAt: Record<number, number>;
  addSystemLine: (channelId: string, body: string) => void;
  loadHistory: (channelId: string) => Promise<void>;
  loadOlder: (channelId: string) => Promise<void>;
  send: (channelId: string, body: string, replyTo?: number) => Promise<void>;
  /** dosya ekli mesaj: blob'u ayrı anahtarla şifrele + zarf gövdesini mevcut
   *  şifreleme yoluyla gönder (tek multipart POST) */
  sendWithFile: (
    channelId: string,
    file: FileDraft,
    replyTo?: number,
  ) => Promise<void>;
  /** kendi mesajını yeniden şifreleyip değiştirir — gönderen atfı korunur */
  editMessage: (channelId: string, messageId: number, body: string) => Promise<void>;
  /** optimistic own reaction toggle; server errors revert it */
  toggleReaction: (channelId: string, messageId: number, emoji: string, mine: boolean) => Promise<void>;
  wire: () => () => void;
}

// reply/reactions metadata shared by every display shape
function metaOf(raw: ChatMessage): Pick<DisplayMessage, 'replyTo' | 'reactions'> {
  return {
    replyTo: raw.reply_to ? { id: raw.reply_to, nick: raw.reply_nick ?? '' } : null,
    reactions: (raw.reactions ?? []).map((r) => ({ ...r })),
  };
}

function senderCandidates(app: ReturnType<typeof useAppStore.getState>): string[] {
  const ids = new Set<string>(Object.keys(app.publicKeys));
  for (const community of app.communities) for (const member of community.members) ids.add(member.id);
  const me = useAuthStore.getState().user?.id;
  if (me) ids.add(me);
  return [...ids];
}

function senderNick(app: ReturnType<typeof useAppStore.getState>, id: string): string {
  const me = useAuthStore.getState().user;
  if (me?.id === id) return me.nick;
  for (const community of app.communities) {
    const member = community.members.find((m) => m.id === id);
    if (member) return member.nick;
  }
  return id;
}

function toDisplay(raw: ChatMessage): DisplayMessage | Promise<DisplayMessage> {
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
  const app = useAppStore.getState();
  const key = app.channelKeys[raw.channel_id]?.[raw.key_version];
  // recompute the AAD binding: decrypt only succeeds when the server kept
  // both columns intact — a forged/dropped binding renders the body unreadable
  const bind =
    raw.client_id != null && raw.sent_at_client != null
      ? { clientId: raw.client_id, clientSentAt: raw.sent_at_client }
      : undefined;
  if (!key)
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
  try {
    const result = openChatMessage(
        raw.channel_id,
        raw.key_version,
        key,
        raw.nonce,
        raw.ciphertext,
        'ch',
        bind,
        raw.sender_id ?? undefined,
        // gönderen atfı: imza doğrulama + cutover bağlamı. Kendi mesajımız için
        // RAM'deki public yetiyor (KDF/password korumalı) — keytransparency
        // sync beklenmeden decode başarır; başkaları için defter kullanılır.
        { signPublicKey: epochSignKeys(resolveSignKeys(raw.sender_id ?? '', useAuthStore.getState().user?.id, useAuthStore.getState().signPublicKey), raw.channel_id, raw.key_version), sentAt: raw.sent_at },
        // v4 okuma yolu: epok çapası private (row'un kendi epok anahtarından)
        { myPriv: dhAnchor('ch', key).privateKey },
        senderCandidates(app),
      );
    return result instanceof Promise ? result.then(success, failure) : success(result);
  } catch (error) {
    return failure(error);
  }
  function success(opened: PlainMessage): DisplayMessage {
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
  function failure(err: unknown): DisplayMessage {
    if (err instanceof DecryptError && err.permanent) deadRows.add(rowKey(raw));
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

// Persist only local renewal events. Never serialize decrypted chat history.
type Renewal = Pick<DisplayMessage, 'id' | 'sentAt' | 'body'>;

function renewalKey(channelId: string, account?: string) {
  return account ? `postacim.renewals.v1:${account}:${channelId}` : null;
}

function renewalLines(channelId: string, current: DisplayMessage[]) {
  const renewalOwner = useAuthStore.getState().user?.id;
  const key = renewalKey(channelId, renewalOwner);
  const lines = new Map<number, DisplayMessage>();
  if (key) {
    try {
      const stored: Renewal[] = JSON.parse(localStorage.getItem(key) ?? '[]');
      for (const { id, sentAt, body } of stored) {
        if (!Number.isSafeInteger(id) || id >= 0 || !Number.isFinite(sentAt) || typeof body !== 'string') continue;
        lines.set(id, { id, channelId, renewalOwner, senderId: '', nick: '', sentAt, body, reactions: [], system: true });
      }
    } catch { /* blocked or malformed storage: retain in-memory lines */ }
  }
  for (const line of current) if (line.system && line.renewalOwner === renewalOwner) lines.set(line.id, line);
  return [...lines.values()];
}

export function mergeRenewals(channelId: string, history: DisplayMessage[], current: DisplayMessage[]) {
  const lines = renewalLines(channelId, current);
  return lines.length ? [...history, ...lines].sort((a, b) => a.sentAt - b.sentAt) : history;
}

/** Rows the socket delivered while a history page was fetched and decrypted.
 *  They are not in that page, so replacing the list would drop them. */
export function withArrivals<T extends { id: number; system?: boolean }>(page: T[], current: T[], known: ReadonlySet<number>): T[] {
  const inPage = new Set(page.map((m) => m.id));
  const arrived = current.filter((m) => !m.system && !known.has(m.id) && !inPage.has(m.id));
  return arrived.length ? [...page, ...arrived].sort((a, b) => a.id - b.id) : page;
}

export function addRenewal(channelId: string, body: string, current: DisplayMessage[]) {
  const lines = renewalLines(channelId, current);
  const renewalOwner = useAuthStore.getState().user?.id;
  const sentAt = Date.now();
  const id = lines.reduce((next, line) => Math.min(next, line.id - 1), -sentAt);
  const line = { id, channelId, renewalOwner, senderId: '', nick: '', sentAt, body, reactions: [], system: true };
  const key = renewalKey(channelId, renewalOwner);
  if (key) {
    try {
      localStorage.setItem(key, JSON.stringify([...lines, line].map(({ id, sentAt, body }) => ({ id, sentAt, body }))));
    } catch { /* quota or private browsing: retain in memory */ }
  }
  return [...current, line];
}

const insertSorted = (list: DisplayMessage[], m: DisplayMessage): DisplayMessage[] => {
  if (list.some((x) => x.id === m.id)) return list;
  if (list.length === 0 || m.id > (list[list.length - 1]!.id)) return [...list, m];
  const next = [...list, m];
  next.sort((a, b) => a.sentAt - b.sentAt || a.id - b.id);
  return next;
};

// tombstone push: keep the row (UI renders "silindi"), drop the body.
// caller guarantees the channel list is loaded.
const markDeleted = (list: DisplayMessage[], id: number): DisplayMessage[] =>
  list.map((m) => (m.id === id ? { ...m, body: null, deleted: true } : m));

// düzenleme yansıması: satır yerinde kalır, gövde + damga güncellenir.
// WS olayı da aynı veriyi taşır — ikisi de idempotent.
const markEdited = (list: DisplayMessage[], id: number, body: string, editedAt: number): DisplayMessage[] =>
  list.map((m) => (m.id === id ? { ...m, body, editedAt } : m));

export const useChatStore = create<ChatState>((set, get) => ({
  messages: {},
  hasMore: {},
  sending: false,
  sealAt: {},
  addSystemLine: (channelId, body) => set((s) => ({
    messages: { ...s.messages, [channelId]: addRenewal(channelId, body, s.messages[channelId] ?? []) },
  })),

  loadHistory: async (channelId) => {
    const known = new Set((get().messages[channelId] ?? []).map((m) => m.id));
    const res = await api<{ messages: ChatMessage[]; has_more: boolean }>(
      `/channels/${channelId}/messages?limit=50`,
    );
    // full reload replaces the list — rebuild the replay set so re-served
    // history is not flagged as injected duplicates
    replays.reset(channelId);
    const filtered = res.messages.filter((m) => !(m.client_id && replays.check(channelId, m.client_id)));
    const display = await mapBatched(filtered, toDisplay);
    set((s) => ({
      messages: {
        ...s.messages,
        [channelId]: mergeRenewals(channelId, withArrivals(display, s.messages[channelId] ?? [], known), s.messages[channelId] ?? []),
      },
      hasMore: { ...s.hasMore, [channelId]: res.has_more },
    }));
  },

  loadOlder: async (channelId) => {
    if (loadingOlder.has(channelId)) return;
    const list = get().messages[channelId] ?? [];
    const oldest = list.find((m) => !m.system)?.id;
    if (!oldest) return;
    loadingOlder.add(channelId);
    try {
      const res = await api<{ messages: ChatMessage[]; has_more: boolean }>(
        `/channels/${channelId}/messages?before=${oldest}&limit=50`,
      );
      const filtered = res.messages.filter((m) => !(m.client_id && replays.check(channelId, m.client_id)));
      const older = await mapBatched(filtered, toDisplay);
      set((s) => ({
        messages: {
          ...s.messages,
          [channelId]: [...older, ...(s.messages[channelId] ?? [])].sort((a, b) => a.sentAt - b.sentAt),
        },
        hasMore: { ...s.hasMore, [channelId]: res.has_more },
      }));
    } finally {
      loadingOlder.delete(channelId);
    }
  },

  send: async (channelId, body, replyTo) => {
    await waitMessageDelay();
    const app = useAppStore.getState();
    const ch = app.communities.flatMap((c) => c.channels).find((c) => c.id === channelId);
    if (!ch) throw new Error(serverMsg('kanal bulunamadı'));
    let key = app.currentKey(channelId);
    let version = ch.key_version;
    if (!key) {
      key = await app.ensureChannelKey(channelId);
      const fresh = useAppStore.getState().communities.flatMap((c) => c.channels).find((c) => c.id === channelId);
      version = fresh?.key_version ?? version;
    }

    set({ sending: true });
    try {
      const senderId = useAuthStore.getState().user?.id;
      if (!senderId) throw new Error(serverMsg('oturum yok'));
      // gönderen atfı: imza anahtarı yoksa üretip yayınla (eski hesap ilk mesajda)
      let signPrivateKey = useAuthStore.getState().signPrivateKey;
      if (!signPrivateKey) {
        await useAuthStore.getState().ensureSignIdentity();
        signPrivateKey = useAuthStore.getState().signPrivateKey;
      }
      if (!signPrivateKey) throw new Error(serverMsg('imza anahtarı yok'));
      // replay hardening: one client id per logical message, reused across the
      // retry loop (a 409 means the server never stored the earlier attempt)
      const clientId = crypto.randomUUID();
      const capability = createMessageCapability(clientId);
      const clientSentAt = Date.now();
      const replySenderId = replyTo ? get().messages[channelId]?.find((m) => m.id === replyTo)?.senderId : undefined;
      const ttl = ttlSeconds(channelId);
      // encrypt + POST; on 409 (key rotated mid-flight) refresh keys and retry once
      for (let attempt = 0; ; attempt++) {
        // ratchet index'i per (channel, key_version) sayaçtan tüket; 409 ile
        // version değişirse yeni version'ın sayacı kullanılır
        const index = nextSendIndex(channelId, version);
        // v4 DH adımı: epok çapası ile per-sender ephemeral (M/T pencere — dmstep ile aynı)
        const dh = await dhParamsFor(channelId, 'ch', version, key, index);
        const enc = encryptText(channelId, version, key, body, 'ch', { clientId, clientSentAt }, false, {
          senderId,
          index,
        }, { signPrivateKey }, dh, { deviceId: useAuthStore.getState().deviceId ? b64(useAuthStore.getState().deviceId!) : 'primary', replySenderId });
        try {
          await api(`/channels/${channelId}/messages`, {
            method: 'POST',
            body: {
              key_version: version,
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
          await useAppStore.getState().recordPqMessage(channelId);
          return;
        } catch (err) {
          if (err instanceof ApiError && err.status === 409 && attempt === 0) {
            await useAppStore.getState().loadBootstrap();
            const app2 = useAppStore.getState();
            const fresh = app2.communities.flatMap((c) => c.channels).find((c) => c.id === channelId);
            key = app2.currentKey(channelId);
            if (!fresh || !key) throw err;
            version = fresh.key_version;
            continue;
          }
          throw err;
        }
      }
    } finally {
      set({ sending: false });
    }
  },

  // dosya ekli gönderim — send() ile birebir aynı anahtar/imza/ratchet yolu;
  // farklar: gövde = file zarfı (marker'lı), POST = multipart (parça 1 mesaj
  // alanları, parça 2 şifreli bayt). Dosya anahtarı gövdenin içinde gider;
  // erişim kontrolü mesajla birebir (kanal üyesi = dosyayı okuyabilir).
  sendWithFile: async (channelId, file, replyTo) => {
    await waitMessageDelay();
    const app = useAppStore.getState();
    const ch = app.communities.flatMap((c) => c.channels).find((c) => c.id === channelId);
    if (!ch) throw new Error(serverMsg('kanal bulunamadı'));
    let key = app.currentKey(channelId);
    let version = ch.key_version;
    if (!key) {
      key = await app.ensureChannelKey(channelId);
      const fresh = useAppStore.getState().communities.flatMap((c) => c.channels).find((c) => c.id === channelId);
      version = fresh?.key_version ?? version;
    }

    set({ sending: true });
    try {
      const senderId = useAuthStore.getState().user?.id;
      if (!senderId) throw new Error(serverMsg('oturum yok'));
      let signPrivateKey = useAuthStore.getState().signPrivateKey;
      if (!signPrivateKey) {
        await useAuthStore.getState().ensureSignIdentity();
        signPrivateKey = useAuthStore.getState().signPrivateKey;
      }
      if (!signPrivateKey) throw new Error(serverMsg('imza anahtarı yok'));
      // dosya kendi sırrıyla şifrelenir; zarf gövdesi (marker'lı) send() gövdesi
      // yerine konur — AAD/imza/ratchet bağlamı mesajla birebir
      const secret = newFileSecret();
      const blob = encryptFile(secret.id, secret.key, file.bytes);
      const body = buildFileBody(
        { id: secret.id, name: file.name, mime: file.mime, size: file.bytes.length, note: file.note },
        secret.keyB64,
      );
      const clientId = crypto.randomUUID();
      const capability = createMessageCapability(clientId);
      const clientSentAt = Date.now();
      const replySenderId = replyTo ? get().messages[channelId]?.find((m) => m.id === replyTo)?.senderId : undefined;
      const ttl = ttlSeconds(channelId);
      for (let attempt = 0; ; attempt++) {
        const index = nextSendIndex(channelId, version);
        const dh = await dhParamsFor(channelId, 'ch', version, key, index);
        const enc = encryptText(channelId, version, key, body, 'ch', { clientId, clientSentAt }, false, {
          senderId,
          index,
        }, { signPrivateKey }, dh, { deviceId: useAuthStore.getState().deviceId ? b64(useAuthStore.getState().deviceId!) : 'primary', replySenderId });
        try {
          await apiMultipart(`/channels/${channelId}/messages`, {
            key_version: version,
            nonce: enc.nonce,
            ciphertext: enc.ciphertext,
            client_id: clientId,
            sent_at_client: clientSentAt,
          capability,
            ...(ttl > 0 ? { expires_at: Date.now() + ttl * 1000 } : {}),
            ...(replyTo ? { reply_to: replyTo } : {}),
            attachment_id: secret.id,
          }, { name: 'blob', bytes: blob });
          await useAppStore.getState().recordPqMessage(channelId);
          return;
        } catch (err) {
          if (err instanceof ApiError && err.status === 409 && attempt === 0) {
            await useAppStore.getState().loadBootstrap();
            const app2 = useAppStore.getState();
            const fresh = app2.communities.flatMap((c) => c.channels).find((c) => c.id === channelId);
            key = app2.currentKey(channelId);
            if (!fresh || !key) throw err;
            version = fresh.key_version;
            continue;
          }
          throw err;
        }
      }
    } finally {
      set({ sending: false });
    }
  },

  // düzenleme: gövdeyi mevcut şifreleme yoluyla yeniden şifrele + imzala,
  // PATCH ile aynı satırı değiştir. Kripto yolu send() ile birebir aynı
  // (AAD = ch:<channel>:v<version> + index/dh/bağ) — yalnızca yeni bir
  // clientId bağlanır: düzenlenmiş blob eski AAD ile açılamaz.
  editMessage: async (channelId, messageId, body) => {
    const app = useAppStore.getState();
    const ch = app.communities.flatMap((c) => c.channels).find((c) => c.id === channelId);
    if (!ch) throw new Error(serverMsg('kanal bulunamadı'));
    let key = app.currentKey(channelId);
    let version = ch.key_version;
    if (!key) {
      key = await app.ensureChannelKey(channelId);
      const fresh = useAppStore.getState().communities.flatMap((c) => c.channels).find((c) => c.id === channelId);
      version = fresh?.key_version ?? version;
    }
    const senderId = useAuthStore.getState().user?.id;
    if (!senderId) throw new Error(serverMsg('oturum yok'));
    let signPrivateKey = useAuthStore.getState().signPrivateKey;
    if (!signPrivateKey) {
      await useAuthStore.getState().ensureSignIdentity();
      signPrivateKey = useAuthStore.getState().signPrivateKey;
    }
    if (!signPrivateKey) throw new Error(serverMsg('imza anahtarı yok'));
    // her düzenleme mantıksal yeni payload: taze bağ (replay filtresi +
    // AAD) — özgün mesajın client_id'si bilinçli olarak taşınmaz
    const original = get().messages[channelId]?.find((m) => m.id === messageId);
    const clientId = crypto.randomUUID();
    const capability = original?.sealedSender ? getMessageCapability(original.clientId) : null;
    const clientSentAt = Date.now();
    set({ sending: true });
    try {
      // 409 (rotasyon uçuşta) → anahtarları tazele, bir kez yeniden dene
      for (let attempt = 0; ; attempt++) {
        const index = nextSendIndex(channelId, version);
        const dh = await dhParamsFor(channelId, 'ch', version, key, index);
        const enc = encryptText(channelId, version, key, body, 'ch', { clientId, clientSentAt }, false, {
          senderId,
          index,
        }, { signPrivateKey }, dh, { deviceId: useAuthStore.getState().deviceId ? b64(useAuthStore.getState().deviceId!) : 'primary' });
        try {
          const res = await api<{ edited_at: number }>(`/messages/ch/${channelId}/${messageId}`, {
            method: 'PATCH',
            body: {
              key_version: version,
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
              [channelId]: markEdited(s.messages[channelId] ?? [], messageId, body, res.edited_at),
            },
          }));
          return;
        } catch (err) {
          if (err instanceof ApiError && err.status === 409 && attempt === 0) {
            await useAppStore.getState().loadBootstrap();
            const app2 = useAppStore.getState();
            const fresh = app2.communities.flatMap((c) => c.channels).find((c) => c.id === channelId);
            key = app2.currentKey(channelId);
            if (!fresh || !key) throw err;
            version = fresh.key_version;
            continue;
          }
          throw err;
        }
      }
    } finally {
      set({ sending: false });
    }
  },

  // optimistic own toggle; a server rejection (rate limit, rights) reverts it
  toggleReaction: async (channelId, messageId, emoji, mine) => {
    const list = get().messages[channelId];
    if (!list?.some((m) => m.id === messageId)) return;
    const reactionsOf = (l: DisplayMessage[]): Reaction[] =>
      l.find((m) => m.id === messageId)?.reactions ?? [];
    set((s) => ({
      messages: {
        ...s.messages,
        [channelId]: withReactions(s.messages[channelId] ?? [], messageId, toggleMine(reactionsOf(s.messages[channelId] ?? []), emoji)),
      },
    }));
    try {
      if (mine) {
        await api(`/channels/${channelId}/messages/${messageId}/reactions?emoji=${encodeURIComponent(emoji)}`, {
          method: 'DELETE',
        });
      } else {
        await api(`/channels/${channelId}/messages/${messageId}/reactions`, { method: 'POST', body: { emoji } });
      }
    } catch {
      // rare (rate limit, rights) — double-toggle is an involution: restores
      set((s) => ({
        messages: {
          ...s.messages,
          [channelId]: withReactions(
            s.messages[channelId] ?? [],
            messageId,
            toggleMine(reactionsOf(s.messages[channelId] ?? []), emoji),
          ),
        },
      }));
    }
  },

  wire: () => {
    // unsub döndürür — Shell remount'ta handler katlanmasın
    return onChatEvent(async (e) => {
      const me = useAuthStore.getState().user?.id;
      // dm_/gdm_ channel ids belong to dmChatStore (its wire handles those)
      if (e.type === 'message:deleted') {
        const d = e as unknown as { channel_id: string; id: number };
        if (d.channel_id.startsWith('dm_') || d.channel_id.startsWith('gdm_')) return;
        set((s) => {
          const cur = s.messages[d.channel_id];
          if (!cur) return s; // channel not loaded — history fetch shows the tombstone
          return { messages: { ...s.messages, [d.channel_id]: markDeleted(cur, d.id) } };
        });
        return;
      }
      // düzenlenen mesaj: tam satır gelir — çöz, yerelde değiştir. Tepkiler
      // yerel kalır ("me" bayrağı alıcıya özgü, olay taşımaz); tekrar enjeksiyon
      // yeni client_id üzerinden replay filtresine düşer
      if (e.type === 'message:edited') {
        const ed = e as unknown as { channel_id: string; message: ChatMessage };
        if (ed.channel_id.startsWith('dm_') || ed.channel_id.startsWith('gdm_')) return;
        const raw = ed.message;
        if (raw.client_id && replays.check(raw.channel_id, raw.client_id)) return;
        const result = toDisplay(raw);
        const display = result instanceof Promise ? await result : result;
        set((s) => {
          const cur = s.messages[raw.channel_id];
          if (!cur) return s; // kanal yüklü değil — history çekimi güncelini getirir
          const idx = cur.findIndex((m) => m.id === raw.id);
          if (idx === -1) return s;
          const next = [...cur];
          next[idx] = { ...display, reactions: cur[idx]!.reactions };
          return { messages: { ...s.messages, [raw.channel_id]: next } };
        });
        return;
      }
      // live reaction chips from others (own toggles applied optimistically)
      if (e.type === 'reaction:update') {
        const ru = e as unknown as {
          scope: string;
          channel_id: string;
          message_id: number;
          emoji: string;
          action: 'add' | 'remove';
          user_id: string;
        };
        if (ru.scope !== 'channel') return;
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
        return;
      }
      if (e.type !== 'message:new') return;
      const raw = e.message as ChatMessage;
      // replayed ciphertext arrives as a fresh row id with a seen client id — drop it
      if (raw.client_id && replays.check(raw.channel_id, raw.client_id)) return;
      const result = toDisplay(raw);
      const display = result instanceof Promise ? await result : result;
      set((s) => ({
        messages: { ...s.messages, [raw.channel_id]: insertSorted(s.messages[raw.channel_id] ?? [], display) },
        sealAt: amSender(display) ? { ...s.sealAt, [display.id]: Date.now() } : s.sealAt,
      }));
      // opportunistic: if we lack this epoch's key (recent rotation), fetch it once;
      // yeni üyelerin imza anahtarı için de defteri tazele
      const app = useAppStore.getState();
      if (display.body === null && raw.sent_at > Date.now() - 3_600_000) {
        if (!app.channelKeys[raw.channel_id]?.[raw.key_version]) void app.loadBootstrap();
        else void refreshSignKeys();
      }
      // chime + OS toast for messages in rooms we're not looking at.
      // Sekme gizliyken açık kanal da bildirir — gizli sekmede mesajlar
      // sessizce "okundu" oluyordu, dönen kullanıcı hiçbir sinyal bulamıyordu
      const activeVisible =
        app.view === 'community' &&
        app.activeChannelId === raw.channel_id &&
        document.visibilityState === 'visible';
      if (!amSender(display) && !activeVisible) {
        const com = app.communities.find((c) => c.channels.some((ch) => ch.id === raw.channel_id));
        const chName = com?.channels.find((ch) => ch.id === raw.channel_id)?.name;
        if (com && chName) {
          // mention flag: decrypted body names us (case-insensitive) — louder chime
          const myNick = useAuthStore.getState().user?.nick;
          const mention =
            !!myNick && display.body !== null && display.body.toLowerCase().includes(myNick.toLowerCase());
          notifyIncomingMessage({
            channelId: raw.channel_id,
            communityId: com.id,
            title: `${com.name} · #${chName}`,
            nick: display.nick,
            mention,
          });
        }
      }
    });
  },
}));

export const amSender = (m: DisplayMessage): boolean =>
  m.senderId === useAuthStore.getState().user?.id;
