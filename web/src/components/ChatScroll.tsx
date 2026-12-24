import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import { useT } from '../i18n/I18nProvider';
import { atLatest, countIncoming } from '../lib/chatScroll';
import { useUnreadStore } from '../state/unreadStore';
import type { DisplayMessage } from '../state/chatStore';

// ChatView and DmChat are keyed by conversation. Freeze the initial divider
// before marking anything read, including when cached history mounts immediately.
export function useChatScroll(
  id: string, lastId: number, visible: DisplayMessage[], myId: string | undefined, now: number,
) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const readThrough = useUnreadStore((s) => s.readMap[id] ?? 0);
  const [entryRead] = useState(readThrough);
  const markRead = useUnreadStore((s) => s.markRead);
  const jump = () => {
    const list = scrollRef.current;
    if (list) list.scrollTop = list.scrollHeight;
    setAway(false);
  };

  useLayoutEffect(() => {
    const list = scrollRef.current;
    if (!list) return;
    if (!away) list.scrollTop = list.scrollHeight;
    const syncRead = () => {
      if (!away && lastId && list.clientHeight && !document.hidden) markRead(id, lastId);
    };
    syncRead();
    const observer = new ResizeObserver(() => {
      if (!away) list.scrollTop = list.scrollHeight;
      else if (list.clientHeight && atLatest(list)) setAway(false);
      syncRead();
    });
    observer.observe(list);
    const onImage = (event: Event) => {
      if (!away && event.target instanceof HTMLImageElement && event.target.hasAttribute("data-chat-image")) list.scrollTop = list.scrollHeight;
    };
    list.addEventListener("load", onImage, true);
    document.addEventListener('visibilitychange', syncRead);
    const jumpLatest = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) return;
      list.scrollTop = list.scrollHeight;
      setAway(false);
      syncRead();
    };
    window.addEventListener('pgv:jump-latest', jumpLatest);
    return () => {
      observer.disconnect();
      list.removeEventListener("load", onImage, true);
      document.removeEventListener('visibilitychange', syncRead);
      window.removeEventListener('pgv:jump-latest', jumpLatest);
    };
  }, [id, lastId, visible.length, away, markRead]);

  return {
    entryRead,
    scrollRef,
    onScroll: () => {
      const list = scrollRef.current;
      if (list?.clientHeight) setAway(!atLatest(list));
    },
    jumpButton: away && (
      <JumpToLatest onClick={jump} count={countIncoming(visible, readThrough, myId, now)} />
    ),
  };
}

function JumpToLatest({ onClick, count }: { onClick: () => void; count: number }) {
  const { t } = useT();
  const label = t('chat.jumpLatest');
  const unread = count ? t('nav.unread', { n: count }) : '';
  return (
    <div className="relative h-0 shrink-0">
      <button
        type="button"
        onClick={onClick}
        title={label}
        aria-label={unread ? `${label} · ${unread}` : label}
        className="absolute right-4 bottom-3 z-20 flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full border border-night-600 bg-night-800 px-3 text-paper-100 shadow-xl transition-colors hover:border-lamp-400 hover:text-lamp-300"
      >
        <span aria-live="polite" className="rounded-full bg-lamp-500 px-2 py-1 text-xs font-semibold text-night-950 empty:hidden">{unread}</span>
        <ArrowDown size={18} aria-hidden />
      </button>
    </div>
  );
}
