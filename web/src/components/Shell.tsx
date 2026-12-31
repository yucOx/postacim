import NotificationCenter from './NotificationCenter';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import ConfirmDialog from './ConfirmDialog';
import { useEffect, useRef, useState } from 'react';
import { RoomContext, AudioTrack, useTracks } from '@livekit/components-react';
import type { TrackReference } from '@livekit/components-react';
import { Track } from 'livekit-client';
import { Bell, Home, Lock, LogOut, Menu, MessageCircle, Search, Users, X, Settings as SettingsIcon } from 'lucide-react';
import { useAppStore } from '../state/appStore';
import { api } from '../api/client';
import { consumeFirstLogin, type ReviewSession } from './sessionReview';
import SessionReviewModal from './SessionReviewModal';
import { runBootIdentityCheck, useAuthStore } from '../state/authStore';
import { IdentityRecoveryApproval } from './IdentityRecoveryApproval';
import { wsConnect, wsDisconnect, onWsStatus, lastCloseInfo, type WsStatus } from '../ws/socket';
import ServerRail from './ServerRail';
import ChannelSidebar from './ChannelSidebar';
import MemberList from './MemberList';
import ChatView from './ChatView';
import VoiceRoom from './VoiceRoom';
import DmHome from './DmHome';
import DmSidebar from './DmSidebar';
import DmChat from './DmChat';
import IncomingCall from './IncomingCall';
import CallView from './CallView';
import PiPWidget from './PiPWidget';
import CallPopout from './CallPopout';
import SettingsModal from './SettingsModal';
import WhatsNew from './WhatsNew';
import LocalePicker from './LocalePicker';
import { PigeonMark } from './Brand';
import Avatar from './Avatar';
import ProfileModal from './ProfileModal';
import DeviceLockModal from './DeviceLockModal';
import InvitePrompt from './InvitePrompt';
import { deviceOfferDeclined, deviceUnlockSupported, hasDeviceUnlock } from '../crypto/devicekey';
import { startNoise } from '../lib/noise';
import { useChatStore } from '../state/chatStore';
import { useDmChatStore } from '../state/dmChatStore';
import { useTypingStore } from '../state/typingStore';
import { useUnreadStore, unreadCount } from '../state/unreadStore';
import { useSettingsStore } from '../state/settingsStore';
import { useT } from '../i18n/I18nProvider';
import QuickSwitcher from './QuickSwitcher';
import { quickSwitchCopy } from '../i18n/quickSwitch';
import { useI18nStore } from '../i18n/store';
import { hasOpenModal } from './Modal';
import { useVoiceStore } from '../state/voiceStore';
import { useSecurityStore } from '../state/securityStore';
import { readRoute } from '../router';
import { shareGain } from '../lib/callAudio';

export function KeylogStatus({ unavailable, warning, t }: { unavailable: boolean; warning: string | null; t: (key: 'common.keylogUnavailable') => string }): React.ReactNode {
  if (warning) return <div role="alert" className="shrink-0 border-b border-stamp-500/70 bg-stamp-100 px-3 py-1.5"><p className="text-xs font-semibold text-stamp-400">{warning}</p></div>;
  if (unavailable) return <p role="status" className="shrink-0 border-b border-night-700 bg-night-850 px-3 py-1.5 text-xs text-paper-400">{t('common.keylogUnavailable')}</p>;
  return null;
}

/** Uzak sesin TEK oynatıcısı — Shell seviyesinde yaşar: CallStage arama
 *  küçültülünce sökülür, ses kesilmesin diye. CallStage'in içinde ikinci bir
 *  oynatıcı AÇILMAZ: aynı track iki elemandan çalınca yayın sesi düğmesi/
 *  kaydırıcısı yalnız birini kısıyordu, diğeri ana seviyede çalmaya devam
 *  ediyordu ("yayın sesi kapatılmıyor", izlenmeyen yayının sesi geliyordu).
 *  Remote mic audio — invisible <audio> elements. Without this nothing in the
 *  app attaches RemoteAudioTracks (stage tiles are video-only). Local tracks
 *  are never attached (echo). */
