import { useEffect, useState } from 'react';
import { AtSign, Bell, BellOff, MessageSquare } from 'lucide-react';
import { inboxCopy } from '../i18n/inbox';
import { useI18nStore } from '../i18n/store';
import { useT } from '../i18n/I18nProvider';
import { openNotification } from '../lib/notify';
import { useAppStore } from '../state/appStore';
import { useNotificationCenter } from '../state/notificationCenter';
import Modal from './Modal';
import { toast } from './Toast';

export default function NotificationCenter({ owner }: { owner: string }) {
  const { t } = useT();
  const locale = useI18nStore((s) => s.locale);
  const copy = inboxCopy[locale];
  const [open, setOpen] = useState(false);
  const center = useNotificationCenter();
  const items = center.owner === owner ? center.items : [];
  const count = items.filter((n) => !n.read).length;
  const active = useAppStore((s) => s.view === 'dm' ? s.activeDmId : s.activeChannelId);
  useEffect(() => {
    const { reset } = useNotificationCenter.getState();
    reset(owner);
    return () => reset(null);
  }, [owner]);
  useEffect(() => {
    const markVisible = () => {
      if (active && document.visibilityState === 'visible') useNotificationCenter.getState().read(active);
    };
    markVisible();
    document.addEventListener('visibilitychange', markVisible);
    return () => document.removeEventListener('visibilitychange', markVisible);
  }, [active]);

  return (
    <>
      <button className="ui-tool relative" title={copy.title} aria-haspopup="dialog"
        aria-label={count ? copy.title + ', ' + t('nav.unread', { n: count }) : copy.title}
        onClick={() => setOpen(true)}>
        <Bell size={18} />
        {count > 0 && <span className="absolute right-0 top-0 rounded-full bg-lamp-500 px-1 text-[10px] font-bold leading-4 text-night-950">{count}</span>}
      </button>
      {open && <Modal title={copy.title} onClose={() => setOpen(false)}>
        {items.length === 0 ? (
          <div className="mx-auto max-w-xs py-8 text-center text-sm text-paper-300" role="status">
            <BellOff className="mx-auto mb-4 text-lamp-300" size={32} />{copy.empty}
          </div>
        ) : (
          <>
            <div className="mb-2 flex flex-wrap justify-between gap-1">
              <button className="btn-ghost min-h-10" disabled={!count} onClick={() => center.read()}>{copy.read}</button>
              <button className="btn-ghost min-h-10" onClick={center.clear}>{copy.clear}</button>
            </div>
            <div className="max-h-[55dvh] space-y-1 overflow-y-auto overscroll-contain">
              {items.map((item) => {
                const Icon = item.mention ? AtSign : MessageSquare;
                return (
                  <button key={item.id} className={`flex min-h-14 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-night-700 ${item.read ? 'text-paper-400' : 'bg-night-800 text-paper-100'}`}
                    onClick={() => {
                      if (openNotification(owner, item.channelId)) setOpen(false);
                      else toast.error(copy.unavailable);
                    }}>
                    <Icon size={18} className={item.mention ? 'shrink-0 text-lamp-300' : 'shrink-0'} />
                    <span className="min-w-0 flex-1 break-words">
                      {item.mention ? t('toast.mentionedBy', { nick: item.nick, room: item.title }) :
                        item.nick === item.title ? item.nick : t('toast.messageFrom', { nick: item.nick, room: item.title })}
                    </span>
                    <time className="shrink-0 text-xs" dateTime={new Date(item.time).toISOString()}>
                      {new Date(item.time).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
                    </time>
                    {!item.read && <span className="size-2 shrink-0 rounded-full bg-lamp-500" aria-label={t('nav.unread', { n: 1 })} role="img" />}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </Modal>}
    </>
  );
}
