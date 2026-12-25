import { create } from 'zustand';
import { Room, RoomEvent, Track, ExternalE2EEKeyProvider, VideoPresets, DisconnectReason, AudioPresets, LocalAudioTrack } from 'livekit-client';
import type { LocalParticipant, LocalTrackPublication, TrackPublishOptions, VideoCaptureOptions, AudioCaptureOptions } from 'livekit-client';
import { shareProjector } from '../lib/projector';
import { api } from '../api/client';
import type { VoiceTokenResponse } from '../api/types';
import { useAppStore } from './appStore';
import { useAuthStore } from './authStore';
import { unwrapMyKey } from '../crypto/identity';
import { dhVoiceKeyAnchor, dhVoiceKeyDm } from '../crypto/dhratchet';
import { unb64, toHex, fromHex } from '../crypto/bytes';
import { sodium } from '../crypto/sodium';
import { getSignKeys } from '../lib/signkeys';
import { onServerEvent, onWsStatus, wsSend } from '../ws/socket';
import { startRing, stopRing, playSound } from '../lib/sound';
import { toast } from '../components/Toast';
import { translate as t } from '../lib/translate';
import { useMediaStore, systemDefaultId, speakerSupported, type DeviceKind } from './mediaStore';
import { useSettingsStore } from './settingsStore';
import { BlurSetupError, blurLabels, changeBlur, changeMirror, enableCamera } from '../lib/blur';
import { useI18nStore } from '../i18n/store';
import { createRnnoiseProcessor } from '../lib/noiseFilter';
// official subpath export; ?worker&inline bundles the SFrame worker into the app
import E2EEWorker from 'livekit-client/e2ee-worker?worker&inline';
import { serverMsg } from '../lib/serverMsg';
import { shouldBlockVoiceForTor } from './voiceTor';
import { useSecurityStore } from './securityStore';
import { shouldBlockIdentityCall } from '../lib/keyChange';

export interface VoiceParticipant {
  user_id: string;
  nick: string;
  deafened?: boolean;
}

export interface CallState {
  phase: 'ringing' | 'incoming' | 'active' | 'ended';
  channelId: string;
  fromNick?: string;
  note?: string;
}

interface VoiceState {
  joinedChannelId: string | null;
  /** the community voice channel the user manually left — VoiceRoom's
   *  auto-join effect must not rejoin it until an explicit join clears it */
  leftChannelId: string | null;
  room: Room | null;
  keyProvider: ExternalE2EEKeyProvider | null;
  micOn: boolean;
  camOn: boolean;
  cameraBusy: boolean;
  cameraPending: boolean;
  backgroundBlur: boolean;
  toggleBlur: () => Promise<void>;
  /** mobilde sekme arka plana alınınca kamera yayınımız OS tarafından
   *  durduruldu — düzgün "kamera kapalı" sinyali için biz kapattık;
   *  ön plana dönünce otomatik geri açılır */
  camPausedByHide: boolean;
  screenOn: boolean;
  /** master output volume 0..1 */
  volume: number;
  /** Mute incoming audio and the microphone together */
  deafened: boolean;
  /** per-participant mic gain 0..1 (Discord "user volume"); identity -> level.
   *  Kayıtlı değil = ana seviye (volume) kullanılır. */
  userVolumes: Record<string, number>;
  setUserVolume: (identity: string, v: number) => void;
  /** per-participant mute — o kişinin mikrofonunu bize duyma (yerel) */
  userMuted: Record<string, boolean>;
  toggleUserMuted: (identity: string) => void;
  /** yayın sesini aç/kapat (screen share audio, yerel) */
  shareMuted: boolean;
  toggleShareMuted: () => void;
  /** yayın sesi seviyesi 0..1 */
  shareVolume: number;
  setShareVolume: (v: number) => void;
  setVolume: (v: number) => void;
  toggleDeafen: () => Promise<void>;
  /** selected publish quality (kalite seçici); persisted in localStorage */
  quality: CallQuality;
  setQuality: (q: CallQuality) => void;
  /** quality the currently published screen share was started with */
  screenQuality: CallQuality | null;
  error: string | null;
  /** channelId -> participants (sidebar presence, from WS voice:update) */
  presence: Record<string, VoiceParticipant[]>;
  /** DM'de karşı taraf LiveKit odasında mı — "X aramada — katıl" göstergesi
   *  (WS dm:voice; Discord green-ring mantığı) */
  dmPeerInCall: Record<string, boolean>;
  /** Medya gönderen atfı doğrulanmış katılımcılar (LiveKit identity → true).
   *  Duyuru: Ed25519 imzalı voice:attest relay'i; doğrulama anahtar defteri
   *  imza anahtarıyla. İmzasız/yanlış imzalı katılımcı (kötü sunucunun hayalet
   *  identity'si) buraya hiç girmez → UI'da rozet çıkmaz. */
  attested: Record<string, true>;
  /** 1:1 DM call state; shares `room` (one call at a time) */
  callState: CallState | null;
  isDmCall: boolean;
  /** RNNoise gürültü engelleyici (tarayıcı tabanlı track processor) —
   *  açılınca mikrofon yayınına işlenmiş track bağlanır; yerel monitor
   *  ham mikrofonu duymaya devam eder. Persisted. */
  noiseFilter: boolean;
  toggleNoiseFilter: () => Promise<void>;
  /** push-to-talk modu — kalıcılık settingsStore'da; bu kopya canlı odaya
   *  uygulanır (mikrofon varsayılan susturulmuş yayın, tuş basılıyken açık) */
  pushToTalk: boolean;
  setPushToTalk: (v: boolean) => void;
  /** PTT tuşu şu an basılı — mikrofon yayında (bırakınca susturulur) */
  pttActive: boolean;
  setPttActive: (active: boolean) => Promise<void>;
  /** call window minimized to the corner — chat stays fully usable underneath */
  pip: boolean;
  setPip: (v: boolean) => void;
  /** PiP corner position, in px from top-left. Persisted so it sticks next time. */
  pipPos: { x: number; y: number };
  setPipPos: (p: { x: number; y: number }) => void;
  /** pinned = the mini call widget floats above modals/menus too. Persisted. */
  pipPinned: boolean;
  setPipPinned: (v: boolean) => void;
  /** Discord tarzı "her şeyin üstünde" popout arama penceresi açık —
   *  açıkken köşe widget'ı (PiPWidget) gizlenir */
  popoutOpen: boolean;
  setPopoutOpen: (v: boolean) => void;
  /** bir yayını izliyorum sinyali (sunucu stream_watch relay'i) — CallStage
   *  spotlight'ı VEYA StreamWindow açılınca/kapanınca çağrılır; yayıncının
   *  CANLI rozetindeki izleyici sayacını besler */
  setWatching: (streamer: string, on: boolean) => void;
  /** dinlenen yayınlar (LiveKit identity) — CallStage yazar (ayrı yayın
   *  penceresi > spotlight'taki yayın), Shell'deki tek ses oynatıcı okur:
   *  yayın sesi yalnız bu yayınlara bağlanır. Sahne sökülünce (küçültme)
   *  son değer kalır — PiP'de izlenen yayın dinlenmeye devam eder. */
  activeShareIds: string[];
  setActiveShareIds: (ids: string[]) => void;
  join: (channelId: string) => Promise<void>;
  leave: () => Promise<void>;
  toggleMic: () => Promise<void>;
  toggleCam: () => Promise<void>;
  mirrored: boolean;
  toggleMirror: () => Promise<void>;
  toggleScreen: () => Promise<void>;
  /** Discord Go Live akışı: diyaloğa girilen ayrıntılarla yayın başlat */
  startProjector: (invalidWindow: string) => Promise<void>;
  startScreen: (opts: ShareOpts) => Promise<void>;
  /** cihaz değişimi — yayın sürerken anında uygulanır (oynadaki track'ler
   *  yeniden başlatılır). Oda yoksa seçim bir sonraki join için saklanır. */
  switchDevice: (kind: DeviceKind, deviceId: string) => Promise<void>;
  startDmCall: (dmId: string, video?: boolean) => Promise<void>;
  acceptIncoming: () => Promise<void>;
  declineIncoming: () => Promise<void>;
  cancelCall: () => Promise<void>;
  /** ended fazından geri arama: oda hâlâ canlı (yalnız karşı taraf ayrıldı),
   *  bu yüzden yeni LiveKit bağlantısı kurmadan aynı odada zil çalar. */
  recallCall: () => Promise<void>;
  wire: () => () => void;
  /** tam sökülme — Shell dışına çıkarken (çıkış, davet ekranı) App çağırır */
  teardownAll: (keepCallState?: boolean) => void;
}

const PIP_POS_KEY = 'postacim.pipPos';
const PIP_DEFAULT = { x: -1, y: -1 } as const; // -1 → "snap to bottom-right" in the widget

function loadPipPos(): { x: number; y: number } {
  try {
    const raw = localStorage.getItem(PIP_POS_KEY);
    if (!raw) return { x: PIP_DEFAULT.x, y: PIP_DEFAULT.y };
    const parsed = JSON.parse(raw) as { x?: number; y?: number };
    if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
      return { x: parsed.x, y: parsed.y };
    }
  } catch {
    // ignore — fall through
  }
  return { x: PIP_DEFAULT.x, y: PIP_DEFAULT.y };
}

const PIP_PINNED_KEY = 'postacim.voicePipPinned';

function loadPipPinned(): boolean {
  try {
    return localStorage.getItem(PIP_PINNED_KEY) === '1';
  } catch {
    return false;
  }
}

export type CallQuality = 'hizli' | 'dengeli' | 'yuksek';

/** Detaylı yayın diyaloğunun seçimleri (Discord Go Live benzeri). surface,
 *  tarayıcının kaynak seçim ekranını ilgili kategoriye ön seçer — kaynak yine
 *  tarayıcıda seçilir (web'de pencereler listelenemez). */
export interface ShareOpts {
  /** capture genişliği — 1280 (720p) gibi */
  w: number;
  /** capture yüksekliği — en fazla 1080 */
  h: number;
  fps: 15 | 30 | 60;
  /** sekme/sistem sesini de yayınla */
  audio: boolean;
  /** kaynak ipucu: tüm ekran / pencere / sekme */
  surface: 'monitor' | 'window' | 'browser';
}

/** [yükseklik][fps] → maxBitrate; diyalogdaki çözünürlük × fps ikilileri */
const SHARE_BITRATES: Record<number, Record<number, number>> = {
  360: { 15: 500_000, 30: 800_000, 60: 1_200_000 },
  480: { 15: 800_000, 30: 1_200_000, 60: 1_800_000 },
  720: { 15: 1_500_000, 30: 2_500_000, 60: 4_000_000 },
  1080: { 15: 2_500_000, 30: 4_000_000, 60: 6_000_000 },
};

