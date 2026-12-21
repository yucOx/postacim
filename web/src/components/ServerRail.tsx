import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Check, Plus, Settings, X } from 'lucide-react';
import { api } from '../api/client';
import { useAppStore } from '../state/appStore';
import { useAuthStore } from '../state/authStore';
import { useDmChatStore } from '../state/dmChatStore';
import { useVoiceStore } from '../state/voiceStore';
import { unreadCount, useUnreadStore } from '../state/unreadStore';
import Modal from './Modal';
import { PigeonMark } from './Brand';
import Avatar from './Avatar';
import CommunityAvatar from './CommunityAvatar';
import { parseInviteLink } from '../crypto/invite';
import { useT } from '../i18n/I18nProvider';

// server rail order — client-side only, the server never learns it
const ORDER_KEY = 'pgv_com_order';
const loadOrder = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(ORDER_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as string[]) : [];
  } catch {
    return [];
  }
};

const DM_ORDER_KEY = 'pgv_dm_rail_order';
const loadDmOrder = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(DM_ORDER_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as string[]) : [];
  } catch {
    return [];
  }
};

const DM_HIDDEN_KEY = 'pgv_dm_rail_hidden';
const loadHiddenDms = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(DM_HIDDEN_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as string[]) : [];
  } catch {
    return [];
  }
};

