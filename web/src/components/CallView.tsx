import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RoomContext } from '@livekit/components-react';
import { MessageSquare, PanelBottom, PanelRight, Phone } from 'lucide-react';
import { useT } from '../i18n/I18nProvider';
import { useAppStore } from '../state/appStore';
import { useVoiceStore } from '../state/voiceStore';
import { CALL_DOCK_H } from '../lib/callLayout';
import { PigeonMark } from './Brand';
import CallControls from './CallControls';
import CallStage from './CallStage';
import PttLamp from './PttLamp';
import { callSplit, type CallMedia, type ChatSide } from '../lib/callSplit';

export default function CallView({
  showChat: requestedChat,
  onToggleChat,
  chat,
}: {
  showChat?: boolean;
  onToggleChat: (open: boolean) => void;
  chat?: React.ReactNode;
}): React.ReactNode {
  const { t } = useT();
  const room = useVoiceStore((s) => s.room);
  const callState = useVoiceStore((s) => s.callState);
  const error = useVoiceStore((s) => s.error);
  const setPip = useVoiceStore((s) => s.setPip);
  const cancelCall = useVoiceStore((s) => s.cancelCall);
  const recallCall = useVoiceStore((s) => s.recallCall);
  const dms = useAppStore((s) => s.dms);
  const chatToggle = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [media, setMedia] = useState<CallMedia>('audio');
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const [initialChat, setInitialChat] = useState(false);
  const [side, setSide] = useState<ChatSide>();
  const [sizes, setSizes] = useState<Partial<Record<ChatSide, number>>>({});
  const channel = callState?.channelId;
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => setBounds({ width: el.clientWidth, height: el.clientHeight });
    measure();
    // Opening the mobile keyboard must not unmount an existing draft.
    setInitialChat(!callSplit(el.clientWidth, el.clientHeight, 'audio').overlay);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [channel]);

  const { right, overlay, switchable, min, max, clamp } = callSplit(bounds.width, bounds.height, media, side);
  const showChat = !!chat && (requestedChat ?? initialChat);
  const axis = right ? 'right' : 'bottom';
  const size = clamp(sizes[axis]);
  const resizeChat = (value?: number) => setSizes(prev => ({ ...prev, [axis]: value === undefined ? undefined : clamp(value) }));
  const moveLabel = t(right ? 'call.chatBelow' : 'call.chatRight');
  useEffect(() => {
    if (!showChat) return;
    const toggle = chatToggle.current;
    return () => { if (toggle?.isConnected) toggle.focus({ preventScroll: true }); };
  }, [showChat]);

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (containerRef.current) {
        await containerRef.current.requestFullscreen();
      }
    } catch {
      // ignore
    }
  };

  if (!callState) return null;
  const peerNick = dms.find((d) => d.id === callState.channelId)?.peer.nick ?? '?';
  const status =
    callState.phase === 'ringing'
      ? t('call.statusRinging')
      : callState.phase === 'ended'
        ? (callState.note ?? t('call.statusEnded'))
        : t('call.statusOpen');

  const DOCK_H = CALL_DOCK_H + (callState.phase === 'ended' ? 12 : 0);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <div
        ref={containerRef}
        style={{ '--call-menu-height': `${Math.max(80, bounds.height - (showChat && !right && !overlay ? size + 12 : 0) - 100)}px` } as React.CSSProperties}
        data-layout={overlay && showChat ? 'overlay' : axis}
        className="call-layout relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-night-950"
      >
        <div className="call-surface relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="relative z-20 flex h-14 shrink-0 items-center gap-2 border-b border-night-700 bg-night-900/60 px-3 py-2 max-md:bg-night-900">
        <span className="plate hidden lg:inline">{t('call.plate')}</span>
        <h1 title={peerNick} className="min-w-0 truncate font-display text-base font-semibold uppercase tracking-[0.08em] text-paper-50">{peerNick}</h1>
        <span role="status" className="sealed-band max-w-[40%] truncate">{status}</span>
        <button
          type="button"
          ref={chatToggle}
          onClick={() => onToggleChat(!showChat)}
          className={`btn-ghost ml-auto min-h-10 min-w-10 shrink-0 !px-2 ${showChat ? 'border-brass-600 bg-night-800 text-paper-50' : ''}`}
          title={showChat ? t('call.chatHide') : t('call.chatShow')}
          aria-label={showChat ? t('call.chatHide') : t('call.chatShow')}
          aria-pressed={showChat}
        >
          <MessageSquare size={18} />
          <span className="call-chat-label text-xs">{showChat ? t('call.chatHide') : t('call.chatShow')}</span>
        </button>
        {showChat && switchable && (
          <button type="button" className="ui-tool shrink-0" title={moveLabel} aria-label={moveLabel}
            onClick={() => setSide(right ? 'bottom' : 'right')}>
            {right ? <PanelBottom size={18} /> : <PanelRight size={18} />}
          </button>
        )}
      </div>
      {error && <div className="shrink-0 border-b border-stamp-500/50 bg-stamp-100 px-4 py-2 text-sm text-stamp-400">{error}</div>}
      {!room ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-paper-500">
          <PigeonMark size={30} className="text-brass-600" />
          <p role="status" className="text-sm">{callState.phase === 'ended' ? status : t('call.connecting')}</p>
          <button type="button" className="btn-ghost min-h-10" onClick={() => void cancelCall()}>
            {t(callState.phase === 'ended' ? 'call.close' : 'call.end')}
          </button>
        </div>
      ) : (
        <RoomContext.Provider value={room}>
          {/* video tüm alanı kaplar; kontrol paneli mutlak olarak en alta
              dock edilir, videonun üstüne binmez (Discord) */}
          {/* relative: sahnedeki sağ üst canlı-önizleme penceresi başlık
              çubuğunun değil video alanının köşesine yaslansın */}
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <CallStage dockH={DOCK_H} onMediaChange={setMedia} />
          </div>
          {callState.phase === 'ended' ? (
            <div className="absolute inset-x-0 bottom-0 z-20 flex flex-wrap items-center justify-center gap-2 border-t border-night-700 bg-night-900/90 px-4 py-3 backdrop-blur-sm">
              <span className="text-xs text-paper-500">
                {callState.note ?? t('call.statusEnded')}
              </span>
              <button
                type="button"
                onClick={() => void recallCall()}
                className="btn-lamp !text-xs"
                title={t('call.recall')}
              >
                <Phone size={14} />
                {t('call.recall')}
              </button>
              <button
                type="button"
                onClick={() => void cancelCall()}
                className="btn-ghost !text-xs"
              >
                {t('call.close')}
              </button>
            </div>
          ) : (
            // dock video sütununa göre konumlanır (üst div relative) — inset-x-0
            // burada YALNIZ sütun genişliği; yan sohbet panelinin composer'ını
            // örtmesin (z-20 yarı saydam örtü tıklamayı yutuyordu). Mobilde
            // sohbet katmanı açıkken dock gizli (Discord mobile mantığı).
            <div className="absolute inset-x-0 bottom-0 z-30">
              <CallControls variant="call" onEnd={() => void cancelCall()} endLabel={t('call.end')} onFullscreen={toggleFullscreen} onMinimize={() => setPip(true)} />
            </div>
          )}
        </RoomContext.Provider>
      )}
        </div>
        {showChat && !overlay && (
          <div
            className="call-divider-handle"
            role="separator" tabIndex={0}
            aria-label={t('call.chatSize')} aria-controls="call-chat"
            aria-orientation={right ? 'vertical' : 'horizontal'}
            aria-valuemin={min} aria-valuemax={max} aria-valuenow={size}
            aria-valuetext={`${size} px`}
            onPointerDown={e => {
              if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={e => {
              if (!e.buttons || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const rect = containerRef.current!.getBoundingClientRect();
              resizeChat((right ? rect.right - e.clientX : rect.bottom - e.clientY) - 6);
            }}
            onDoubleClick={() => resizeChat()}
            onKeyDown={e => {
              if (e.key === (right ? 'ArrowLeft' : 'ArrowUp')) resizeChat(size + 20);
              else if (e.key === (right ? 'ArrowRight' : 'ArrowDown')) resizeChat(size - 20);
              else if (e.key === 'Home') resizeChat(min);
              else if (e.key === 'End') resizeChat(max);
              else if (e.key === 'Enter') resizeChat();
              else return;
              e.preventDefault();
            }}
          />
        )}
        {showChat && <div id="call-chat" className="call-chat" style={{ flexBasis: size }}>{chat}</div>}
        <PttLamp />
      </div>
    </div>
  );
}