export const shareDefaults = {
  hizli: { w: 640, h: 360, fps: 30 },
  dengeli: { w: 1280, h: 720, fps: 30 },
  yuksek: { w: 1920, h: 1080, fps: 60 },
} as const;

function screenOptions({ w, h, fps }: Pick<ShareOpts, 'w' | 'h' | 'fps'>) {
  const motion = fps === 60;
  return {
    resolution: { width: w, height: h, frameRate: fps },
    // Chrome VP9 L1T3, 'detail' ile 5 FPS'e düşebilir. LiveKit'in motion ayarını koru.
    contentHint: 'motion',
    publish: {
      screenShareEncoding: { maxBitrate: SHARE_BITRATES[h][fps], maxFramerate: fps },
      videoCodec: 'vp9',
      degradationPreference: motion ? 'maintain-framerate' : 'maintain-resolution',
    },
  } as const;
}

const QUALITY_KEY = 'postacim.voiceQuality';
const MIRROR_KEY = 'postacim.cameraMirror';

function loadMirror(): boolean {
  try { return localStorage.getItem(MIRROR_KEY) === '1'; } catch { return false; }
}

function loadQuality(): CallQuality {
  try {
    const raw = localStorage.getItem(QUALITY_KEY);
    if (raw === 'hizli' || raw === 'dengeli' || raw === 'yuksek') return raw;
  } catch {
    // ignore — fall through to default
  }
  // Keep the historical default explicit. Constrained links can choose
  // balanced or fast from call settings.
  return 'yuksek';
}

const NOISE_KEY = 'postacim.noiseFilter';

function loadNoiseFilter(): boolean {
  try {
    return localStorage.getItem(NOISE_KEY) !== '0';
  } catch {
    return true;
  }
}

/** Publish presets per quality tier. Simulcast is on by default; combined with
 *  adaptiveStream + dynacast on the room this is the fast-transfer path: the SFU
 *  forwards each receiver only the layer its bandwidth supports, and unused
 *  layers are not published at all. */
// son LiveKit disconnect sebebi — teşhis amaçlı (sunucu tarafı SFU loguyla
// birlikte "3 kez düşme" döngüsünün kökenini adlandırır)
let lastDisconnectReason: string | null = null;

// join nesil sayacı: daha yeni bir join/leave, in-flight join'i geçersiz kılar.
// Sidebar'ın explicit join'i ile VoiceRoom'un auto-join effect'i paralel
// koşarsa iki bağlantı aynı LiveKit identity'si (user.id) için kavga eder —
// LiveKit eskisini DUPLICATE_IDENTITY ile atar, retry loop'u kavgaı 3 deneme
// boyunca sürdürür ("3 kez düşüp toparlanma"). Son tık kazanır: stale join'in
// bağlantısı resolve etse bile sessizce temizlenir.
let joinSeq = 0;

// in-flight join kilidi: sidebar'ın explicit join'i ile VoiceRoom'un
// auto-join effect'i aynı anda tetiklenebilir. İki paralel connect aynı
// LiveKit identity'si altında iki soket açar; sunucu kaybedene
// DUPLICATE_IDENTITY leave'i yollar, kaybeden room ping-timeout'a düşüp
// auto-reconnect ile geri gelir ("düştü sonra tekrar bağlandı"). İkinci
// join, birincisi tamamlanmadan connect açmaz.
let inflightJoin: Promise<void> | null = null;

const qualityTiers: Record<
  CallQuality,
  { camCapture: VideoCaptureOptions; camPublish: TrackPublishOptions }
> = {
  // hızlı: small + framerate-first — encoder sheds resolution before frames.
  // Ekran paylaşımı hep VP9: metin/UI içeriği VP8'e göre ~yarı bitratete aynı
  // netlik (E2EE codec-agnostik — SFrame paketlemeden önce şifreler). Kamera
  // VP8 kalır: browser VP9 simulcast desteği zayıf.
  hizli: {
    camCapture: { resolution: VideoPresets.h360.resolution },
    camPublish: { videoEncoding: VideoPresets.h360.encoding, degradationPreference: 'maintain-framerate' },
  },
  dengeli: {
    camCapture: { resolution: VideoPresets.h720.resolution },
    camPublish: { videoEncoding: VideoPresets.h720.encoding },
  },
  yuksek: {
    camCapture: { resolution: VideoPresets.h1080.resolution },
    camPublish: { videoEncoding: VideoPresets.h1080.encoding, degradationPreference: 'balanced' },
  },
};

function hintCamera(): void {
  const st = useVoiceStore.getState();
  const pub = st.room?.localParticipant.getTrackPublication(Track.Source.Camera);
  const mst = pub?.track?.mediaStreamTrack;
  if (mst) mst.contentHint = 'motion';
}

const cleanup = (room: Room | null): void => {
  stopSystemAudioTrack(room);
  if (!room) return;
  try {
    room.disconnect();
  } catch {
    // already gone
  }
};

// A capture failure can be contention or a driver error, even with permission.
function isCameraBusy(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return name === 'NotReadableError' || name === 'TrackStartError';
}

// seçili cihazı capture constraint'ine yazar; '' = sistem varsayılanı
// (constraint hiç yazılmaz). Kalite preset'inin üstüne bindirilir.
function withMicDevice(opts?: AudioCaptureOptions): AudioCaptureOptions | undefined {
  const id = useMediaStore.getState().selected.mic;
  if (!id) return opts;
  return { ...(opts ?? {}), deviceId: { exact: id } };
}

function withCamDevice(opts?: VideoCaptureOptions): VideoCaptureOptions | undefined {
  const id = useMediaStore.getState().selected.cam;
  if (!id) return opts;
  return { ...(opts ?? {}), deviceId: { exact: id } };
}

/** Kayıtlı hoparlör tercihi — Room'a constructor'da verilir: RemoteAudioTrack
 *  bu sink ile doğar, dolayısıyla odaya SONRADAN katılan herkesin sesi de
 *  seçili hoparlörden çıkar. Boşsa seçilmemiştir (sistem varsayılanı). */
function withSpeakerDevice(): { deviceId: string } | undefined {
  const id = useMediaStore.getState().selected.speaker;
  return speakerSupported() && id ? { deviceId: id } : undefined;
}

// ---------- medya gönderen atfı (Ed25519 imzalı duyuru) ----------
// LiveKit identity = user_id (mintVoiceToken). Odaya girince (ve yeni katılan
// olunca — geç katılan eski duyuruyu kaçırır) identity'mizi imzalayıp
// duyururuz; sunucu opak relay yapar (server/src/routes/voice.ts). Alıcı
// tarafı verifyVoiceAttestation.

async function sendVoiceAttestation(): Promise<void> {
  try {
    const s = useVoiceStore.getState();
    const channelId = s.isDmCall ? s.callState?.channelId : s.joinedChannelId;
    const identity = s.room?.localParticipant.identity;
    const sign = useAuthStore.getState().signPrivateKey;
    if (!channelId || !identity || !sign) return;
    const payload = JSON.stringify({ room: channelId, identity, ts: Date.now() });
    const signature = toHex(sodium.crypto_sign_detached(payload, sign));
    await api('/voice/attest', {
      method: 'POST',
      body: { channel_id: channelId, identity, payload, signature },
    });
  } catch {
    // ağ hatası — rozet çıkmaz, arama etkilenmez
  }
}

async function verifyVoiceAttestation(e: Record<string, unknown>): Promise<void> {
  try {
    const st = useVoiceStore.getState();
    const channelId = st.isDmCall ? st.callState?.channelId : st.joinedChannelId;
    const room = st.room;
    const userId = e.user_id as string;
    const identity = e.identity as string;
    const payload = e.payload as string;
    const sigHex = e.signature as string;
    if (!room || !channelId || e.channel_id !== channelId) return;
    if (!userId || !identity || !payload || !sigHex) return;
    const p = JSON.parse(payload) as { room?: string; identity?: string; ts?: number };
    // duyuru bu odaya ve bu identity'ye ait mi + taze mi (2 dk pencere:
    // eski duyuruyla oda/kişi taklidi — replay kapalı)
    if (p.room !== channelId || p.identity !== identity) return;
    if (!p.ts || Math.abs(Date.now() - p.ts) > 120_000) return;
    // imza, defterdeki (zincir doğrulanmış) Ed25519 anahtarlarından biriyle
    const keys = getSignKeys(userId);
    if (!keys) return;
    const sig = fromHex(sigHex);
    if (!sig || sig.length !== 64) return;
    if (!keys.some((k) => sodium.crypto_sign_verify_detached(sig, payload, k))) return;
    // identity gerçekten bu odada bağlı mı — hayalet duyuru reddi
    if (!room.remoteParticipants.has(identity)) return;
    useVoiceStore.setState((s) => ({ attested: { ...s.attested, [identity]: true } }));
  } catch {
    // bozuk duyuru — sessiz
  }
}

// Faz 5d — SFrame anahtarı artık v4 DH zincirinden türetilir (spec §7):
// kanal sesi epok DH çapasına, DM araması iki tarafın statik kimlik DH'ine
// bağlı. Epok başına sabit (arama başında pin); epok rekey'inde channel:rotated
// yolu yeni anahtarı setKey eder. DM'de karşı tarafın kimlik anahtarı
// bulunamazsa ESKİ türetim (ham epok anahtarı) — eski istemciyle uyumlu tek
// durum; aksi halde türetim her iki tarafta deterministik ve aynıdır.
async function sframeKey(raw: Uint8Array, scope: 'ch' | 'dm', peerId?: string): Promise<Uint8Array> {
  if (scope === 'dm' && peerId) {
    const pubOf = (s: ReturnType<typeof useAppStore.getState>): string | undefined =>
      s.publicKeys[peerId] ?? s.friends.find((f) => f.id === peerId)?.public_key;
    let peerPub = pubOf(useAppStore.getState());
    if (!peerPub) {
      await useAppStore.getState().loadBootstrap();
      peerPub = pubOf(useAppStore.getState());
    }
    const { privateKey } = useAuthStore.getState();
    if (peerPub && privateKey) {
      try {
        return dhVoiceKeyDm(raw, privateKey, unb64(peerPub));
      } catch {
        // tüm-sıfır DH çıktısı (libsodium reddi) — eski türetimde kal
      }
    }
    return raw;
  }
  return dhVoiceKeyAnchor(raw);
}

/** `except` dışında canlı uzak ekran paylaşımı var mı */
function otherRemoteShareLive(room: Room, exceptIdentity: string): boolean {
  for (const p of room.remoteParticipants.values()) {
    if (p.identity === exceptIdentity) continue;
    if (p.getTrackPublication(Track.Source.ScreenShare)) return true;
  }
  return false;
}

