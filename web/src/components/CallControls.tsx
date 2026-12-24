import { mirrorLabels } from '../lib/mirror';
import BlurControl from './BlurControl';
import CallStats from './CallStats';
import { useEffect, useRef, useState } from 'react';
import { AudioWaveform, FlipHorizontal, HeadphoneOff, Headphones, LockKeyhole, SlidersHorizontal, Settings2, Maximize, Mic, MicOff, Minimize, MonitorUp, PhoneOff, PictureInPicture2, Radio, Signal, Video, VideoOff, Volume2 } from 'lucide-react';
import ConnectionBadge from './ConnectionBadge';
import { canShareWindow } from '../lib/projector';
import { callStatus } from '../lib/callStatus';
import { useI18nStore } from '../i18n/store';
import CallQualityPicker from './CallQualityPicker';
import { shareDefaults, useVoiceStore, type ShareOpts } from '../state/voiceStore';
import { useSettingsStore, pttKeyLabel } from '../state/settingsStore';
import DeviceMenu from './DeviceMenu';
import Modal from './Modal';
import { useT } from '../i18n/I18nProvider';

// diyalogdaki çözünürlük satırları; kalite ayarına göre ön seçilir.
// (etiketler sabit: 360p/480p… — sayısal, dile bağlı değil)
const RES_ROWS: { h: number; w: number; label: string }[] = [
  { h: 360, w: 640, label: '360p' },
  { h: 480, w: 854, label: '480p' },
  { h: 720, w: 1280, label: '720p' },
  { h: 1080, w: 1920, label: '1080p' },
];
const FPS_ROWS: Array<ShareOpts['fps']> = [15, 30, 60];
// kaynak ipucu — tarayıcının seçim ekranında o kategoriye ön seçilir
// (etiketler useT ile çevrilir, aşağıda)
const SURFACE_KEYS: ShareOpts['surface'][] = ['monitor', 'window', 'browser'];
// Linux'ta Chromium getDisplayMedia'da ekran/pencere için ses track'i ÜRETMEZ
// (yalnız sekme + "sekme sesini de paylaş" kutusu); sistem sesi yalnız postacim
// masaüstü uygulamasında otomatik paylaşılır — ses istenmişse kullanıcıyı
// önceden uyar, başladıktan sonra sessiz kalmasın
const UA_PLATFORM =
  (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
  navigator.platform;
const IS_LINUX = /linux/i.test(UA_PLATFORM) && !/android/i.test(navigator.userAgent);
const IS_DESKTOP = /electron/i.test(navigator.userAgent);

/** Shared call control bar — DM calls and community voice rooms differ only
 *  in their end action and whether minimize-to-PiP exists. */
export default function CallControls({
  variant,
  onEnd,
  endLabel,
  onMinimize,
  onFullscreen,
}: {
  variant: 'call' | 'room';
  onEnd: () => void;
  endLabel: string;
  onFullscreen?: () => Promise<void>;
  onMinimize?: () => void;
}) {
  const micOn = useVoiceStore((s) => s.micOn);
  const copy = callStatus[useI18nStore((s) => s.locale)];
  const startProjector = useVoiceStore((s) => s.startProjector);
  const cameraBusy = useVoiceStore((s) => s.cameraBusy);
  const cameraPending = useVoiceStore((s) => s.cameraPending);
  const dismissBusy = () => useVoiceStore.setState({ cameraBusy: false });
  const camOn = useVoiceStore((s) => s.camOn);
  const screenOn = useVoiceStore((s) => s.screenOn);
  const quality = useVoiceStore((s) => s.quality);
  const toggleMic = useVoiceStore((s) => s.toggleMic);
  const toggleCam = useVoiceStore((s) => s.toggleCam);
  const noiseFilter = useVoiceStore((s) => s.noiseFilter);
  const toggleNoiseFilter = useVoiceStore((s) => s.toggleNoiseFilter);
  const pushToTalk = useVoiceStore((s) => s.pushToTalk);
  const setPushToTalk = useVoiceStore((s) => s.setPushToTalk);
  const pttKey = useSettingsStore((s) => s.pttKey);
  const startScreen = useVoiceStore((s) => s.startScreen);
  const toggleScreen = useVoiceStore((s) => s.toggleScreen);
  const volume = useVoiceStore((s) => s.volume);
  const deafened = useVoiceStore((s) => s.deafened);
  const blurred = useVoiceStore((s) => s.backgroundBlur);
  const mirrored = useVoiceStore((s) => s.mirrored) && !blurred;
  const mirrorLabel = mirrorLabels[useI18nStore((s) => s.locale)][blurred ? 1 : 0];
  const toggleMirror = useVoiceStore((s) => s.toggleMirror);
  const setVolume = useVoiceStore((s) => s.setVolume);
  const toggleDeafen = useVoiceStore((s) => s.toggleDeafen);
  const { t } = useT();

  // Discord benzeri gecikme göstergesi: LiveKit signal RTT'si (pongResp'ten,
  // sunucu ~10 sn'de bir günceller). <80 iyi, <200 orta, üzeri kötü.
  const room = useVoiceStore((s) => s.room);
  const [ping, setPing] = useState<number | null>(null);
  useEffect(() => {
    if (!room) return;
    const id = setInterval(() => {
      const rtt = room.engine?.client?.rtt ?? 0;
      setPing(rtt > 0 ? Math.round(rtt) : null);
    }, 2000);
    return () => clearInterval(id);
  }, [room]);

  const [isFullscreen, setIsFullscreen] = useState(Boolean(document.fullscreenElement));
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = onFullscreen ?? (async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // fullscreen denied or unsupported
    }
  });

  // ekran paylaşımı öncesi detaylı yayın diyaloğu (Discord Go Live akışı):
  // kaynak ipucu + çözünürlük + fps + ses, sonra tarayıcıdan kaynak seçimi
  const [screenPrompt, setScreenPrompt] = useState(false);
  const [options, setOptions] = useState(false);
  const [devices, setDevices] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!options) return;
    const doc = trigger.current?.ownerDocument ?? document;
    const dismiss = (e: Event) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !trigger.current?.contains(target)) setOptions(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOptions(false);
        trigger.current?.focus();
      }
    };
    doc.addEventListener('pointerdown', dismiss);
    doc.addEventListener('focusin', dismiss);
    doc.addEventListener('keydown', escape);
    return () => {
      doc.removeEventListener('pointerdown', dismiss);
      doc.removeEventListener('focusin', dismiss);
      doc.removeEventListener('keydown', escape);
    };
  }, [options]);
  const [resH, setResH] = useState<number>(shareDefaults[quality].h);
  const [fps, setFps] = useState<ShareOpts['fps']>(shareDefaults[quality].fps);
  useEffect(() => {
    setResH(shareDefaults[quality].h);
    setFps(shareDefaults[quality].fps);
  }, [quality]);
  const [shareAudio, setShareAudio] = useState(true);
  const [surface, setSurface] = useState<ShareOpts['surface']>('monitor');

  const micLabel = deafened ? t('call.undeafen') : pushToTalk ? t('call.pttMicLocked') : t(micOn ? 'call.micOn' : 'call.micOff');
  const audioLabel = t(deafened ? 'call.undeafen' : 'call.deafen');
  const cameraLabel = t(camOn ? 'call.camOn' : 'call.camOff');
  const screenLabel = t(screenOn ? 'call.shareStop' : 'call.shareStart');
  const fullscreenLabel = t(isFullscreen ? 'call.fullscreenExit' : 'call.fullscreenEnter');
  const FullscreenIcon = isFullscreen ? Minimize : Maximize;
  const canMinimize = variant === 'call' && onMinimize;
  const action = 'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm hover:bg-night-700 aria-pressed:bg-lamp-100 aria-pressed:text-lamp-300';

  return (
    <>
      <div className="call-dock">
        <div className="call-strip">
          <span className="call-security" title={t('call.roomE2EE')}>
            <LockKeyhole size={13} /> SFrame
          </span>
          <button type="button" className="call-key" data-muted={!micOn} disabled={pushToTalk || deafened}
            aria-label={micLabel} title={micLabel} aria-pressed={micOn} onClick={() => void toggleMic()}>
            {micOn ? <Mic /> : <MicOff />}
            {pushToTalk && <Radio className="absolute -right-1 -top-1 rounded-full bg-night-900 p-0.5 text-lamp-400" size={16} />}
          </button>
          <button type="button" className="call-key" data-muted={deafened} aria-pressed={deafened}
            aria-label={audioLabel} title={audioLabel} onClick={() => void toggleDeafen()}>
            {deafened ? <HeadphoneOff /> : <Headphones />}
          </button>
          {deafened && <span className="rounded-md bg-stamp-500/20 px-2 py-1 text-[11px] font-semibold text-stamp-300">{audioLabel}</span>}
          <span className="call-divider" />
          <button type="button" className="call-key" data-on={camOn} aria-pressed={camOn} disabled={cameraPending} aria-busy={cameraPending}
            title={cameraLabel} aria-label={cameraLabel} onClick={() => void toggleCam()}>
            {camOn ? <Video /> : <VideoOff />}
          </button>
          {camOn && <button type="button" className="call-key" data-on={mirrored} aria-pressed={mirrored} disabled={cameraPending || blurred} aria-label={mirrorLabel} title={mirrorLabel} onClick={() => void toggleMirror()}><FlipHorizontal /></button>}
          <button type="button" className="call-key" data-on={screenOn} aria-pressed={screenOn}
            title={screenLabel} aria-label={screenLabel}
            onClick={() => screenOn ? void toggleScreen() : setScreenPrompt(true)}>
            <MonitorUp />
          </button>
          <button ref={trigger} type="button" className="call-key" data-on={options} aria-expanded={options}
            title={t('call.controls')} aria-label={t('call.controls')} onClick={() => setOptions(!options)}>
            <SlidersHorizontal />
          </button>
          {options && (
            <div ref={panel} className="call-options" role="group" aria-label={t('call.controls')}>
              <label className="flex items-center gap-2 px-3 py-3 text-xs">
                <Volume2 size={17} />
                <input type="range" min={0} max={100} value={Math.round(volume * 100)}
                  onChange={(e) => setVolume(Number(e.target.value) / 100)}
                  className="min-w-0 flex-1 accent-lamp-500" aria-label={t('call.volume')} />
                <span className="w-10 text-right font-mono">{Math.round(volume * 100)}%</span>
              </label>
              <button type="button" className={action} onClick={() => { setOptions(false); setDevices(true); }}>
                <Settings2 size={17} />{t('devices.title')}
              </button>
              <BlurControl />
              <button type="button" className={action} aria-pressed={pushToTalk} onClick={() => setPushToTalk(!pushToTalk)}>
                <Radio size={17} className="shrink-0" />
                {pushToTalk ? t('call.pttOn', { key: pttKeyLabel(pttKey) }) : t('call.pttOff')}
              </button>
              <button type="button" className={action} aria-pressed={noiseFilter} onClick={() => void toggleNoiseFilter()}>
                <AudioWaveform size={17} className="shrink-0" />{t(noiseFilter ? 'call.noiseFilterOn' : 'call.noiseFilterOff')}
              </button>
              <div className="call-compact">
                <button type="button" className={action} onClick={() => { setOptions(false); void toggleFullscreen(); }}>
                  <FullscreenIcon size={17} />{fullscreenLabel}
                </button>
                {canMinimize && <button type="button" className={action} onClick={onMinimize}>
                  <PictureInPicture2 size={17} />{t('call.pipTitle')}
                </button>}
              </div>
              <div className="mt-1 border-t border-night-600 px-3 py-2">
                {room?.localParticipant && (
                  <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                    <ConnectionBadge participant={room.localParticipant} detailed />
                    {ping !== null && <span className="font-mono" title={t('call.lagHint')}>{ping} ms</span>}
                  </div>
                )}
                {room && <CallStats room={room} />}
                <CallQualityPicker align="start" />
              </div>
            </div>
          )}
          <div className="call-wide">
            <button type="button" className="call-key" onClick={() => void toggleFullscreen()} title={fullscreenLabel} aria-label={fullscreenLabel}>
              <FullscreenIcon />
            </button>
            {canMinimize && <button type="button" className="call-key" onClick={onMinimize} title={t('call.pipTitle')} aria-label={t('call.pipTitle')}>
              <PictureInPicture2 />
            </button>}
          </div>
          <span className="call-divider" />
          <button type="button" onClick={onEnd} className="call-key call-end" title={endLabel} aria-label={endLabel}>
            <PhoneOff /> <span>{endLabel}</span>
          </button>
          {ping !== null && (
            <span className={`call-ping ${ping < 80 ? 'text-verify-400' : ping < 200 ? 'text-lamp-400' : 'text-stamp-400'}`} title={t('call.lagHint')}>
              <Signal size={14} /> {ping} ms
            </span>
          )}
        </div>
      </div>
      {cameraBusy && !devices && (
        <Modal title={t('devices.cam')} onClose={dismissBusy}>
          <div className="flex flex-col gap-3">
            <p role="alert" className="text-sm text-paper-100">{t('call.camInUse')}</p>
            <button type="button" className="btn-lamp" disabled={cameraPending} onClick={() => void toggleCam()}>
              <Video size={16} />{t('call.retryCamera')}
            </button>
            <button type="button" className="btn-ghost" onClick={() => { dismissBusy(); setDevices(true); }}>
              <Settings2 size={16} />{t('devices.pick')}
            </button>
            {!screenOn && room?.localParticipant && canShareWindow(room.localParticipant) && typeof navigator.mediaDevices?.getDisplayMedia === 'function' && (
              <>
                <p className="text-xs text-paper-400">{t('call.obsHint')}</p>
                <button type="button" className="btn-ghost" disabled={cameraPending} onClick={() => void startProjector(copy.invalid)}>
                  <MonitorUp size={16} />{copy.obs}
                </button>
                <button type="button" className="btn-ghost" onClick={() => { dismissBusy(); setScreenPrompt(true); }}>
                  <MonitorUp size={16} />{t('call.shareStart')}
                </button>
              </>
            )}
          </div>
        </Modal>
      )}
      {devices && (
        <Modal title={t('devices.title')} onClose={() => setDevices(false)}>
          <DeviceMenu />
        </Modal>
      )}

      {screenPrompt && (
        <Modal title={t('call.screenPromptTitle')} onClose={() => setScreenPrompt(false)}>
          <div className="flex flex-col gap-3">
            <p className="text-xs text-paper-500">
              {t('call.screenPromptHint')}
            </p>
            <div className="flex flex-col gap-1">
              <span className="font-display text-[10px] font-semibold uppercase tracking-[0.18em] text-paper-500">{t('call.sourceHint')}</span>
              <div className="flex gap-1.5">
                {SURFACE_KEYS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSurface(key)}
                    className={`flex-1 rounded border px-2 py-1.5 text-xs transition-colors ${
                      surface === key
                        ? 'border-lamp-500/70 bg-lamp-100/60 text-lamp-300'
                        : 'border-night-700 bg-night-800 text-paper-300 hover:border-brass-600'
                    }`}
                    aria-pressed={surface === key}
                  >
                    {t(`call.${key === 'monitor' ? 'monitor' : key === 'window' ? 'window' : 'browser'}` as const)}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <span className="font-display text-[10px] font-semibold uppercase tracking-[0.18em] text-paper-500">{t('call.resolution')}</span>
              <div className="flex gap-1.5">
                {RES_ROWS.map((r) => (
                  <button
                    key={r.h}
                    type="button"
                    onClick={() => setResH(r.h)}
                    className={`flex-1 rounded border px-1.5 py-1.5 font-mono text-[11px] transition-colors ${
                      resH === r.h
                        ? 'border-lamp-500/70 bg-lamp-100/60 text-lamp-300'
                        : 'border-night-700 bg-night-800 text-paper-300 hover:border-brass-600'
                    }`}
                    aria-pressed={resH === r.h}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <span className="font-display text-[10px] font-semibold uppercase tracking-[0.18em] text-paper-500">{t('call.fps')}</span>
              <div className="flex gap-1.5">
                {FPS_ROWS.map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFps(f)}
                    className={`flex-1 rounded border px-1.5 py-1.5 font-mono text-[11px] transition-colors ${
                      fps === f
                        ? 'border-lamp-500/70 bg-lamp-100/60 text-lamp-300'
                        : 'border-night-700 bg-night-800 text-paper-300 hover:border-brass-600'
                    }`}
                    aria-pressed={fps === f}
                  >
                    {f} fps
                  </button>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShareAudio((v) => !v)}
              className={`flex items-center justify-between rounded border px-2.5 py-2 text-sm transition-colors ${
                shareAudio
                  ? 'border-lamp-500/70 bg-lamp-100/60 text-lamp-300'
                  : 'border-night-700 bg-night-800 text-paper-300 hover:border-brass-600'
              }`}
              aria-pressed={shareAudio}
            >
              <span className="font-semibold">{t('call.audio')}</span>
              <span className="font-mono text-[10px] text-paper-500">
                {shareAudio ? t('call.audioOn') : t('call.audioOff')}
              </span>
            </button>
            {shareAudio && !IS_LINUX && surface === 'window' && (
              <p className="text-[11px] leading-snug text-stamp-400">{t('call.audioWindowHint')}</p>
            )}
            {shareAudio && IS_LINUX && (
              <p className="text-[11px] leading-snug text-stamp-400">
                {t(IS_DESKTOP ? 'call.audioLinuxHint' : 'call.audioLinuxNoSource')}
              </p>
            )}
            <div className="flex gap-2">
              <button onClick={() => setScreenPrompt(false)} className="btn-ghost flex-1">
                {t('call.cancel')}
              </button>
              <button
                onClick={() => {
                  setScreenPrompt(false);
                  void startScreen({ w: RES_ROWS.find((r) => r.h === resH)!.w, h: resH, fps, audio: shareAudio, surface });
                }}
                className="btn-lamp flex-1"
              >
                {t('call.goLive')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
