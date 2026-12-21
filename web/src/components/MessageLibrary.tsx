import { useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, MessagesSquare, Pin, PinOff, Star } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { useT } from '../i18n/I18nProvider';
import { fileSnippet, scopeOf } from '../lib/fileshare';
import { formatDay, formatTime } from '../lib/format';
import { changeIds, readFavorites, threadIndex } from '../lib/messageLibrary';
import type { DisplayMessage } from '../state/chatStore';
import { onServerEvent, onWsStatus } from '../ws/socket';
import Composer from './Composer';
import Modal, { hasOpenModal } from './Modal';
import { toast } from './Toast';

type Tab = 'pins' | 'favorites' | 'threads';
interface Pins { ids: number[]; canPin: boolean }
export interface LibraryAction { label: string; icon: React.ReactNode; run: () => void }

export function useMessageLibrary(channel: string, user: string | undefined, messages: DisplayMessage[], now: number,
  openSearch: (open: boolean) => void) {
  const { t } = useT();
  const url = `/pins/${scopeOf(channel)}/${encodeURIComponent(channel)}`;
  const storage = 'pgv_favorite_ids:' + JSON.stringify([user, channel]);
  const [favorites, setFavorites] = useState(() => readFavorites(storage));
  const [pins, setPins] = useState<Pins>({ ids: [], canPin: false });
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [tab, setTab] = useState<Tab | null>(null);
  const [thread, setThread] = useState<number | null>(null);
  const [listOrigin, setListOrigin] = useState(false);
  const [olderBusy, setOlderBusy] = useState(false);
  const pending = useRef(new Set<number>());
  const index = useMemo(() => threadIndex(messages, now), [messages, now]);
  const pinSet = useMemo(() => new Set(pins.ids), [pins]);
  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);
  const active = thread === null ? undefined : index.root.get(thread);
  const root = active === undefined ? undefined : index.available.get(active);
  const rows = root ? index.threads.get(root.id) ?? [root] : [];
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (root) bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [root?.id, rows.length]);

  useEffect(() => {
    let generation = 0;
    async function reload() {
      const current = ++generation;
      try {
        const data = await api<Pins>(url);
        if (generation !== current) return;
        if (!Array.isArray(data?.ids)) throw new Error("Missing pins");
        setPins(data);
        setFailed(false);
      } catch {
        if (generation === current) setFailed(true);
      }
    }
    const stop = onWsStatus(status => { if (!generation || status === 'open') void reload(); });
    const cancel = onServerEvent(e => {
      if (e.type === 'pin:update' && e.channel_id === channel) void reload();
    });
    const sync = (e: StorageEvent) => { if (!e.key || e.key === storage) setFavorites(readFavorites(storage)); };
    window.addEventListener('storage', sync);
    return () => {
      generation++;
      stop();
      cancel();
      window.removeEventListener('storage', sync);
    };
  }, [url, channel, storage, refresh]);

  useEffect(() => {
    const search = (event: Event) => {
      if (hasOpenModal() || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      openSearch(true);
      document.querySelector<HTMLInputElement>('[data-conversation-search]')?.focus();
    };
    window.addEventListener('posta:search-conversation', search);
    return () => window.removeEventListener('posta:search-conversation', search);
  }, [openSearch]);

  function favorite(id: number) {
    const next = changeIds(favorites, id, !favoriteSet.has(id));
    try {
      localStorage.setItem(storage, JSON.stringify(next));
      setFavorites(next);
    } catch { toast.error(t('common.failed')); }
  }

  async function pin(id: number) {
    if (!pins.canPin || pending.current.has(id)) return;
    pending.current.add(id);
    const pinned = !pinSet.has(id);
    try {
      await api(url + '/' + id, { method: 'PATCH', body: { pinned } });
      setPins(prev => ({ ...prev, ids: changeIds(prev.ids, id, pinned) }));
    } catch (error) {
      toast.error(t(error instanceof ApiError && error.status === 409 ? 'library.limit' : 'common.failed'));
    } finally { pending.current.delete(id); }
  }

  function actions(id: number): LibraryAction[] {
    if (!index.available.has(id)) return [];
    const items: LibraryAction[] = [
      { label: t('library.open'), icon: <MessagesSquare size={16}/>, run: () => { setListOrigin(false); setThread(id); } },
      { label: t(favoriteSet.has(id) ? 'library.remove' : 'library.save'), icon: <Star size={16}/>, run: () => favorite(id) },
    ];
    if (pins.canPin) items.push({
      label: t(pinSet.has(id) ? 'library.unpin' : 'library.pin'),
      icon: pinSet.has(id) ? <PinOff size={16}/> : <Pin size={16}/>, run: () => void pin(id),
    });
    return items;
  }

  const button = <button type="button" className="ui-tool shrink-0" title={t('library.title')}
    aria-label={[t('library.pins'), t('library.favorites'), t('library.threads')].join(', ')}
    onClick={() => { setTab('pins'); setRefresh(r => r + 1); }}><Bookmark size={18}/></button>;

  function badge(id: number) {
    const replies = index.threads.get(id);
    if (!replies && !pinSet.has(id) && !favoriteSet.has(id)) return null;
    return <div className="ml-16 flex items-center gap-2 text-xs text-lamp-400">
      {pinSet.has(id) && <Pin size={13} aria-label={t('library.pins')}/>}
      {favoriteSet.has(id) && <Star size={13} fill="currentColor" aria-label={t('library.favorites')}/>}
      {replies && <button className="flex min-h-8 items-center gap-1 hover:underline" onClick={() => setThread(id)}>
        <MessagesSquare size={14}/>{t('library.thread')} · {replies.length - 1}
      </button>}
    </div>;
  }

  function panel(opts: {
    hasMore: boolean; loadOlder: () => Promise<void>; sending: boolean; disabled: boolean;
    send: (body: string, parent: number) => Promise<void>; jump: (id: number) => void;
  }) {
    if (!tab && thread === null) return null;
    const close = () => { setTab(null); setThread(null); setListOrigin(false); };
    const ids = tab === 'favorites' ? favorites : tab === 'threads' ? [...index.threads.keys()].reverse() : pins.ids;
    const list = thread !== null ? rows : ids.map(id => index.available.get(id)).filter((m): m is DisplayMessage => !!m);
    return <Modal title={t(thread !== null ? 'library.thread' : 'library.title')} wide onClose={close}>
      {thread === null && <div className="mb-3 flex flex-wrap gap-1">
        {(['pins', 'favorites', 'threads'] as const).map(key =>
          <button type="button" key={key} aria-pressed={tab === key} className="btn-ghost min-h-10 aria-pressed:bg-night-700 aria-pressed:text-lamp-300"
            onClick={() => setTab(key)}>{t(`library.${key}`)}</button>)}
      </div>}
      {thread !== null && listOrigin && <button className="btn-ghost mb-2" onClick={() => setThread(null)}>← {t('library.threads')}</button>}
      {thread === null && tab === 'favorites' && <p className="mb-2 text-xs text-paper-400">{t('library.local')}</p>}
      {thread === null && tab === 'pins' && failed && <button className="btn-ghost" onClick={() => setRefresh(r => r + 1)}>
        {t('library.failed')} {t('library.retry')}</button>}
      <div className="max-h-[45dvh] space-y-2 overflow-auto overscroll-contain">
        {opts.hasMore && <button type="button" className="btn-ghost w-full" disabled={olderBusy} onClick={async () => {
          setOlderBusy(true);
          try { await opts.loadOlder(); } catch { toast.error(t('common.failed')); } finally { setOlderBusy(false); }
        }}>{t('library.older')}</button>}
        {!list.length && <p role="status" className="py-5 text-center text-sm text-paper-400">{t('library.empty')}</p>}
        {list.map(m => <div key={m.id} className="flex items-center rounded-xl bg-night-800 p-2">
          <button type="button" className="min-w-0 flex-1 p-1 text-left" onClick={() => {
            if (thread === null && tab === 'threads') { setThread(m.id); setListOrigin(true); }
            else { close(); requestAnimationFrame(() => opts.jump(m.id)); }
          }}>
            <span className="text-sm font-bold text-lamp-300">{m.nick}</span>
            <span className="ml-2 text-xs text-paper-400">{formatDay(m.sentAt)} · {formatTime(m.sentAt)}</span>
            <span className="block whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{fileSnippet(m.body!)}</span>
          </button>
          {thread === null && tab === 'favorites' && <button className="ui-tool" aria-label={t('library.remove')} onClick={() => favorite(m.id)}><Star size={16} fill="currentColor"/></button>}
          {thread === null && tab === 'pins' && pins.canPin && <button className="ui-tool" aria-label={t('library.unpin')} onClick={() => void pin(m.id)}><PinOff size={16}/></button>}
        </div>)}
        <div ref={bottom}/>
      </div>
      {root && <><p className="mt-2 text-xs text-paper-400">{t('library.shared')}</p>
        <Composer key={root.id} threadId={root.id} scope={scopeOf(channel) === 'ch' ? 'channel' : 'dm'} channelId={channel}
          sending={opts.sending} disabled={opts.disabled} placeholder={t('chat.placeholderReply', { name: root.nick })}
          send={body => opts.send(body, root.id)}/>
      </>}
    </Modal>;
  }
  return { button, actions, panel, badge, index };
}