/** başkasının yayını başlayınca/bitime ses (Discord stream_started/ended).
 *  Yalnız başka canlı uzak yayın YOKken: ikinci yayın üst üste bip çaldırmaz,
 *  biri bitip diğeri sürüyorsa "bitti" denmez. Kendi paylaşımın hariç (onu
 *  streamOn/streamOff geri bildirimi çalar). Topluluk odası ile DM araması
 *  aynı connectRoom'dan bağlanır — ikisinde de çalar. */
export function attachStreamSounds(room: Room): void {
  room.on(RoomEvent.TrackPublished, (pub, participant) => {
    if (participant.isLocal || pub.source !== Track.Source.ScreenShare) return;
    if (otherRemoteShareLive(room, participant.identity)) return; // zaten canlı yayın var
    playSound('stream');
  });
  room.on(RoomEvent.TrackUnpublished, (pub, participant) => {
    if (participant.isLocal || pub.source !== Track.Source.ScreenShare) return;
    if (otherRemoteShareLive(room, participant.identity)) return; // izlenen başka yayın var
    playSound('streamEnd');
  });
}

// shared LiveKit+E2EE room builder for community channels and DM calls
async function connectRoom(
  key: Uint8Array,
  url: string,
  token: string,
  onDisconnected: () => void,
): Promise<{ room: Room; keyProvider: ExternalE2EEKeyProvider }> {
  const keyProvider = new ExternalE2EEKeyProvider();
  const worker = new E2EEWorker();
  // adaptiveStream + dynacast: receivers auto-switch to the simulcast layer their
  // bandwidth supports and unused layers stop being published — fastest transfer
  const room = new Room({
    adaptiveStream: true,
    dynacast: true,
    encryption: { keyProvider, worker },
    audioOutput: withSpeakerDevice(),
    // NOT: gürültü engelleyici için audioCaptureDefaults.processor KULLANILMAZ.
    // Bu livekit-client sürümünde createLocalTracks processor'ı publish'ten
    // ÖNCE takmaya çalışır → "Audio context needs to be set on
    // LocalAudioTrack" hatası → gürültü açıkken mikrofon HİÇ AÇILMAZ.
    // Tek yol: track yayına çıktıktan sonra applyNoiseFilter (setProcessor).
    // Yalnız profil belirtilmeyen yayınlar için yedek sınırlar.
    publishDefaults: {
      videoEncoding: { maxBitrate: 1_500_000 },
      screenShareEncoding: { maxBitrate: 1_500_000 },
    },
  });
  room.on(RoomEvent.EncryptionError, () => {
    // Never continue publishing after SFrame reports a failure. Keeping an
    // old room alive here could expose media without the expected E2EE key.
    const state = useVoiceStore.getState();
    if (state.room === room) {
      void state.leave();
    } else {
      cleanup(room);
      useVoiceStore.setState({ error: 'E2EE hatası: anahtarlar uyuşmuyor' });
    }
  });
  // tarayıcı/OS track'i bizden habersiz bitirirse (Chrome "paylaşımı durdur"
  // çubuğu, kulaklık çıkarma, cihaz kaybı) düğme bayrakları bayat kalıyordu —
  // gerçek unpublish'ten bayrakları sync et
  room.on(RoomEvent.LocalTrackUnpublished, (pub) => {
    const src = pub.track?.source;
    if (src === Track.Source.Microphone) useVoiceStore.setState({ micOn: false });
    else if (src === Track.Source.Camera) useVoiceStore.setState({ camOn: false, camPausedByHide: false });
    else if (src === Track.Source.ScreenShare) useVoiceStore.setState({ screenOn: false });
  });
  attachStreamSounds(room);
  room.on(RoomEvent.Disconnected, onDisconnected);
  // mid-call kesilmelerin teşhisi: LiveKit reconnect döngüsünü kendi içinde
  // yönetir; burada yalnız gözlemliyoruz. "Sunucudaki odaya girince 3 kez
  // düşüp toparlanma" şikayetinin kökeni — SFU'nun disconnect sebebini ya
  // bu konsol satırları ya docker logs livekit verecek.
  room.on(RoomEvent.Reconnecting, () => {
    console.warn('[livekit] reconnecting —', new Date().toISOString());
  });
  room.on(RoomEvent.Reconnected, () => {
    console.warn('[livekit] reconnected —', new Date().toISOString());
  });
  room.on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
    if (reason != null) {
      console.warn('[livekit] disconnected —', DisconnectReason[reason] ?? reason, `(${reason})`, new Date().toISOString());
      lastDisconnectReason = DisconnectReason[reason] ?? String(reason);
    }
  });
  try {
    await keyProvider.setKey(key.slice().buffer as ArrayBuffer);
    await room.setE2EEEnabled(true);
    // varsayılan 15s: mDNS candidate çözümü + TURN probing'i bekleyen yavaş
    // ICE yollarında "could not establish pc connection" veriyordu — ara-ara
    // düşüp geri gelme ses odasının bu limiti kaybetmesiydi. 25s headroom.
    await room.connect(url, token, { peerConnectionTimeout: 25_000 });
  } catch (err) {
    // a failed attempt must not leak its half-connected room + worker
    cleanup(room);
    throw err;
  }
  return { room, keyProvider };
}

// getDisplayMedia audio isteğini sessizce reddedebilir (pencere paylaşımında
// ses hiç olmaz; sekme/ekran paylaşımlarında tarayıcı kutusunun işaretlenmesi
// gerekir) — ses istenip track gelmediyse yayıncıya nedenini söyle
function warnNoShareAudio(room: Room, requested: boolean): void {
  const pub = room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
  console.debug(
    '[share-audio] gönderim: istenmiş =', requested,
    '| track var mı =', !!pub?.track,
    '| muted =', pub?.isMuted,
    '| readyState =', pub?.track?.mediaStreamTrack?.readyState,
  );
  if (requested && !pub?.track) toast.info(t('call.audioNoTrack'));
}

// ---------- RNNoise gürültü engelleyici ----------
// Mikrofon track'i canlıya çıkar çıkmaz (ve her yeniden yakalanışında)
// uygulanır. Processor yalnız yayına giden track'i değiştirir; yerel monitor
// ham mikrofonu duyar. Yayın kapalıyken açılıp kapanırsa applyNoiseFilter
// no-op olur ve bir sonraki mic enable'da doğru hâliyle kurulur.
function micTrack(room: Room): LocalAudioTrack | null {
  const pub = room.localParticipant.getTrackPublication(Track.Source.Microphone);
  const track = pub?.track;
  return track && track instanceof LocalAudioTrack ? track : null;
}

// Filtre TEK YOLDAN uygulanır: applyNoiseFilter (track yayında → audioContext
// hazır). Mikrofonun her açılış noktası (oda girişi, toggleMic, cihaz
// değişimi, micOpenDefault) başarılı enable'ın ardından bunu çağırır.
async function applyNoiseFilter(room: Room, enabled: boolean): Promise<void> {
  const track = micTrack(room);
  if (!track) return;
  try {
    if (enabled && !track.getProcessor()) {
      await track.setProcessor(createRnnoiseProcessor());
    } else if (!enabled && track.getProcessor()) {
      await track.stopProcessor();
    }
  } catch (err) {
    // filtre kurulamazsa yayın sessiz kalmasın — hatayı yut, konsola yaz
    console.warn('[noise-filter] uygulanamadı:', err);
    toast.info(t('call.noiseFilterFail'));
  }
}

/** odaya katılım/geri aramada mikrofonu MOD varsayılanına getir: PTT kapalıysa
 *  açık, açıksa yayında-ama-susturulmuş (cihaz açık kalır, ilk tuş basışı
 *  anlık unmute — yeniden getUserMedia maliyeti yok). Dönen değer micOn. */
async function micOpenDefault(room: Room): Promise<boolean> {
  await (room.localParticipant as LocalParticipant).setMicrophoneEnabled(true, withMicDevice());
  await applyNoiseFilter(room, useVoiceStore.getState().noiseFilter);
  if (!useVoiceStore.getState().pushToTalk) return true;
  await (room.localParticipant as LocalParticipant).setMicrophoneEnabled(false);
  return false;
}

/** oda canlandıktan hemen sonra çağrılır (room null→Room geçişi): PTT açıksa
 *  join yolunun açtığı mikrofonu sustur — micOn kapalı görünür, track yayında
 *  kalır. Aynı davranış geri arama/kabul yollarında micOpenDefault uygular. */
export function applyPttJoinDefault(room: Room): void {
  if (!useVoiceStore.getState().pushToTalk) return;
  useVoiceStore.setState({ micOn: false });
  (room.localParticipant as LocalParticipant).setMicrophoneEnabled(false).catch(() => {});
}

// getDisplayMedia'in ses track'i tarayıcıya bağlı: pencere paylaşımında ses hiç
// olmaz; Linux'ta Chromium (Chrome/Brave/Edge) ekran paylaşımında da ÜRETMEZ
// (yalnız sekme + "sekme sesini de paylaş" kutusu) ve PulseAudio/PipeWire
// "Monitor" girişlerini bilerek listelemez. Sistem sesi bu yüzden ayrı bir
// ScreenShareAudio track'i olarak yayınlanır:
//  - postacim masaüstü uygulaması (Electron): yayın sesi istenince ana süreç
//    varsayılan çıkışı izleyen bir sanal mikrofon yükler (adında "postacim"
//    taşır) — sıradan audioinput gibi görünür
//  - Monitor girişini listeleyen tarayıcı: "Monitor of …" yakalanır
// İzleyici tarafı (ShareAudio) aynı kaynaktan dinlediği için uzakta fark
// görünmez.
const IS_LINUX = /linux/i.test(navigator.userAgent) && !/android/i.test(navigator.userAgent);
const IS_DESKTOP = /electron/i.test(navigator.userAgent);
let systemAudioTrack: MediaStreamTrack | null = null;
let systemAudioUnsub: ((pub: LocalTrackPublication) => void) | null = null;

function stopSystemAudioTrack(room?: Room | null): void {
  const track = systemAudioTrack;
  if (!track) return;
  systemAudioTrack = null;
  const r = room ?? useVoiceStore.getState().room;
  if (r && systemAudioUnsub) r.off(RoomEvent.LocalTrackUnpublished, systemAudioUnsub);
  systemAudioUnsub = null;
  try {
    r?.localParticipant.unpublishTrack(track);
  } catch {
    // room zaten kapalı — track.stop() yeterli
  }
  track.stop();
}

/** sistem sesi için yakalanacak girişi seç: önce postacim masaüstü
 *  uygulamasının sanal mikrofonu, sonra Monitor girişini listeleyen
 *  tarayıcıda "Monitor of …". Bulunamazsa undefined. */
