// Yayın izleyicileri — göz ikonu + kaç kişi izliyor; tıklayınca KİMLERİN
// izlediği listesi. Veri: sunucu stream_watch relay'i (appStore.streamWatchers)
// — topluluk ses odasında kanalın üyelerine, DM aramasında aramanın iki
// tarafına gider. Sayı izleyen herkesi içerir (ben dahil — listede "sen").
import { useEffect, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import { useT } from '../i18n/I18nProvider';
import { useAppStore } from '../state/appStore';
import { useAuthStore } from '../state/authStore';
import { useVoiceStore } from '../state/voiceStore';
import { nickFor } from '../lib/nick';
import Avatar from './Avatar';

const NO_WATCHERS: string[] = [];

export default function StreamWatchers({ streamer }: { streamer: string }): React.ReactNode {
  const { t } = useT();
  const channelId = useVoiceStore((s) => (s.isDmCall ? s.callState?.channelId : s.joinedChannelId));
  const watchers = useAppStore((s) => s.streamWatchers[channelId ?? '']?.[streamer]) ?? NO_WATCHERS;
  const meId = useAuthStore((s) => s.user?.id);
  const meAvatar = useAuthStore((s) => (s.user?.avatar_updated_at ? undefined : null));
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // başka aramaya/yayına geçince açık liste kalmasın
  useEffect(() => {
    setOpen(false);
  }, [channelId, streamer]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    // document düzeyinde + stopPropagation: pencere düzeyindeki Escape
    // dinleyicilerinden (izlemeyi bırak, yayın penceresini kapat) ÖNCE
    // çalışır — Escape önce listeyi kapatır
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const title = t('call.watchers', { n: watchers.length });
  return (
    <div
      ref={ref}
      className="relative flex items-center"
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={title}
        title={title}
        className={`flex items-center gap-1 rounded-md border border-night-700 bg-night-950/85 px-2 py-1 font-mono text-xs font-semibold transition-colors hover:text-paper-100 ${
          watchers.length > 0 ? 'text-lamp-300' : 'text-paper-500'
        }`}
      >
        <Eye size={13} aria-hidden />
        {watchers.length}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={t('stream.watchersTitle', { n: watchers.length })}
          className="absolute left-0 top-full z-30 mt-1.5 max-h-[45dvh] w-52 overflow-y-auto overscroll-contain rounded-md border border-night-700 bg-night-900 p-1.5 shadow-[0_10px_30px_-10px_rgba(0,0,0,0.8)]"
        >
          <div className="px-1.5 pb-1 pt-0.5 font-display text-[10px] font-semibold uppercase tracking-[0.12em] text-paper-500">
            {t('stream.watchersTitle', { n: watchers.length })}
          </div>
          {watchers.length === 0 ? (
            <div className="px-1.5 py-1 text-xs text-paper-500">{t('stream.watchersEmpty')}</div>
          ) : (
            watchers.map((id) => (
              <div key={id} className="flex items-center gap-2 rounded px-1.5 py-1 text-sm text-paper-100">
                <Avatar userId={id} label={nickFor(id)} size={20} srcOverride={id === meId ? meAvatar : null} />
                <span className="truncate">{nickFor(id)}</span>
                {id === meId && <span className="ml-auto font-mono text-[9px] text-lamp-400">{t('call.nameSelf')}</span>}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
