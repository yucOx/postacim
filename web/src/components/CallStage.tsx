import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ParticipantTile, useParticipants, useTracks, useIsMuted, VideoTrack } from '@livekit/components-react';
import { Track } from 'livekit-client';
import type { Participant } from 'livekit-client';
import type { TrackReference } from '@livekit/components-react';
import { Ellipsis, Eye, Maximize2, MicOff, PictureInPicture2, ShieldCheck, Volume2, VolumeX } from 'lucide-react';
import { nickFor } from '../lib/nick';
import { useT } from '../i18n/I18nProvider';
import { useVoiceStore } from '../state/voiceStore';
import { useAppStore } from '../state/appStore';
import { useAuthStore } from '../state/authStore';
import { useSafeIsSpeaking } from '../lib/speaking';
import ConnectionBadge from './ConnectionBadge';
import Avatar from './Avatar';
import StreamWindow from './StreamWindow';
import ParticipantMenu from './ParticipantMenu';
import StreamWatchers from './StreamWatchers';
import { hasOpenModal } from './Modal';
import { audibleShareIds } from '../lib/callAudio';
import './SpeakingTile.css';
import { GRID_GAP, tileGrid } from '../lib/tileGrid';

function MuteBadgeInner({ participant }: { participant: Participant }): React.ReactNode {
  const { t } = useT();
  const isMuted = useIsMuted({ participant, source: Track.Source.Microphone });
  if (!isMuted) return null;
  return (
    <div
      className="pointer-events-none absolute bottom-2 right-2 z-10 flex h-6 w-6 items-center justify-center rounded-full border border-stamp-500/70 bg-night-950/90 text-stamp-400 shadow-md"
      title={t('call.micOffBadge')}
    >
      <MicOff size={13} />
    </div>
  );
}

function MuteBadge({ participant, isScreen }: { participant?: Participant; isScreen?: boolean }): React.ReactNode {
  if (!participant || isScreen) return null;
  return <MuteBadgeInner participant={participant} />;
}

function NamePlate({
  participant,
  identity,
  isLocal,
  isScreen,
  isFocus,
  silentStream,
}: {
  participant?: Participant;
  identity: string;
  isLocal: boolean;
  isScreen: boolean;
  isFocus?: boolean;
  /** yayın ses track'i yok — izleyici sessiz yayını bozuk sesle
   *  karıştırmasın (yayıncıya zaten toast gidiyor) */
  silentStream?: boolean;
}): React.ReactNode {
  const { t } = useT();
  // medya gönderen atfı: Ed25519 imzalı duyuru doğrulanmış mı (kötü sunucunun
  // hayalet identity'si imzalıyamaz → rozet çıkmaz)
  const attested = useVoiceStore((s) => !!s.attested[identity]);
  return (
    <span className="pointer-events-none absolute bottom-2 left-2 z-10 flex max-w-[calc(100%-3rem)] items-center gap-1.5 rounded-sm border border-brass-700/60 bg-night-950/85 px-2 py-0.5">
      <span className="truncate font-display text-xs font-semibold uppercase tracking-[0.1em] text-paper-50">
        {nickFor(identity)}
        {isLocal && ` (${t('call.nameSelf')})`}
      </span>
      {participant && !isScreen && <ConnectionBadge participant={participant} />}
      {attested && !isLocal && (
        <span className="flex shrink-0 text-verify-400" title={t('call.verifiedSender')}>
          <ShieldCheck size={11} aria-hidden />
        </span>
      )}
      {isScreen && <span className="shrink-0 font-mono text-[9px] text-lamp-400">{t('call.nameScreen')}</span>}
      {isFocus && <span className="shrink-0 font-mono text-[9px] text-lamp-400">{t('call.nameFocus')}</span>}
      {silentStream && (
        <span
          className="flex shrink-0 items-center gap-0.5 font-mono text-[9px] text-stamp-400"
          title={t('stream.silentHint')}
        >
          <VolumeX size={10} /> {t('stream.silent')}
        </span>
      )}
    </span>
  );
}

// livekit's ParticipantTile renders its own (unstyled) nameplate + mute badges
// which overlap ours — hide them wherever we draw our own plate
// CallStage'in sökülüp yeniden monte edilmesi arasında yaşayan sahne belleği:
// minimize/kanal değişimi bileşeni söker, açık yayın penceresi + spotlight +
// yerleşim tercihi kayboluyordu. Ölü kimlikler bileşen içindeki temizlik
// effect'leriyle düşer — yeni aramaya bayat state taşınmaz.
const stageMemory: {
  spotlight: string | null;
  shareLayout: 'focus' | 'side';
  streamWindowId: string | null;
} = { spotlight: null, shareLayout: 'focus', streamWindowId: null };

const TILE_HIDE =
  ' [&_.lk-participant-name]:hidden [&_.lk-track-muted-indicator-microphone]:hidden [&_.lk-track-muted-indicator-camera]:hidden';

// kamerayı kapatan katılımcının döşemesi bu oranda "video kutusu" çizer —
// webcam'ler ezici çoğunlukla 16:9 (trackAspect'in bilinmeyen-oran
// fallback'i de 16/9): kapalı-kamera kutusu açık-kamera görüntüsüyle
// aynı boyutta durur
const AVATAR_ASPECT = 16 / 9;

/** object-contain video'nun gerçekte kapladığı dikdörtgen — SpeakingTile
 *  [container-type:size] olduğu için cq birimleri tile boyutunu verir;
 *  letterbox matematiği birebir hesaplanır (contain = min(100cqw, 100cqh·r)
 *  × min(100cqh, 100cqw/r)). İsim/mikrofon plakası ve tıklama hedefi KAMERA
 *  GÖRÜNTÜSÜNÜN üstünde durur (Discord), alttaki karanlık bantta değil.
 *  onClick verilirse tıklama YALNIZ bu kutuda çalışır — karanlık letterbox
 *  bantları tıklamayı yutar (odak değişmez), imleç de yalnız görüntüde
 *  pointer olur. */
function VideoFit({
  aspect,
  children,
  onClick,
  innerRef,
  fill = false,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onDoubleClick,
}: {
  aspect: number | null;
  children?: React.ReactNode;
  onClick?: () => void;
  /** görüntü dikdörtgeni elementi — tekerlek dinleyicisi buraya takılır
   *  (pointer olayları bu div'i hedefler, kardeş katmanlara inmez) */
  innerRef?: React.Ref<HTMLDivElement>;
  fill?: boolean;
  onPointerDown?: (e: React.PointerEvent) => void;
  onPointerMove?: (e: React.PointerEvent) => void;
  onPointerUp?: (e: React.PointerEvent) => void;
  onDoubleClick?: (e: React.MouseEvent) => void;
}): React.ReactNode {
  const r = aspect && aspect > 0 ? aspect : 16 / 9;
  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
      <div
        ref={innerRef}
        onClick={onClick}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={onDoubleClick}
        className={`relative ${onClick || onPointerDown ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none'}`}
        style={{
          width: fill ? '100%' : `min(100cqw, calc(100cqh * ${r}))`,
          height: fill ? '100%' : `min(100cqh, calc(100cqw / ${r}))`,
        }}
      >
        {children}
      </div>
    </div>
  );
}

// yayınun gerçek en-boy oranı — tile'ı görüntüye tam oturtmak için (Discord:
// pencere görüntünün şeklini takip eder, kırpma/boş bant olmaz). Boyut
// henüz bilinmiyorsa null → 16:9 varsayılanı kullanılır.
function trackAspect(t: TrackReference): number | null {
  const track = t.publication?.track;
  if (!track) return null;
  const dims = (track as unknown as { dimensions?: { width?: number; height?: number } }).dimensions;
  if (dims?.width && dims?.height) return dims.width / dims.height;
  try {
    const s = (track as unknown as { mediaStreamTrack?: MediaStreamTrack }).mediaStreamTrack?.getSettings();
    if (s?.width && s?.height) return s.width / s.height;
  } catch {
    // bazı tarayıcılar remote track'te getSettings'i boş döndürür — düş
  }
  return null;
}

