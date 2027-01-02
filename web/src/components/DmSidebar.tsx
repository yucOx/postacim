import { api } from '../api/client';
import { toast } from './Toast';
import { useFriendAliases } from '../state/friendAliases';
import { useState } from 'react';
import OnlineDot from './OnlineDot';
import { Bell, BellOff, Search, Users, UsersRound } from 'lucide-react';
import { useAppStore } from '../state/appStore';
import { useDmChatStore } from '../state/dmChatStore';
import { unreadCount, useUnreadStore } from '../state/unreadStore';
import Avatar from './Avatar';
import { useT } from '../i18n/I18nProvider';
import { formatTime } from '../lib/format';
import { useSettingsStore } from '../state/settingsStore';

// persistent DM list — Discord-style left column, so the chat picker never
// disappears while a conversation is open
export default function DmSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useT();
  const [filter, setFilter] = useState('');
  const aliases = useFriendAliases();
  const friends = useAppStore((s) => s.friends);
  const friendIds = new Set(friends.map((f) => f.id));
  const alias = (id: string) => friendIds.has(id) && !blocks.some((b) => b.id === id) ? aliases.get(id) : undefined;
  const online = useAppStore((s) => s.online);
  const incoming = useAppStore((s) => s.friendIncoming.length);
  const dms = useAppStore((s) => s.dms);
  const blocks = useAppStore((s) => s.blocks);
  const gdms = useAppStore((s) => s.gdms);
  const activeDmId = useAppStore((s) => s.activeDmId);
  const openDmChat = useAppStore((s) => s.openDmChat);
  const showDmHome = useAppStore((s) => s.showDmHome);
  const dmMessages = useDmChatStore((s) => s.messages);
  const mutedConversations = useSettingsStore((s) => s.mutedConversations);
  const toggleConversationMute = useSettingsStore((s) => s.toggleConversationMute);
  useUnreadStore((s) => s.readMap); // re-render when markers change

  const recentAt = (id: string, fallback: number | null): number => {
    const messages = dmMessages[id];
    const last = messages?.[messages.length - 1];
    return Math.max(fallback ?? 0, last?.clientSentAt ?? last?.sentAt ?? 0);
  };
  const byRecent = (a: { id: string; last_message_at: number | null }, b: { id: string; last_message_at: number | null }): number =>
    recentAt(b.id, b.last_message_at) - recentAt(a.id, a.last_message_at);

  // "sohbet bul" filtresi — grup adı ve dm karşınınicki üzerinde çalışır
  const q = filter.trim().toLowerCase();
  const gdmList = [...gdms].sort(byRecent).filter((g) => !q || g.name.toLowerCase().includes(q));
  const dmList = [...dms].sort(byRecent).filter((d) => !q || d.peer.nick.toLowerCase().includes(q) || alias(d.peer.id)?.toLowerCase().includes(q));

  // engelli peer satırı: soluk + rozet — sohbet açılı ama yazışma kapalıdır
  const row = (id: string, label: string, visual: React.ReactNode, blocked = false, nickname?: string): React.ReactNode => {
    const unread = unreadCount(id, dmMessages[id]);
    const active = id === activeDmId;
    const meta = dms.find((d) => d.id === id) ?? gdms.find((g) => g.id === id);
    const lastAt = Math.max(meta?.last_message_at ?? 0, dmMessages[id]?.at(-1)?.clientSentAt ?? dmMessages[id]?.at(-1)?.sentAt ?? 0);
    return (
      <button
        key={id}
        onClick={() => {
          openDmChat(id);
          onNavigate?.();
        }}
        aria-current={active ? 'page' : undefined}
        className={`flex w-full min-h-12 items-center gap-2.5 rounded-xl px-3 py-1.5 text-left text-sm transition-colors ${
          active ? 'bg-night-700 text-paper-50' : 'text-paper-300 hover:bg-night-800/70 hover:text-paper-100'
        }`}
      >
        <span className={`relative shrink-0 ${blocked ? 'opacity-50' : ''}`} aria-hidden>
          {visual}
        </span>
        <span
          className={`flex-1 truncate ${
            unread > 0 && !active && !blocked ? 'font-semibold text-paper-100' : ''
          } ${blocked ? 'text-paper-700' : ''}`}
        >
          <span className="flex items-center gap-1.5">
            <span className="truncate">{nickname ?? label}</span>
            {lastAt > 0 && <time className="shrink-0 font-mono text-[10px] text-paper-500" dateTime={new Date(lastAt).toISOString()}>{formatTime(lastAt)}</time>}
          </span>
          {nickname && <span className="block truncate text-xs text-paper-400">@{label}</span>}
        </span>
        {blocked && (
          <span
            className="shrink-0 rounded bg-stamp-100 px-1 py-0.5 font-display text-[8px] font-semibold uppercase tracking-[0.14em] text-stamp-400"
            aria-label={t('dmHome.blockedBadge')}
          >
            {t('dmHome.blockedBadge')}
          </span>
        )}
        {unread > 0 && !active && !blocked && (
          <span
            className="flex h-4 min-w-4 items-center justify-center rounded-full bg-lamp-500 px-1 font-display text-[9px] font-bold text-night-950"
            aria-label={t('nav.unread', { n: unread })}
          >
            {unread > 99 ? '99+' : unread}
          </span>
        )}
        {!blocked && <span role="button" tabIndex={0} className="ui-tool ml-1 size-7" title={mutedConversations.includes(id) ? 'Bildirimleri aç' : 'Sohbeti sessize al'} aria-label={mutedConversations.includes(id) ? 'Bildirimleri aç' : 'Sohbeti sessize al'} onClick={(e) => { e.stopPropagation(); toggleConversationMute(id); }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); toggleConversationMute(id); } }}>{mutedConversations.includes(id) ? <BellOff size={14} /> : <Bell size={14} />}</span>}
      </button>
    );
  };

  return (
    <div className="flex w-[min(15rem,calc(100vw-76px))] shrink-0 flex-col border-r border-night-700 bg-night-900/50">
      <div className="flex h-14 shrink-0 items-center border-b border-night-700 px-2">
        <div className="relative w-full">
          <Search
            size={12}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-paper-700"
            aria-hidden
          />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t('nav.filterDms')}
            aria-label={t('nav.filterDms')}
            className="input !pl-7 !text-sm"
          />
        </div>
      </div>
      <div className="p-2">
        <button className="friends-link" aria-current={!activeDmId ? 'page' : undefined}
          onClick={() => { showDmHome(); onNavigate?.(); }}>
          <UsersRound size={19} />{t('dmHome.title')}
          {incoming > 0 && <span className="request-count ml-auto">{incoming}</span>}
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-2">
        {gdmList.length > 0 && (
          <section className="mb-4">
            <h2 className="nav-heading">{t('nav.groups')}</h2>
            {gdmList.map((g) => row(g.id, g.name,
              <span className="grid size-8 place-items-center rounded-xl bg-night-700 text-lamp-300"><Users size={17} /></span>))}
          </section>
        )}
        {dmList.length > 0 && <h2 className="nav-heading">{t('dmHome.direct')}</h2>}
        {dmList.filter(d=>d.approval_by).map(d=>d.approval_by===d.peer.id ?
          <button key={d.id} className="btn-lamp" disabled={!useAppStore.getState().currentDmKey(d.id)}
            onClick={()=>void api(`/dms/${d.id}/approve`,{method:'POST',body:{key_version:d.key_version}})
              .then(()=>useAppStore.getState().loadBootstrap()).catch(()=>toast.error('Onay başarısız'))}>
            {d.peer.nick} için yeni kimliği onayla
          </button> : <p key={d.id}>{d.peer.nick} onayı bekleniyor.</p>)}
        {dmList.map((d) => {
          const blocked = blocks.some((b) => b.id === d.peer.id);
          return row(d.id, d.peer.nick, <>
            <Avatar userId={d.peer.id} label={d.peer.nick} size={32} />
            {!blocked && <OnlineDot online={!!online[d.peer.id]} />}
          </>, blocked, alias(d.peer.id));
        })}
        {!dmList.length && !gdmList.length && (
          <p role="status" className="px-3 py-4 text-sm text-paper-400">{t(q ? 'chat.searchNone' : 'dmHome.noConversations')}</p>
        )}
      </div>
    </div>
  );
}
