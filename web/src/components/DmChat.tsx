import { useMessageLibrary } from './MessageLibrary';
import { useEffect, useMemo, useState } from 'react';
import { Ban, ChevronLeft, Fingerprint, KeyRound, LogOut, Phone, Search, UserPlus, Users, Video, X } from 'lucide-react';
import { useAppStore } from '../state/appStore';
import { useDmChatStore, type DmDisplayMessage } from '../state/dmChatStore';
import { amSender } from '../state/chatStore';
import { useAuthStore } from '../state/authStore';
import { useHiddenStore, NO_HIDDEN } from '../state/hiddenStore';
import { useChatScroll } from './ChatScroll';
import { useVoiceStore } from '../state/voiceStore';
import { formatDay, sameDay } from '../lib/format';
import { wsSend } from '../ws/socket';
import ConfirmDialog from './ConfirmDialog';
import { toast } from './Toast';
import MessageRow from './MessageRow';
import MessageSearch from './MessageSearch';
import TypingLine from './TypingLine';
import ReplyBar from './ReplyBar';
import { deleteForEveryone, DeletedRow, HoverActions } from './MsgDelete';
import Composer from './Composer';
import Modal from './Modal';
import SafetyModal from './SafetyModal';
import { isExpired, useExpiryTick } from '../lib/ttl';
import { ShieldCheck } from 'lucide-react';
import { ensurePinned, isVerified, setVerified, verifiedKeyChanged } from '../lib/keypins';
import KeyFingerprintModal from './KeyFingerprintModal';
import { useT } from '../i18n/I18nProvider';
import { useSecurityStore } from '../state/securityStore';
import Avatar from './Avatar';
import UserCard from './UserCard';
import MessageContextMenu, { type MenuAnchor } from './MessageContextMenu';

// stable ref: `?? []` in a zustand selector recreates it each call and loops React 19 (#185)
const NO_MESSAGES: DmDisplayMessage[] = [];

function AddMemberModal({ gdmId, onClose }: { gdmId: string; onClose: () => void }) {
  const { t } = useT();
  const friends = useAppStore((s) => s.friends);
  const gdm = useAppStore((s) => s.gdms.find((g) => g.id === gdmId));
  const addGdmMember = useAppStore((s) => s.addGdmMember);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const candidates = friends.filter((f) => !gdm?.members.some((m) => m.id === f.id));

  return (
    <Modal title={t('addMember.title')} onClose={onClose}>
      <div className="flex w-72 flex-col gap-2">
        {candidates.length === 0 && <p className="text-sm text-paper-500">{t('addMember.empty')}</p>}
        {candidates.map((f) => (
          <button
            key={f.id}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await addGdmMember(gdmId, f.id);
                onClose();
              } catch (err) {
                setError(err instanceof Error ? err.message : t('addMember.errorFallback'));
              } finally {
                setBusy(false);
              }
            }}
            className="flex items-center justify-between rounded px-2 py-1.5 text-left text-sm text-paper-300 transition-colors hover:bg-night-800"
          >
            {f.nick}
            <span className="text-xs text-lamp-500">{t('addMember.add')}</span>
          </button>
        ))}
        {error && <p className="text-sm text-stamp-400">{error}</p>}
        <p className="text-[11px] text-paper-500">{t('addMember.rekeyHint')}</p>
      </div>
    </Modal>
  );
}