function GlobalCallAudio(): React.ReactNode {
  const micTracks = useTracks([Track.Source.Microphone], { onlySubscribed: true });
  const shareTracks = useTracks([Track.Source.ScreenShareAudio], { onlySubscribed: true });
  const volume = useVoiceStore((s) => s.volume);
  const deafened = useVoiceStore((s) => s.deafened);
  // kişi bazlı kısma/susturma (sağ tık menüsünden ayarlanır); kayıt yoksa
  // ana seviye uygulanır
  const userVolumes = useVoiceStore((s) => s.userVolumes);
  const userMuted = useVoiceStore((s) => s.userMuted);
  const shareVolume = useVoiceStore((s) => s.shareVolume);
  const shareMuted = useVoiceStore((s) => s.shareMuted);
  // yalnız İZLENEN yayınların sesi bağlanır — izlenmeyen yayın sessiz
  // (CallStage bildirir: ayrı yayın penceresi > spotlight'taki yayın)
  const activeShareIds = useVoiceStore((s) => s.activeShareIds);
  const shareVol = shareGain({ deafened, muted: shareMuted, master: volume, level: shareVolume });
  return (
    <div style={{ display: 'none' }}>
      {micTracks
        .filter((t) => !t.participant.isLocal)
        .map((t) => {
          const id = t.participant.identity;
          const muted = deafened || !!userMuted[id];
          return (
            <AudioTrack
              key={id}
              trackRef={t}
              volume={muted ? 0 : volume * (userVolumes[id] ?? 1)}
              muted={muted}
            />
          );
        })}
      {shareTracks
        .filter((t) => !t.participant.isLocal && activeShareIds.includes(t.participant.identity))
        .map((t) => (
          <StreamAudioEl
            key={t.participant.identity}
            trackRef={t}
            volume={shareVol}
            muted={deafened || shareMuted}
          />
        ))}
    </div>
  );
}

/** yayın ses elementi — LiveKit'in AudioTrack/gain zincirini BYPASS eder:
 *  track'i doğrudan gizli bir <audio>'ya bağlar, sesi element.volume ile
 *  verir. LiveKit setVolume'ü WebAudio gain düğümü üzerinden dolambaçlı ve
 *  bazı kurulumlarda etkisizdi; element.volume DOM garantili çalışır. */
function StreamAudioEl({
  trackRef,
  volume,
  muted,
}: {
  trackRef: TrackReference;
  volume: number;
  muted: boolean;
}): React.ReactNode {
  const ref = useRef<HTMLAudioElement>(null);
  // bağımlılık trackRef NESNESİ değil track'in kendisi: useTracks her odada
  // track olayında yeni referans nesneleri üretir — nesneye bağlı etki tek
  // yayın sesi yoluyken sesi her seferinde koparıp yeniden bağlıyordu
  const track =
    trackRef.publication?.track ??
    trackRef.participant.getTrackPublication(Track.Source.ScreenShareAudio)?.audioTrack;
  useEffect(() => {
    const el = ref.current;
    if (!el || !track) return;
    el.srcObject = new MediaStream([track.mediaStreamTrack]);
    void el.play().catch(() => {
      // autoplay — izleme bir tıkla başlar, gesture vardır; olmazsa toast/hint var
    });
    return () => {
      el.srcObject = null;
    };
  }, [track]);
  useEffect(() => {
    if (ref.current) ref.current.volume = volume;
  }, [volume]);
  useEffect(() => {
    if (ref.current) ref.current.muted = muted;
  }, [muted]);
  return <audio ref={ref} autoPlay className="hidden" />;
}