interface SpeakingTileProps {
  participant?: Participant;
  isScreen?: boolean;
  active?: boolean;
  /** video/avatarun gerçek en-boy oranı — ring TAM OLARAK görüntünün
   *  çevresine çizilir (letterbox karanlık bantlarına değil, Discord gibi).
   *  Verilmezse ring tile'ın tümüne çizilir (geriye dönük uyumluluk). */
  aspect?: number | null;
  fill?: boolean;
  className?: string;
  children?: React.ReactNode;
  onClick?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  title?: string;
  style?: React.CSSProperties;
}

function SpeakingTile({
  participant,
  isScreen = false,
  active = false,
  fill,
  aspect,
  className = '',
  children,
  onClick,
  onContextMenu,
  title,
  style,
}: SpeakingTileProps): React.ReactNode {
  const { t } = useT();
  const isSpeaking = useSafeIsSpeaking(participant);
  const menuLabel = participant
    ? `${nickFor(participant.identity)} · ${t(participant.isLocal ? 'call.controls' : 'ctx.userVolume')}`
    : '';
  // kart çerçevesi yok (Discord: video doğrudan koyu zeminde durur); konuşma
  // ve odak geri bildirimi yalnız ince bir ring olarak çizilir — VideoFit
  // matematiğiyle görüntünün dikdörtgenine oturur. ring-inset şart: dışa çizilen
  // ring video tile kenarına değince overflow-hidden tarafından kırpılıyordu
  const ring = !isScreen && isSpeaking
    ? 'rounded-md ring-inset ring-2 ring-verify-500 shadow-[0_0_12px_rgba(53,169,126,0.45)]'
    : active
      ? 'rounded-md ring-inset ring-1 ring-lamp-500/50'
      : '';
  return (
    <div
      onClick={onClick}
      onContextMenu={onContextMenu}
      title={title}
      style={style}
      className={`[container-type:size] transition-shadow duration-150 ${aspect === undefined ? ring : ''} ${className}`}
    >
      {children}
      <VideoFit aspect={aspect ?? null} fill={fill}>
        <div className="tile-indicators absolute inset-0">
          {participant && onContextMenu && !isScreen && (
            <button
              type="button"
              className="participant-options pointer-events-auto absolute top-1.5 left-1.5 z-20 grid size-9 place-items-center rounded-xl bg-night-950/85 text-paper-100 transition-colors hover:bg-night-700"
              aria-haspopup="dialog"
              aria-label={menuLabel}
              title={menuLabel}
              onClick={onContextMenu}
            >
              <Ellipsis size={18} />
            </button>
          )}
          {!isScreen && isSpeaking && (
            <span aria-hidden className="speaking-level pointer-events-none absolute top-2 left-1/2 z-10 flex h-6 -translate-x-1/2 items-center gap-0.5 rounded-full bg-night-950/90 px-2 text-verify-400">
              <i /><i /><i />
            </span>
          )}
          {ring && aspect !== undefined && <div className={`absolute inset-0 ${ring}`} />}
        </div>
      </VideoFit>
    </div>
  );
}

interface TileProps {
  trackRef: TrackReference;
  isScreen?: boolean;
  isFocus?: boolean;
  /** uzak yayın ses track'i yok — plakada "sessiz yayın" rozeti */
  silent?: boolean;
  /** absolute overlay inside the tile (e.g. the sharer's stop button) */
  overlay?: React.ReactNode;
  onContextMenu?: (e: React.MouseEvent) => void;
  /** video görüntüsüne tıklama (Discord: kamera → grid, yayın → yan yana) */
  onVideoClick?: () => void;
}

/** Odak modunun büyük döşemesi — yalnız KAMERA GÖRÜNTÜSÜ tıklanabilir
 *  (VideoFit kutusu); karanlık letterbox alanına tıklamak hiçbir şey yapmaz.
 *  Odaklı YAYINDA (isFocus+isScreen): fare tekerleğiyle 1-4x yakınlaştırma,
 *  sürükleyerek gezinme, çift tık sıfırlama, sığdır/doldur düğmesi. */
function VideoTile({ trackRef, isScreen = false, isFocus = false, silent = false, overlay, onContextMenu, onVideoClick }: TileProps): React.ReactNode {
  const { t } = useT();
  const aspect = trackAspect(trackRef);
  const interactive = isFocus && isScreen;
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [fill, setFill] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const fitRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ sx: number; sy: number; bx: number; by: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);

  const resetView = (): void => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // wheel zoom — passive:false şart, aksi hâlde sayfa kayar ve preventDefault
  // yok sayılır. İKİ elemente takılır: VideoFit'in görüntü dikdörtgeni (pointer
  // olayları orayı hedefler, kardeş katmanlar event'i görmez) + tile sarmalayıcı
  // (letterbox bantları + BROWSER TAM EKRAN modu — fullscreen elementinin
  // alt ağacında yalnız sarmalayıcı render edilir)
  useEffect(() => {
    if (!interactive) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      setZoom((z) => {
        const next = Math.min(4, Math.max(1, z * (e.deltaY > 0 ? 0.9 : 1.1)));
        if (next <= 1.01) setPan({ x: 0, y: 0 });
        return next;
      });
    };
    const onDbl = (e: Event): void => {
      e.preventDefault();
      resetView();
    };
    const els = [fitRef.current, wrapRef.current].filter((el): el is HTMLDivElement => !!el);
    for (const el of els) {
      el.addEventListener('wheel', onWheel, { passive: false });
      el.addEventListener('dblclick', onDbl);
    }
    return () => {
      for (const el of els) {
        el.removeEventListener('wheel', onWheel);
        el.removeEventListener('dblclick', onDbl);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interactive]);

  const enterFullscreen = (): void => {
    const el = wrapRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    void el.requestFullscreen?.().catch(() => {
      // izin/red — yoksay
    });
  };

  const onPointerDown = (e: React.PointerEvent): void => {
    if (!interactive || zoom <= 1) return;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    dragRef.current = { sx: e.clientX, sy: e.clientY, bx: pan.x, by: pan.y, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent): void => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) d.moved = true;
    setPan({ x: d.bx + dx, y: d.by + dy });
  };
  const onPointerUp = (): void => {
    const d = dragRef.current;
    dragRef.current = null;
    if (d?.moved) suppressClick.current = true; // sürükleme = gezinme, tık sayılmaz
  };

  return (
    <SpeakingTile
      participant={trackRef.participant}
      isScreen={isScreen}
      aspect={aspect}
      fill={fill}
      onContextMenu={onContextMenu}
      className={`relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-md ${fill ? '[&_video]:object-cover' : '[&_video]:object-contain'}`}
    >
      <div
        ref={wrapRef}
        className={`h-full w-full ${TILE_HIDE}`}
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: 'center',
          cursor: interactive && zoom > 1 ? 'grab' : undefined,
          transition: dragRef.current ? 'none' : 'transform 0.15s ease-out',
        }}
      >
        <ParticipantTile trackRef={trackRef} className="h-full w-full [&_video]:h-full [&_video]:w-full" />
      </div>
      <VideoFit
        aspect={aspect}
        innerRef={fitRef}
        fill={fill}
        onClick={() => {
          if (suppressClick.current) {
            suppressClick.current = false;
            return;
          }
          onVideoClick?.();
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={interactive ? resetView : undefined}
      >
        <NamePlate
          participant={trackRef.participant}
          identity={trackRef.participant.identity}
          isLocal={trackRef.participant.isLocal}
          isScreen={isScreen}
          isFocus={isFocus}
          silentStream={silent}
        />
        <MuteBadge participant={trackRef.participant} isScreen={isScreen} />
      </VideoFit>
      <VideoFit aspect={aspect} fill={fill}>
        <div className={`tile-tools absolute inset-x-2 top-2 flex flex-wrap items-start gap-1.5 ${isScreen ? '' : 'pl-10'}`}>
          {overlay}
          {isFocus && (
            // sağ üst: tam ekran + sığdır/doldur + yakınlaştırma sıfırla
            <div className="pointer-events-auto ml-auto flex gap-1">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  enterFullscreen();
                }}
                className="rounded-md border border-night-700 bg-night-950/85 p-1.5 text-paper-300 transition-colors hover:text-paper-100"
                title={t('stream.fullscreen')}
                aria-label={t('stream.fullscreen')}
              >
                <Maximize2 size={12} />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setFill((v) => !v);
                }}
                className="rounded-md border border-night-700 bg-night-950/85 px-2 py-1 text-[11px] font-semibold text-paper-300 transition-colors hover:text-paper-100"
                title={fill ? t('stream.fit') : t('stream.fill')}
                aria-pressed={fill}
              >
                {fill ? t('stream.fit') : t('stream.fill')}
              </button>
              {zoom > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    resetView();
                  }}
                  className="rounded-md border border-night-700 bg-night-950/85 px-2 py-1 font-mono text-[11px] font-semibold text-lamp-300 transition-colors hover:text-paper-100"
                  title={t('stream.zoomReset')}
                >
                  {Math.round(zoom * 100)}% ↺
                </button>
              )}
            </div>
          )}
        </div>
      </VideoFit>
    </SpeakingTile>
  );
}