export function findSystemAudioInput<T extends Pick<MediaDeviceInfo, 'kind' | 'label'>>(
  devices: T[],
): T | undefined {
  return (
    devices.find((d) => d.kind === 'audioinput' && /postacim/i.test(d.label)) ??
    devices.find((d) => d.kind === 'audioinput' && /monitor|izleme/i.test(d.label))
  );
}

async function captureSystemAudioFallback(room: Room): Promise<boolean> {
  // İzin verilmediyse etiketler boştur — eşleşme olmaz ve uyarı akışına düşer.
  // Masaüstü uygulaması sanal mikrofonu paylaşımdan hemen önce yükler; cihaz
  // listesine bir an geç girebilir → kısa süre yeniden dene.
  let input: MediaDeviceInfo | undefined;
  for (let i = 0; i < 6 && !input; i++) {
    input = findSystemAudioInput(await navigator.mediaDevices.enumerateDevices());
    if (!input) await new Promise((r) => setTimeout(r, 200));
  }
  if (!input) return false;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: { exact: input.deviceId },
        // YANKI ENGELLEME: monitör kaynağı uygulamanın KENDİ çaldığı arama
        // sesini de taşıyor — izleyici, yayından kendi sesini geri duyuyordu.
        // Tarayıcının yankı engelleyicisi referans olarak "bu tarayıcının
        // çaldığını" alır: uygulamanın sesini çıkarır, başka programların
        // sesini (oyun/müzik) olduğu gibi geçirir. Gürültü engelleme ve otomatik
        // kazanç kapalı kalır — yayın sesine dokunmasınlar
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
      },
    });
  } catch {
    return false;
  }
  const track = stream.getAudioTracks()[0];
  if (!track) {
    stream.getTracks().forEach((tr) => tr.stop());
    return false;
  }
  try {
    await room.localParticipant.publishTrack(track, {
      source: Track.Source.ScreenShareAudio,
      audioPreset: AudioPresets.music,
    });
  } catch {
    track.stop();
    return false;
  }
  systemAudioTrack = track;
  // ekran paylaşımı herhangi bir yoldan biterse (tarayıcı çubuğu, LiveKit'in
  // kendi unpublish'i) ses track'ini de bırak
  systemAudioUnsub = (pub) => {
    const src = pub.track?.source;
    if (src === Track.Source.ScreenShare || src === Track.Source.ScreenShareAudio) stopSystemAudioTrack(room);
  };
  room.on(RoomEvent.LocalTrackUnpublished, systemAudioUnsub);
  return true;
}

async function ensureShareAudio(room: Room, requested: boolean): Promise<void> {
  const pub = room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
  console.debug(
    '[share-audio] gönderim: istenmiş =', requested,
    '| track var mı =', !!pub?.track,
    '| muted =', pub?.isMuted,
    '| readyState =', pub?.track?.mediaStreamTrack?.readyState,
  );
  if (!requested || pub?.track) return;
  if (IS_LINUX && (await captureSystemAudioFallback(room))) return;
  // Linux'ta tek tarayıcı yolu sekme sesi ("kutuyu işaretle"); ekran/pencere
  // sesi için gerçek çıkar yolu masaüstü uygulaması
  toast.info(
    t(
      !IS_LINUX
        ? 'call.audioNoTrack'
        : IS_DESKTOP
          ? 'call.audioDesktopFail'
          : 'call.audioLinuxNoSource',
    ),
  );
}