export default function DmChat({ dmId, onClosePanel }: { dmId: string; onClosePanel?: () => void }) {
  const { t } = useT();
  const dm = useAppStore((s) => s.dms.find((d) => d.id === dmId));
  const blocks = useAppStore((s) => s.blocks);
  const gdm = useAppStore((s) => s.gdms.find((g) => g.id === dmId));
  const showDmHome = useAppStore((s) => s.showDmHome);
  const leaveGdm = useAppStore((s) => s.leaveGdm);
  const messages = useDmChatStore((s) => s.messages[dmId] ?? NO_MESSAGES);
  const decrypting = useDmChatStore((s) => s.decrypting[dmId] === true);
  const hasMore = useDmChatStore((s) => s.hasMore[dmId] ?? false);
  const loadHistory = useDmChatStore((s) => s.loadHistory);
  const loadOlder = useDmChatStore((s) => s.loadOlder);
  const sending = useDmChatStore((s) => s.sending);
  const send = useDmChatStore((s) => s.send);
  const sendWithFile = useDmChatStore((s) => s.sendWithFile);
  const editMessage = useDmChatStore((s) => s.editMessage);
  const toggleReaction = useDmChatStore((s) => s.toggleReaction);
  // reply target while composing — snippet lives here, cleared on send/cancel
  const [reply, setReply] = useState<{ id: number; nick: string; body: string | null } | null>(null);
  // düzenleme hedefi — ham plaintext Composer'a preload edilir; iki mod
  // birbirini dışlar (yanıt açarken düzenleme bırakılır, tersi de öyle)
  const [editing, setEditing] = useState<{ id: number; body: string } | null>(null);
  const startDmCall = useVoiceStore((s) => s.startDmCall);
  const callPhase = useVoiceStore((s) => s.callState?.phase ?? null);
  const callChannelId = useVoiceStore((s) => s.callState?.channelId ?? null);
  // karşı taraf bu DM'nin arama odasında mı (Discord "aramada" bandı)
  const peerInCall = useVoiceStore((s) => s.dmPeerInCall[dmId] === true);
  // only lock the buttons while a call is actually live; "ended" or absent is
  // re-callable immediately, no 3s grace.
  const callLocked = callPhase === 'active' || callPhase === 'ringing' || callPhase === 'incoming';
  const [adding, setAdding] = useState(false);
  const [olderBusy, setOlderBusy] = useState(false);
  // sohbet içi arama — E2EE: yalnız bu cihazda çözülmüş mesajlar taranır
  const [searchOpen, setSearchOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileMenu, setProfileMenu] = useState<MenuAnchor | null>(null);
  const [searchingAll, setSearchingAll] = useState(false);

  // sayfaları sırayla indir + çöz; hasMore kapanana dek (200 sayfa emniyet valfi)
  const searchAllHistory = async (): Promise<void> => {
    if (searchingAll) return;
    setSearchingAll(true);
    try {
      for (let i = 0; i < 200; i++) {
        const st = useDmChatStore.getState();
        if (!st.hasMore[dmId]) break;
        await st.loadOlder(dmId);
      }
    } finally {
      setSearchingAll(false);
    }
  };

  const jumpToMessage = (id: number): void => {
    document.getElementById(`msg-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  const [showLeave, setShowLeave] = useState(false);
  const [safety, setSafety] = useState(false);
  // ── anahtar doğrulama durumu (Signal deseni) ──
  // TOFU: peer'in bugünkü anahtarı pin ile karşılaştırılır. Doğrulanmış bir
  // peer'de değişiklik yazışmayı kilitler (interstitial); diğerlerinde yalnız
  // bilgi balonu basılır. Durum mesaj akışına YAZILMAZ — her açılışta türetilir.
  const [peerKeyB64, setPeerKeyB64] = useState<string | null>(null);
  const [keyFlagged, setKeyFlagged] = useState(false);
  const [keyRecovering, setKeyRecovering] = useState(false);
  const [fpOpen, setFpOpen] = useState(false);
  const friends = useAppStore((s) => s.friends);
  const publicKeys = useAppStore((s) => s.publicKeys);
  const rewrapDmKeyFor = useAppStore((s) => s.rewrapDmKeyFor);
  // @ tamamlama bağlamı: 1:1'de peer, grup DM'de üyeler (kendisi hariç)
  const myId = useAuthStore((s) => s.user?.id);

  useEffect(() => {
    void loadHistory(dmId);
  }, [dmId, loadHistory]);

  // "benim için sil" — locally hidden rows never render
  const hiddenIds = useHiddenStore((s) => s.hidden[dmId] ?? NO_HIDDEN);
  const hideForMe = useHiddenStore((s) => s.hideForMe);
  const visible = useMemo(
    () => messages.filter((m) => !hiddenIds.includes(m.id)),
    [messages, hiddenIds],
  );
  // kaybolan mesajlar: süresi dolan satırlar tombstone'a döner — 30 sn'lik
  // tick yalnız listede TTL'li mesaj varken kurulur
  const tickNow = useExpiryTick(visible.some((m) => m.expiresAt != null));
  const library = useMessageLibrary(dmId, myId, visible, tickNow, setSearchOpen);
  const { scrollRef, onScroll, entryRead, jumpButton } = useChatScroll(
    dmId, messages.at(-1)?.id ?? 0, visible, myId, tickNow,
  );
  const dividerId = useMemo(() => visible.find((m) => m.id > entryRead)?.id ?? null, [visible, entryRead]);

  // peer'in bugünkü anahtarını çöz (arkadaş listesi / bootstrap / pubkey ucu) ve
  // TOFU pin ile karşılaştır. Grup DM'lerde tekil peer kimliği yok — yalnız 1:1.
  useEffect(() => {
    if (!dm) return;
    let alive = true;
    void (async () => {
      const app = useAppStore.getState();
      let key = app.friends.find((f) => f.id === dm.peer.id)?.public_key ?? app.publicKeys[dm.peer.id];
      if (!key) {
        // arkadaş değilse (arkadaşlıktan sonra saklanan DM) pubkey ucundan çek
        try {
          const res = await fetch(`/api/users/${dm.peer.id}/pubkey`, { credentials: 'same-origin' });
          if (res.ok) ({ public_key: key } = (await res.json()) as { public_key: string });
        } catch {
          // ağ hatası — bu turda denetim atlanır, kilit kararı verilmez
        }
      }
      if (!alive || !key) return;
      setPeerKeyB64(key);
      setKeyFlagged(ensurePinned(dm.peer.id, key) === 'changed');
    })();
    return () => {
      alive = false;
    };
  }, [dm, friends, publicKeys]);

  // interstitial kilidi: doğrulanmış peer'in anahtarı değişti → gönderim yok.
  // Saf localStorage okuması — onTrust sonrası pin tazelendiğinde kendiliğinden açılır.
  const keyLocked = !!dm && verifiedKeyChanged(dm.peer.id, peerKeyB64 ?? undefined);

  // sohbet açıldığında kilit varsa parmak izi modalı zorla açılır; yeniden
  // doğrulama (onTrust) yapılmadan yazışılamaz
  useEffect(() => {
    if (keyLocked) setFpOpen(true);
  }, [keyLocked, dmId]);

  if (!dm && !gdm) {
    return <div className="flex flex-1 items-center justify-center text-sm text-paper-500">{t('dm.notFound')}</div>;
  }
  const title = dm ? dm.peer.nick : (gdm?.name ?? '');
  const sub = dm ? null : gdm!.members.map((m) => m.nick).join(', ');
  // engelli peer: DM geçmişi okunur ama yazışma iki yön için kapalıdır
  const blockedPeer = dm ? blocks.some((b) => b.id === dm.peer.id) : false;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="chat-bar justify-between">
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          <button
            onClick={onClosePanel ?? showDmHome}
            className="ui-tool"
            title={t(onClosePanel ? 'call.chatHide' : 'dm.back')}
            aria-label={t(onClosePanel ? 'call.chatHide' : 'dm.back')}
          >
            {onClosePanel ? <X size={18} /> : <ChevronLeft size={17} />}
          </button>
          <h1 className="truncate font-semibold text-paper-50" title={sub ?? undefined}>
            {dm ? (
              <button type="button" aria-haspopup="dialog" data-testid="dm-peer-profile" className="inline-flex min-w-0 items-center gap-2 hover:text-lamp-300" onClick={() => setProfileOpen(true)} onContextMenu={(event) => { event.preventDefault(); setProfileMenu({ x: event.clientX, y: event.clientY, origin: event.currentTarget }); }} title="Profili görüntüle">
                <Avatar userId={dm.peer.id} label={dm.peer.nick} size={26} />
                <span className="truncate">@ {title}</span>
              </button>
            ) : <span className="inline-flex items-center gap-1.5"><Users size={15} className="shrink-0 text-brass-500" />{title}</span>}
          </h1>
          {dm && isVerified(dm.peer.id) && !keyFlagged && (
            // bant dışı doğrulanmış peer — anahtar temizken kalkan rozeti
            <span className="shrink-0" title={t('dm.verifiedBadge')}>
              <ShieldCheck size={18} className="text-brass-400" aria-label={t('dm.verifiedBadge')} />
            </span>
          )}
          <span className="sealed-band shrink-0">
            <ShieldCheck size={11} />
            {t('dm.sealed')}
          </span>
        </div>
        <div className="chat-actions flex shrink-0 items-center gap-0.5">
          {gdm && (
            <>
              <button
                onClick={() => setAdding(true)}
                className="ui-tool"
                aria-label={t('dm.addMember')}
                title={t('dm.addMember')}
              >
                <UserPlus size={18} />
                <span className="chat-action-label">{t('dm.addMemberLabel')}</span>
              </button>
              <button
                onClick={() => setShowLeave(true)}
                className="ui-tool ui-danger"
                aria-label={t('dm.leaveTitle')}
                title={t('dm.leaveTitle')}
              >
                <LogOut size={18} />
                <span className="chat-action-label">{t('dm.leave')}</span>
              </button>
            </>
          )}
          {dm && (
            <>
              {callChannelId !== dmId && (
                <>
                  <button
                    onClick={() => void startDmCall(dmId, false).catch(() => toast.error(t('dm.callFailed')))}
                    disabled={callLocked}
                    className="ui-tool"
                    aria-label={callLocked && callChannelId === dmId ? t('dm.voiceCallActive') : t('dm.voiceCall')}
                    title={callLocked && callChannelId === dmId ? t('dm.voiceCallActive') : t('dm.voiceCall')}
                  >
                    <Phone size={18} />
                    <span className="chat-action-label">{t('dm.voiceCallShort')}</span>
                  </button>
                  <button
                    onClick={() => void startDmCall(dmId, true).catch(() => toast.error(t('dm.callFailed')))}
                    disabled={callLocked}
                    className="ui-tool"
                    aria-label={callLocked && callChannelId === dmId ? t('dm.videoCallActive') : t('dm.videoCall')}
                    title={callLocked && callChannelId === dmId ? t('dm.videoCallActive') : t('dm.videoCall')}
                  >
                    <Video size={18} />
                    <span className="chat-action-label">{t('dm.videoCallShort')}</span>
                  </button>
                </>
              )}
              <button
                onClick={() => setSafety(true)}
                className="ui-tool"
                aria-label={t('dm.safety')}
                title={t('dm.safety')}
              >
                <Fingerprint size={18} />
                <span className="chat-action-label">{t('dm.safetyLabel')}</span>
              </button>
            </>
          )}
          {library.button}
          <button
            type="button"
            onClick={() => setSearchOpen((v) => !v)}
            aria-expanded={searchOpen}
            className="ui-tool"
            title={t('chat.searchLabel')}
            aria-label={t('chat.searchLabel')}
          >
            <Search size={18} />
          </button>
        </div>
      </div>
      {searchOpen && (
        <MessageSearch
          messages={Array.from(library.index.available.values())}
          hasMore={hasMore}
          loadingAll={searchingAll}
          onLoadAll={() => void searchAllHistory()}
          onJump={jumpToMessage}
          onClose={() => setSearchOpen(false)}
        />
      )}
      {sub && <div className="truncate border-b border-night-700/60 px-4 py-1 text-[11px] text-paper-500">{sub}</div>}
      {blockedPeer && (
        // engelleme bandı — başlığın hemen altında, kim neden kapalı
        <div className="flex items-center gap-2 border-b border-stamp-500/40 bg-stamp-100/60 px-4 py-1.5">
          <Ban size={12} className="shrink-0 text-stamp-400" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-xs font-semibold text-stamp-400">
            {t('dmHome.dmBlockedBand')}
          </span>
        </div>
      )}
      {dm && peerInCall && !callLocked && (
        // Discord green-ring: karşı taraf odada bekliyor — tek tuşla katıl
        <div className="flex items-center gap-2 border-b border-verify-700/40 bg-verify-500/10 px-4 py-1.5">
          <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-verify-400 opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-verify-400" />
          </span>
          <span className="min-w-0 flex-1 truncate text-xs font-semibold text-verify-300">
            {t('dm.peerInCall', { nick: dm.peer.nick })}
          </span>
          <button
            onClick={() => void startDmCall(dmId, true).catch(() => toast.error(t('dm.callFailed')))}
            className="btn-lamp !py-1 !text-xs"
            title={t('dm.joinCall')}
          >
            <Phone size={12} className="inline" />
            <span className="ml-1">{t('dm.joinCall')}</span>
          </button>
        </div>
      )}
      <div data-conversation ref={scrollRef} onScroll={onScroll} className="flex-1 overflow-y-auto py-2">
        {decrypting ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-5 text-center text-sm text-paper-500" role="status" aria-live="polite">
            <div className="flex w-full max-w-sm flex-col gap-2" aria-hidden>
              <div className="h-4 w-3/4 animate-pulse rounded bg-night-700/70" />
              <div className="h-4 w-1/2 animate-pulse rounded bg-night-700/70" />
              <div className="h-4 w-2/3 animate-pulse rounded bg-night-700/70" />
            </div>
            <span>{t('dm.decrypting')}</span>
          </div>
        ) : (
        <>
        {hasMore && (
          <div className="flex justify-center py-2">
            <button
              onClick={() => {
                setOlderBusy(true);
                void loadOlder(dmId).finally(() => setOlderBusy(false));
              }}
              disabled={olderBusy}
              className="btn-ghost !py-1 !text-xs"
            >
              {olderBusy ? t('dm.loadOlderBusy') : t('dm.loadOlder')}
            </button>
          </div>
        )}
        {visible.length === 0 && (
          <div className="flex h-full items-center justify-center px-5 text-center text-sm text-paper-500 [overflow-wrap:anywhere]">
            {dm ? t('dm.emptyDm', { name: dm.peer.nick }) : t('dm.emptyGdm')}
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
                  <span className="plate !text-[10px] !tracking-[0.14em] text-brass-400">{t('dm.newDivider')}</span>
                  <div className="h-px flex-1 bg-brass-500" aria-hidden />
                </div>
              )}
              {m.deleted || isExpired(m.expiresAt, tickNow) ? (
                <DeletedRow nick={m.nick} sentAt={m.sentAt} expired={!m.deleted} />
              ) : (
                <div className="group relative">
                  <MessageRow
                    libraryActions={() => library.actions(m.id)}
                    m={m}
                    prev={prev}
                    replyBody={m.replyTo ? (library.index.available.get(m.replyTo.id)?.body ?? null) : undefined}
                    onToggleReaction={(emoji, mine) => void toggleReaction(dmId, m.id, emoji, mine).catch(() => toast.error(t('dm.reactFailed')))}
                    canDeleteAll={(amSender(m) || (!dm && gdm?.creator_id === useAuthStore.getState().user?.id))}
                    onReply={() => {
                      setEditing(null);
                      setReply({ id: m.id, nick: m.nick, body: m.body });
                    }}
                    onEdit={() => {
                      setReply(null);
                      setEditing({ id: m.id, body: m.body ?? '' });
                    }}
                    onReact={(emoji) =>
                      void toggleReaction(dmId, m.id, emoji, !!m.reactions.find((r) => r.emoji === emoji)?.me).catch(
                        () => {},
                      )
                    }
                    onDeleteForMe={() => hideForMe(dmId, m.id)}
                    onDeleteAll={() => void deleteForEveryone(dmId, m.id, m.clientId).catch(() => toast.error(t('dm.deleteFailed'))) }
                  />
                  {library.badge(m.id)}
                  <HoverActions
                    // delete-for-everyone is the sender's call (dm + gdm same
                    // rule; gdm creator may also moderate)
                    canDeleteAll={(amSender(m) || (!dm && gdm?.creator_id === useAuthStore.getState().user?.id))}
                    onReply={() => setReply({ id: m.id, nick: m.nick, body: m.body })}
                    onReact={(emoji) =>
                      void toggleReaction(dmId, m.id, emoji, !!m.reactions.find((r) => r.emoji === emoji)?.me).catch(
                        () => {},
                      )
                    }
                    onDeleteAll={() => void deleteForEveryone(dmId, m.id, m.clientId).catch(() => toast.error(t('dm.deleteFailed'))) }
                    onDeleteForMe={() => hideForMe(dmId, m.id)}
                  />
                </div>
              )}
            </div>
          );
        })}
        {dm && keyFlagged && (
          // sohbet içi anahtar-değişti balonu — WhatsApp/Element kalıbı: engellemeyen
          // bilgi satırı. Doğrulanmış peer'de damga kırmızısı + sert metin. Mesaj
          // değil, türetilmiş görünüm: store'a yazılmaz, keyFlagged'ten üretilir.
          <div className="my-2 flex justify-center px-4">
            <button
              onClick={() => setFpOpen(true)}
              className={`flex w-fit max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] transition-colors ${
                keyLocked
                  ? 'border-stamp-500/70 bg-night-950/70 text-stamp-400 hover:border-stamp-400'
                  : 'border-brass-700/50 bg-night-950/60 text-paper-400 hover:border-brass-500/70 hover:text-paper-200'
              }`}
            >
              <KeyRound size={11} className="shrink-0" aria-hidden />
              <span className="truncate">
                {keyLocked
                  ? t('dm.keyChangedBubbleVerified', { nick: dm.peer.nick })
                  : t('dm.keyChangedBubble', { nick: dm.peer.nick })}
                {keyRecovering && <span className="ml-1">· {t('dm.keyRecovery')}</span>}
              </span>
            </button>
          </div>
        )}
        </>
        )}
      </div>
      {library.panel({
        hasMore, loadOlder: () => loadOlder(dmId), sending, disabled: keyLocked || blockedPeer,
        send: (body, parent) => send(dmId, body, parent), jump: jumpToMessage,
      })}
      {jumpButton}
      {reply && <ReplyBar nick={reply.nick} body={reply.body} onCancel={() => setReply(null)} />}
      <TypingLine channelId={dmId} />
      {blockedPeer ? (
        // engelleme: composer yerine kilitli görünümlü pasif bar — Composer
        // bileşenine dokunmadan aynı alan tutulur
        <div className="flex items-center gap-2 border-t border-night-700 bg-night-900/40 px-4 py-3">
          <Ban size={13} className="shrink-0 text-paper-700" aria-hidden />
          <span className="text-xs text-paper-700">{t('dmHome.dmBlockedComposer')}</span>
        </div>
      ) : (
        <Composer
        scope="dm"
        channelId={dmId}
        mentionMembers={dm ? [dm.peer] : gdm!.members.filter((m) => m.id !== myId)}
        // interstitial: doğrulanmış peer'in anahtarı değişince onTrust'a dek kilit
        disabled={keyLocked}
        send={(body) => {
          // guard: kilitliyse store send'e hiç uğranmaz (Composer disabled — savunma katmanı)
          if (keyLocked) throw new Error(t('dm.lockedPlaceholder'));
          const target = reply;
          setReply(null);
          return send(dmId, body, target?.id);
        }}
        sendFile={(file) => {
          if (keyLocked) throw new Error(t('dm.lockedPlaceholder'));
          const target = reply;
          setReply(null);
          return sendWithFile(dmId, file, target?.id);
        }}
        editing={editing}
        edit={(body) =>
          // başarıda bırak — hata durumunda editing kalır, metin geri yüklenir
          editMessage(dmId, editing!.id, body).then(() => setEditing(null))
        }
        onCancelEdit={() => setEditing(null)}
        sending={sending}
        onTyping={() => wsSend({ type: 'typing', channel_id: dmId })}
        onTypingStop={() => wsSend({ type: 'typing', channel_id: dmId, stopped: true })}
        placeholder={
          keyLocked
            ? t('dm.lockedPlaceholder')
            : reply
              ? t('dm.placeholderReply', { name: reply.nick })
              : onClosePanel ? t('composer.placeholder') : dm
                ? t('dm.placeholderDm', { name: dm.peer.nick })
                : t('dm.placeholderGdm', { name: gdm!.name })
        }
      />
      )}
      {adding && gdm && <AddMemberModal gdmId={gdm.id} onClose={() => setAdding(false)} />}
      {profileOpen && dm && <UserCard userId={dm.peer.id} nick={dm.peer.nick} onClose={() => setProfileOpen(false)} />}
      {profileMenu && dm && (
        <MessageContextMenu anchor={profileMenu} onClose={() => setProfileMenu(null)}>
          <button type="button" role="menuitem" className="flex min-h-10 w-full items-center rounded-lg px-2 py-1.5 text-left text-sm text-paper-200 hover:bg-night-700" onClick={() => { setProfileMenu(null); setProfileOpen(true); }}>
            Profili görüntüle
          </button>
        </MessageContextMenu>
      )}
      {fpOpen && dm && (
        // anahtar-değişti balonu + interstitial'in zorla açtığı parmak izi modalı;
        // onTrust = bant dışı karşılaştırma sonrası yeniden doğrulama
        <KeyFingerprintModal
          peerId={dm.peer.id}
          peerNick={dm.peer.nick}
          peerPublicKeyB64={peerKeyB64 ?? undefined}
          verified={isVerified(dm.peer.id)}
          onVerified={() => setVerified(dm.peer.id, true)}
          onTrust={async () => {
            if (!peerKeyB64 || keyRecovering) return;
            setKeyRecovering(true);
            try {
              await rewrapDmKeyFor(dm.id, dm.peer.id, peerKeyB64);
              useSecurityStore.getState().reverifyIdentity(dm.peer.id);
              setVerified(dm.peer.id, true);
              setKeyFlagged(false);
              setFpOpen(false);
            } catch {
              toast.error(t('dm.keyRecoveryFailed'));
            } finally {
              setKeyRecovering(false);
            }
          }}
          onClose={() => setFpOpen(false)}
        />
      )}
      {safety && dm && (
        <SafetyModal peerId={dm.peer.id} peerNick={dm.peer.nick} onClose={() => setSafety(false)} />
      )}
      {showLeave && gdm && (
        <ConfirmDialog
          title={t('leaveGdm.title')}
          message={t('leaveGdm.message', { name: gdm.name })}
          danger
          confirmLabel={t('leaveGdm.confirm')}
          onConfirm={() => {
            void leaveGdm(gdm.id)
              .then(() => showDmHome())
              .catch((err) => {
                toast.error(err instanceof Error ? err.message : t('dm.leaveFailed'));
              });
          }}
          onCancel={() => setShowLeave(false)}
        />
      )}
    </div>
  );
}