/** ızgara ölçümü —, dizilimi saf tileGrid hesaplar
 *  (web/src/lib/tileGrid.ts: N döşemeyi alana olabildiğince büyük yerleştirir).
 *  Ölçüm ResizeObserver ile: alan değişince (pencere, sohbet paneli, katılımcı
 *  sayısı) dizilim kendiliğinden yeniden hesaplanır. */
function useTileGrid(count: number, aspect: number) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  // callback ref: sahne boş/odak dalındayken ızgara elementi sonra mount olur;
  // bu yüzden gözlemci mount anına bağlı (boş deps'li effect değil)
  const ref = useCallback((node: HTMLDivElement | null) => setEl(node), []);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = (): void => {
      const cs = getComputedStyle(el);
      setSize({
        w: el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
        h: el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom),
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return { ref, ...tileGrid(count, aspect, size.w, size.h) };
}

/** Shared call stage for 1:1 calls and community voice rooms.
 *  Built from PARTICIPANTS, not tracks — a camera-off peer still owns their
 *  slot (avatar placeholder) and their video lands exactly there when they
 *  turn it on. A screen share, when present, is ALWAYS the dominant tile with
 *  a camera strip below (Discord style); otherwise cameras fill the area.
 *  Discord-style spotlight: clicking any tile enlarges that participant (their
 *  screen share if they have one, else camera); clicking again returns to the
 *  automatic layout. Screen shares are never cropped — they letterbox. */
export default function CallStage({
  emptyLabel,
  dockH = 0,
  onMediaChange,
}: {
  emptyLabel?: string;
  /** altta mutlak duran kontrol panelinin yüksekliği (px) — video alanı
   *  onun altına girmesin diye alt boşluk bırakılır */
  dockH?: number;
  onMediaChange?: (media: import('../lib/callSplit').CallMedia) => void;
}): React.ReactNode {
  const { t } = useT();
  const participants = useParticipants();
  const tracks = useTracks([Track.Source.Camera, Track.Source.ScreenShare], {
    onlySubscribed: false,
  });
  // livekit v2 disables a camera by MUTING the published track, not
  // unpublishing it — muted refs would keep rendering and paint black
  // <video> tiles. Treat a muted track as "camera off" so the participant's
  // avatar placeholder comes back instead.
  const live = (t: TrackReference): boolean => !!t.publication && !t.publication.isMuted;
  const screens = tracks.filter((t) => t.source === Track.Source.ScreenShare && live(t));
  // hangi yayınlarda SES track'i var? Yayıncının tarayıcısı getDisplayMedia'dan
  // audio alamadıysa (pencere her yerde; Linux'ta ekran da) ScreenShareAudio
  // publication'ı hiç oluşmaz — izleyici "sessiz yayın" rozetiyle ayırt eder
  const shareAudioRefs = useTracks([Track.Source.ScreenShareAudio], { onlySubscribed: false });
  const shareAudioTrackIds = new Set(
    shareAudioRefs.filter((r) => r.publication).map((r) => r.participant.identity),
  );
  const streamSilent = (identity: string): boolean => !shareAudioTrackIds.has(identity);
  const camByIdentity = new Map<string, TrackReference>();
  for (const t of tracks) {
    if (t.source === Track.Source.Camera && live(t) && !camByIdentity.has(t.participant.identity)) {
      camByIdentity.set(t.participant.identity, t);
    }
  }
  const media = screens.length ? 'screen' : camByIdentity.size ? 'video' : 'audio';
  useLayoutEffect(() => { onMediaChange?.(media); }, [media, onMediaChange]);

  // manual spotlight — tracks the exact video clicked ("screen:<id>" /
  // "cam:<id>"), Discord-style: clicking a camera focuses the camera even if
  // that person also shares their screen
  //
  // CallStage minimize/kanal değişiminde SÖKÜLÜR (Shell koşullu mount) —
  // açık yayın penceresi + spotlight + yerleşim kayboluyordu. Modül belleği
  // remount'ta geri yükler; ölü kimlikleri aşağıdaki temizlik effect'leri
  // düşürür (yeni aramada bayat state taşınmaz).
  const [spotlight, setSpotlightRaw] = useState(stageMemory.spotlight);
  const setSpotlight = (v: string | null): void => {
    stageMemory.spotlight = v;
    setSpotlightRaw(v);
  };
  const spotId = spotlight?.split(':')[1] ?? null;

  // Discord tarzı sağ tık: kutuya sağ tık → kişi/yayın ses menüsü
  const [ctxTarget, setCtxTarget] = useState<{ x: number; y: number; identity: string; nick: string; hasShare: boolean; isSelf: boolean } | null>(null);
  const openCtx = (identity: string, nick: string, hasShare: boolean) => (e: React.MouseEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    const anchor = e.currentTarget.getBoundingClientRect();
    const keyboard = e.clientX === 0 && e.clientY === 0;
    setCtxTarget({
      x: keyboard ? anchor.left : e.clientX,
      y: keyboard ? anchor.bottom : e.clientY,
      identity,
      nick,
      hasShare,
      isSelf: identity === useAuthStore.getState().user?.id,
    });
  };

  const toggleScreen = useVoiceStore((s) => s.toggleScreen);
  // paylaşım görünümü yerleşimi: odak (büyük + sağ şerit) / yan yana eşit bölmeler
  const [shareLayout, setShareLayoutRaw] = useState<'focus' | 'side'>(stageMemory.shareLayout);
  const setShareLayout = (v: 'focus' | 'side'): void => {
    stageMemory.shareLayout = v;
    setShareLayoutRaw(v);
  };
  // izleyici yayın sesi: 0-1 + sessize alma (ekran paylaşımı sesi)
  // yayın sesi seviyesi/kesme store'da — sağ tık menüsü ve sahne kontrolü
  // aynı değeri paylaşsın (iki ayrı gerçek olmasın)
  const shareVolume = useVoiceStore((s) => s.shareVolume);
  const setShareVolume = useVoiceStore((s) => s.setShareVolume);
  const shareMuted = useVoiceStore((s) => s.shareMuted);
  const toggleShareMuted = useVoiceStore((s) => s.toggleShareMuted);

  // İZLEYİCİ SAYACI: sunucudan gelen stream_watch listesi — CANLI rozetinin
  // yanında göz ikonu + sayı çizer. Kendi user_id'imiz sayılmaz (kendini
  // izlemek sayaç değildir); DM aramasında sunucu relay yapmadığından 0 kalır.
  const callChannelId = useVoiceStore((s) => (s.isDmCall ? s.callState?.channelId : s.joinedChannelId));
  const streamWatchers = useAppStore((s) => s.streamWatchers);
  const meId = useAuthStore((s) => s.user?.id);
  // izleyen herkes sayılır (burada ben yokum: önizleme yalnız İZLENMEYEN
  // yayın için açılıyor); kapsülün kendisi StreamWatchers
  const watcherCountFor = (identity: string): number => streamWatchers[callChannelId ?? '']?.[identity]?.length ?? 0;

  const toggleSpotlight = (kind: 'screen' | 'cam', identity: string): void => {
    const key = `${kind}:${identity}`;
    if (spotlight === key) {
      setSuppressAutoFocus(true);
      setSpotlight(null);
      return;
    }
    // büyütme anındaki yerleşimi mühürle — küçültünce buraya dön (bayat
    // eski 'side' tercihi istemsizce yan yana düzen açmasın)
    returnLayout.current = shareLayout;
    setSpotlight(key);
  };

  // odağa geçmeden önceki yayın yerleşimi — odaklı kamerayı küçültünce
  // geldiğin yerleşime dön (side'dan büyüttüysen side'a düş)
  const returnLayout = useRef<'focus' | 'side'>('focus');
  // kullanıcı odaktan açıkça ÇIKTI: kendi yayını canlı olsa bile oto-odak
  // (kendi yayınını büyütme) bir sonraki paylaşım başlayana kadar kapalı —
  // yoksa odaktan çıkmak tek tıkla olmuyordu (çıkınca kendi yayını büyüyordu)
  //
  // REF DEĞİL STATE: bu bayrak render sırasında okunuyor; ref mutasyonu
  // render tetiklemediği için "odaktan çık" bazen etkisiz kalıyordu (çıkış
  // yapıldı ama kendi yayınınız yine büyük görünüyordu).
  const [suppressAutoFocus, setSuppressAutoFocus] = useState(false);
  const spotCam = (identity: string): void => {
    returnLayout.current = shareLayout;
    // elle odaklanınca oto-büyütme baskısı kalkar — yoksa odaktan çıkınca
    // bir sonraki render'da kendi yayınınız yine büyük çıkıyordu
    setSuppressAutoFocus(false);
    setSpotlight(`cam:${identity}`);
  };
  // tek tıkta tam çıkış — izlenen yayına geri ZIPLAMA yok; çıkış = çıkış.
  // Yayın canlı kalırsa canlı rozetinden tekrar izlenir
  const releaseSpot = (): void => {
    setSuppressAutoFocus(true);
    setSpotlight(null);
    setShareLayout(returnLayout.current);
  };

  // bir yayını izlemeye başla (canlı döşemesi / şerit / side bölmesi) — çıkışta
  // hep düz kamera düzenine dönmek için yerleşimi odak'a sabitleriz
  const watchScreen = (identity: string): void => {
    returnLayout.current = 'focus';
    setSuppressAutoFocus(false);
    setSpotlight(`screen:${identity}`);
    setShareLayout('focus');
  };
  // izlemeyi bırak: spotlight'ı bırak + kamera düzenine dön — returnLayout'a
  // güvenme, eski 'side' tercihi yayını tekrar büyük gösterebilir
  const unwatch = (): void => {
    setSuppressAutoFocus(true);
    setSpotlight(null);
    setShareLayout('focus');
  };

  // İZLENMEYEN uzak yayın izleyicide HİÇ render edilmez (içerik preview'ı bile
  // değil) — yalnız yayıncının kendi döşemesinde "canlı" rozet butonu belirir;
  // rozete tıklayınca izlenir, izlemeyi bırakınca yayın tamamen kaybolur ve
  // rozet geri gelir. Bu yüzden kamera durumundan bağımsız çalışır.
  const shareByIdentity = new Map(
    screens.filter((t) => !t.participant.isLocal).map((t) => [t.participant.identity, t]),
  );

  // kişi döşemesine tıklama (Discord): kamerası canlıysa kamerayı büyüt,
  // kamera kapalıysa ama canlı yayını varsa YAYINI büyüt. Önceden burada
  // hep cam odaklanıyordu — kamera track'i olmadığı için temizlik effect'i
  // spotlight'ı anında düşürüyor, tık "hiçbir şey yapmıyor" gibi yutuluyordu
  const focusPersonTile = (identity: string): void => {
    if (!camByIdentity.has(identity) && shareByIdentity.has(identity)) {
      watchScreen(identity);
      return;
    }
    toggleSpotlight('cam', identity);
  };
  // döşeme başlığı: yayıncıya tıklamak yayını büyütür — doğru ipucu göster
  const personTileTitle = (identity: string, focused: boolean): string => {
    if (focused) return t('stream.enlargeExit');
    return !camByIdentity.has(identity) && shareByIdentity.has(identity)
      ? t('stream.enlargeStream')
      : t('stream.enlarge');
  };
  // YAYIN SESİ — DISCORD KURALI: "bir anda yalnız bir yayın dinlenir".
  // Discord resmi dokümanı: "You can only view one stream, within one voice
  // channel at a time" — sesler karıştırılmaz, hangi yayına tıklarsan onun
  // sesi gelir. Önceden 3 ayrı kural vardı (side=hepsi, focus=izlenen,
  // pencere=pencere+izlenen) ve iki yayın aynı anda seslendiğinde
  // karışıyordu.
  //
  // Tek kural: DAİMA en fazla bir yayın dinlenir. Öncelik:
  //  1. ayrı yayın penceresi açıksa → penceredeki yayın
  //  2. yoksa izlenen yayın (spotlight) → o yayın
  // Hiçbir şey izlenmiyorsa ses yok — Discord'da da öyle (yayına tıklayıp
  // "izle" demeden yayın sesi gelmez).
  const watchedScreenId = spotlight?.startsWith('screen:') ? spotlight.split(':')[1] ?? null : null;
  // AYRI YAYIN PENCERESİ (Discord mantığı): yayın sahneyi değiştirmeden
  // üstte açılır; ses de bu yayına bağlanır (pencere açıkken duyulur).
  // Modül belleği — minimize/kanal değişiminde pencere kapanmasın.
  const [streamWindowId, setStreamWindowIdRaw] = useState(stageMemory.streamWindowId);
  const setStreamWindowId = (v: string | null): void => {
    stageMemory.streamWindowId = v;
    setStreamWindowIdRaw(v);
  };
  const attachedShareAudioIds = useMemo(
    () => audibleShareIds(streamWindowId, watchedScreenId),
    [watchedScreenId, streamWindowId],
  );
  // Sahnenin kendi ses oynatıcısı YOK — uzak sesi Shell'deki tek oynatıcı
  // (GlobalCallAudio) çalar; hangi yayın dinleniyor buradan bildirilir.
  // Temizlikte sıfırlanmaz: sahne sökülünce (aramayı küçültme) son değer
  // kalır, PiP'de izlenen yayının sesi kesilmez. Oda kapanınca store sıfırlar.
  const setActiveShareIds = useVoiceStore((s) => s.setActiveShareIds);
  useEffect(() => {
    setActiveShareIds(attachedShareAudioIds);
  }, [attachedShareAudioIds, setActiveShareIds]);
  // Yayıncı yayınını durdurursa açık pencere havada kalmasın
  useEffect(() => {
    if (streamWindowId && !screens.some((t) => t.participant.identity === streamWindowId)) {
      setStreamWindowId(null);
    }
  }, [screens, streamWindowId]);

  // İZLEYİCİ SİNYALİ — sunucuya stream_watch: spotlight'taki yayın VEYA ayrı
  // yayın penceresi açık olan herkes "izliyor" sayılır (ikisi farklıysa ikisi
  // de). Değişince on/off gider; sahne sökülürken (oda değişimi vb.) kalanlar
  // kapatılır — sunucu presence düşüşünde de temizler, buradaki sinyal
  // sayacın anında inmesi için. Kendi yayınını izlemek sayaç sayılmaz.
  const setWatching = useVoiceStore((s) => s.setWatching);
  const watchedIds = useMemo(() => {
    const ids = new Set<string>();
    if (watchedScreenId && watchedScreenId !== meId) ids.add(watchedScreenId);
    if (streamWindowId && streamWindowId !== meId) ids.add(streamWindowId);
    return ids;
  }, [watchedScreenId, streamWindowId, meId]);
  const prevWatched = useRef<Set<string>>(new Set());
  useEffect(() => {
    const prev = prevWatched.current;
    for (const id of prev) {
      if (!watchedIds.has(id)) setWatching(id, false);
    }
    for (const id of watchedIds) {
      if (!prev.has(id)) setWatching(id, true);
    }
    prevWatched.current = watchedIds;
  }, [watchedIds, setWatching]);
  useEffect(
    () => () => {
      for (const id of prevWatched.current) setWatching(id, false);
      prevWatched.current = new Set();
    },
    [setWatching],
  );
  // İZLENMEYEN canlı yayın — Discord mantığı: yayıncının döşemesinin üstüne
  // rozet basmak yerine sahnenin sağ üstünde ayrı bir küçük pencere açılır.
  // Üstünde "İZLE", altında yayın görüntüsünün BULANIK canlı önizlemesi
  // (içerik seçilmeden verilmemiş olur, kimin yayında olduğu görünür).
  // Tık: yayın sahneye büyür (watchScreen). Odak/yan yana düzeninde izlenmeyen
  // yayın zaten şeritte küçük döşeme olarak duruyor — orada pencere açılmaz.
  const livePreviews = screens.filter(
    (ref) =>
      !ref.participant.isLocal &&
      spotlight !== `screen:${ref.participant.identity}` &&
      streamWindowId !== ref.participant.identity,
  );
  const livePreviewPane = (): React.ReactNode =>
    livePreviews.length === 0 ? null : (
      <div
        onClick={(e) => e.stopPropagation()}
        // z-30: döşemelerin kendi z-10 kaplamaları (VideoFit) DOM'da sonra
        // geldiği için pencerenin altını örtüyordu; yayın penceresi (z-40)
        // ve menüler (z-50) yine üstte kalır
        className="absolute right-3 top-3 z-30 flex w-44 flex-col gap-2 sm:w-60"
      >
        {livePreviews.map((ref) => {
          const identity = ref.participant.identity;
          const silent = streamSilent(identity);
          const watchers = watcherCountFor(identity);
          const title = silent ? `${t('stream.badgeTitle')} — ${t('stream.silent')}` : t('stream.badgeTitle');
          return (
            <button
              key={identity}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                watchScreen(identity);
              }}
              aria-label={`${t('stream.previewWatch')} — ${nickFor(identity)}`}
              title={title}
              className="group overflow-hidden rounded-lg border border-night-700 bg-night-900 text-left shadow-[0_14px_40px_-12px_rgba(0,0,0,0.85)] transition-colors hover:border-lamp-500/70"
            >
              {/* üst şerit: İZLE */}
              <span className="flex items-center gap-2 border-b border-night-700 px-2.5 py-1.5">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-stamp-500" aria-hidden />
                <span className="font-display text-[11px] font-semibold uppercase tracking-[0.16em] text-paper-50">
                  {t('stream.previewWatch')}
                </span>
                {silent && <VolumeX size={11} className="shrink-0 text-stamp-400" aria-label={t('stream.silent')} />}
                {watchers > 0 && (
                  <span
                    className="ml-auto flex items-center gap-1 font-mono text-[10px] font-semibold text-lamp-300"
                    title={t('call.watchers', { n: watchers })}
                  >
                    <Eye size={11} aria-hidden />
                    {watchers}
                  </span>
                )}
              </span>
              {/* blurlu canlı önizleme: bulanık kenarlar taşmasın diye görüntü
                  çerçeveden taşıp dış kap tarafından kırpılıyor */}
              <span className="relative block aspect-video w-full overflow-hidden bg-night-950">
                <span className="absolute -inset-6 block blur-lg transition-[filter] duration-200 group-hover:blur-md [&_video]:h-full [&_video]:w-full [&_video]:object-cover">
                  <VideoTrack trackRef={ref} />
                </span>
                <span className="absolute inset-0 bg-night-950/35 transition-colors duration-200 group-hover:bg-night-950/10" />
                <span className="absolute bottom-1.5 left-1.5 flex max-w-[calc(100%-0.75rem)] items-center gap-1.5 rounded-sm border border-brass-700/60 bg-night-950/85 px-2 py-0.5">
                  <span className="truncate font-display text-xs font-semibold uppercase tracking-[0.1em] text-paper-50">
                    {nickFor(identity)}
                  </span>
                  <span className="shrink-0 font-mono text-[9px] text-lamp-400">{t('call.nameScreen')}</span>
                </span>
              </span>
            </button>
          );
        })}
      </div>
    );

  // yan yana düzende bir kameraya/avatara tıklamak o akışa odaklanıp odak
  // görünümüne döner — spotlight'i set etmek yetmez, side dalı odak dalından
  // önce koşulsuz render ettiği için aksi hâlde tıklama görünmez şekilde yutulur
  const focusFromSide = (identity: string): void => {
    spotCam(identity);
    setShareLayout('focus');
  };

  // KENDİ yayınım başlayınca büyük alanı yayın alsın — bayat spotlight (mesela
  // kamerası kapalı birine tıklayıp büyütülmüş odak) yayını şeritte küçülterek
  // gizlemesin. Başkasının yayını otomatik alınmaz: "canlı" döşemesi olarak
  // görünür, izleyici tıklayınca izler (Discord Watch Stream mantığı).
  // Paylaşım (yeniden) başlarken oto-odak baskısı da sıfırlanır — kullanıcının
  // önceki "odaktan çık" kararı yeni yayını büyütmemeli
  const ownScreenCount = screens.filter((t) => t.participant.isLocal).length;
  const prevOwnScreens = useRef(0);
  useEffect(() => {
    if (ownScreenCount > prevOwnScreens.current) {
      setSuppressAutoFocus(false);
      setSpotlight(null);
      setShareLayout('focus');
    }
    prevOwnScreens.current = ownScreenCount;
  }, [ownScreenCount]);
  // side tercihi yayınsız kalmasın: yayınlar bitince sıfırla — kalan eski
  // 'side' bir sonraki UZAK yayını otomatik büyük gösterirdi (izleyici izlemeden
  // izleme moduna düşüyordu)
  useEffect(() => {
    if (screens.length === 0) setShareLayout('focus');
  }, [screens.length]);
  // izlenen yayın bitince spotlight'ı bırak — ölü screen: anahtarı odak boş
  // avatar placeholder'ına kilitler, kameraya dönemiyordun
  useEffect(() => {
    if (spotlight?.startsWith('screen:') && !screens.some((t) => `screen:${t.participant.identity}` === spotlight)) {
      setSpotlight(null);
      setShareLayout('focus');
    }
  }, [screens, spotlight]);
  // odaklanan KİŞİ odadan ayrıldıysa spotlight'ı bırak. Kameranın kapalı
  // olması artık bıraktırmıyor: odak büyük alanda o kişinin avatarını gösterir
  // (Discord davranışı; tekrar tıklayınca veya Esc ile çıkılır). Önceden
  // "kamera track yok" da sayılıyordu — kamerası kapalı birinin döşemesine
  // tıklamak anında geri sekiyordu, odak hiç değişmiyordu
  useEffect(() => {
    if (spotlight?.startsWith('cam:') && !participants.some((p) => `cam:${p.identity}` === spotlight)) {
      setSpotlight(null);
      setShareLayout('focus');
    }
  }, [spotlight, participants]);

  // Esc = odaktan çık (Discord tam ekran mantığı) — modal açıkken karışmasın
  useEffect(() => {
    if (!spotlight) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || hasOpenModal()) return;
      if (spotlight.startsWith('screen:')) unwatch();
      else releaseSpot();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [spotlight]);

  // Discord tarzı sağ tık menüsü (her düzende ortak)
  // AYRI YAYIN PENCERESİ (Discord mantığı): sahne değişmez, yayın üstte
  // ayrı pencerede açılır/kapanır. Pencerede yayın sesi de duyulur.
  const streamWindowTrack = streamWindowId
    ? (screens.find((t) => t.participant.identity === streamWindowId) ?? null)
    : null;
  const streamWindow = streamWindowTrack ? (
    <StreamWindow
      key={streamWindowTrack.participant.identity}
      trackRef={streamWindowTrack}
      onClose={() => setStreamWindowId(null)}
    />
  ) : null;

  const ctxMenu = ctxTarget && (
    <ParticipantMenu
      x={ctxTarget.x}
      y={ctxTarget.y}
      identity={ctxTarget.identity}
      nick={ctxTarget.nick}
      hasShare={ctxTarget.hasShare}
      isSelf={ctxTarget.isSelf}
      onClose={() => setCtxTarget(null)}
    />
  );

  // odaksız düzenin ızgara ölçümü — hook kuralları gereği erken dönüşlerden
  // ÖNCE çağrılır; ref yalnız son dalda takılır, oraya gelince ölçer
  const grid = useTileGrid(participants.length, AVATAR_ASPECT);

  if (participants.length === 0) {
    return (
      <>
        {ctxMenu}
      {streamWindow}
        {emptyLabel ? (
          <div className="flex flex-1 items-center justify-center text-sm text-paper-500">{emptyLabel}</div>
        ) : (
          <div className="flex-1" />
        )}
      </>
    );
  }

  const slotKey = (identity: string): string => identity;
  // katılımcı döşemesi — kamera canlıysa görüntü, kapalıysa avatar. 1:1 arama
  // ve 3+ kişilik oda aynı çiziciyi kullanır; yalnız avatar boyutu döşemeye
  // göre küçülür
  const personTile = (p: Participant, avatarSize: number, preview = false): React.ReactNode => {
    const cam = camByIdentity.get(p.identity);
    const focused = spotlight === `cam:${p.identity}`;
    const aspect = cam ? trackAspect(cam) : AVATAR_ASPECT;
    return (
      <SpeakingTile
        key={p.identity}
        participant={p}
        active={focused}
        aspect={aspect}
        onContextMenu={preview ? undefined : openCtx(p.identity, nickFor(p.identity), shareByIdentity.has(p.identity))}
        title={personTileTitle(p.identity, focused)}
        className={`relative overflow-hidden rounded-md ${TILE_HIDE}`}
      >
        {cam ? (
          <>
            <ParticipantTile
              trackRef={cam}
              className="h-full w-full [&_video]:h-full [&_video]:w-full [&_video]:object-contain"
            />
            <VideoFit aspect={aspect} onClick={() => focusPersonTile(p.identity)}>
              <NamePlate participant={p} identity={p.identity} isLocal={p.isLocal} isScreen={false} isFocus={focused} />
              <MuteBadge participant={p} isScreen={false} />
            </VideoFit>
          </>
        ) : (
          <VideoFit aspect={AVATAR_ASPECT} onClick={() => focusPersonTile(p.identity)}>
            <div className="flex h-full w-full items-center justify-center rounded-md bg-night-850">
              <Avatar userId={p.identity} label={nickFor(p.identity)} size={avatarSize} srcOverride={null} />
            </div>
            <NamePlate participant={p} identity={p.identity} isLocal={p.isLocal} isScreen={false} isFocus={focused} />
            <MuteBadge participant={p} isScreen={false} />
          </VideoFit>
        )}
      </SpeakingTile>
    );
  };

  // tüm canlı video akışları (ekran + kamera) — odak modeli bunlar üzerinde:
  // odaktaki video büyük, geri kalan TÜM akışlar (odaklı kişinin diğer
  // kamerası/ekranı dahil) şeritte — Discord davranışı
  const allVideos: { key: string; trackRef: TrackReference; isScreen: boolean; identity: string }[] = [
    ...screens.map((t) => ({
      key: `screen:${t.participant.identity}`,
      trackRef: t,
      isScreen: true,
      identity: t.participant.identity,
    })),
    ...[...camByIdentity.values()].map((t) => ({
      key: `cam:${t.participant.identity}`,
      trackRef: t,
      isScreen: false,
      identity: t.participant.identity,
    })),
  ];

  // ekran paylaşımı varken iki yerleşim: 'focus' (odak solda büyük + sağ
  // dikey şerit) ve 'side' (tüm akışlar normal aramadaki gibi yan yana eşit
  // bölmeler). Yayına tıklamak ikisi arasında geçer. Paylaşan kişi kendi
  // yayınında 'paylaşımı durdur' butonunu görür.
  // floating=true: döşemenin sağ üst köşesinde tek başına durur (şerit / yan
  // yana bölmesi). false: odak şeridinde sıradan esnek öğe — `absolute
  // right-2` şeridin içinde kalınca sıfır genişlikli çubuğun SOLUNA taşmış,
  // döşeme kenarında kırpılıyordu: yayıncı kendi büyük yayınının üstünde
  // "paylaşımı durdur" düğmesini göremiyordu
  const stopBtn = (small = false, floating = true): React.ReactNode => (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void toggleScreen();
      }}
      className={`${floating ? 'pointer-events-auto absolute right-2 top-2 z-10 ' : ''}rounded-md border border-stamp-500/70 bg-night-950/85 font-semibold text-stamp-400 transition-colors hover:bg-stamp-500 hover:text-white ${
        small ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-xs'
      }`}
    >
      {t('call.stopShare')}
    </button>
  );

  // uzak yayın kontrol şeridi — odak modundaki büyük yayınla YAN YANA moddaki
  // izlenen yayında aynı: (1) pencerede aç + izlemeyi bırak, (2) ses kapsülü.
  // Yan yana düzende bunlar yoktu: yayın dinleniyordu ama sesi kısılamıyor,
  // izleme bırakılamıyordu.
  const popoutAndLeave = (identity: string): React.ReactNode => (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          // Discord "popout": sahne kalır, yayın üstte ayrı pencerede de açılır
          setStreamWindowId(identity);
        }}
        className="rounded-md border border-night-700 bg-night-950/85 px-2 py-1 text-xs text-paper-300 transition-colors hover:text-paper-100"
        title={t('stream.popoutTitle')}
        aria-label={t('stream.popoutTitle')}
      >
        <PictureInPicture2 size={12} />
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          unwatch();
        }}
        className="rounded-md border border-night-700 bg-night-950/85 px-2 py-1 text-xs font-semibold text-paper-300 transition-colors hover:text-paper-100"
        title={t('stream.leaveStream')}
      >
        {t('stream.leaveStreamBtn')}
      </button>
    </>
  );
  const volumeCapsule = (): React.ReactNode => (
    // Discord tarzı ses kapsülü: yuvarlak sessize-al düğmesi +
    // ince özel kaydırıcı (accent-lamp yerine .vol-range)
    <div className="flex items-center gap-1.5 rounded-full border border-night-700/70 bg-night-950/80 py-1 pl-1.5 pr-2.5 backdrop-blur-sm">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          toggleShareMuted();
        }}
        className={`rounded-full p-1 transition-colors ${
          shareMuted || shareVolume === 0
            ? 'bg-stamp-100 text-stamp-400 hover:text-stamp-400'
            : 'text-paper-300 hover:bg-night-800 hover:text-lamp-400'
        }`}
        title={shareMuted ? t('stream.unmute') : t('stream.mute')}
        aria-label={shareMuted ? t('stream.unmute') : t('stream.mute')}
        aria-pressed={shareMuted}
      >
        {shareMuted || shareVolume === 0 ? <VolumeX size={13} /> : <Volume2 size={13} />}
      </button>
      <input
        type="range"
        min={0}
        max={100}
        value={shareMuted ? 0 : Math.round(shareVolume * 100)}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          setShareVolume(Number(e.target.value) / 100);
          if (shareMuted) toggleShareMuted();
        }}
        // dolu kısım lamba, kalan kısım koyu — Discord slider görünümü
        style={{
          background: `linear-gradient(to right, var(--color-lamp-400) ${shareMuted ? 0 : Math.round(shareVolume * 100)}%, var(--color-night-700) ${shareMuted ? 0 : Math.round(shareVolume * 100)}%)`,
        }}
        className="vol-range w-24 border-y-8 border-transparent bg-clip-padding [box-sizing:content-box]"
        aria-label={t('stream.volLabel')}
      />
    </div>
  );

  // varsayılan odak: yalnız kendi yayınım — başkasının yayını izleyiciye
  // dayatılmaz, canlı döşemesi olarak izlemesi için bekler (Discord akışı).
  // Kullanıcı odaktan açıkça çıktıysa (suppressAutoFocus) kendi yayını bile
  // yeniden büyütülmez — yoksa çıkış tek tıkla olmaz
  const autoFocusVideo =
    spotlight || suppressAutoFocus
      ? null
      : (allVideos.find((v) => v.isScreen && v.trackRef.participant.isLocal) ?? null);
  const focusedKey = spotlight ?? (autoFocusVideo?.key ?? null);
  const focusedVideo = focusedKey ? (allVideos.find((v) => v.key === focusedKey) ?? null) : null;
  const focusId = focusedKey?.split(':')[1] ?? null;
  const focusPerson = focusId ? participants.find((p) => p.identity === focusId) ?? null : null;

  // yan yana mod: ekran paylaşımı + tüm akışlar/avatarlar eşit bölmeler
  if (screens.length > 0 && shareLayout === 'side') {
    const paneFor = (v: { key: string; trackRef: TrackReference; isScreen: boolean; identity: string }): React.ReactNode => {
      const own = v.trackRef.participant.isLocal && v.isScreen;
      const silent = v.isScreen && !v.trackRef.participant.isLocal && streamSilent(v.identity);
      // Discord mantığı: yan yana düzende yayına TIKLAYINCA yayın büyür
      // (odak moduna geçer) ve o yayının sesi bağlanır — tek kural: tıkladığın
      // yayın = izlediğin yayın. Önceki davranış (yalnız ses bağla, yerleşim
      // yan yana kalsın) spotlight'i set ediyor ama side dalı render'da önce
      // koştuğu için görüntü büyümüyordu — tık "sarı çerçeve" kalıyordu.
      // Yan yana görünüme dönmek: büyük alana tıkla (odak<->yan yana geçişi).
      return (
        <SpeakingTile
          key={v.key}
          participant={v.trackRef.participant}
          isScreen={v.isScreen}
          active={spotlight === v.key}
          aspect={trackAspect(v.trackRef)}
          onContextMenu={openCtx(v.identity, nickFor(v.identity), v.isScreen)}
          title={v.isScreen ? t('stream.enlargeStream') : t('stream.enlarge')}
          className={`relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-md ${TILE_HIDE}`}
        >
          <ParticipantTile
            trackRef={v.trackRef}
            className="h-full w-full [&_video]:h-full [&_video]:w-full [&_video]:object-contain"
          />
          <VideoFit
            aspect={trackAspect(v.trackRef)}
            onClick={() => (v.isScreen ? watchScreen(v.identity) : focusFromSide(v.identity))}
          >
            <NamePlate
              participant={v.trackRef.participant}
              identity={v.identity}
              isLocal={v.trackRef.participant.isLocal}
              isScreen={v.isScreen}
              silentStream={silent}
            />
            <MuteBadge participant={v.trackRef.participant} isScreen={v.isScreen} />
          </VideoFit>
          {own && <VideoFit aspect={trackAspect(v.trackRef)}>{stopBtn(true)}</VideoFit>}
        </SpeakingTile>
      );
    };
    const videoIds = new Set(allVideos.map((v) => v.identity));
    // yan yana düzende İZLENEN uzak yayın (spotlight'taki) — sesi de o çıkar
    const watchedSide =
      allVideos.find((v) => v.isScreen && !v.trackRef.participant.isLocal && v.key === spotlight) ?? null;
    return (
      <>
        {ctxMenu}
      {streamWindow}
        <div className="relative flex min-h-0 flex-1 gap-2 p-1.5" style={{ paddingBottom: dockH + 6 }}>
          {/* şerit bölmenin İÇİNDE değil: dar bölmede (telefonda 3+ yan yana)
              taşıp kırpılıyordu — sahne köşesine, yayının sütunun üstüne */}
          {watchedSide && (
            <div className="absolute left-3.5 top-3.5 z-10 flex items-center gap-1.5">
              {popoutAndLeave(watchedSide.identity)}
              <StreamWatchers streamer={watchedSide.identity} />
              {volumeCapsule()}
            </div>
          )}
          {allVideos.map(paneFor)}
          {participants
            .filter((p) => !videoIds.has(p.identity))
            .map((p) => (
              <SpeakingTile
                key={slotKey(p.identity)}
                participant={p}
                aspect={AVATAR_ASPECT}
                onContextMenu={openCtx(p.identity, nickFor(p.identity), shareByIdentity.has(p.identity))}
                title={t('stream.enlarge')}
                className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden rounded-md"
              >
                <VideoFit aspect={AVATAR_ASPECT} onClick={() => focusFromSide(p.identity)}>
                  <div className="flex h-full w-full items-center justify-center rounded-md bg-night-850">
                    <Avatar userId={p.identity} label={nickFor(p.identity)} size={72} srcOverride={null} />
                  </div>
                  <NamePlate participant={p} identity={p.identity} isLocal={p.isLocal} isScreen={false} />
                  <MuteBadge participant={p} isScreen={false} />
                </VideoFit>
              </SpeakingTile>
            ))}
        </div>
      </>
    );
  }

  // odak modu (Discord): odak/yayın büyük + ALT yatay şeritte TÜM katılımcılar
  // yan yana (akışı olanın tile'ı, olmayanın avatarı) — kimse kaybolmaz.
  // Discord gibi tıklama her kişi sayısında odak moduna sokar; odak yokken
  // 1-2 kişi aşağıdaki eşit grid dalında kalır.
  if (focusedKey && (focusedVideo || focusPerson)) {
    // A fixed filmstrip can make the focused camera smaller than its grid tile.
    // Keep the entire stage for it and float only the other caller over it.
    const floatingPeer = screens.length === 0 && participants.length === 2 && focusPerson
      ? participants.find(p => p.identity !== focusId)
      : undefined;
    const slotFor = (p: Participant): React.ReactNode => {
      // Şeritte hangi videolar gösterilir:
      //  - focused bir SCREEN ise, o kişinin kendi screen'i atlanır (büyük
      //    alanda zaten var — şeritte tekrarlanmasın). Kamerası kalır.
      //  - focused bir CAM ise, o kişinin kamerası da ŞERİTTE GÖRÜNÜR
      //    (büyük alan + şerit aynı anda; LiveKit tek track'ten 2 video
      //    elementi besler, Adaptive Stream aynı katmanı paylaşır).
      // Kendi yayınım AUTO-odaklıyken (spotlight null, autoFocusVideo) de
      // focusedIsScreen doğru olmalı — yoksa şerit büyük alandaki yayını
      // tekrar eder ve iki 'paylaşımı durdur' butonu görünür.
      const focusedIsScreen = focusedKey?.startsWith('screen:') ?? false;
      const pVideos = allVideos.filter(
        (v) => v.identity === p.identity && !(focusedIsScreen && v.key === focusedKey),
      );
      if (pVideos.length > 0) {
        return pVideos.map((v) => {
          const own = v.trackRef.participant.isLocal && v.isScreen;
          const silent = v.isScreen && !v.trackRef.participant.isLocal && streamSilent(v.identity);
          const aspect = trackAspect(v.trackRef);
          return (
            <SpeakingTile
              key={v.key}
              participant={v.trackRef.participant}
              isScreen={v.isScreen}
              active={spotlight === v.key}
              aspect={aspect}
              onContextMenu={openCtx(v.identity, nickFor(v.identity), v.isScreen)}
              title={t('stream.enlarge')}
              className={`relative h-full min-h-0 min-w-0 overflow-hidden rounded-md ${TILE_HIDE}`}
              style={{ aspectRatio: aspect ?? 16 / 9 }}
            >
              <ParticipantTile
                trackRef={v.trackRef}
                className="h-full w-full [&_video]:h-full [&_video]:w-full [&_video]:object-contain"
              />
              <VideoFit aspect={aspect} onClick={() => (v.isScreen ? watchScreen(v.identity) : spotCam(v.identity))}>
                <NamePlate
                  participant={v.trackRef.participant}
                  identity={v.identity}
                  isLocal={v.trackRef.participant.isLocal}
                  isScreen={v.isScreen}
                  silentStream={silent}
                />
                <MuteBadge participant={v.trackRef.participant} isScreen={v.isScreen} />
              </VideoFit>
              {own && <VideoFit aspect={trackAspect(v.trackRef)}>{stopBtn(true)}</VideoFit>}
            </SpeakingTile>
          );
        });
      }
      return (
        <SpeakingTile
          key={slotKey(p.identity) + '-slot'}
          participant={p}
          aspect={AVATAR_ASPECT}
          onClick={p.identity === focusId ? undefined : () => focusPersonTile(p.identity)}
          onContextMenu={openCtx(p.identity, nickFor(p.identity), shareByIdentity.has(p.identity))}
          title={p.identity === focusId ? undefined : personTileTitle(p.identity, false)}
          className={`relative h-full min-h-0 min-w-0 overflow-hidden rounded-md ${
            p.identity === focusId ? '' : 'cursor-pointer'
          }`}
          style={{ aspectRatio: AVATAR_ASPECT }}
        >
          <div className="flex h-full w-full items-center justify-center bg-night-850">
            <Avatar userId={p.identity} label={nickFor(p.identity)} size={44} srcOverride={null} />
          </div>
          <NamePlate participant={p} identity={p.identity} isLocal={p.isLocal} isScreen={false} />
          <MuteBadge participant={p} isScreen={false} />
        </SpeakingTile>
      );
    };
    return (
      <>
        {ctxMenu}
      {streamWindow}
        <div className="flex min-h-0 flex-1 flex-col gap-2 p-1.5" style={{ paddingBottom: dockH + 6 }}>
          <div className="relative flex min-h-0 min-w-0 flex-1" style={{ containerType: 'size' }}>
            {focusedVideo ? (
              <VideoTile
                key={focusedVideo.key}
                trackRef={focusedVideo.trackRef}
                isScreen={focusedVideo.isScreen}
                isFocus={!!spotlight}
                silent={focusedVideo.isScreen && !focusedVideo.trackRef.participant.isLocal && streamSilent(focusedVideo.identity)}
                onVideoClick={() => {
                  if (focusedVideo.isScreen) setShareLayout(shareLayout === 'side' ? 'focus' : 'side');
                  else releaseSpot();
                }}
                onContextMenu={openCtx(
                  focusedVideo.identity,
                  nickFor(focusedVideo.identity),
                  focusedVideo.isScreen,
                )}
                overlay={
                  <div className="tile-actions flex max-w-full flex-wrap items-center gap-1.5">
                    {focusedVideo.isScreen && focusedVideo.trackRef.participant.isLocal && stopBtn(false, false)}
                    {focusedVideo.isScreen && !focusedVideo.trackRef.participant.isLocal && popoutAndLeave(focusedVideo.identity)}
                    {/* kimler izliyor: kendi yayınımda da, izlediğim yayında da */}
                    {focusedVideo.isScreen && <StreamWatchers streamer={focusedVideo.identity} />}
                    {!focusedVideo.trackRef.participant.isLocal && volumeCapsule()}
                  </div>
                }
              />
            ) : (
              focusPerson && (
                <SpeakingTile
                  key={focusedKey + '-ph'}
                  participant={focusPerson}
                  active
                  aspect={AVATAR_ASPECT}
                  onContextMenu={openCtx(focusId!, nickFor(focusId!), shareByIdentity.has(focusId!))}
                  title={t('stream.enlargeExit')}
                  className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden rounded-md"
                >
                  <VideoFit aspect={AVATAR_ASPECT} onClick={releaseSpot}>
                    <div className="flex h-full w-full items-center justify-center rounded-md bg-night-850">
                      <Avatar userId={focusId!} label={nickFor(focusId!)} size={floatingPeer ? 128 : 96} srcOverride={null} />
                    </div>
                    <NamePlate participant={focusPerson} identity={focusId!} isLocal={focusPerson.isLocal} isScreen={false} isFocus />
                    <MuteBadge participant={focusPerson} isScreen={false} />
                  </VideoFit>
                </SpeakingTile>
              )
            )}
            {floatingPeer && (
              <div
                className="absolute bottom-2 right-2 z-20 grid aspect-video overflow-hidden rounded-lg bg-night-900 shadow-xl ring-1 ring-white/20"
                style={{ width: 'min(208px, 32cqw, 48cqh)' }}
              >
                {personTile(floatingPeer, 40, true)}
                <button
                  type="button"
                  className="absolute inset-0 z-20 cursor-pointer rounded-lg hover:ring-2 hover:ring-inset hover:ring-lamp-400 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-lamp-400"
                  aria-label={t('stream.enlarge') + ' · ' + nickFor(floatingPeer.identity)}
                  onClick={() => focusPersonTile(floatingPeer.identity)}
                  onContextMenu={openCtx(floatingPeer.identity, nickFor(floatingPeer.identity), false)}
                />
              </div>
            )}
          </div>
          {!floatingPeer && (
            <div className="flex h-28 shrink-0 gap-2 overflow-x-auto">
              {participants.map(slotFor)}
            </div>
          )}
        </div>
      </>
    );
  }

  const count = participants.length;
  // son dal: odaksız düzen — kimse büyütülmemiş. Döşemeler alanı dolduracak
  // biçimde yerleştirilir (useTileGrid, yukarıda çağrılıyor — hook'lar erken
  // dönüşlerden önce olmalı); alt kontrol panelinin yüksekliği alt dolgu
  return (
    <>
      {ctxMenu}
      {streamWindow}
      {livePreviewPane()}
      <div
        ref={grid.ref}
        className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden p-1.5"
        style={{ paddingBottom: dockH + 6 }}
      >
        <div
          className="grid"
          style={{
            gridTemplateColumns: `repeat(${grid.cols}, ${grid.tileW}px)`,
            gridAutoRows: `${grid.tileH}px`,
            gap: GRID_GAP,
          }}
        >
          {participants.map((p) => personTile(p, grid.tileH < 120 ? 40 : grid.tileH < 220 ? 64 : 104))}
        </div>
      </div>
    </>
  );
}