export const useVoiceStore = create<VoiceState>((set, get) => {  // full teardown: disconnect any live room and clear every call flag so the
  // next join / startDmCall / acceptIncoming never collides with stale state
  const teardownAll = (keepCallState = false): void => {
    joinSeq++; // in-flight join'i geçersiz kıl
    const st = get();
    if (st.joinedChannelId && !st.isDmCall) {
      wsSend({ type: 'voice_state', channel_id: st.joinedChannelId, state: 'left' });
    }
    // canlı DM araması da bitiyor (başka odaya geçiş, Shell'den çıkış):
    // karşı tarafa bildir — yoksa "aramayı bitir ve katıl" onayında yalnız
    // bizim oda kapanıyor, karşı taraf tek başına "görüşme sürüyor"
    // ekranında asılı kalıyordu. 'incoming' hariç: bu sökülme onu kabul etme
    // yoludur, kabul edilen aramayı iptal etmez
    if (st.isDmCall && st.callState && st.callState.phase !== 'incoming') {
      wsSend({ type: 'call:cancel', channel_id: st.callState.channelId });
    }
    cleanup(st.room);
    set({
      room: null,
      keyProvider: null,
      joinedChannelId: null,
      micOn: false,
      camOn: false,
      screenOn: false,
      isDmCall: false,
      pip: false,
      popoutOpen: false,
      callState: keepCallState ? st.callState : null,
    });
  };

  // Serialize LiveKit writes so a pending unmute cannot finish after deafen.
  let pendingMic = Promise.resolve();
  let restoreMic = false;
  function changeMic(action: (room: Room) => Promise<void>) {
    const room = get().room;
    const task = pendingMic.then(() => {
      const current = get();
      if (current.isDmCall && current.callState?.phase === 'ended') return;
      if (room && current.room === room) return action(room);
    });
    pendingMic = task.catch(() => {});
    return task;
  }

  function restoreDefaultMic() {
    return changeMic(async (room) => {
      if (get().deafened) return;
      const micOn = await micOpenDefault(room);
      if (get().room === room) set({ micOn });
    });
  }

  return {
    teardownAll,
  joinedChannelId: null,
  leftChannelId: null,
  room: null,
  keyProvider: null,
  micOn: false,
  camOn: false,
  cameraBusy: false,
  mirrored: loadMirror(),
  cameraPending: false,
  backgroundBlur: false,
  camPausedByHide: false,
  screenOn: false,
  volume: 1,
  deafened: false,
  userVolumes: {},
  userMuted: {},
  shareMuted: false,
  shareVolume: 1,
  setUserVolume: (identity, v) =>
    set((s) => ({ userVolumes: { ...s.userVolumes, [identity]: Math.max(0, Math.min(1, v)) } })),
  toggleUserMuted: (identity) =>
    set((s) => ({ userMuted: { ...s.userMuted, [identity]: !s.userMuted[identity] } })),
  toggleShareMuted: () => set((s) => ({ shareMuted: !s.shareMuted })),
  setShareVolume: (v) => set({ shareVolume: Math.max(0, Math.min(1, v)) }),
  setVolume: (v) => set({ volume: Math.max(0, Math.min(1, v)) }),
  toggleDeafen: () => changeMic(async (room) => {
    const { deafened, micOn, pushToTalk } = get();
    const enable = deafened && restoreMic && !pushToTalk;
    try {
      if (micOn || enable || room.localParticipant.isMicrophoneEnabled) {
        await room.localParticipant.setMicrophoneEnabled(enable, enable ? withMicDevice() : undefined);
      }
    } catch {
      if (get().room !== room) return;
      toast.error(t('call.toggleFail'));
      // Never show a successful mute if LiveKit refused it. On restore
      // failure the user can still listen and retry the mic manually.
      if (!deafened) return;
      set({ deafened: false, micOn: false });
      return;
    }
    if (get().room !== room) return;
    if (get().isDmCall && get().callState?.phase === 'ended') {
      if (enable) await room.localParticipant.setMicrophoneEnabled(false);
      return;
    }
    restoreMic = !deafened && micOn && !pushToTalk;
    set({ deafened: !deafened, micOn: enable, pttActive: false });
    if (get().joinedChannelId && !get().isDmCall) {
      wsSend({ type: 'voice_state', channel_id: get().joinedChannelId, state: 'joined', deafened: !deafened });
    }
    playSound(deafened ? 'undeafen' : 'deafen');
    if (enable) await applyNoiseFilter(room, get().noiseFilter);
  }),
  quality: loadQuality(),
  screenQuality: null,
  error: null,
  presence: {},
  dmPeerInCall: {},
  attested: {},
  callState: null,
  isDmCall: false,
  noiseFilter: loadNoiseFilter(),
  pushToTalk: useSettingsStore.getState().pushToTalk,
  pttActive: false,
  pip: false,
  pipPos: loadPipPos(),
  pipPinned: loadPipPinned(),
  popoutOpen: false,
  activeShareIds: [],

  setQuality: (q) => {
    try {
      localStorage.setItem(QUALITY_KEY, q);
    } catch {
      // private mode / quota — ignore, still update state
    }
    set({ quality: q });
  },

  setPip: (v) => set({ pip: v }),

  // izleyici sinyali: bulunduğun kanalın ses presence'ı üzerinden relay —
  // oda yoksa/kanal bilinmiyorsa sinyal anlamızsız, sessizce atlanır (sunucu
  // zaten presence dışını reddeder; burada gereksiz frame göndermemek için)
  setWatching: (streamer, on) => {
    const st = get();
    const channelId = st.isDmCall ? st.callState?.channelId : st.joinedChannelId;
    if (!channelId || !st.room) return;
    wsSend({ type: 'stream_watch', channel_id: channelId, streamer, on });
  },
  setActiveShareIds: (ids) => set({ activeShareIds: ids }),
  setPopoutOpen: (v) => set({ popoutOpen: v }),
  setPipPos: (p) => {
    try {
      localStorage.setItem('postacim.pipPos', JSON.stringify(p));
    } catch {
      // private mode / quota — ignore, still update state
    }
    set({ pipPos: p });
  },

  setPipPinned: (v) => {
    try {
      localStorage.setItem(PIP_PINNED_KEY, v ? '1' : '0');
    } catch {
      // private mode / quota — ignore, still update state
    }
    set({ pipPinned: v });
  },

  join: async (channelId) => {
    if (shouldBlockVoiceForTor(useAppStore.getState().torOnly)) {
      const message = t('call.torPrivacyMode');
      set({ error: message });
      toast.error(message);
      return;
    }
    // serialize concurrent joins: sidebar click + VoiceRoom's auto-join
    // effect fire in the same instant and two parallel connects would fight
    // over one LiveKit identity (the server kicks the loser with
    // DUPLICATE_IDENTITY; the kicked room's auto-reconnect reads as a drop
    // followed by a recovery). The second join waits here, then no-ops on
    // the guard below.
    while (inflightJoin) {
      await inflightJoin.catch(() => {});
    }
    const run = async (): Promise<void> => {
      if (get().joinedChannelId === channelId && !get().isDmCall) return;
      // leave any current call first (fully clears room + flags)
      teardownAll();
      const seq = joinSeq; // our generation — a newer teardown invalidates us

      set({ error: null });
      try {
        // 1. channel key (E2EE kökü — SFU hiç görmez); SFrame anahtarı bunun
        //    DH zincirinden türetilir (Faz 5d)
        const app = useAppStore.getState();
        const key = await app.ensureChannelKey(channelId);
        const voiceKey = await sframeKey(key, 'ch');

        // 2. access token from our server
        const { url, token } = await api<VoiceTokenResponse>(`/channels/${channelId}/voice-token`, {
          method: 'POST',
        });

        // "could not establish pc connection": livekit gives the RTCPeerConnection
        // 15s to reach CONNECTED, and ICE sometimes loses that race on an
        // otherwise-fine network (mDNS candidate lookups, TURN relay probing,
        // dead-interface candidate pairs). The second attempt is warm and fast —
        // retry instead of dead-ending the join.
        let lastErr: unknown = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            // connectedRoom, `room` DEĞİL: handler connectRoom resolve
            // olmadan önce takılıyor; connect SIRASINDA gelen disconnect
            // (sunucunun DUPLICATE_IDENTITY leave'i) `room`'a dokunursa
            // TDZ'den ReferenceError fırlatıp handler'ı öldürüyordu
            // (konsolda "Cannot access 'o' before initialization").
            let connectedRoom: Room | null = null;
            const onDisconnected = (): void => {
              const st = useVoiceStore.getState();
              if (connectedRoom && st.room === connectedRoom) {
                if (st.joinedChannelId && !st.isDmCall) {
                  wsSend({ type: 'voice_state', channel_id: st.joinedChannelId, state: 'left' });
                }
                useVoiceStore.setState({ room: null, keyProvider: null, joinedChannelId: null, micOn: false, camOn: false, screenOn: false, isDmCall: false, callState: null, pip: false, popoutOpen: false });
              }
            };
            const { room, keyProvider } = await connectRoom(voiceKey, url, token, onDisconnected);
            connectedRoom = room;
            if (seq !== joinSeq) {
              // a newer join/leave superseded this attempt — kill quietly
              cleanup(room);
              return;
            }
            wsSend({ type: 'voice_state', channel_id: channelId, state: 'joined' });
            // Discord tarzı oda sesleri: biri katılınca/çıkınca kısa bloop.
            // Kendi katılım sesin aşağıda; kendi çıkışını zaten duymazsın.
            // Yalnız topluluk odaları — DM aramada Discord'da da katılım
            // sesi çalmaz.
            room.on(RoomEvent.ParticipantConnected, () => playSound('join'));
            room.on(RoomEvent.ParticipantDisconnected, () => playSound('leave'));
            // geç katılan eski duyuruyu kaçırır → yeni katılan olunca yeniden imzala
            room.on(RoomEvent.ParticipantConnected, () => void sendVoiceAttestation());
            let micOpened = false;
            try {
              await (room.localParticipant as LocalParticipant).setMicrophoneEnabled(true, withMicDevice());
              micOpened = true;
              await applyNoiseFilter(room, get().noiseFilter);
            } catch (err) {
              // seçili cihaz bayat olabilir — varsayılan cihazla bir kez daha dene
              try {
                await (room.localParticipant as LocalParticipant).setMicrophoneEnabled(true, undefined);
                micOpened = true;
                await applyNoiseFilter(room, get().noiseFilter);
              } catch (err2) {
                // mic permission denied or no mic
                console.warn('[mic] odaya girerken açılamadı:', err2 ?? err);
              }
            }
            if (seq !== joinSeq) {
              cleanup(room);
              return;
            }
            set({ room, keyProvider, joinedChannelId: channelId, leftChannelId: null, micOn: micOpened, camOn: false, isDmCall: false });
            playSound('join');
            return;
          } catch (err) {
            lastErr = err;
            if (seq !== joinSeq) return; // superseded — don't retry, don't fight
            if (attempt < 3) {
              set({ error: `bağlantı kuruluyor — yeniden deneniyor (${attempt + 1}/3)…` });
              await new Promise((r) => setTimeout(r, 1200 * attempt));
            }
          }
        }
        throw lastErr;
      } catch (err) {
        if (seq === joinSeq) {
          set({ error: err instanceof Error ? err.message : 'bağlanılamadı' });
        }
        throw err;
      }
    };
    const p = run().finally(() => {
      inflightJoin = null;
    });
    inflightJoin = p;
    return p;
  },

  leave: async () => {
    joinSeq++; // cancel an in-flight join — leave wins over a connecting join
    const { room, joinedChannelId, isDmCall, callState } = get();
    if (joinedChannelId && !isDmCall) {
      wsSend({ type: 'voice_state', channel_id: joinedChannelId, state: 'left' });
    }
    if (isDmCall && callState) {
      wsSend({ type: 'call:cancel', channel_id: callState.channelId });
    }
    cleanup(room);
    set({
      room: null,
      keyProvider: null,
      joinedChannelId: null,
      // remember the manual leave — VoiceRoom's auto-join would otherwise
      // reconnect the user to the room they just hung up on
      leftChannelId: joinedChannelId && !isDmCall ? joinedChannelId : null,
      micOn: false,
      camOn: false,
      screenOn: false,
      isDmCall: false,
      callState: null,
      pip: false,
      popoutOpen: false,
    });
  },

  toggleMic: () => changeMic(async (room) => {
    if (get().pushToTalk || get().deafened) return;
    const next = !get().micOn;
    try {
      await (room.localParticipant as LocalParticipant).setMicrophoneEnabled(next, next ? withMicDevice() : undefined);
    } catch {
      // seçili cihaz bayat olabilir (reboot / cihaz değişimi → OverconstrainedError):
      // sistem varsayılanıyla bir kez daha dene, açılamazsa haber ver
      if (!next || !useMediaStore.getState().selected.mic) {
        console.warn('[mic] açılamadı:', new Error('cihaz/izin'));
        toast.error(t('call.toggleFail'));
        return;
      }
      try {
        await (room.localParticipant as LocalParticipant).setMicrophoneEnabled(next, undefined);
      } catch (err2) {
        console.warn('[mic] açılamadı (varsayılan cihazla da):', err2);
        toast.error(t('call.toggleFail'));
        return;
      }
    }
    // mikrofon yeniden yakalandı (unmute) → filtreyi (yeniden) uygula
    if (next) await applyNoiseFilter(room, get().noiseFilter);
    if (get().room !== room) return;
    set({ micOn: next });
    // yerel geri bildirim (Discord): kapatınca alçak, açınca tiz tık
    playSound(next ? 'unmute' : 'mute');
  }),

  toggleNoiseFilter: async () => {
    const next = !get().noiseFilter;
    try {
      localStorage.setItem(NOISE_KEY, next ? '1' : '0');
    } catch {
      // private mode — session-only
    }
    set({ noiseFilter: next });
    const room = get().room;
    if (!room) return;
    // canlı track'e hemen uygula — tek kaynak bu yol (oda-options yolu
    // livekit'te audioContext'siz patlıyor, yukarıdaki nota bak)
    await applyNoiseFilter(room, next);
  },

  setPushToTalk: (v) => {
    // kalıcı tercih settingsStore'da; voiceStore kopyası odaya uygular
    useSettingsStore.getState().setPushToTalk(v);
    set({ pushToTalk: v, pttActive: false });
    // canlı odada anında geç: açılınca mikrofon susturulur (PTT varsayılan
    // kapalı), kapanınca normale döner (açık). Yayında track varsa bu yalnız
    // mute/unmute — cihaz kapanmaz, anlıktır.
    void changeMic(async (room) => {
      if (get().deafened) {
        restoreMic = false;
        return;
      }
      try {
        await room.localParticipant.setMicrophoneEnabled(!v);
        if (!v) await applyNoiseFilter(room, get().noiseFilter);
        if (get().room === room) set({ micOn: !v });
      } catch {
        // izin/cihaz hatası — micOn değişmez, kullanıcı düğmeden görür
      }
    });
  },

  setPttActive: async (active) => {
    const s = get();
    if (s.deafened || !s.pushToTalk || s.pttActive === active) return;
    // oda yoksa yalnız durumu temizle (key/blur oda kapandıktan sonra geldi) —
    // yoksa pttActive takılı kalır ve sonraki katılışta tuş ölü olur
    if (!s.room) {
      set({ pttActive: active });
      return;
    }
    set({ pttActive: active });
    return changeMic(async (room) => {
      if (get().deafened || !get().pushToTalk || get().pttActive !== active) return;
      try {
        // mute mekanizması: yayında track varsa setMicrophoneEnabled yalnız
        // mute/unmute yapar (MediaStreamTrack.enabled + sinyal) — cihaz açık
        // kalır, RNNoise processor yerinde kalır, ilk basış anlıktır.
        await (room.localParticipant as LocalParticipant).setMicrophoneEnabled(active, active ? withMicDevice() : undefined);
        if (active) await applyNoiseFilter(room, get().noiseFilter);
        if (get().room === room) set({ micOn: active });
        // Discord ptt_start/ptt_stop: tuş basılı → tiz tık, bırakıldı → pes tık
        playSound(active ? 'pttStart' : 'pttStop');
      } catch {
        // mikrofon açılamadı (izin/cihaz yok) — durumu geri al
        if (get().room === room) set({ pttActive: !active, micOn: false });
        toast.error(t('call.toggleFail'));
      }
    });
  },

  toggleBlur: async () => {
    const { room, cameraPending, backgroundBlur, camOn } = get();
    if (!room || cameraPending) return;
    set({ cameraPending: true });
    try {
      if (camOn) {
        const track = room.localParticipant.getTrackPublication(Track.Source.Camera)?.videoTrack;
        if (!track) throw new Error('No local camera');
        if (backgroundBlur && get().mirrored) await changeMirror(track, true);
        else await changeBlur(track, !backgroundBlur);
      }
      if (get().room === room) set({ backgroundBlur: !backgroundBlur });
    } catch {
      if (get().room === room) toast.error(blurLabels[useI18nStore.getState().locale][2]);
    } finally {
      if (get().room === room) set({ cameraPending: false });
    }
  },

  toggleCam: async () => {
    const room = get().room;
    if (!room || get().cameraPending) return;
    set({ cameraPending: true, cameraBusy: false });
    const next = !get().camOn;
    const q = qualityTiers[get().quality];
    try {
      if (next) await enableCamera(room.localParticipant, withCamDevice(q.camCapture), q.camPublish, get().backgroundBlur, get().mirrored);
      else await room.localParticipant.setCameraEnabled(false);
    } catch (err) {
      if (get().room !== room) return;
      if (next && isCameraBusy(err)) set({ cameraBusy: true });
      else toast.error(err instanceof BlurSetupError ? blurLabels[useI18nStore.getState().locale][2] : t('call.toggleFail'));
      return;
    } finally {
      if (get().room === room) set({ cameraPending: false });
    }
    if (get().room !== room) return;
    if (next) hintCamera();
    set({ camOn: next, camPausedByHide: false });
    // yerel geri bildirim: açılınca tiz, kapanınca pes tek tık
    playSound(next ? 'camOn' : 'camOff');
  },

  toggleMirror: async () => {
    const { room, camOn, cameraPending, backgroundBlur, mirrored } = get();
    if (!room || !camOn || cameraPending || backgroundBlur) return;
    const track = room.localParticipant.getTrackPublication(Track.Source.Camera)?.videoTrack;
    if (!track) return;
    const next = !mirrored;
    set({ cameraPending: true });
    try {
      await changeMirror(track, next);
      if (get().room !== room) return;
      try { localStorage.setItem(MIRROR_KEY, next ? '1' : '0'); } catch { /* private mode */ }
      set({ mirrored: next });
    } catch {
      if (get().room === room) toast.error(t('call.toggleFail'));
    } finally {
      if (get().room === room) set({ cameraPending: false });
    }
  },

  switchDevice: async (kind, deviceId) => {
    const room = get().room;
    const select = () => useMediaStore.getState().select(kind, deviceId);
    if (!room) return select();
    // deviceId boş = sistem varsayılanına dönüş. switchActiveDevice boş
    // id kabul etmez; tarayıcının varsayılan cihazının id'sini bulup onu
    // geçiyoruz (yoksa liste boşsa değişiklik zaten uygulanamaz).
    if (kind === 'audiooutput' && !speakerSupported()) return;
    const target = deviceId || systemDefaultId(kind);
    if (!target) return;
    try {
      // audiooutput için switchActiveDevice hem mevcut elementlere uygular
      // HEM room.options.audioOutput'a yazar — sonradan abone olan track'ler
      // (odaya yeni katılan biri) de seçili hoparlörden başlar. Eski
      // element-gezen setSinkId bunu yapmıyordu: her yeni katılımcı
      // varsayılan hoparlöre düşüyordu.
      const switched = await room.switchActiveDevice(kind, target);
      if (get().room !== room) return;
      if (switched === false) {
        toast.error(t('call.toggleFail'));
        return;
      }
      select();
      // mikrofon cihazı değişince track yeniden yakalanır → RNNoise
      // processor'ı yeni track'e bağlanmalı
      if (kind === 'audioinput') await applyNoiseFilter(room, get().noiseFilter);
    } catch (err) {
      if (get().room === room) toast.error(t(kind === 'videoinput' && isCameraBusy(err) ? 'call.camInUse' : 'call.toggleFail'));
    }
  },

  toggleScreen: async () => {
    const room = get().room;
    if (!room) return;
    const next = !get().screenOn;
    const q = get().quality;
    const screen = screenOptions(shareDefaults[q]);
    await room.localParticipant.setScreenShareEnabled(
      next,
      // sekme/sistem sesi de paylaşılabilir — izleyici sesi kısabilir/kapatabilir
      { audio: true, resolution: screen.resolution, contentHint: screen.contentHint },
      next ? screen.publish : undefined,
    );
    if (next) {
      await ensureShareAudio(room, true);
    } else {
      stopSystemAudioTrack(room);
    }
    set({ screenOn: next, screenQuality: next ? q : null });
    // Discord Go Live geri bildirimi: başlayınca yükselen, bitince düşen desen
    playSound(next ? 'streamOn' : 'streamOff');
  },

  // detaylı diyaloğun seçimleriyle yayın başlat (Discord Go Live benzeri).
  // bitrate tablosu Discord'un Go Live hedeflerine yaklaşık eşlenir; yüksek
  // fps'te kare hızı korunur, statik içerikte çözünürlük.
  startProjector: async (invalidWindow) => {
    const { room, cameraPending, screenOn } = get();
    if (!room || cameraPending || screenOn) return;
    const current = () => get().room === room && get().cameraBusy && !get().screenOn && get().callState?.phase !== 'ended';
    set({ cameraPending: true });
    try {
      const result = await shareProjector(room.localParticipant, current);
      if (!current()) return;
      if (result === 'invalid') toast.error(invalidWindow);
      if (result === 'shared') {
        set({ screenOn: true, screenQuality: null, cameraBusy: false });
        playSound('streamOn');
      }
    } catch (error) {
      if (current() && !(error instanceof DOMException && ['NotAllowedError', 'AbortError'].includes(error.name))) {
        toast.error(t('call.toggleFail'));
      }
    } finally {
      if (get().room === room) set({ cameraPending: false });
    }
  },

  startScreen: async (opts) => {
    const room = get().room;
    if (!room) return;
    const screen = screenOptions(opts);
    stopSystemAudioTrack(room); // mevcut paylaşımın değişmesi: eski monitor track'i bırak
    try {
      await room.localParticipant.setScreenShareEnabled(
        true,
        {
          audio: opts.audio,
          resolution: screen.resolution,
          contentHint: screen.contentHint,
          video: { displaySurface: opts.surface },
          selfBrowserSurface: 'exclude',
          systemAudio: 'include',
        },
        screen.publish,
      );
      await ensureShareAudio(room, opts.audio);
      set({ screenOn: true, screenQuality: null });
      playSound('streamOn');
    } catch (err) {
      set({ error: err instanceof Error ? `yayın başlatılamadı: ${err.message}` : 'yayın başlatılamadı' });
    }
  },

  // DM call: join the room, then ring. Media path identical to community calls
  // (same LiveKit E2EE machinery; SFrame key derived from the DM DH chain — 5d).
  // When video is requested the camera opens before the ring so the callee sees the caller.
  startDmCall: async (dmId, video) => {
    if (shouldBlockVoiceForTor(useAppStore.getState().torOnly)) {
      const message = t('call.torPrivacyMode');
      set({ error: message });
      toast.error(message);
      return;
    }
    const initialPeerId = useAppStore.getState().dms.find((dm) => dm.id === dmId)?.peer.id;
    if (initialPeerId && shouldBlockIdentityCall(initialPeerId, new Set(Object.keys(useSecurityStore.getState().identityChanges)))) {
      const message = t('call.identityChanged');
      set({ error: message });
      toast.error(message);
      return;
    }
    const cur = get();
    // Aynı DM'de hâlâ canlı bir arama varsa yeni bağlantı kurma:
    //  - 'ended' → karşı taraf ayrılmış, geri arama (aynı odada zil çal)
    //  - diğer fazlar → zaten aranıyor/aranıyor, yeni çağrı anlamsız
    if (cur.isDmCall && cur.callState?.channelId === dmId) {
      if (cur.callState.phase === 'ended') await get().recallCall();
      return;
    }
    set({ error: null });
    try {
      const app = useAppStore.getState();
      let key: Uint8Array | undefined = app.dmChannelKeys[dmId]?.[app.dms.find((d) => d.id === dmId)?.key_version ?? 1];
      if (!key) {
        // DM opened by peer first — fetch + unwrap our copy
        await app.loadBootstrap();
        const fresh = useAppStore.getState();
        const dm = fresh.dms.find((d) => d.id === dmId);
        key = dm ? fresh.dmChannelKeys[dmId]?.[dm.key_version] : undefined;
        if (!key) {
          const res = await api<{ key_version: number; wrapped_key: string }>(`/dms/${dmId}/my-key`, {
            method: 'POST',
          });
          const { publicKey, privateKey } = useAuthStore.getState();
          if (!publicKey || !privateKey) throw new Error(serverMsg('kimlik yok'));
          key = unwrapMyKey(res.wrapped_key, publicKey, privateKey);
        }
      }
      if (!key) throw new Error(serverMsg('DM anahtarı yok'));
      // bekleyen gelen arama varsa red gönder — modal yok olur ama arayan
      // taraf cevap gelmesini sonsuza dek beklemesin
      const pending = get().callState;
      if (pending?.phase === 'incoming') {
        stopRing();
        wsSend({ type: 'call:decline', channel_id: pending.channelId });
      }
      const peerId = app.dms.find((d) => d.id === dmId)?.peer.id;
      const voiceKey = await sframeKey(key, 'dm', peerId);
      // fresh start: tear down any previous room/community channel first
      teardownAll();
      const { url, token } = await api<VoiceTokenResponse>(`/dms/${dmId}/call-token`, { method: 'POST' });
      // connectedRoom, `room` DEĞİL: handler connect resolve olmadan önce
      // çağrılırsa `room` TDZ'dedir — ReferenceError handler'ı öldürür
      // (join'deki TDZ fix'i ile aynı desen)
      let connectedRoom: Room | null = null;
      const onDisconnected = (): void => {
        const st = useVoiceStore.getState();
        if (connectedRoom && st.room === connectedRoom) {
          useVoiceStore.setState({ room: null, keyProvider: null, joinedChannelId: null, micOn: false, camOn: false, screenOn: false, isDmCall: false, callState: null, pip: false, popoutOpen: false });
        }
      };
      const { room, keyProvider } = await connectRoom(voiceKey, url, token, onDisconnected);
      connectedRoom = room;
      wsSend({ type: 'call:ring', channel_id: dmId });
      // open mic by default
      let micOpened = false;
      try {
        await (room.localParticipant as LocalParticipant).setMicrophoneEnabled(true, withMicDevice());
        micOpened = true;
        await applyNoiseFilter(room, get().noiseFilter);
      } catch {
        // mic permission denied or no mic
      }
      // open camera first so the callee can see the caller immediately on accept
      let camOpened = false;
      let cameraBusy = false;
      if (video) {
        const q = qualityTiers[get().quality];
        try {
          await enableCamera(room.localParticipant, withCamDevice(q.camCapture), q.camPublish, get().backgroundBlur, get().mirrored);
          camOpened = true;
        } catch (err) {
          cameraBusy = isCameraBusy(err);
          if (!cameraBusy) toast.error(err instanceof BlurSetupError ? blurLabels[useI18nStore.getState().locale][2] : t('call.toggleFail'));
        }
      }
      set({
        room,
        keyProvider,
        joinedChannelId: dmId,
        micOn: micOpened,
        camOn: camOpened,
        cameraBusy,
        screenOn: false,
        isDmCall: true,
        callState: { phase: 'ringing', channelId: dmId, fromNick: video ? 'görüntülü arama' : undefined },
      });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'aranamadı' });
      throw err;
    }
  },

  acceptIncoming: async () => {
    stopRing();
    if (shouldBlockVoiceForTor(useAppStore.getState().torOnly)) {
      const message = t('call.torPrivacyMode');
      set({ error: message, callState: null });
      toast.error(message);
      return;
    }
    const call = get().callState;
    if (!call || call.phase !== 'incoming') return;
    const incomingPeerId = useAppStore.getState().dms.find((dm) => dm.id === call.channelId)?.peer.id;
    if (incomingPeerId && shouldBlockIdentityCall(incomingPeerId, new Set(Object.keys(useSecurityStore.getState().identityChanges)))) {
      const message = t('call.identityChanged');
      set({ error: message, callState: null });
      toast.error(message);
      return;
    }
    // Geri arama yolu: karşı taraf 'ended' fazından recallCall ile yeniden
    // zil çaldı ve odamız hâlâ canlı. Yeni connect kurmak yerine aynı
    // odada mikrofonu açıp 'active' ol — reconnect gereksiz kesinti demek.
    // YALNIZ oda BU aramanın odası olmalı: topluluk ses odasındayken gelen
    // DM aramasını kabul edince 'accept' topluluk odasında 'active' gösteriyor
    // ve hiç medya akmıyordu (iki taraf da kilitli kalıyordu).
    const existing = get().room;
    if (existing && get().joinedChannelId === call.channelId) {
      wsSend({ type: 'call:accept', channel_id: call.channelId });
      set({ callState: { phase: 'active', channelId: call.channelId } });
      try {
        await restoreDefaultMic();
      } catch {
        // mic yok/izin yok — görüntülü arama olarak sürebilir
      }
      return;
    }
    // başka bir odada canlıysak (topluluk ses odası) bırak — tek oda modeli
    if (existing) teardownAll();
    try {
      wsSend({ type: 'call:accept', channel_id: call.channelId });
      const app = useAppStore.getState();
      let key: Uint8Array | undefined = app.dmChannelKeys[call.channelId]?.[app.dms.find((d) => d.id === call.channelId)?.key_version ?? 1];
      if (!key) {
        await app.loadBootstrap();
        const fresh = useAppStore.getState();
        const dm = fresh.dms.find((d) => d.id === call.channelId);
        key = dm ? fresh.dmChannelKeys[call.channelId]?.[dm.key_version] : undefined;
        if (!key) throw new Error(serverMsg('DM anahtarı yok'));
      }
      if (!key) throw new Error(serverMsg('DM anahtarı yok'));
      const peerId = app.dms.find((d) => d.id === call.channelId)?.peer.id;
      const voiceKey = await sframeKey(key, 'dm', peerId);
      // tear down any previous room (community channel etc.) but keep callState
      // so a failed connect can be retried from the incoming banner
      teardownAll(true);
      const { url, token } = await api<VoiceTokenResponse>(`/dms/${call.channelId}/call-token`, { method: 'POST' });
      // connectedRoom, `room` DEĞİL: handler connect resolve olmadan önce
      // çağrılırsa `room` TDZ'dedir — ReferenceError handler'ı öldürür
      // (join'deki TDZ fix'i ile aynı desen)
      let connectedRoom: Room | null = null;
      const onDisconnected = (): void => {
        const st = useVoiceStore.getState();
        if (connectedRoom && st.room === connectedRoom) {
          useVoiceStore.setState({ room: null, keyProvider: null, joinedChannelId: null, micOn: false, camOn: false, screenOn: false, isDmCall: false, callState: null, pip: false, popoutOpen: false });
        }
      };
      const { room, keyProvider } = await connectRoom(voiceKey, url, token, onDisconnected);
      connectedRoom = room;
      let micOpened = false;
      try {
        await (room.localParticipant as LocalParticipant).setMicrophoneEnabled(true, withMicDevice());
        micOpened = true;
        await applyNoiseFilter(room, get().noiseFilter);
      } catch {
        // mic error / permission denied
      }
      set({ room, keyProvider, joinedChannelId: call.channelId, micOn: micOpened, camOn: false, isDmCall: true, callState: { phase: 'active', channelId: call.channelId } });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'bağlanılamadı' });
      throw err;
    }
  },

  declineIncoming: async () => {
    stopRing();
    const call = get().callState;
    if (!call || call.phase !== 'incoming') return;
    wsSend({ type: 'call:decline', channel_id: call.channelId });
    set({ callState: null });
  },

  // ended fazından geri arama. Oda canlı kaldığı için (bkz. call:ended
  // handler) yeni connect gerekmez: sadece zili çal, fazı 'ringing' yap.
  // Karşı taraf kabul ederse zaten aynı odada olduğumuz için acceptIncoming
  // yalnız fazı 'active'a çevirip mikrofonu açar.
  recallCall: async () => {
    const { callState, room } = get();
    if (!callState || callState.phase !== 'ended' || !room) return;
    set({ callState: { ...callState, phase: 'ringing', note: undefined } });
    try {
      await restoreDefaultMic();
    } catch {
      // mic yok/izin yok — yine de zil çalsın, kabul eden taraf görecek
    }
    wsSend({ type: 'call:ring', channel_id: callState.channelId });
  },

  cancelCall: async () => {
    joinSeq++; // cancel an in-flight join — cancel wins over a connecting join
    stopRing();
    const { callState, room } = get();
    // Sunucuya her fazda bildir: ringing'de karşı taraf 'cancelled' alır,
    // active'de 'call:ended' alıp kendi odasını kapatır. Bu bildirim
    // gitmezse karşı taraf 'active' sanıp sessizce asılı kalıyordu.
    if (callState && callState.phase !== 'incoming') {
      wsSend({ type: 'call:cancel', channel_id: callState.channelId });
    }
    cleanup(room);
    set({ room: null, keyProvider: null, joinedChannelId: null, micOn: false, camOn: false, screenOn: false, isDmCall: false, callState: null, pip: false, popoutOpen: false });
  },

  wire: () => {
    // unsub döndürür — Shell remount'ta handler katlanmasın
    return onServerEvent((e) => {
      if (e.type === 'voice:update') {
        const channelId = e.channel_id as string;
        const participants = (e.participants as VoiceParticipant[]) ?? [];
        set((s) => ({ presence: { ...s.presence, [channelId]: participants } }));
        // oda boşaldı — o kanalın yayın izleyici durumu da bitti (sunucu
        // tarafında aynı anda temizlenir; burada istemci haritası da insin)
        if (participants.length === 0 && useAppStore.getState().streamWatchers[channelId]) {
          useAppStore.setState((s) => {
            const streamWatchers = { ...s.streamWatchers };
            delete streamWatchers[channelId];
            return { streamWatchers };
          });
        }
      } else if (e.type === 'dm:voice') {
        // karşı taraf DM arama odasına girdi/çıktı — banner state'i
        const channelId = e.channel_id as string;
        set((s) => ({ dmPeerInCall: { ...s.dmPeerInCall, [channelId]: !!e.in } }));
      } else if (e.type === 'voice:attest') {
        void verifyVoiceAttestation(e as unknown as Record<string, unknown>);
      } else if (e.type === 'voice:frozen') {
        // Membership removal and rekey freeze the room before the new key is
        // distributed. Leave immediately instead of retaining old media keys.
        const channelId = e.channel_id as string;
        if (get().joinedChannelId === channelId && !get().isDmCall) {
          void get().leave();
        }
      } else if (e.type === 'channel:rotated') {
        // live rekey: refresh epochs, then hand the new key to SFrame.
        // Faz 5d: SFrame anahtarı DH zincirinden türetildiği için rekey zincir
        // seed'i + çapayı da çevirir — atılan üye yeni ses anahtarını da türetemez.
        const channelId = e.channel_id as string;
        if (get().joinedChannelId === channelId && get().keyProvider) {
          void (async () => {
            try {
              await useAppStore.getState().loadBootstrap();
              const key = useAppStore.getState().currentKey(channelId);
              if (key) await get().keyProvider!.setKey((await sframeKey(key, 'ch')).slice().buffer as ArrayBuffer);
            } catch {
              // Never stay on the old voice key after a failed rotation.
              if (get().joinedChannelId === channelId) void get().leave();
            }
          })();
        }
      } else if (e.type === 'channel:deleted') {
        // silinen sesli odadayız: medya bağlantısını mevcut leave ile düşür
        // (sunucu LiveKit tarafını zaten tahliye etti; appStore listeyi düşürür)
        const channelId = e.channel_id as string;
        if (get().joinedChannelId === channelId && !get().isDmCall) {
          void get().leave();
        }
      } else if (e.type === 'call:incoming') {
        stopRing(); // eski döngü varsa kes
        const call = get().callState;
        if (call && call.phase !== 'ended') {
          // busy (ringing/active/incoming) → auto-decline the new one.
          // a leftover 'ended' state must NOT block the next call.
          wsSend({ type: 'call:decline', channel_id: e.channel_id as string });
          return;
        }
        // Discord benzeri: gelen arama çalar — kabul/red/iptal'e kadar döngü
        const fromNick = (e.from as { nick?: string } | undefined)?.nick ?? '?';
        // startRing ana anahtar + call kategorisini kendi içinde kontrol eder
        startRing();
        toast.info(t('toast.incomingCall', { nick: fromNick }));
        set({
          callState: {
            phase: 'incoming',
            channelId: e.channel_id as string,
            fromNick,
          },
        });
      } else if (e.type === 'call:accepted') {
        stopRing();
        const call = get().callState;
        if (call && call.channelId === e.channel_id && call.phase === 'ringing') {
          set({ callState: { ...call, phase: 'active' } });
        }
      } else if (e.type === 'call:declined') {
        stopRing();
        const call = get().callState;
        if (call && call.channelId === e.channel_id) {
          cleanup(get().room);
          set({ room: null, keyProvider: null, joinedChannelId: null, micOn: false, camOn: false, screenOn: false, isDmCall: false, pip: false, popoutOpen: false, callState: { phase: 'ended', channelId: call.channelId, note: 'reddedildi' } });
          // no 3s lock — the "ara" button reads phase and is enabled in 'ended' too
        }
      } else if (e.type === 'call:cancelled') {
        stopRing();
        const call = get().callState;
        if (call && call.channelId === e.channel_id && call.phase === 'incoming') {
          set({ callState: null });
        }
      } else if (e.type === 'call:ended') {
        stopRing();
        // the other side hung up (or their socket dropped). Karşı taraf çıktı
        // ama biz hâlâ odadayız: LiveKit bağlantısı sağlam (tek taraf
        // ayrıldı), bu yüzden odayı KAPATMIYORUZ — 'ended' fazı geri arama
        // için canlı odayı korur. Yalnız ses/kamera susturulur.
        const call = get().callState;
        const reason = (e as { reason?: string }).reason ?? 'bitti';
        if (call && call.channelId === e.channel_id) {
          const room = get().room;
          set({
            micOn: false,
            camOn: false,
            camPausedByHide: false,
            cameraBusy: false,
            screenOn: false,
            callState: { phase: 'ended', channelId: call.channelId, note: reason },
          });
          if (room) {
            void (async () => {
              try {
                await room.localParticipant.setMicrophoneEnabled(false);
                await room.localParticipant.setCameraEnabled(false);
              } catch {
                // track zaten yok — sessizce geç
              }
              // oda geri arama için canlı kalıyor — ama ekran paylaşımı bizim
              // track'imiz: kapatmazsak UI "bitti" derken ekran yayınlanmaya
              // devam ederdi (karşı taraf StreamWindow ile izleyebilirdi)
              try {
                await room.localParticipant.setScreenShareEnabled(false);
              } catch {
                // paylaşım yok — geç
              }
              stopSystemAudioTrack(room);
            })();
          }
        }
      }
    });
  },
  };
});

