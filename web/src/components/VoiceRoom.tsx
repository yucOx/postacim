import { useEffect } from 'react';
import { RoomContext } from '@livekit/components-react';
import { AlertTriangle, Volume2 } from 'lucide-react';
import { useT } from '../i18n/I18nProvider';
import { useAppStore } from '../state/appStore';
import { useVoiceStore } from '../state/voiceStore';
import { CALL_DOCK_H } from '../lib/callLayout';
import CallControls from './CallControls';
import CallStage from './CallStage';
import PttLamp from './PttLamp';
import { DeviceSettingsBlock } from './DeviceMenu';

export default function VoiceRoom({ channelId, channelName }: { channelId: string; channelName: string }) {
  const { t } = useT();
  const room = useVoiceStore((s) => s.room);
  const joined = useVoiceStore((s) => s.joinedChannelId);
  const leftChannelId = useVoiceStore((s) => s.leftChannelId);
  const error = useVoiceStore((s) => s.error);
  const join = useVoiceStore((s) => s.join);
  // görüntülenen video oranı — kutu buna göre boyutlanır
  const leave = useVoiceStore((s) => s.leave);
  // DM araması sürüyor mu (zil çalıyor / kabul ediliyor / konuşuyor)
  const dmBusy = useVoiceStore((s) => s.isDmCall || s.callState?.phase === 'incoming');
  const needsRekey = useAppStore(
    (s) =>
      !!s.communities
        .find((c) => c.id === s.activeCommunityId)
        ?.channels.find((ch) => ch.id === channelId)?.needs_rekey,
  );

  // auto-join covers landing on the room (sidebar click already joins
  // explicitly; this catches F5/route-restore) — but never the room the user
  // just manually left; the sidebar's explicit join clears leftChannelId.
  //
  // DM araması sürerken de OTOMATİK katılMA: ses kanalı sayfası açıkken
  // gelen aramayı kabul edince acceptIncoming mevcut odayı söküyor, bu etki
  // de odayı hemen geri bağlıyordu — aramayı kabul eden taraf yine ses
  // odasında bitiyor, arayan karşıda boş odada kalıyordu.
  useEffect(() => {
    if (!dmBusy && !needsRekey && joined !== channelId && leftChannelId !== channelId) {
      void join(channelId).catch(() => {});
    }
  }, [channelId, joined, leftChannelId, join, needsRekey, dmBusy]);

  const inRoom = joined === channelId;
  const left = !inRoom && leftChannelId === channelId;

  return (
    // Oda başlığı + sabit kutu. DM aramasıyla aynı mantık: kutu ortalanır,
    // CallStage'in kendi paddingi 1.5 birim — video kameranın sınırına
    // dayanır, altında/üstünde boşluk kalmaz.
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="chat-bar">
        <Volume2 size={17} className="shrink-0 text-brass-400" aria-hidden />
        <h1 title={channelName} className="min-w-0 truncate font-semibold text-paper-50">
          {channelName}
        </h1>
        <span className="sealed-band">{t('call.roomE2EE')}</span>
      </div>
      {needsRekey && (
        <div className="flex items-center gap-2 border-b border-lamp-600/40 bg-lamp-100/70 px-4 py-2 text-sm text-lamp-300">
          <AlertTriangle size={14} className="shrink-0 text-lamp-500" />
          {t('call.roomRekey')}
        </div>
      )}
      {error && <div role="alert" className="border-b border-stamp-500/50 bg-stamp-100 px-4 py-2 text-sm text-red-300">{error}</div>}
      {!room || !inRoom ? (
        // elle çıkıldı: "bağlanılıyor" DEĞİL — o yazı aramanın yeniden
        // başladığını gösteriyordu. Geri dönüş tek tıkla, ama isteğe bağlı
        left ? (
          <div className="flex min-h-0 flex-1 overflow-y-auto p-4">
            <div className="m-auto flex w-full max-w-sm flex-col gap-4 rounded-2xl border border-night-600 bg-night-900 p-5 text-sm text-paper-300">
              <span>{t('call.roomLeft')}</span>
              <DeviceSettingsBlock />
              <button type="button" disabled={needsRekey || dmBusy} onClick={() => void join(channelId).catch(() => {})} className="btn-lamp min-h-11">
                {t('call.roomJoin')}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm text-paper-500">{t('call.roomConnecting')}</div>
        )
      ) : (
        // video tüm alanı kaplar, kontrol paneli mutlak olarak en alta
        // dock edilir (DM aramasıyla aynı)
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <RoomContext.Provider value={room}>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <CallStage emptyLabel={t('call.roomEmpty')} dockH={CALL_DOCK_H} />
            </div>
            <div className="absolute inset-x-0 bottom-0 z-20">
              <CallControls variant="room" onEnd={() => void leave()} endLabel={t('call.leave')} />
            </div>
            <PttLamp />
          </RoomContext.Provider>
        </div>
      )}
    </div>
  );
}
