import { useT } from '../i18n/I18nProvider';
import { useVoiceStore } from '../state/voiceStore';

/** PTT "yayında" lambası — tuş basılıyken köşede minik gösterge (plate
 *  diliyle). Yalnız PTT modu + tuş basılıyken render edilir; sade tutuldu. */
export default function PttLamp(): React.ReactNode {
  const { t } = useT();
  const on = useVoiceStore((s) => s.pushToTalk && s.pttActive);
  if (!on) return null;
  return (
    <div
      className="pointer-events-none absolute right-3 top-3 z-30 flex items-center gap-1.5 rounded-sm border border-lamp-500/70 bg-lamp-500/90 px-2 py-0.5 shadow-md"
      role="status"
    >
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-night-950" aria-hidden />
      <span className="font-display text-[10px] font-semibold uppercase tracking-[0.14em] text-night-950">
        {t('call.pttSpeaking')}
      </span>
    </div>
  );
}