// --- mobil arka plan davranışı (Discord paritesi) ------------------------
// Mobil tarayıcılar sekme arka plana geçince kamera capture'ını OS seviyesinde
// durdurur: karşı taraf donuk bir kare görür. Discord mobil bunu native
// foreground service ile çözer; tarayıcıda elimizdeki araçlar:
//  1) sessiz audio keepalive + MediaSession — arama sürerken sekmenin ses
//     hattı canlı kalır (Android arka planda mikrofonu kesmez, kullanıcı
//     uygulamadan ayrılınca Chrome otomatik PiP tetikleyebilir)
//  2) visibilitychange (yalnız mobil): kamera açık + PiP yok + sekme gizli →
//     publish dürüstçe kapatılır — karşı taraf donuk kare yerine düzgün
//     "kamera kapalı" kutusu görür; ön plana dönünce otomatik geri açılır.
// iOS dürüst sınırı: Safari arka planda kamerayı ASLA akıtmaz (native
// uygulama gerekir) — mikrofon keepalive ile çoğu zaman yaşar.

let keepaliveEl: HTMLAudioElement | null = null;

/** 2 saniyelik sessiz WAV — data URI olarak programatik üretilir, ağ isteği yok.
 *  48 kHz: masaüstü ses yığınının standart oranı — 8 kHz'lik stream açan ilk
 *  istemci (Bluetooth/PulseAudio) çıkış cihazının rate'ini kilitler, arama
 *  sesi 8 kHz bandına sıkışıp tizleri kaybederdi */
