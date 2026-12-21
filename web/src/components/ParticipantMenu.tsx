import { useEffect, useRef } from 'react';
import { Mic, MicOff, Video, VideoOff, Volume2, VolumeX } from 'lucide-react';
import { useT } from '../i18n/I18nProvider';
import { useVoiceStore } from '../state/voiceStore';

/** Discord tarzı sağ tık menüsü — katılımcı kutusunda açılır.
 *  Yayın sesi aç/kapat + seviye (ekran paylaşımı olanlarda), kişi başına
 *  mikrofon susturma + seviye. Hepsi YEREL — karşı tarafın yayınını
 *  veya mikrofonunu değiştirmez, sadece bizim ne duyduğumuzu. */
export default function ParticipantMenu({
  x,
  y,
  identity,
  nick,
  hasShare,
  isSelf,
  onClose,
}: {
  x: number;
  y: number;
  identity: string;
  nick: string;
  hasShare: boolean;
  isSelf: boolean;
  onClose: () => void;
}): React.ReactNode {
  const { t } = useT();
  const userVolumes = useVoiceStore((s) => s.userVolumes);
  const userMuted = useVoiceStore((s) => s.userMuted);
  const setUserVolume = useVoiceStore((s) => s.setUserVolume);
  const toggleUserMuted = useVoiceStore((s) => s.toggleUserMuted);
  const shareMuted = useVoiceStore((s) => s.shareMuted);
  const shareVolume = useVoiceStore((s) => s.shareVolume);
  const toggleShareMuted = useVoiceStore((s) => s.toggleShareMuted);
  const setShareVolume = useVoiceStore((s) => s.setShareVolume);
  const micOn = useVoiceStore((s) => s.micOn);
  const camOn = useVoiceStore((s) => s.camOn);
  const micLocked = useVoiceStore((s) => s.deafened || s.pushToTalk);
  const toggleMic = useVoiceStore((s) => s.toggleMic);
  const toggleCam = useVoiceStore((s) => s.toggleCam);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && document.activeElement === document.body) previous.focus();
    };
  }, []);

  useEffect(() => {
    const onDoc = (e: PointerEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('pointerdown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const level = userVolumes[identity] ?? 1;
  const muted = !!userMuted[identity];

  return (
    <div
      ref={ref}
      role="dialog"
      tabIndex={-1}
      aria-label={nick}
      className="animate-seal-in fixed z-50 w-64 max-w-[calc(100vw-16px)] overflow-y-auto rounded-2xl border border-night-600 bg-night-900 p-2 shadow-[0_10px_30px_-10px_rgba(0,0,0,0.8)]"
      style={{
        maxHeight: window.innerHeight - 16,
        left: Math.max(8, Math.min(x, window.innerWidth - 264)),
        top: Math.max(8, Math.min(y, window.innerHeight - (hasShare && !isSelf ? 264 : 166))),
      }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="truncate border-b border-night-700 px-2 py-2 text-sm font-semibold text-paper-100">{nick}</div>

      {isSelf ? (
        <>
          <button
            type="button"
            disabled={micLocked}
            onClick={() => void toggleMic()}
            className="flex min-h-11 w-full items-center gap-2 rounded-xl px-2 text-left text-sm text-paper-100 hover:bg-night-800 disabled:opacity-50"
          >
            {micOn ? <Mic size={16} className="text-lamp-500" /> : <MicOff size={16} className="text-stamp-400" />}
            {micOn ? t('call.micOn') : t('call.micOff')}
          </button>
          <button
            type="button"
            onClick={() => void toggleCam()}
            className="flex min-h-11 w-full items-center gap-2 rounded-xl px-2 text-left text-sm text-paper-100 hover:bg-night-800"
          >
            {camOn ? <Video size={16} className="text-lamp-500" /> : <VideoOff size={16} className="text-stamp-400" />}
            {camOn ? t('call.camOn') : t('call.camOff')}
          </button>
        </>
      ) : (
        <>
          <VolumeControl
            label={t('ctx.userVolume')}
            action={t(muted ? 'ctx.userUnmute' : 'ctx.userMute')}
            muted={muted}
            level={level}
            toggle={() => toggleUserMuted(identity)}
            change={(value) => setUserVolume(identity, value)}
          />
          {hasShare && (
            <VolumeControl
              label={t('ctx.shareVolume')}
              action={t(shareMuted ? 'ctx.shareUnmute' : 'ctx.shareMute')}
              muted={shareMuted}
              level={shareVolume}
              toggle={toggleShareMuted}
              change={setShareVolume}
            />
          )}
        </>
      )}
    </div>
  );
}

function VolumeControl({ label, action, muted, level, toggle, change }: {
  label: string;
  action: string;
  muted: boolean;
  level: number;
  toggle: () => void;
  change: (value: number) => void;
}) {
  const value = muted ? 0 : Math.round(level * 100);
  return (
    <div className="border-b border-night-700 py-1 last:border-none">
      <button type="button" aria-pressed={muted} onClick={toggle}
        className="flex min-h-10 w-full items-center gap-2 rounded-xl px-2 text-left text-sm text-paper-100 hover:bg-night-800">
        {value ? <Volume2 size={16} className="shrink-0 text-lamp-400" /> : <VolumeX size={16} className="shrink-0 text-red-300" />}
        {action}
      </button>
      <label className="flex items-center gap-2 px-2">
        <input type="range" min={0} max={100} value={value}
          onChange={(e) => {
            change(e.target.valueAsNumber / 100);
            if (muted && e.target.valueAsNumber > 0) toggle();
          }}
          className="h-10 min-w-0 flex-1 accent-lamp-500"
          aria-label={label}
          aria-valuetext={`${value}%`}
        />
        <span className="w-10 text-right font-mono text-xs text-paper-300">{value}%</span>
      </label>
    </div>
  );
}
