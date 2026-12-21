import { useEffect, useRef, useState } from 'react';
import { RoomContext, useParticipants, useTracks, useSpeakingParticipants, ParticipantTile } from '@livekit/components-react';
import { Track } from 'livekit-client';
import type { Participant } from 'livekit-client';
import { Eye, EyeOff, GripVertical, ChevronDown, ChevronUp, Maximize2, Mic, MicOff, PhoneOff, PictureInPicture2, Pin, PinOff, Video, VideoOff, Headphones, HeadphoneOff } from 'lucide-react';
import { useT } from '../i18n/I18nProvider';
import { useAppStore } from '../state/appStore';
import { useVoiceStore } from '../state/voiceStore';
import { nickFor } from '../lib/nick';
import { useSafeIsSpeaking } from '../lib/speaking';
import Avatar from './Avatar';
import { documentPip } from '../lib/documentPip';
import { usePipLayout } from '../hooks/usePipLayout';
import { restoreCall } from '../state/restoreCall';

export default function PiPWidget(): React.ReactNode {
  const { t } = useT();
  const room = useVoiceStore((s) => s.room);
  const isDmCall = useVoiceStore((s) => s.isDmCall);
  const callState = useVoiceStore((s) => s.callState);
  const joinedVoiceChannel = useVoiceStore((s) => s.joinedChannelId);
  const cancelCall = useVoiceStore((s) => s.cancelCall);
  const leave = useVoiceStore((s) => s.leave);
  const pipPinned = useVoiceStore((s) => s.pipPinned);
  const setPipPinned = useVoiceStore((s) => s.setPipPinned);
  const dms = useAppStore((s) => s.dms);
  const setPopoutOpen = useVoiceStore((s) => s.setPopoutOpen);
  const channel = useAppStore((s) => s.communities.flatMap((c) => c.channels).find((ch) => ch.id === joinedVoiceChannel));

  const layout = usePipLayout();
  const expanded = layout.width >= 400;
  const clickTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(clickTimer.current), []);
  const stageClick = (e: React.MouseEvent) => {
    if (layout.suppressClick.current && e.detail) return;
    if (!e.detail || !document.fullscreenEnabled) return restoreCall();
    if (clickTimer.current !== undefined) {
      window.clearTimeout(clickTimer.current);
      clickTimer.current = undefined;
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      else void layout.ref.current?.requestFullscreen().catch(() => restoreCall());
      return;
    }
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = undefined;
      if (document.fullscreenElement === layout.ref.current) void document.exitFullscreen();
      restoreCall();
    }, 280);
  };

  if (!isDmCall && !joinedVoiceChannel) return null;
  if (isDmCall && !callState) return null;

  const title = isDmCall
    ? dms.find((d) => d.id === callState?.channelId)?.peer.nick ?? '?'
    : channel?.name ?? t('pip.roomName');

  const onHangUp = (): void => {
    if (isDmCall) void cancelCall();
    else void leave();
  };

  return (
    <div
      ref={layout.ref}
      {...layout.handlers}
      className={`call-mini fixed select-none overflow-y-auto rounded-2xl border border-night-600 bg-night-950 shadow-2xl ${pipPinned ? 'z-[60]' : 'z-40'}`}
      style={layout.style}
    >
      <div className="mini-bar flex touch-none cursor-grab items-center gap-1 border-b border-night-700 bg-night-900 px-2 py-1 active:cursor-grabbing">
        {layout.available > 248 && (
          <button type="button" data-pip-resize className={`cursor-ew-resize text-paper-400 ${layout.growRight ? 'order-last' : ''}`}
            title={t('pip.resize')} aria-label={t('pip.resize')}
            onClick={e => { if (!e.detail) layout.storeWidth(expanded ? 310 : 460); }}
            onKeyDown={e => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
              e.preventDefault();
              layout.storeWidth(Math.max(248, Math.min(640, layout.available, layout.width + ((e.key === 'ArrowRight') === layout.growRight ? 24 : -24))));
            }}>
            <GripVertical size={16} />
          </button>
        )}
        <span className="min-w-0 flex-1 truncate font-display text-sm font-semibold uppercase tracking-[0.08em] text-paper-50">
          {title}
        </span>
        {/* sabitle — widget modal/menülerin (z-50) de üstünde kalır */}
        <button
          onClick={() => setPipPinned(!pipPinned)}
          className={`rounded p-1 transition-colors ${
            pipPinned ? 'text-lamp-400 hover:text-lamp-300' : 'text-paper-400 hover:bg-night-800 hover:text-paper-100'
          }`}
          title={pipPinned ? t('pip.unpin') : t('pip.pinTop')}
          aria-label={pipPinned ? t('pip.unpin') : t('pip.pinTop')}
          aria-pressed={pipPinned}
        >
          {pipPinned ? <Pin size={15} /> : <PinOff size={15} />}
        </button>
        {layout.available >= 400 && <button
          onClick={() => layout.storeWidth(expanded ? 310 : 460)}
          className="rounded p-1 text-paper-400 transition-colors hover:bg-night-800 hover:text-paper-100"
          title={expanded ? t('pip.shrink') : t('pip.expand')}
          aria-label={expanded ? t('pip.shrink') : t('pip.expand')}
        >
          {expanded ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
        </button>}
        {/* her şeyin üstünde ayrı pencere (Document PiP) — CallPopout */}
        {room && documentPip() && <button
          onClick={() => setPopoutOpen(true)}
          className="rounded p-1 text-paper-400 transition-colors hover:bg-night-800 hover:text-paper-100"
          title={t('pip.popout')}
          aria-label={t('pip.popoutAria')}
        >
          <PictureInPicture2 size={15} />
        </button>}
        <button
          onClick={restoreCall}
          className="rounded p-1 text-paper-400 transition-colors hover:bg-night-800 hover:text-paper-100"
          title={t('pip.maximize')}
          aria-label={t('pip.maximizeAria')}
        >
          <Maximize2 size={15} />
        </button>
        {!room && <button
          onClick={onHangUp}
          className="rounded p-1 text-paper-400 transition-colors hover:bg-stamp-100 hover:text-stamp-400"
          title={t('pip.endCall')}
          aria-label={t('pip.endCallAria')}
        >
          <PhoneOff size={15} />
        </button>}
      </div>
      {!room ? (
        <div className={`flex h-24 flex-col items-center justify-center gap-2 text-paper-500`}>
          <Avatar userId={callState?.channelId ?? joinedVoiceChannel ?? ''} label={title} size={48} />
        </div>
      ) : (
        <RoomContext.Provider value={room}>
          <PiPStage onStageClick={stageClick} />
          <PiPControls onEnd={onHangUp} />
        </RoomContext.Provider>
      )}
    </div>
  );
}

