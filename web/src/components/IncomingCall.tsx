import { useEffect, useRef } from 'react';
import { Phone, X } from 'lucide-react';
import { useVoiceStore } from '../state/voiceStore';
import { useAppStore } from '../state/appStore';
import { useT } from '../i18n/I18nProvider';
import { toast } from './Toast';
import { PigeonMark } from './Brand';

// zil sesi voiceStore.wire'daki startRing() ile çalınır (ayarlarla kapatılabilir).
// Buradaki ikinci WebAudio döngüsü kaldırıldı: her gelen aramada iki farklı
// ritim üst üste biniyordu ve çağrı sesleri kapalıyken bile çalıyordu.

export default function IncomingCall(): React.ReactNode {
  const { t } = useT();
  const callState = useVoiceStore((s) => s.callState);
  const acceptIncoming = useVoiceStore((s) => s.acceptIncoming);
  const declineIncoming = useVoiceStore((s) => s.declineIncoming);
  const panelRef = useRef<HTMLDivElement>(null);
  const incoming = !!callState && callState.phase === 'incoming';

  // odak yönetimi (Modal deseninin hafif hâli): örtü açılınca kabul düğmesine
  // odaklan, Tab'ı panelde tut, kapanınca eski odaya geri ver. Escape bilinçli
  // olarak reddetmez — yanlış tuşla arama düşürülmesin.
  useEffect(() => {
    if (!incoming) return;
    const panel = panelRef.current;
    if (!panel) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    panel.querySelector<HTMLButtonElement>('[data-accept]')?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab') return;
      const focusables = panel.querySelectorAll<HTMLElement>('button:not(:disabled)');
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (prevFocus && document.contains(prevFocus)) prevFocus.focus({ preventScroll: true });
    };
  }, [incoming]);

  if (!callState || callState.phase !== 'incoming') return null;

  return (
    <div data-incoming-call className="fixed inset-0 z-[60] flex items-start justify-center bg-night-950/50 overflow-y-auto px-4 py-4 sm:pt-20">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('incoming.incomingTitle')}
        className="animate-seal-in w-80 min-w-0 rounded-lg border border-brass-600/80 bg-night-900 p-6 text-center shadow-[0_24px_70px_-12px_rgba(0,0,0,0.9)]"
      >
        <div className="relative mx-auto flex h-16 w-16 items-center justify-center">
          <span className="absolute inset-0 animate-ping rounded-full border border-lamp-600/50" aria-hidden />
          <span className="text-lamp-500">
            <PigeonMark size={30} />
          </span>
        </div>
        <p className="plate mt-4">{t('incoming.incomingTitle')}</p>
        <p className="mt-1 [overflow-wrap:anywhere] font-display text-xl font-semibold uppercase tracking-[0.08em] text-paper-50">
          {callState.fromNick}
        </p>
        <p className="mt-0.5 text-xs text-paper-500">{t('incoming.subtitle')}</p>
        <div className="mt-5 flex justify-center gap-4">
          <button
            onClick={() => void declineIncoming().catch(() => {})}
            className="flex h-12 w-12 items-center justify-center rounded-full border border-stamp-500/70 bg-stamp-100 text-stamp-400 transition-colors hover:bg-stamp-500 hover:text-white"
            title={t('incoming.decline')}
            aria-label={t('incoming.declineAria')}
          >
            <X size={19} />
          </button>
          <button
            data-accept
            onClick={() => {
              // kabul edilen aramanın ekranına geç: ses kanalı sayfası açıkken
              // kabul edilirse o sayfa yerinde kalıyordu (ayrıca VoiceRoom'un
              // otomatik katılış yarışına kapı açıyordu)
              useAppStore.getState().openDmChat(callState.channelId);
              // hata yutulmasın: kabul başarısızsa zil durur, ekranda ipucu yok
              // — kullanıcıya toast ile haber ver
              void acceptIncoming().catch(() => toast.error(t('incoming.acceptFailed')))
            }}
            className="flex h-12 w-12 items-center justify-center rounded-full bg-lamp-500 text-night-950 transition-colors hover:bg-lamp-400"
            title={t('incoming.accept')}
            aria-label={t('incoming.acceptAria')}
          >
            <Phone size={19} />
          </button>
        </div>
      </div>
    </div>
  );
}