function silentWavDataUri(): string {
  const sampleRate = 48_000;
  const samples = sampleRate * 2;
  const buf = new ArrayBuffer(44 + samples);
  const dv = new DataView(buf);
  const ascii = (off: number, s: string): void => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  dv.setUint32(4, 36 + samples, true);
  ascii(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true); // fmt chunk boyu
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate, true); // byte rate
  dv.setUint16(32, 1, true); // blok hizası
  dv.setUint16(34, 8, true); // bit derinliği
  ascii(36, 'data');
  dv.setUint32(40, samples, true);
  // 8-bit PCM unsigned: sessizlik = 128 (midpoint). 0 = tam genlik negatif
  // DC — output miksini bastırıp arama sesini boğuklaştırır, loop döngüsünde
  // hoparlöre "pat pat" basar. ~96 KB'ı base64'e kovalara bölerek taşı
  const bytes = new Uint8Array(buf);
  bytes.fill(128, 44);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return `data:audio/wav;base64,${btoa(bin)}`;
}

function startKeepalive(): void {
  if (typeof document === 'undefined' || keepaliveEl) return;
  try {
    const el = document.createElement('audio');
    el.src = silentWavDataUri();
    el.loop = true;
    // join bir kullanıcı jesti (buton) ardından koşar — sticky activation
    // play()'e izin verir; engellenirse sessizce devam (keepalive'siz de arama çalışır)
    void el.play().catch(() => {});
    keepaliveEl = el;
    // Android'in arka plan medya yönetimine "çalan medya" olarak görün:
    // bildirimde postacim görünür, otomatik PiP için ön koşul
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: 'postacim' });
    }
  } catch {
    // desteklenmeyen ortam — sessizce geç
  }
}