// Shared by the in-app widget and the separate Document PiP window.
export function PiPStage({ className, onStageClick }: {
  className?: string;
  onStageClick?: (e: React.MouseEvent) => void;
}): React.ReactNode {
  const { t } = useT();
  const tracks = useTracks([Track.Source.Camera, Track.Source.ScreenShare], {
    onlySubscribed: false,
  });
  const speaking = useSpeakingParticipants();
  const participants = useParticipants();
  const [hidden, setHidden] = useState(false);
  const [corner, setCorner] = useState(0);
  // izlenmeyen yayın PiP'de gösterilmez: ana sahne de göstermez ve sesi
  // bağlanmaz (uzak sesi tek oynatıcı çalar, yalnız izlenen yayına) —
  // sessiz bir yayın önizlemesi kalmasın
  const activeShareIds = useVoiceStore((s) => s.activeShareIds);
  // Keep the watched share visible even when another participant speaks.
  const remoteTracks = tracks.filter(
    (t) =>
      !t.participant.isLocal &&
      !(t.publication?.isMuted ?? false) &&
      (t.source !== Track.Source.ScreenShare || activeShareIds.includes(t.participant.identity)),
  );
  const activeRemoteSpeaker = speaking.find((p) => !p.isLocal);
  const speakerTrack = activeRemoteSpeaker
    ? remoteTracks.find((t) => t.participant.identity === activeRemoteSpeaker.identity)
    : undefined;

  const pick =
    remoteTracks.find((t) => t.source === Track.Source.ScreenShare) ??
    speakerTrack ??
    remoteTracks.find((t) => t.source === Track.Source.Camera) ??
    remoteTracks[0];

  const mainParticipant = pick?.participant ?? activeRemoteSpeaker ?? participants.find(p => !p.isLocal);
  const peerId = mainParticipant?.identity ?? '';
  const label = peerId ? nickFor(peerId) : t('pip.waitingPeer');
  const isMainSpeaking = useSafeIsSpeaking(mainParticipant);

  // 2. Kendi küçük penceremiz (Discord self-view inset)
  const localCamTrack = tracks.find((t) => t.participant.isLocal && t.source === Track.Source.Camera && !(t.publication?.isMuted ?? false));
  const isSelfSpeaking = useSafeIsSpeaking(useVoiceStore((s) => s.room?.localParticipant as Participant | undefined));

  return (
    <div className={`relative ${className ?? (pick || localCamTrack ? 'mini-video' : 'mini-audio')} w-full overflow-hidden bg-night-900 flex items-center justify-center`}>
      {/* Ana büyük pencere (Karşı taraf / Konuşan) */}
      {pick ? (
        <div className={`relative h-full w-full ${isMainSpeaking ? 'ring-2 ring-verify-500 shadow-[0_0_12px_rgba(53,169,126,0.45)]' : ''}`}>
          <ParticipantTile trackRef={pick} className="h-full w-full [&_video]:h-full [&_video]:w-full [&_video]:object-contain" />
          <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded-sm border border-brass-700/60 bg-night-950/85 px-1.5 py-px font-display text-[10px] font-semibold uppercase tracking-[0.1em] text-paper-50">
            {nickFor(pick.participant.identity)}
          </span>
        </div>
      ) : (
        <div className={`flex h-full w-full flex-col items-center justify-center gap-2 bg-night-850 ${isMainSpeaking ? 'ring-2 ring-verify-500' : ''}`}>
          {peerId && <Avatar userId={peerId} label={label} size={className ? 64 : 36} srcOverride={null} />}
          <span className="font-display text-[11px] uppercase tracking-[0.14em] text-paper-300">{label}</span>
        </div>
      )}

      {onStageClick && (
        <button type="button" data-pip-stage className="absolute inset-0 touch-none cursor-pointer"
          aria-label={t('pip.maximizeAria')} title={t('pip.stageHint')} onClick={onStageClick} />
      )}
      {localCamTrack && (
        <button type="button" className="mini-reveal absolute left-2 top-2 grid size-8 place-items-center rounded-full bg-night-950/85 text-paper-100"
          aria-label={t('pip.self')} title={t('pip.self')} aria-pressed={!hidden} onClick={() => setHidden(!hidden)}>
          {hidden ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      )}
      {localCamTrack && !hidden && <div
        className={`mini-self absolute ${['bottom-2 right-2','top-2 right-2','top-12 left-2','bottom-2 left-2'][corner]} aspect-video w-[27%] max-w-32 overflow-hidden rounded-lg border bg-night-950 shadow-lg ${isSelfSpeaking ? 'border-verify-500' : 'border-night-600'}`}
      >
        <ParticipantTile trackRef={localCamTrack} className="pointer-events-none h-full w-full [&_video]:h-full [&_video]:w-full [&_video]:object-cover" />
        <button type="button" className="absolute inset-0 cursor-pointer"
          onClick={() => setCorner((corner + 1) % 4)}
          aria-label={t('pip.moveSelf')} title={t('pip.moveSelf')} />
      </div>}
    </div>
  );
}

/** Discord tarzı şık ve kompakt PiP kontrol çubuğu */
export function PiPControls({ onEnd }: { onEnd: () => void }): React.ReactNode {
  const { t } = useT();
  const micOn = useVoiceStore((s) => s.micOn);
  const camOn = useVoiceStore((s) => s.camOn);
  const deafened = useVoiceStore((s) => s.deafened);
  const pushToTalk = useVoiceStore((s) => s.pushToTalk);
  const toggleMic = useVoiceStore((s) => s.toggleMic);
  const toggleCam = useVoiceStore((s) => s.toggleCam);
  const toggleDeafen = useVoiceStore((s) => s.toggleDeafen);

  const btnClass = (active: boolean, danger = false) =>
    `flex h-9 w-9 items-center justify-center rounded-full border transition-all ${
      danger
        ? 'border-stamp-500 bg-stamp-500 text-white hover:bg-stamp-400'
        : active
          ? 'border-brass-600/60 bg-night-800 text-paper-100 hover:border-brass-500 hover:bg-night-700'
          : 'border-stamp-500/70 bg-stamp-100 text-stamp-400 hover:bg-stamp-500 hover:text-white'
    }`;

  return (
    <div className="mini-controls flex items-center justify-center gap-3 border-t border-night-700 bg-night-900 px-3 py-2">
      <button
        type="button"
        disabled={deafened || pushToTalk}
        onClick={() => void toggleMic()}
        className={btnClass(micOn)}
        title={micOn ? t('call.micOn') : t('call.micOff')}
        aria-label={micOn ? t('call.micOn') : t('call.micOff')}
      >
        {micOn ? <Mic size={15} /> : <MicOff size={15} />}
      </button>
      <button
        type="button"
        onClick={() => void toggleCam()}
        className={btnClass(camOn)}
        title={camOn ? t('call.camOn') : t('call.camOff')}
        aria-label={camOn ? t('call.camOn') : t('call.camOff')}
      >
        {camOn ? <Video size={15} /> : <VideoOff size={15} />}
      </button>
      <button
        type="button"
        aria-pressed={deafened}
        onClick={toggleDeafen}
        className={btnClass(!deafened, deafened)}
        title={deafened ? t('call.undeafen') : t('call.deafen')}
        aria-label={deafened ? t('call.undeafen') : t('call.deafen')}
      >
        {deafened ? <HeadphoneOff size={16} /> : <Headphones size={16} />}
      </button>
      <button
        type="button"
        onClick={onEnd}
        className="flex h-9 w-9 items-center justify-center rounded-full bg-stamp-500 text-white transition-colors hover:bg-stamp-400 shadow"
        title={t('call.end')}
        aria-label={t('call.end')}
      >
        <PhoneOff size={15} />
      </button>
    </div>
  );
}