export default function ServerRail({
  onNavigate,
  onOpenSettings,
}: {
  onNavigate?: () => void;
  onOpenSettings?: () => void;
}) {
  const { t } = useT();
  const communities = useAppStore((s) => s.communities);
  const activeId = useAppStore((s) => s.activeCommunityId);
  const selectCommunity = useAppStore((s) => s.selectCommunity);
  const createCommunity = useAppStore((s) => s.createCommunity);
  const view = useAppStore((s) => s.view);
  const showDmHome = useAppStore((s) => s.showDmHome);
  const activeDmId = useAppStore((s) => s.activeDmId);
  const openDmChat = useAppStore((s) => s.openDmChat);
  const dms = useAppStore((s) => s.dms);
  const dmMessages = useDmChatStore((s) => s.messages);
  useUnreadStore((s) => s.readMap);
  const dmUnread = dms.reduce((n, d) => n + unreadCount(d.id, dmMessages[d.id]), 0);

  const [hiddenDmIds, setHiddenDmIds] = useState<string[]>(loadHiddenDms);
  const [dmOrder, setDmOrder] = useState<string[]>(loadDmOrder);
  const [dragDmId, setDragDmId] = useState<string | null>(null);

  // Aktif açılan sohbet veya yeni mesaj gelmiş sohbet otomatik olarak gizlilikten çıkarılır (Discord mantığı)
  useEffect(() => {
    if (activeDmId && hiddenDmIds.includes(activeDmId)) {
      const next = hiddenDmIds.filter((id) => id !== activeDmId);
      setHiddenDmIds(next);
      try {
        localStorage.setItem(DM_HIDDEN_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
    }
  }, [activeDmId, hiddenDmIds]);

  const messagedDms = useMemo(() => {
    const visible = dms.filter(
      (d) =>
        (!hiddenDmIds.includes(d.id) || activeDmId === d.id || unreadCount(d.id, dmMessages[d.id]) > 0) &&
        (d.last_message_at !== null || (dmMessages[d.id] && dmMessages[d.id].length > 0))
    );
    const idx = (id: string): number => {
      const i = dmOrder.indexOf(id);
      return i === -1 ? Number.MAX_SAFE_INTEGER : i;
    };
    return [...visible].sort((a, b) => {
      const diff = idx(a.id) - idx(b.id);
      if (diff !== 0) return diff;
      return (b.last_message_at ?? 0) - (a.last_message_at ?? 0);
    });
  }, [dms, dmMessages, hiddenDmIds, dmOrder, activeDmId]);

  const persistDmOrder = (next: string[]): void => {
    setDmOrder(next);
    try {
      localStorage.setItem(DM_ORDER_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const hideDm = (id: string, e?: React.MouseEvent): void => {
    e?.stopPropagation();
    e?.preventDefault();
    const next = Array.from(new Set([...hiddenDmIds, id]));
    setHiddenDmIds(next);
    try {
      localStorage.setItem(DM_HIDDEN_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [inviteLink, setInviteLink] = useState('');
  const [applyName, setApplyName] = useState('');
  const [applyMsg, setApplyMsg] = useState<string | null>(null);
  const [applyBusy, setApplyBusy] = useState(false);
  // --- sol alt kullanıcı alanı (Discord): aktiflik menüsü ---
  const me = useAuthStore((s) => s.user);
  const presenceHidden = useAppStore((s) => s.presenceHidden);
  const setPresenceHidden = useAppStore((s) => s.setPresenceHidden);
  const [dock, setDock] = useState(false);
  const dockRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!dock) return;
    const close = (e: MouseEvent): void => {
      if (dockRef.current && !dockRef.current.contains(e.target as Node)) setDock(false);
    };
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setDock(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [dock]);
  // sürükle-bırak sıralama — bilinmeyenler (yeni katılan) en sona düşer
  const [order, setOrder] = useState<string[]>(loadOrder);
  const [dragId, setDragId] = useState<string | null>(null);
  const sorted = useMemo(() => {
    const idx = (id: string): number => {
      const i = order.indexOf(id);
      return i === -1 ? Number.MAX_SAFE_INTEGER : i;
    };
    return [...communities].sort((a, b) => idx(a.id) - idx(b.id));
  }, [communities, order]);

  const persistOrder = (next: string[]): void => {
    setOrder(next);
    try {
      localStorage.setItem(ORDER_KEY, JSON.stringify(next));
    } catch {
      // private mode — session-only
    }
  };

  const submit = async (): Promise<void> => {
    if (busy) return; // Enter tuş tekrarı → topluluk iki kez oluşturulmasın
    setBusy(true);
    setError(null);
    try {
      await createCommunity(name.trim());
      setCreating(false);
      setName('');
      onNavigate?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  // posta çuvalı etiketi — bag tag with its punched eyelet
  const tag = (active: boolean): string =>
    `relative flex h-11 w-11 shrink-0 items-center justify-center transition-colors ${
      active
        ? 'rounded-2xl bg-lamp-500 text-night-950'
        : 'rounded-2xl border border-night-600 bg-night-800 text-paper-300 hover:border-brass-500 hover:bg-night-700'
    }`;

  return (
    <div className="flex w-16 shrink-0 flex-col items-center gap-2 border-r border-night-700 bg-night-900 py-3">
      <button
        onClick={() => {
          showDmHome();
          onNavigate?.();
        }}
        aria-label={t('nav.dmHome')}
        title={t('nav.dmHome')}
        className={tag(view === 'dm' && !activeDmId)}
      >
        <PigeonMark size={21} />
        {dmUnread > 0 && view !== 'dm' && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full border-2 border-night-900 bg-lamp-500 px-0.5 font-display text-[9px] font-bold text-night-950">
            {dmUnread > 99 ? '99+' : dmUnread}
          </span>
        )}
      </button>

      <div className="rail-scroll">
        {/* Önceden mesajlaşılmış kişiler (Discord tarzı sol ray ikonları — sürüklenebilir + gizlenebilir) */}
        {messagedDms.map((d) => {
          const active = view === 'dm' && activeDmId === d.id;
          const unread = unreadCount(d.id, dmMessages[d.id]);
          return (
            <div
              key={d.id}
              draggable
              onDragStart={(e) => {
                setDragDmId(d.id);
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => setDragDmId(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const from = dragDmId;
                setDragDmId(null);
                if (!from || from === d.id) return;
                const ids = messagedDms.map((s) => s.id);
                const fromI = ids.indexOf(from);
                const toI = ids.indexOf(d.id);
                if (fromI < 0 || toI < 0) return;
                ids.splice(toI, 0, ids.splice(fromI, 1)[0]!);
                persistDmOrder(ids);
              }}
              className="group relative flex h-11 w-11 cursor-pointer items-center justify-center"
            >
              <button
                type="button"
                onClick={() => {
                  if (useVoiceStore.getState().isDmCall && !useVoiceStore.getState().pip) {
                    useVoiceStore.getState().setPip(true);
                  }
                  openDmChat(d.id);
                  onNavigate?.();
                }}
                onContextMenu={(e) => hideDm(d.id, e)}
                title={t('nav.hideHint', { nick: d.peer.nick })}
                className={`relative flex h-11 w-11 shrink-0 items-center justify-center transition-colors ${
                  active
                    ? 'rounded-2xl ring-2 ring-lamp-500 bg-night-800'
                    : 'rounded-full border border-brass-700/50 bg-night-800 hover:rounded-2xl hover:border-brass-500'
                }${dragDmId === d.id ? ' opacity-40' : ''}`}
              >
                <Avatar userId={d.peer.id} label={d.peer.nick} size={38} />
                {unread > 0 && !active && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full border-2 border-night-900 bg-lamp-500 px-0.5 font-display text-[9px] font-bold text-night-950 group-hover:hidden">
                    {unread > 99 ? '99+' : unread}
                  </span>
                )}
                {/* Discord tarzı sol aktif beyaz çentik */}
                {active && (
                  <span className="absolute -left-3 top-1/2 h-8 w-1.5 -translate-y-1/2 rounded-r-full bg-paper-50" />
                )}
              </button>
              {/* Discord tarzı hoverda çıkan gizle/kapat butonu */}
              <button
                type="button"
                onClick={(e) => hideDm(d.id, e)}
                title={t('nav.hideFromList')}
                aria-label={t('nav.hideFromList')}
                className="absolute -right-1.5 -top-1.5 z-20 hidden h-6 w-6 items-center justify-center rounded-full border border-night-700 bg-night-950/95 text-paper-400 opacity-0 shadow transition-all hover:border-stamp-500 hover:text-stamp-400 group-hover:flex group-hover:opacity-100 group-focus-within:flex group-focus-within:opacity-100 coarse-flex"
              >
                <X size={10} />
              </button>
            </div>
          );
        })}

        <div className="perf w-8" aria-hidden />
        {sorted.map((c) => {
          const active = c.id === activeId && view === 'community';
          return (
            <button
              key={c.id}
              onClick={() => {
                if (useVoiceStore.getState().isDmCall && !useVoiceStore.getState().pip) {
                  useVoiceStore.getState().setPip(true);
                }
                selectCommunity(c.id);
                onNavigate?.();
              }}
              title={c.name}
              draggable
              onDragStart={(e) => {
                setDragId(c.id);
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => setDragId(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const from = dragId;
                setDragId(null);
                if (!from || from === c.id) return;
                const ids = sorted.map((s) => s.id);
                const fromI = ids.indexOf(from);
                const toI = ids.indexOf(c.id);
                if (fromI < 0 || toI < 0) return;
                ids.splice(toI, 0, ids.splice(fromI, 1)[0]!);
                persistOrder(ids);
              }}
              aria-current={active ? 'page' : undefined}
              className={tag(active) + (dragId === c.id ? ' opacity-40' : '')}
            >
              <CommunityAvatar
                communityId={c.id}
                name={c.name}
                version={c.avatar_updated_at}
                size={36}
                rounded={active ? 'rounded-md' : 'rounded-full'}
                className={active ? '!text-night-950' : ''}
              />
            </button>
          );
        })}
      </div>
      <button onClick={() => setCreating(true)} title={t('nav.createCommunity')} className={tag(false) + ' text-lamp-500'}>
        <Plus size={19} />
      </button>
      <button onClick={() => setJoining(true)} title={t('nav.joinWithInvite')} className={tag(false)}>
        <ArrowUpRight size={18} />
      </button>

      {/* sol alt kullanıcı alanı (Discord): aktiflik durumu + hızlı menü.
          Nokta her zaman görünür — amber = bağlı, koyu = görünmez mod. */}
      <div className="relative mt-auto flex w-full shrink-0 justify-center border-t border-night-700 pt-2" ref={dockRef}>
        {dock && (
          <div className="absolute bottom-12 left-0 z-50 w-60 rounded-lg border border-night-700 bg-night-900 p-2 shadow-xl">
            <div className="mb-1 flex items-center gap-2 border-b border-night-700 px-2 pb-2">
              <span className="relative shrink-0">
                <Avatar userId={me?.id ?? ''} label={me?.nick ?? '?'} size={30} />
                <span
                  className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-night-900 ${
                    presenceHidden ? 'bg-night-600' : 'bg-lamp-400'
                  }`}
                />
              </span>
              <span className="flex-1 truncate text-sm font-semibold text-paper-100">{me?.nick}</span>
            </div>
            <button
              type="button"
              onClick={() => void setPresenceHidden(false).catch(() => {})}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-paper-300 transition-colors hover:bg-night-800"
            >
              <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-lamp-400" aria-hidden />
              <span className="flex-1">{t('presence.online')}</span>
              {!presenceHidden && <Check size={13} className="shrink-0 text-lamp-300" />}
            </button>
            <button
              type="button"
              onClick={() => void setPresenceHidden(true).catch(() => {})}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-paper-300 transition-colors hover:bg-night-800"
            >
              <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-night-600" aria-hidden />
              <span className="flex-1">{t('presence.hidden')}</span>
              {presenceHidden && <Check size={13} className="shrink-0 text-lamp-300" />}
            </button>
            <div className="my-1 border-t border-night-700" />
            <button
              type="button"
              onClick={() => {
                setDock(false);
                onOpenSettings?.();
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-paper-300 transition-colors hover:bg-night-800"
            >
              <Settings size={14} className="shrink-0 text-paper-500" />
              <span className="flex-1">{t('nav.settings')}</span>
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={() => setDock((v) => !v)}
          title={me?.nick}
          aria-label={t('shell.profile')}
          className={tag(false)}
        >
          {me && <Avatar userId={me.id} label={me.nick} size={36} />}
          <span
            className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-night-900 ${
              presenceHidden ? 'bg-night-600' : 'bg-lamp-400'
            }`}
            aria-label={presenceHidden ? t('presence.hidden') : t('presence.online')}
          />
        </button>
      </div>

      {joining && (
        <Modal title={t('nav.joinSubmit')} onClose={() => setJoining(false)}>
          <div className="flex flex-col gap-3">
            <input
              autoFocus
              value={inviteLink}
              onChange={(e) => setInviteLink(e.target.value)}
              placeholder={t('nav.invitePlaceholder')}
              className="input"
            />
            <button
              onClick={() => {
                if (!parseInviteLink(inviteLink)) {
                  setError(t('nav.invalidInvite'));
                  return;
                }
                // reuse the link's own fragment verbatim (ephemeral key encoding preserved)
                const idx = inviteLink.indexOf('#/davet/');
                setJoining(false);
                setInviteLink('');
                location.hash = inviteLink.slice(idx);
              }}
              disabled={!inviteLink.trim()}
              className="btn-lamp"
            >
              {t('nav.joinSubmit')}
            </button>
            <div className="my-1 flex items-center gap-3">
              <div className="perf flex-1" aria-hidden />
              <span className="plate">{t('nav.or')}</span>
              <div className="perf flex-1" aria-hidden />
            </div>
            <input
              value={applyName}
              onChange={(e) => setApplyName(e.target.value)}
              placeholder={t('nav.applyPlaceholder')}
              maxLength={64}
              className="input"
            />
            {applyMsg && <p className="text-sm text-lamp-300">{applyMsg}</p>}
            <button
              onClick={async () => {
                if (applyBusy) return; // çift tık → iki katılma talebi oluşmasın
                setApplyBusy(true);
                setError(null);
                setApplyMsg(null);
                try {
                  const com = await api<{ id: string }>(`/communities/by-name/${encodeURIComponent(applyName.trim())}`);
                  await api(`/communities/${com.id}/join-requests`, { method: 'POST' });
                  setApplyMsg(t('nav.applySent'));
                  setApplyName('');
                } catch (err) {
                  setError(err instanceof Error ? err.message : t('common.error'));
                } finally {
                  setApplyBusy(false);
                }
              }}
              disabled={!applyName.trim() || applyBusy}
              className="btn-ghost"
            >
              {t('nav.applySubmit')}
            </button>
            {error && <p className="text-sm text-stamp-400">{error}</p>}
          </div>
        </Modal>
      )}

      {creating && (
        <Modal title={t('nav.newCommunity')} onClose={() => setCreating(false)}>
          <div className="flex flex-col gap-3">
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => name.trim() && e.key === 'Enter' && !e.nativeEvent.isComposing && void submit()}
              placeholder={t('nav.newCommunityPlaceholder')}
              maxLength={64}
              className="input"
            />
            <p className="text-xs text-paper-500">
              {t('nav.newCommunityHint')}
            </p>
            {error && <p className="text-sm text-stamp-400">{error}</p>}
            <button onClick={() => void submit()} disabled={busy || !name.trim()} className="btn-lamp">
              {busy ? t('nav.creating') : t('nav.create')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