function stopKeepalive(): void {
  if (keepaliveEl) {
    keepaliveEl.pause();
    keepaliveEl.removeAttribute('src');
    keepaliveEl = null;
  }
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = null;
  }
}

const isMobileUA = (): boolean =>
  typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent);

// ---------- push-to-talk: global keydown/keyup ----------
// Tuş BASILI tutulduğunda konuş: keydown açar, keyup kapatır. Korumalar:
// odak yazı alanındaysa çalışmaz (boşluk tuşu yazım için), keydown repeat
// yutulur (yalnız ilk basış açar), arama/ses odasında VE PTT ayarı açıkken
// etkin. Tuş tercihi settingsStore'da (KeyboardEvent.code, default Space).

/** odaklı eleman metin girişi mi — PTT tuşu yazım sırasında tetiklenmemeli */
export function isTextEntryTarget(el: Element | null | undefined): boolean {
  if (!el) return false;
  const e = el as HTMLElement;
  return e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT' || e.isContentEditable === true;
}

function pttEventMatches(e: { key: string; code: string }): boolean {
  const pttKey = useSettingsStore.getState().pttKey;
  // code = fiziksel tuş (klavye düzeninden bağımsız); key yedek eşleşme
  return e.code === pttKey || e.key === pttKey;
}

export function handlePttKeyDown(e: {
  key: string; code: string; repeat: boolean; preventDefault: () => void;
  ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean; isComposing?: boolean; defaultPrevented?: boolean;
}): void {
  if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing || e.defaultPrevented) return;
  const s = useVoiceStore.getState();
  if (s.deafened || !s.pushToTalk || !s.room || s.pttActive) return;
  if (e.repeat) return;
  if (!pttEventMatches(e)) return;
  if (isTextEntryTarget(typeof document !== 'undefined' ? document.activeElement : null)) return;
  e.preventDefault(); // Space sayfayı kaydırmasın / odaktaki düğmeyi tetiklemesin
  void s.setPttActive(true);
}

export function handlePttKeyUp(e: { key: string; code: string }): void {
  const s = useVoiceStore.getState();
  if (!s.pttActive) return;
  if (!pttEventMatches(e)) return;
  void s.setPttActive(false);
}

function onVisibilityChange(): void {
  const s = useVoiceStore.getState();
  // sekme gizlenirken PTT tuşu basılıysa keyup gelmeyebilir — yayını kes
  if (document.visibilityState === 'hidden' && s.pttActive) {
    void s.setPttActive(false);
    return;
  }
  if (!s.room) return;
  const hidden = document.visibilityState === 'hidden';
  const inPip = !!document.pictureInPictureElement;
  if (hidden && isMobileUA() && s.camOn && !inPip) {
    // arka plan: OS kamera akışını zaten dondurdu — donuk kare yerine
    // karşı tarafa düzgün "kamera kapalı" sinyali ver (LiveKit mute modeli)
    (s.room.localParticipant as LocalParticipant).setCameraEnabled(false).catch(() => {});
    useVoiceStore.setState({ camOn: false, camPausedByHide: true });
  } else if (!hidden && s.camPausedByHide && !s.camOn) {
    // ön plana dönüş: gizlemeden önce açıktı — geri aç
    const st = useVoiceStore.getState();
    const room = st.room;
    if (!room || st.cameraPending) return;
    useVoiceStore.setState({ camPausedByHide: false, cameraPending: true });
    const q = qualityTiers[st.quality];
    enableCamera(room.localParticipant, withCamDevice(q.camCapture), q.camPublish, st.backgroundBlur, st.mirrored)
      .then(() => {
        if (useVoiceStore.getState().room !== room) return;
        hintCamera();
        useVoiceStore.setState({ camOn: true });
      })
      .catch(() => {
        // izin/CIHAZ gitmiş olabilir — kullanıcı manuel açar
      })
      .finally(() => {
        if (useVoiceStore.getState().room === room) useVoiceStore.setState({ cameraPending: false });
      });
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', onVisibilityChange);
  // PTT global dinleyicileri: keydown açar, keyup kapatır; sekme odağı
  // kaybolursa (blur) keyup düşmüş olabilir — açık kalan yayını kes
  document.addEventListener('keydown', handlePttKeyDown);
  document.addEventListener('keyup', handlePttKeyUp);
  window.addEventListener('blur', () => {
    const s = useVoiceStore.getState();
    if (s.pttActive) void s.setPttActive(false);
  });
  // keepalive'i room yaşam döngüsüne bağla: join / startDmCall / acceptIncoming
  // ve tüm teardown yolları (leave, cancel, disconnect) tek noktadan kapsanır
  useVoiceStore.subscribe((s, prev) => {
    if (s.room && !prev.room) {
      startKeepalive();
      // medya gönderen atfı: odaya girer girmez imzala + duyur
      void sendVoiceAttestation();
      // PTT varsayılanı: katılımda açılan mikrofonu hemen sustur (track
      // yayında kalır — mute/unmute anlık, cihaz yeniden açılmaz)
      applyPttJoinDefault(s.room);
    } else if (!s.room && prev.room) {
      stopKeepalive();
      useVoiceStore.setState({ deafened: false, cameraPending: false, cameraBusy: false, camPausedByHide: false, attested: {}, pttActive: false, activeShareIds: [] });
    }
  });
  // DM arama presence ("X aramada"): oda canlıyken duyuru tek noktadan —
  // join/accept/recall/leave/teardown hepsi state değişimiyle yakalanır.
  // 'ended' fazında oda yaşadığı sürece duyuru sürer: ayrılan taraf geri
  // geldiğinde karşı tarafın odada beklediğini görür (Discord green-ring).
  useVoiceStore.subscribe((s, prev) => {
    const now = s.isDmCall && s.room ? s.callState?.channelId ?? '' : '';
    const before = prev.isDmCall && prev.room ? prev.callState?.channelId ?? '' : '';
    if (now === before) return;
    if (before) wsSend({ type: 'dm:voice', channel_id: before, in: false });
    if (now) wsSend({ type: 'dm:voice', channel_id: now, in: true });
  });
  // presence WS'i mobil arka planda ölür (LiveKit hattı yaşamaya devam eder);
  // yeniden bağlanınca oda hâlâ canlıysa voice_state'i yeniden duyur ki
  // sidebar (sunucu grace'i) beklemeksizin doğru görünsün
  onWsStatus((st) => {
    if (st !== 'open') return;
    const s = useVoiceStore.getState();
    if (s.room && s.joinedChannelId && !s.isDmCall) {
      wsSend({ type: 'voice_state', channel_id: s.joinedChannelId, state: 'joined' });
    }
    // DM duyurusu da yeniden (sunucu grace'i dolduysa presence silinmiş olabilir)
    if (s.room && s.isDmCall && s.callState?.channelId) {
      wsSend({ type: 'dm:voice', channel_id: s.callState.channelId, in: true });
    }
  });
  // Tam sayfa yenilemesinde websocket kapanışı sunucunun 120 saniyelik grace
  // süresine girer. Sayfa ayrılmadan önce açık ses presence'ını hemen düşür.
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => {
      const s = useVoiceStore.getState();
      if (s.joinedChannelId && !s.isDmCall) {
        wsSend({ type: 'voice_state', channel_id: s.joinedChannelId, state: 'left' });
      }
      if (s.isDmCall && s.callState?.channelId) {
        wsSend({ type: 'dm:voice', channel_id: s.callState.channelId, in: false });
      }
    });
  }
}