export default function Shell() {
  const { t } = useT();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const lock = useAuthStore((s) => s.lock);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [profileModal, setProfileModal] = useState(false);
  const [settingsModal, setSettingsModal] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'account' | 'security' | 'devices' | 'notifications' | 'media' | 'shortcuts'>('account');
  const [deviceOffer, setDeviceOffer] = useState(false);
  const [sessionReview, setSessionReview] = useState<{ userId: string; nick: string; sessions: ReviewSession[]; first: boolean } | null>(null);
  const pendingInvite = useAppStore(s => s.pendingInvite);
  const [switching, setSwitching] = useState(false);
  const switchLabel = quickSwitchCopy[useI18nStore((s) => s.locale)].title;
  const [drawer, setDrawer] = useState<'nav' | 'members' | null>(null);
  const navOpen = drawer === 'nav';
  const closeNav = () => setDrawer(null);
  const selectCommunity = useAppStore((s) => s.selectCommunity);
  const showDmHome = useAppStore((s) => s.showDmHome);
  useEffect(() => {
    const onFreshLogin = (event: Event): void => {
      const detail = (event as CustomEvent<{ userId: string; nick: string }>).detail;
      void api<{ sessions: { id: string; label: string; created_at: number; last_active: number; current: boolean }[] }>('/sessions/active').then((result) => {
        const first = consumeFirstLogin(detail.userId);
        setSessionReview({ ...detail, sessions: result.sessions, first });
      }).catch(() => undefined);
    };
    window.addEventListener('postacim:fresh-login', onFreshLogin);
    return () => window.removeEventListener('postacim:fresh-login', onFreshLogin);
  }, []);
  const openSwitcher = () => {
    setDrawer(null);
    setSwitching(true);
  };
  const shortcuts = useKeyboardShortcuts(openSwitcher);
  const switchButton = (
    <button type="button" onClick={openSwitcher} aria-haspopup="dialog" aria-keyshortcuts={shortcuts.quickAria || undefined}
      className="flex min-h-9 min-w-0 items-center gap-2 rounded-xl border border-night-600 bg-night-950 px-3 text-sm text-paper-300 hover:border-brass-500 hover:text-paper-50">
      <Search size={15} className="shrink-0" />
      <span className="truncate">{switchLabel}</span>
      {shortcuts.quick && <kbd className="ml-2 hidden rounded-md bg-night-700 px-1.5 py-0.5 text-[11px] text-paper-300 sm:block">
        {shortcuts.quick}
      </kbd>}
    </button>
  );
  // mobil drawer: açılınca panele odak, Tab panelde kalır, Escape kapatır —
  // modal/gelen arama katmanları üstteyse drawer Escape'i yutamaz (Modal deseni)
  const drawerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!drawer) return;
    const wide = window.matchMedia(drawer === 'nav' ? '(min-width: 900px)' : '(min-width: 1280px)');
    const onResize = () => { if (wide.matches) setDrawer(null); };
    const panel = drawerRef.current;
    if (!panel) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    panel.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        if (hasOpenModal() || document.querySelector('[data-incoming-call]')) return;
        e.stopPropagation();
        setDrawer(null);
        return;
      }
      if (e.key !== 'Tab' || hasOpenModal() || document.querySelector('[data-incoming-call]')) return;
      const focusables = Array.from(panel.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), a[href], [tabindex]:not([tabindex="-1"]):not(:disabled)',
      )).filter((el) => el.getClientRects().length > 0);
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    wide.addEventListener('change', onResize);
    window.addEventListener('keydown', onKey);
    return () => {
      wide.removeEventListener('change', onResize);
      window.removeEventListener('keydown', onKey);
      if (prevFocus && document.contains(prevFocus)) prevFocus.focus({ preventScroll: true });
    };
  }, [drawer]);
  const loaded = useAppStore((s) => s.loaded);
  const loadBootstrap = useAppStore((s) => s.loadBootstrap);
  const wireEvents = useAppStore((s) => s.wireEvents);
  const channel = useAppStore((s) => s.activeChannel());
  const view = useAppStore((s) => s.view);
  const activeChannelId = useAppStore((s) => s.activeChannelId);
  const activeDm = useAppStore((s) => s.activeDmId
    ? s.dms.find((d) => d.id === s.activeDmId) ?? s.gdms.find((g) => g.id === s.activeDmId)
    : null);
  const room = useVoiceStore((s) => s.room);
  const isDmCall = useVoiceStore((s) => s.isDmCall);
  const callState = useVoiceStore((s) => s.callState);
  const callDmId = callState?.channelId ?? null;
  const joinedVoiceChannel = useVoiceStore((s) => s.joinedChannelId);
  const pip = useVoiceStore((s) => s.pip);
  const popoutOpen = useVoiceStore((s) => s.popoutOpen);
  // arama canlı mı: room bağlantısı ANLIK düşse (ağ köpüğü, yeniden bağlanma)
  // callState hâlâ canlıysa köşe penceresi kaybolmasın — yoksa kullanıcı
  // aramasını 'kaybolmuş' sanır (room-null köşesinde UI tamamen siliniyordu)
  const callAlive = isDmCall && (!!room || callState?.phase === 'active' || callState?.phase === 'ringing');
  const isCallMinimized = callAlive && (pip || view !== 'dm' || activeDm?.id !== callDmId);
  // Yeni görüşmede yerleşimi ekran boyutuna göre başlat.
  const [showCallChat, setShowCallChat] = useState<boolean>();
  useEffect(() => setShowCallChat(undefined), [callDmId]);
  const isCommunityVoiceMinimized =
    !isDmCall &&
    !!joinedVoiceChannel &&
    !!room &&
    !(view === 'community' && channel?.type === 'voice' && activeChannelId === joinedVoiceChannel);
  const showPiP = isCallMinimized || isCommunityVoiceMinimized;
  const dms = useAppStore((s) => s.dms);
  const gdms = useAppStore((s) => s.gdms);
  const openDmChat = useAppStore((s) => s.openDmChat);
  const selectChannel = useAppStore((s) => s.selectChannel);
  const dmMessages = useDmChatStore((s) => s.messages);
  useUnreadStore((s) => s.readMap);
  const unseenSignerWarning = useSecurityStore((s) => s.unseenSignerWarning);
  const dismissUnseenSigner = useSecurityStore((s) => s.dismissUnseenSigner);
  const untrustedKeyWarning = useSecurityStore((s) => s.untrustedKeyWarning);
  const keylogWarning = useSecurityStore((s) => s.keylogWarning);
  const keylogUnavailable = useSecurityStore((s) => s.keylogUnavailable);
  const keylogForkWarning = useSecurityStore((s) => s.keylogForkWarning);
  const identityChangeWarning = useSecurityStore((s) => s.identityChangeWarning);
  const dhUpdateWarning = useSecurityStore((s) => s.dhUpdateWarning);
  const recoveryApproval = useSecurityStore((s) => s.recoveryApproval);
  const approveRecoveryKey = useSecurityStore((s) => s.approveRecoveryKey);
  const rejectRecoveryKey = useSecurityStore((s) => s.rejectRecoveryKey);

  // browser-tab badge: total unread DMs
  const dmUnreadTotal = [...dms, ...gdms].reduce((n, d) => n + unreadCount(d.id, dmMessages[d.id]), 0);
  useEffect(() => {
    document.title = dmUnreadTotal > 0 ? t('shell.tabTitleUnread', { count: dmUnreadTotal }) : t('shell.tabTitle');
  }, [dmUnreadTotal, t]);

  // "bu cihazda hatırla" teklifi — bir kez: desteklenen cihazda, kayıt yoksa ve
  // daha önce reddedilmemişse çıkar. Destek yoksa hiç görünmez.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        if (!(await deviceUnlockSupported())) return;
        if (deviceOfferDeclined()) return;
        if (await hasDeviceUnlock()) return;
        if (alive) setDeviceOffer(true);
      } catch {
        /* destek algısı başarısız → teklif yok, her şey eskisi gibi */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const stopNoise = startNoise();
    // her wire bir unsub döndürür — Shell remount'ta (çıkış→giriş, davet
    // ekranı, nasıl çalışır) handler'lar katlanıyordu: tek message:new N kez
    // çalıyor, N paralel loadBootstrap atıyordu
    const unsubs = [
      wireEvents(),
      useChatStore.getState().wire(),
      useDmChatStore.getState().wire(),
      useTypingStore.getState().wire(),
      useVoiceStore.getState().wire(),
    ];
    wsConnect();
    void loadBootstrap();
    return () => {
      unsubs.forEach((u) => u());
      stopNoise();
      wsDisconnect();
    };
  }, [wireEvents, loadBootstrap]);

  // anahtar defteri doğrulaması — Shell mount'unda bir kez (giriş/kayıt
  // sonrası): defteri çek, zinciri doğrula, kendi kaydını kontrol et
  useEffect(() => {
    const { user, publicKey } = useAuthStore.getState();
    void runBootIdentityCheck(useSecurityStore.getState().runKeyLogCheck, user, publicKey, useAuthStore.getState().signPublicKey);
  }, []);

  // live connection badge — the socket retries forever; this says when it's down
  const [wsStat, setWsStat] = useState<WsStatus>('offline');
  useEffect(() => onWsStatus(setWsStat), []);

  // one-time desktop-notification ask (Discord-style): only while the browser
  // would still show its own prompt ('default'), never twice
  const [notifPrompt, setNotifPrompt] = useState(false);
  const [notifHint, setNotifHint] = useState<string | null>(null);
  useEffect(() => {
    if (!loaded || !user) return;
    if (typeof Notification === 'undefined') return;
    if (Notification.permission !== 'default') return;
    if (useSettingsStore.getState().desktopAsked) return;
    setNotifPrompt(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  // F5 restore: once bootstrap is in, the URL slug decides where you land
  // (the re-auth card sits in front of this — after the password you're back
  // in the same conversation). Unknown ids fall through to the default view.
  const routeApplied = useRef(false);
  useEffect(() => {
    if (!loaded || routeApplied.current) return;
    routeApplied.current = true;
    const r = readRoute();
    if (r?.view === 'dm') {
      if (dms.some((d) => d.id === r.dmId) || gdms.some((g) => g.id === r.dmId)) openDmChat(r.dmId);
    } else if (r?.view === 'community') {
      if (useAppStore.getState().communities.some((c) => c.channels.some((ch) => ch.id === r.channelId)))
        selectChannel(r.channelId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);



  return (
    <div className="flex h-dvh flex-col bg-night-950 text-paper-100">
      {/* rota plakası — the wagon header */}
      <header className="app-bar flex h-14 shrink-0 items-center justify-between gap-2 border-b border-night-700 bg-night-900 px-2 sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            onClick={() => setDrawer('nav')}
            aria-expanded={navOpen}
            aria-controls={navOpen ? 'app-drawer' : undefined}
            aria-label={t('shell.menu')}
            className="ui-tool min-[900px]:hidden"
          >
            <Menu size={18} />
          </button>
          <PigeonMark size={19} className="shrink-0 text-lamp-500" />
          <span className="app-wordmark plate truncate !text-sm !tracking-[0.2em] text-paper-100">{t('shell.brand')}</span>
          {wsStat !== 'open' && (
            <span
              className={`network-badge ml-1 rounded-sm border px-1.5 py-px font-display text-[10px] font-semibold uppercase tracking-[0.16em] ${
                wsStat === 'connecting'
                  ? 'border-lamp-600/70 bg-lamp-100 text-lamp-300'
                  : 'border-stamp-500/70 bg-stamp-100 text-stamp-400'
              }`}
              role="status"
              // kopma teşhisi: hata kodu + kısa açıklama — "ara ara atıyor"
              // şikayetinde 1006 (ağ/suspend/sunucu terminate) ile 4003 (oturum)
              // ayırt edilir
              title={
                wsStat === 'offline' && lastCloseInfo()
                  ? `${lastCloseInfo()!.code} ${lastCloseInfo()!.reason}`.trim()
                  : undefined
              }
            >
              {wsStat === 'connecting' ? t('shell.connecting') : t('shell.offline')}
            </span>
          )}
        </div>
        <div className="hidden min-w-0 sm:flex">{switchButton}</div>
        <div className="flex shrink-0 items-center gap-0.5 text-sm sm:gap-1">
          {view === 'community' && (
            <button type="button" className="ui-tool xl:hidden" onClick={() => setDrawer('members')}
              aria-label={t('dmHome.members')} title={t('dmHome.members')} aria-expanded={drawer === 'members'}>
              <Users size={18} />
            </button>
          )}
          {user && <NotificationCenter key={user.id} owner={user.id} />}
          <button
            onClick={() => setProfileModal(true)}
            className="ui-tool sm:mr-1 sm:px-2"
            title={t('shell.profile')}
            aria-label={[t('shell.profile'), user?.nick].join(' ')}
          >
            {user && <Avatar userId={user.id} label={user.nick} size={28} srcOverride={user.avatar_updated_at ? undefined : null} />}
            <span className="hidden max-w-36 truncate sm:inline">{user?.nick}</span>
          </button>
          <button
            onClick={() => setSettingsModal(true)}
            className="ui-tool"
            title={t('settings.title')}
            aria-label={t('settings.title')}
          >
            <SettingsIcon size={18} />
          </button>
          <div className="hidden min-[440px]:block"><LocalePicker variant="icon" /></div>
          <button onClick={() => void lock()} aria-label={t('shell.lock')} className="ui-tool" title={t('shell.lock')}>
            <Lock size={17} />
          </button>
          <button onClick={() => setConfirmLogout(true)} aria-label={t('shell.logoutTitle')} className="ui-tool ui-danger" title={t('shell.logoutTitle')}>
            <LogOut size={18} />
          </button>
        </div>
      </header>

      {/* tek seferlik masaüstü bildirim teklifi — tarayıcı kendi prompt'unu
          gösterebileceği ('default') durumda sorulur, bir daha asla */}
      {notifPrompt && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-brass-600/40 bg-lamp-100/70 px-3 py-2">
          <Bell size={14} className="shrink-0 text-lamp-500" aria-hidden />
          <span className="min-w-0 flex-1 text-sm text-lamp-300">
            {notifHint ?? t('shell.notifAsk')}
          </span>
          {!notifHint && (
            <>
              <button
                onClick={() => {
                  void Notification.requestPermission().then((perm) => {
                    useSettingsStore.getState().markDesktopAsked();
                    if (perm === 'granted') {
                      useSettingsStore.getState().enableDesktop();
                      setNotifPrompt(false);
                    } else {
                      setNotifHint(t('shell.notifNotGranted'));
                    }
                  });
                }}
                className="btn-lamp !py-1 !text-xs"
              >
                {t('shell.notifYes')}
              </button>
              <button
                onClick={() => {
                  useSettingsStore.getState().markDesktopAsked();
                  setNotifPrompt(false);
                }}
                className="btn-ghost !py-1 !text-xs"
              >
                {t('shell.notifLater')}
              </button>
            </>
          )}
          {notifHint && (
            <button onClick={() => setNotifPrompt(false)} className="btn-ghost !py-1 !text-xs">
              {t('shell.notifOk')}
            </button>
          )}
        </div>
      )}

      {/* anahtar defteri çelişkisi — zincir kopmuş / yeniden yazılmış /
          kimliğimiz başka anahtarla yayınlanıyor: bariz kırmızı */}
      {keylogWarning && (
        <div role="alert" className="shrink-0 border-b border-stamp-500/70 bg-stamp-100 px-3 py-1.5">
          <p className="text-xs font-semibold text-stamp-400">
            {t('shell.keylogWarning', { message: keylogWarning })}
          </p>
        </div>
      )}

      {untrustedKeyWarning && (
        <div role="alert" className="shrink-0 border-b border-stamp-500/70 bg-stamp-100 px-3 py-1.5 text-xs font-semibold text-stamp-400">
          {t('shell.untrustedKeyWarning')}
        </div>
      )}

      {unseenSignerWarning && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-amber-500 bg-amber-50 px-3 py-1.5 text-xs text-amber-950">
          <p role="status">{t('shell.unseenSignerWarning')}</p>
          <button type="button" className="shrink-0 font-semibold underline" onClick={dismissUnseenSigner}>
            {t('shell.dismissSignerNotice')}
          </button>
        </div>
      )}

      {keylogUnavailable && !keylogWarning && (
        <KeylogStatus unavailable warning={keylogWarning} t={t} />
      )}

      {/* dh_update self-update duyurusu imza doğrulamasını geçemedi (Faz 5d) —
          aynı kırmızı bant altyapısı */}
      {dhUpdateWarning && (
        <div className="shrink-0 border-b border-stamp-500/70 bg-stamp-100 px-3 py-1.5">
          <p className="text-xs font-semibold text-stamp-400">{t('shell.dhUpdateWarning')}</p>
        </div>
      )}

      {/* Faz 6: başka bir istemci farklı anahtar defteri head'i gördü —
          fork kanıtı (gözlemsel). Daha düşük panik tonu, farklı eylem
          önerisi (bant dışı damga karşılaştırması) */}
      {keylogForkWarning && (
        <div className="shrink-0 border-b border-stamp-500/70 bg-stamp-100 px-3 py-1.5">
          <p className="text-xs font-semibold text-stamp-400">{t('shell.keylogForkWarning')}</p>
        </div>
      )}

      {identityChangeWarning && (
        <div className="shrink-0 border-b border-stamp-500/70 bg-stamp-100 px-3 py-1.5">
          <p className="text-xs font-semibold text-stamp-400">{t('shell.identityChanged', { name: identityChangeWarning })}</p>
        </div>
      )}

      {recoveryApproval && (
        <IdentityRecoveryApproval changedAt={recoveryApproval.changedAt} onApprove={approveRecoveryKey} onReject={rejectRecoveryKey} />
      )}

      <div className="flex min-h-0 flex-1 max-[899px]:pb-14">
        {/* desktop rails */}
        <div role="navigation" aria-label={t('shell.drawerLabel')} className="hidden min-[900px]:flex">
          <ServerRail onOpenSettings={() => setSettingsModal(true)} />
          {view === 'community' && <ChannelSidebar />}
          {view === 'dm' && <DmSidebar />}
        </div>

        {view === 'dm' ? (
          <main className="flex min-w-0 flex-1 flex-col">
            {isDmCall && !isCallMinimized ? (
              // sohbet paneli CallView'ın chat prop'unda — tam ekran
              // kapsayıcısının İÇİNDE render edilir (dışarıda olsa tam
              // ekranda görünmez kalırdı)
              <>
                <CallView
                  showChat={showCallChat}
                  onToggleChat={setShowCallChat}
                  chat={
                    activeDm ? (
                      <DmChat key={activeDm.id} dmId={activeDm.id} onClosePanel={() => setShowCallChat(false)} />
                    ) : null
                  }
                />
              </>
            ) : activeDm ? (
              <DmChat key={activeDm.id} dmId={activeDm.id} />
            ) : (
              <DmHome />
            )}
          </main>
        ) : (
          <main className="flex min-w-0 flex-1 flex-col">
            {!loaded ? (
              <div role="status" className="flex min-h-0 flex-1 flex-col gap-5 overflow-hidden p-4 motion-safe:animate-pulse">
                <span className="sr-only">{t('shell.loading')}</span>
                <div aria-hidden className="h-6 w-36 shrink-0 rounded-lg bg-night-700" />
                {[75, 40, 58, 84].map((width) => (
                  <div key={width} aria-hidden className="flex shrink-0 gap-3">
                    <div className="size-9 rounded-xl bg-night-700" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3 w-24 rounded bg-night-700" />
                      <div className="h-4 rounded bg-night-800" style={{ width: `${width}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            ) : channel ? (
              channel.type === 'text' ? (
                // key: kanal değişince taslak/reply/scroll state'i taşımasın
                <ChatView key={channel.id} channelId={channel.id} channelName={channel.name} />
              ) : (
                <VoiceRoom channelId={channel.id} channelName={channel.name} />
              )
            ) : (
              <div className="flex flex-1 items-center justify-center text-sm text-paper-500">
                {t('shell.selectCommunity')}
              </div>
            )}
          </main>
        )}
        {view === 'community' && (
          <div role="complementary" aria-label={t('dmHome.members')} className="hidden xl:flex">
            <MemberList />
          </div>
        )}
      </div>

      {/* Persistent mobile navigation, Discord-style. Keeps primary destinations
          reachable without reopening the drawer after every conversation switch. */}
      <nav className="mobile-bottom-nav" aria-label={t('shell.drawerLabel')}>
        <button type="button" className={view === 'community' ? 'is-active' : ''}
          onClick={() => { selectCommunity(useAppStore.getState().activeCommunityId ?? useAppStore.getState().communities[0]?.id ?? ''); closeNav(); }}
          aria-current={view === 'community' ? 'page' : undefined}>
          <Home size={18} /><span>{t('shell.brand')}</span>
        </button>
        <button type="button" className={view === 'dm' ? 'is-active' : ''}
          onClick={() => { showDmHome(); closeNav(); }} aria-current={view === 'dm' ? 'page' : undefined}>
          <MessageCircle size={18} /><span>{t('nav.dmHome')}</span>
        </button>
        <button type="button" onClick={() => setDrawer('nav')} aria-label={t('shell.menu')}>
          <Menu size={18} /><span>{t('shell.menu')}</span>
        </button>
      </nav>

      {/* mobile drawer — rail + channels as one pull-out sorting tray */}
      {drawer && (
        <div className="fixed inset-0 z-40" role="presentation">
          <div className="absolute inset-0 bg-night-950/80" onClick={closeNav} aria-hidden />
          <div
            id="app-drawer"
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-label={t(navOpen ? 'shell.drawerLabel' : 'dmHome.members')}
            tabIndex={-1}
            className={`absolute inset-y-0 flex max-w-[calc(100vw-12px)] flex-col animate-seal-in bg-night-900 shadow-2xl outline-none ${navOpen ? 'left-0' : 'right-0'}`}
          >
            <div className="flex items-center justify-between border-b border-night-700 px-3 py-1">
              {navOpen ? switchButton : <span className="font-semibold">{t('dmHome.members')}</span>}
              <button className="ui-tool" onClick={closeNav} aria-label={t('call.close')}><X size={19} /></button>
            </div>
            <div className="flex min-h-0 flex-1">
              {navOpen ? <>
                <ServerRail onNavigate={closeNav} onOpenSettings={() => { closeNav(); setSettingsModal(true); }} />
                {view === 'community' ? <ChannelSidebar onNavigate={closeNav} /> : <DmSidebar onNavigate={closeNav} />}
              </> : <MemberList />}
            </div>
          </div>
        </div>
      )}

      {sessionReview && <SessionReviewModal nick={sessionReview.nick} sessions={sessionReview.sessions} first={sessionReview.first} onClose={() => setSessionReview(null)} onManage={() => { setSessionReview(null); setSettingsTab('devices'); setSettingsModal(true); }} />}
      {user && <WhatsNew key={user.id} account={user.id}
        paused={!!(room || callState || joinedVoiceChannel || pendingInvite || deviceOffer || switching || profileModal || settingsModal || confirmLogout || drawer)} />}
      {switching && <QuickSwitcher onClose={() => setSwitching(false)} />}
      {profileModal && <ProfileModal onClose={() => setProfileModal(false)} />}
      {confirmLogout && (
        <ConfirmDialog
          title={t('shell.logoutTitle')}
          message={t('shell.logoutConfirm')}
          danger
          confirmLabel={t('shell.logout')}
          onCancel={() => setConfirmLogout(false)}
          onConfirm={() => { setConfirmLogout(false); void logout(); }}
        />
      )}
      {settingsModal && <SettingsModal initialTab={settingsTab} onClose={() => setSettingsModal(false)} />}
      {deviceOffer && <DeviceLockModal onClose={() => setDeviceOffer(false)} />}
      <InvitePrompt />
      {showPiP && !popoutOpen && <PiPWidget />}
      {showPiP && popoutOpen && <CallPopout />}
      {room && (
        <RoomContext.Provider value={room}>
          <GlobalCallAudio />
        </RoomContext.Provider>
      )}
      <IncomingCall />
    </div>
  );
}
