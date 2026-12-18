import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../state/appStore';
import { useAuthStore } from '../state/authStore';
import { useChatStore, type DisplayMessage, amSender } from '../state/chatStore';
import { useHiddenStore, NO_HIDDEN } from '../state/hiddenStore';
import { useUnreadStore } from '../state/unreadStore';
import { formatDay, sameDay } from '../lib/format';
import { wsSend } from '../ws/socket';
import { AlertTriangle, KeyRound, Lock, Search, ShieldCheck } from 'lucide-react';
import { ensurePinned, isVerified, setVerified } from '../lib/keypins';
import KeyFingerprintModal from './KeyFingerprintModal';
import MessageRow from './MessageRow';
import MessageSearch from './MessageSearch';
import TypingLine from './TypingLine';
import ReplyBar from './ReplyBar';
import { deleteForEveryone, DeletedRow, HoverActions } from './MsgDelete';
import Composer from './Composer';
import { isExpired, useExpiryTick } from '../lib/ttl';
import { useT } from '../i18n/I18nProvider';
import { toast } from './Toast';

// stable ref: `?? []` in a zustand selector recreates it each call and loops React 19 (#185)
const NO_MESSAGES: DisplayMessage[] = [];

export default function ChatView({ channelId, channelName }: { channelId: string; channelName: string }) {
  const { t } = useT();
  const messages = useChatStore((s) => s.messages[channelId] ?? NO_MESSAGES);
  const hasMore = useChatStore((s) => s.hasMore[channelId] ?? false);
  const loadHistory = useChatStore((s) => s.loadHistory);
  const loadOlder = useChatStore((s) => s.loadOlder);
  const sending = useChatStore((s) => s.sending);
  const send = useChatStore((s) => s.send);
  const sendWithFile = useChatStore((s) => s.sendWithFile);
  const editMessage = useChatStore((s) => s.editMessage);
  const communityId = useAppStore((s) => s.activeCommunityId);
  const needsRekey = useAppStore(
    (s) =>
      !!s.communities
        .find((c) => c.id === s.activeCommunityId)
        ?.channels.find((ch) => ch.id === channelId)?.needs_rekey,
  );
  const isStaff =
    useAppStore((s) => s.communities.find((c) => c.id === s.activeCommunityId)?.role) !== 'member';
  const rekeyAffected = useAppStore((s) => s.rekeyAffected);
  const toggleReaction = useChatStore((s) => s.toggleReaction);
  const [rekeying, setRekeying] = useState(false);
  const [olderBusy, setOlderBusy] = useState(false);
  // sohbet içi arama — E2EE: yalnız bu cihazda çözülmüş mesajlar taranır
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchingAll, setSearchingAll] = useState(false);
  // TOFU: kanal üyelerinin anahtar taraması (MemberList ile aynı kaynak) —
  // anahtarı değişen üye için sohbet içi bilgi balonu basılır
  const community = useAppStore((s) => s.communities.find((c) => c.id === s.activeCommunityId));
  const publicKeys = useAppStore((s) => s.publicKeys);
  // @ tamamlama bağlamı: kanalın topluluk üyeleri (kendisi hariç)
  const myId = useAuthStore((s) => s.user?.id);
  const mentionMembers = community?.members.filter((m) => m.id !== myId) ?? [];
  const [flaggedMembers, setFlaggedMembers] = useState<{ id: string; nick: string }[]>([]);
  const [fp, setFp] = useState<{ id: string; nick: string } | null>(null);

  // sayfaları sırayla indir + çöz; hasMore kapanana dek (200 sayfa emniyet valfi)
  const searchAllHistory = async (): Promise<void> => {
    if (searchingAll) return;
    setSearchingAll(true);
    try {
      for (let i = 0; i < 200; i++) {
        const st = useChatStore.getState();
        if (!st.hasMore[channelId]) break;
        await st.loadOlder(channelId);
      }
    } finally {
      setSearchingAll(false);
    }
  };

  const jumpToMessage = (id: number): void => {
    document.getElementById(`msg-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  // reply target while composing — snippet lives here, cleared on send/cancel
  const [reply, setReply] = useState<{ id: number; nick: string; body: string | null } | null>(null);
  // düzenleme hedefi — ham plaintext Composer'a preload edilir; iki mod
  // birbirini dışlar (yanıt açarken düzenleme bırakılır, tersi de öyle)
  const [editing, setEditing] = useState<{ id: number; body: string } | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  useEffect(() => {
    void loadHistory(channelId);
  }, [channelId, loadHistory]);

  // anahtarı değişen üyeler — balonlar mesaj değil, türetilmiş görünüm:
  // store'a yazılmaz, her render/tarama öncesi pin'lerden türetilir
  useEffect(() => {
    if (!community) {
      setFlaggedMembers([]);
      return;
    }
    setFlaggedMembers(
      community.members
        .filter((m) => publicKeys[m.id] && ensurePinned(m.id, publicKeys[m.id]!) === 'changed')
        .map((m) => ({ id: m.id, nick: m.nick })),
    );
  }, [community, publicKeys]);

  // active channel is read as messages arrive
  const markRead = useUnreadStore((s) => s.markRead);
  const lastId = messages.length ? messages[messages.length - 1]!.id : 0;
  useEffect(() => {
    if (lastId) markRead(channelId, lastId);
  }, [channelId, lastId, markRead]);

  // "benim için sil" — locally hidden rows never render
  const hiddenIds = useHiddenStore((s) => s.hidden[channelId] ?? NO_HIDDEN);
  const hideForMe = useHiddenStore((s) => s.hideForMe);
  const visible = useMemo(
    () => messages.filter((m) => !hiddenIds.includes(m.id)),
    [messages, hiddenIds],
  );
  // kaybolan mesajlar: süresi dolan satırlar tombstone'a döner — 30 sn'lik
  // tick yalnız listede TTL'li mesaj varken kurulur
  const tickNow = useExpiryTick(visible.some((m) => m.expiresAt != null));

  // keep pinned to bottom while the user is at the bottom; preserve position otherwise
  useEffect(() => {
    if (stickToBottom.current) bottomRef.current?.scrollIntoView();
  }, [visible.length]);

  // unread divider anchor: the read marker frozen at entry — messages that
  // arrive while you're looking land above/below it, the line never moves
  const [entryRead, setEntryRead] = useState(() => useUnreadStore.getState().readMap[channelId] ?? 0);
  useEffect(() => {
    setEntryRead(useUnreadStore.getState().readMap[channelId] ?? 0);
  }, [channelId]);
  const dividerId = useMemo(
    () => visible.find((m) => m.id > entryRead)?.id ?? null,
    [visible, entryRead],
  );

  const onScroll = (): void => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* rota plakası — channel header */}
      <div className="flex items-center gap-3 border-b border-night-700 bg-night-900/40 px-4 py-2.5">
        <span className="font-display text-lg font-semibold uppercase tracking-[0.08em] text-paper-50">
          {channelName}
        </span>
        <span className="sealed-band">
          <ShieldCheck size={11} />
          {t('chat.sealed')}
        </span>
        <button
          type="button"
          onClick={() => setSearchOpen((v) => !v)}
          aria-expanded={searchOpen}
          className="ml-auto rounded p-1 text-paper-500 transition-colors hover:bg-night-800 hover:text-paper-100"
          title={t('chat.searchLabel')}
          aria-label={t('chat.searchLabel')}
        >
          <Search size={15} />
        </button>
      </div>
      {searchOpen && (
        <MessageSearch
          messages={visible}
          hasMore={hasMore}
          loadingAll={searchingAll}
          onLoadAll={() => void searchAllHistory()}
          onJump={jumpToMessage}
          onClose={() => setSearchOpen(false)}
        />
      )}
      {needsRekey && (
        <div className="flex flex-wrap items-center gap-2 border-b border-lamp-600/40 bg-lamp-100/70 px-4 py-2 text-xs text-lamp-300">
          <AlertTriangle size={14} className="shrink-0 text-lamp-500" />
          <span>{t('chat.rekeyWarning')}</span>
          {isStaff && communityId && (
            <button
              onClick={() => {
                setRekeying(true);
                void rekeyAffected(communityId, [channelId])
                  .catch(() => toast.error(t('chat.rekeyFailed')))
                  .finally(() => setRekeying(false));
              }}
              disabled={rekeying}
              className="btn-ghost !border-lamp-600/70 !py-0.5 !text-xs !text-lamp-300"
            >
              <Lock size={11} />
              {rekeying ? t('chat.rekeying') : t('chat.rekeyButton')}
            </button>
          )}
        </div>
      )}
      <div ref={scrollRef} onScroll={onScroll} className="flex-1 overflow-y-auto py-2">
        {hasMore && (
          <div className="flex justify-center py-2">
            <button
              onClick={() => {
                setOlderBusy(true);
                void loadOlder(channelId).finally(() => setOlderBusy(false));
              }}
              disabled={olderBusy}
              className="btn-ghost !py-1 !text-xs"
            >
              {olderBusy ? t('chat.loadOlderBusy') : t('chat.loadOlder')}
            </button>
          </div>
        )}
        {visible.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-paper-500">
            <p className="text-sm">{t('chat.empty')}</p>
          </div>
        )}
        {visible.map((m, i) => {
          const prev = visible[i - 1] ?? null;
          const newDay = !prev || !sameDay(prev.sentAt, m.sentAt);
          return (
            <div key={m.id} id={`msg-${m.id}`}>
              {newDay && (
                <div className="my-3 flex items-center gap-3 px-4">
                  <div className="perf flex-1" aria-hidden />
                  <span className="font-display text-[11px] font-semibold uppercase tracking-[0.18em] text-paper-500">
                    {formatDay(m.sentAt)}
                  </span>
                  <div className="perf flex-1" aria-hidden />
                </div>
              )}
              {m.id === dividerId && (
                <div className="my-1 flex items-center gap-2 px-4">
                  <div className="h-px flex-1 bg-brass-500" aria-hidden />
                  <span className="plate !text-[10px] !tracking-[0.14em] text-brass-400">{t('chat.newDivider')}</span>
                  <div className="h-px flex-1 bg-brass-500" aria-hidden />
                </div>
              )}
              {m.deleted || isExpired(m.expiresAt, tickNow) ? (
                <DeletedRow nick={m.nick} sentAt={m.sentAt} expired={!m.deleted} />
              ) : (
                <div className="group relative">
                  <MessageRow
                    m={m}
                    prev={prev}
                    replyBody={m.replyTo ? (visible.find((x) => x.id === m.replyTo!.id)?.body ?? null) : undefined}
                    onToggleReaction={(emoji, mine) =>
                      void toggleReaction(channelId, m.id, emoji, mine).catch(() => {})
                    }
                    canDeleteAll={amSender(m) || isStaff}
                    onReply={() => {
                      setEditing(null);
                      setReply({ id: m.id, nick: m.nick, body: m.body });
                    }}
                    onEdit={() => {
                      setReply(null);
                      setEditing({ id: m.id, body: m.body ?? '' });
                    }}
                    onReact={(emoji) =>
                      void toggleReaction(channelId, m.id, emoji, !!m.reactions.find((r) => r.emoji === emoji)?.me).catch(
                        () => {},
                      )
                    }
                    onDeleteForMe={() => hideForMe(channelId, m.id)}
                    onDeleteAll={() => void deleteForEveryone(channelId, m.id).catch(() => {})}
                  />
                  <HoverActions
                    canDeleteAll={amSender(m) || isStaff}
                    onReply={() => setReply({ id: m.id, nick: m.nick, body: m.body })}
                    onReact={(emoji) => void toggleReaction(channelId, m.id, emoji, !!m.reactions.find((r) => r.emoji === emoji)?.me).catch(() => {})}
                    onDeleteAll={() => void deleteForEveryone(channelId, m.id).catch(() => {})}
                    onDeleteForMe={() => hideForMe(channelId, m.id)}
                  />
                </div>
              )}
            </div>
          );
        })}
        {flaggedMembers.length > 0 && (
          // anahtar-değişti balonları — MemberList taramasıyla aynı kaynak.
          // Doğrulanmış üyede damga kırmızısı + sert metin. Tıklanınca parmak
          // izi modalı açılır; balon mesaj listesine yazılmaz, türetilmiş görünüm.
          flaggedMembers.map((p) => {
            const hard = isVerified(p.id);
            return (
              <div key={p.id} className="my-2 flex justify-center px-4">
                <button
                  onClick={() => setFp(p)}
                  className={`flex w-fit max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] transition-colors ${
                    hard
                      ? 'border-stamp-500/70 bg-night-950/70 text-stamp-400 hover:border-stamp-400'
                      : 'border-brass-700/50 bg-night-950/60 text-paper-400 hover:border-brass-500/70 hover:text-paper-200'
                  }`}
                >
                  <KeyRound size={11} className="shrink-0" aria-hidden />
                  <span className="truncate">
                    {hard
                      ? t('members.keyChangedBubbleVerified', { nick: p.nick })
                      : t('members.keyChangedBubble', { nick: p.nick })}
                  </span>
                </button>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>
      {reply && <ReplyBar nick={reply.nick} body={reply.body} onCancel={() => setReply(null)} />}
      <TypingLine channelId={channelId} />
      <Composer
        channelId={channelId}
        mentionMembers={mentionMembers}
        send={(body) => {
          const target = reply;
          setReply(null);
          return send(channelId, body, target?.id);
        }}
        sendFile={(file) => {
          const target = reply;
          setReply(null);
          return sendWithFile(channelId, file, target?.id);
        }}
        editing={editing}
        edit={(body) =>
          // başarıda bırak — hata durumunda editing kalır, metin geri yüklenir
          editMessage(channelId, editing!.id, body).then(() => setEditing(null))
        }
        onCancelEdit={() => setEditing(null)}
        sending={sending}
        disabled={needsRekey}
        onTyping={() => wsSend({ type: 'typing', channel_id: channelId })}
        placeholder={
          needsRekey
            ? t('chat.placeholderLocked')
            : reply
              ? t('chat.placeholderReply', { name: reply.nick })
              : t('chat.placeholder')
        }
      />
      {fp && (
        // anahtar-değişti balonunun açtığı parmak izi modalı — onTrust
        // yeniden doğrulama + balonun düşürülmesi
        <KeyFingerprintModal
          peerId={fp.id}
          peerNick={fp.nick}
          peerPublicKeyB64={publicKeys[fp.id]}
          verified={isVerified(fp.id)}
          onVerified={() => setVerified(fp.id, true)}
          onTrust={() => {
            setVerified(fp.id, true);
            setFlaggedMembers((prev) => prev.filter((x) => x.id !== fp.id));
          }}
          onClose={() => setFp(null)}
        />
      )}
    </div>
  );
}
