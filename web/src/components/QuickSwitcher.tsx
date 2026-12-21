import { useFriendAliases } from '../state/friendAliases';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, AtSign, Building2, CornerDownLeft, Hash, Search, User, Users, Volume2 } from 'lucide-react';
import { useAppStore } from '../state/appStore';
import { useVoiceStore } from '../state/voiceStore';
import { useT } from '../i18n/I18nProvider';
import { useI18nStore } from '../i18n/store';
import { quickSwitchCopy } from '../i18n/quickSwitch';
import { destinations, rankDestinations, type Destination } from '../lib/quickSwitch';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';
import { toast } from './Toast';

const icons = { friend: User, dm: AtSign, group: Users, community: Building2, text: Hash, voice: Volume2 };

export default function QuickSwitcher({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const copy = quickSwitchCopy[useI18nStore((s) => s.locale)];
  const friends = useAppStore((s) => s.friends);
  const dms = useAppStore((s) => s.dms);
  const groups = useAppStore((s) => s.gdms);
  const communities = useAppStore((s) => s.communities);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [voice, setVoice] = useState<Destination | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const aliases = useFriendAliases();
  const rows = useMemo(() => {
    const named = (peer: { id: string; nick: string }) =>
      aliases.has(peer.id) ? `${aliases.get(peer.id)} · @${peer.nick}` : peer.nick;
    const names = new Map(friends.map((f) => [f.id, named(f)]));
    return destinations(
      friends.map((f) => ({ ...f, nick: named(f) })),
      dms.map((d) => ({ ...d, peer: { ...d.peer, nick: names.get(d.peer.id) ?? d.peer.nick } })),
      groups, communities,
    );
  }, [friends, dms, groups, communities, aliases]);
  const results = useMemo(() => rankDestinations(rows, query), [rows, query]);
  const active = Math.min(index, results.length - 1);
  const labels = {
    friend: copy.friend, dm: 'DM', group: t('nav.groups'), community: copy.community,
    text: t('nav.textRooms'), voice: t('nav.voiceRooms'),
  };

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, listId, results]);

  const open = (item: Destination) => {
    const app = useAppStore.getState();
    const call = useVoiceStore.getState();
    if (item.kind === 'voice' && call.joinedChannelId !== item.id) {
      // Selecting the voice view auto-joins it. Ask before changing routes.
      setVoice(item);
      return;
    }
    onClose();
    if (item.kind === 'friend') {
      void app.openDm(item.id).catch((err) => toast.error(err instanceof Error ? err.message : t('common.failed')));
    } else if (item.kind === 'dm' || item.kind === 'group') {
      app.openDmChat(item.id);
      if (call.isDmCall && call.joinedChannelId === item.id) call.setPip(false);
    } else if (item.kind === 'community') app.selectCommunity(item.id);
    else app.selectChannel(item.id);
  };

  return (
    <Modal title={copy.title} onClose={onClose}>
      <div className="relative">
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-paper-400" />
        <input
          ref={input}
          role="combobox"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded
          aria-activedescendant={active < 0 ? undefined : `${listId}-${active}`}
          aria-label={copy.placeholder}
          className="input pl-9"
          autoComplete="off"
          placeholder={copy.placeholder}
          value={query}
          onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || !results.length) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              if (!event.repeat) open(results[active]!);
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const delta = event.key === 'ArrowDown' ? 1 : -1;
              setIndex((active + delta + results.length) % results.length);
            }
          }}
        />
      </div>
      <div id={listId} role="listbox" aria-label={copy.title} className="mt-3 max-h-[50dvh] space-y-1 overflow-y-auto overscroll-contain">
        {results.map((item, i) => {
          const Icon = icons[item.kind];
          return (
            <div key={item.kind + item.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}
              className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-sm text-paper-100 hover:bg-night-700 aria-selected:bg-lamp-100 aria-selected:text-lamp-300"
              onMouseDown={(e) => e.preventDefault()} onClick={() => open(item)}>
              <Icon size={18} className="shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">{item.name}</div>
                <div className="truncate text-xs text-paper-400">{item.parent ? `${item.parent} · ` : ''}{labels[item.kind]}</div>
              </div>
              {i === active && <CornerDownLeft size={15} aria-hidden />}
            </div>
          );
        })}
      </div>
      {!results.length && <p role="status" className="py-6 text-center text-sm text-paper-400">{copy.empty}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-1 border-t border-night-700 pt-3 text-xs text-paper-400">
        <AtSign size={13} /> {copy.friend} <Hash size={13} className="ml-2" /> {t('nav.textRooms')}
        <span className="ml-auto hidden items-center gap-1 sm:flex">
          <ArrowUp size={12} /><ArrowDown size={12} /> {copy.move} <CornerDownLeft size={12} /> {copy.open}
        </span>
      </div>
      {voice && <VoiceConfirmation item={voice} onCancel={() => setVoice(null)} onClose={onClose} />}
    </Modal>
  );
}

function VoiceConfirmation({ item, onCancel, onClose }: { item: Destination; onCancel: () => void; onClose: () => void }) {
  const { t } = useT();
  const inCall = useVoiceStore((s) => s.isDmCall);
  return (
    <ConfirmDialog
      title={inCall ? t('nav.endCallTitle') : t('nav.voiceRooms')}
      message={`${item.parent} · ${item.name}${inCall ? '\n' + t('nav.endCallConfirm') : ''}`}
      danger={inCall}
      confirmLabel={inCall ? t('nav.endCallJoin') : t('call.roomJoin')}
      onCancel={onCancel}
      onConfirm={() => {
        const app = useAppStore.getState();
        onClose();
        if (!app.communities.some((c) => c.channels.some((ch) => ch.id === item.id))) return;
        app.selectChannel(item.id);
        void useVoiceStore.getState().join(item.id).catch(() => {});
      }}
    />
  );
}
