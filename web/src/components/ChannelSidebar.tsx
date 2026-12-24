import { useState } from 'react';
import { Bell, BellOff, Hash, HeadphoneOff, Lock, MoreVertical, Pencil, Plus, Settings, Trash2, Volume2 } from 'lucide-react';
import { useAppStore } from '../state/appStore';
import { useChatStore } from '../state/chatStore';
import { unreadCount, useUnreadStore } from '../state/unreadStore';
import { useVoiceStore } from '../state/voiceStore';
import { useSettingsStore } from '../state/settingsStore';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';
import { toast } from './Toast';
import CommunitySettings from './CommunitySettings';
import { useT } from '../i18n/I18nProvider';

export default function ChannelSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useT();
  const community = useAppStore((s) => s.communities.find((c) => c.id === s.activeCommunityId));
  const activeChannelId = useAppStore((s) => s.activeChannelId);
  const selectChannel = useAppStore((s) => s.selectChannel);
  const createChannel = useAppStore((s) => s.createChannel);
  const voicePresence = useVoiceStore((s) => s.presence);
  const joinedVoice = useVoiceStore((s) => s.joinedChannelId);
  const chatMessages = useChatStore((s) => s.messages);
  useUnreadStore((s) => s.readMap); // re-render when markers change
  const [settings, setSettings] = useState(false);
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState<'leave' | 'delete' | null>(null);
  const leaveCommunity = useAppStore((s) => s.leaveCommunity);
  const deleteCommunity = useAppStore((s) => s.deleteCommunity);
  const muted = useSettingsStore((s) => !!community && s.mutedCommunities.includes(community.id));
  const toggleCommunityMute = useSettingsStore((s) => s.toggleCommunityMute);
  const mutedConversations = useSettingsStore((s) => s.mutedConversations);
  const toggleConversationMute = useSettingsStore((s) => s.toggleConversationMute);
  const [modalType, setModalType] = useState<'text' | 'voice' | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const renameChannel = useAppStore((s) => s.renameChannel);
  const deleteChannel = useAppStore((s) => s.deleteChannel);
  const [editingId, setEditingId] = useState<string | null>(null);
  // canlı DM araması sürerken ses odasına katılım onayı (tek oda modeli)
  const [joinConfirm, setJoinConfirm] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [confirmChannel, setConfirmChannel] = useState<{ id: string; name: string } | null>(null);

  if (!community) {
    return <div className="w-[min(15rem,calc(100vw-76px))] shrink-0 border-r border-night-700 bg-night-900/50" />;
  }

  const isOwner = community.role === 'owner';
  const isStaff = isOwner || community.role === 'admin';
  const textChannels = community.channels.filter((c) => c.type === 'text');
  const voiceChannels = community.channels.filter((c) => c.type === 'voice');

  const submit = async (): Promise<void> => {
    if (!modalType || !name.trim()) return;
    if (busy) return; // Enter tuş tekrarı → kanal iki kez oluşturulmasın
    setBusy(true);
    setError(null);
    try {
      await createChannel(community.id, name.trim(), modalType);
      setModalType(null);
      setName('');
      onNavigate?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const pick = (id: string): void => {
    selectChannel(id);
    onNavigate?.();
  };

  // satır içi yeniden adlandırma: Enter kaydet / Escape-blur iptal
  const submitRename = async (): Promise<void> => {
    if (!editingId || editBusy) return;
    const trimmed = editName.trim();
    if (!trimmed) {
      setEditingId(null);
      return;
    }
    setEditBusy(true);
    try {
      await renameChannel(editingId, trimmed);
      setEditingId(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setEditBusy(false);
    }
  };

  const editor = (id: string): React.ReactNode => (
    <input
      autoFocus
      key={id}
      value={editName}
      disabled={editBusy}
      onChange={(e) => setEditName(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submitRename();
        else if (e.key === 'Escape') { e.stopPropagation(); setEditingId(null); }
      }}
      onBlur={() => setEditingId(null)}
      onFocus={(e) => e.target.select()}
      maxLength={64}
      aria-label={t('nav.renameChannel')}
      className="input py-1"
    />
  );

  // staff hover/focus eylem kümesi — MemberList deseni (group-hover +
  // group-focus-within + coarse-flex)
  const actions = (id: string, chName: string): React.ReactNode => (
    <div className="hidden shrink-0 items-center gap-0.5 pr-1 group-hover:flex group-focus-within:flex coarse-flex">
      <button
        onClick={() => {
          setEditingId(id);
          setEditName(chName);
        }}
        className="grid size-8 place-items-center rounded-lg text-paper-400 hover:bg-night-600 hover:text-lamp-300"
        title={t('nav.renameChannel')}
        aria-label={`${t('nav.renameChannel')} · ${chName}`}
      >
        <Pencil size={14} />
      </button>
      <button
        onClick={() => setConfirmChannel({ id, name: chName })}
        className="grid size-8 place-items-center rounded-lg text-paper-400 hover:bg-stamp-100 hover:text-stamp-400"
        title={t('nav.deleteChannel')}
        aria-label={`${t('nav.deleteChannel')} · ${chName}`}
      >
        <Trash2 size={14} />
      </button>
    </div>
  );

  const row = (id: string, chName: string): React.ReactNode => {
    const unread = unreadCount(id, chatMessages[id]);
    const locked = community.channels.find((ch) => ch.id === id)?.needs_rekey;
    const active = id === activeChannelId;
    if (editingId === id) return editor(id);
    const body = (
      <button
        onClick={() => pick(id)}
        aria-current={active ? 'page' : undefined}
        className={`flex min-w-0 flex-1 min-h-10 items-center gap-2.5 rounded-xl px-3 py-1.5 text-left text-sm transition-colors ${
          active ? 'font-semibold text-paper-50' : 'text-paper-300 hover:text-paper-100'
        }`}
      >
        <Hash size={16} className="shrink-0 text-brass-400" aria-hidden />
        <span className={`flex-1 truncate ${unread > 0 && !active ? 'font-semibold text-paper-100' : ''}`}>
          {chName}
        </span>
        {locked && <Lock size={12} className="shrink-0 text-lamp-500" aria-label={t('nav.keyNeedsRefresh')} />}
        {unread > 0 && !active && (
          <span
            className="flex h-4 min-w-4 items-center justify-center rounded-full bg-lamp-500 px-1 font-display text-[9px] font-bold text-night-950"
            aria-label={t('nav.unread', { n: unread })}
          >
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
    );
    return (
      <div key={id} className={`group flex items-center rounded-xl ${active ? 'bg-night-700 shadow-[inset_3px_0_var(--color-lamp-500)]' : 'hover:bg-night-800/70'}`}>
        {body}
        <button type="button" className="ui-tool mr-1 size-7" title={mutedConversations.includes(id) ? 'Bildirimleri aç' : 'Kanalı sessize al'} aria-label={mutedConversations.includes(id) ? 'Bildirimleri aç' : 'Kanalı sessize al'} onClick={() => toggleConversationMute(id)}>{mutedConversations.includes(id) ? <BellOff size={14} /> : <Bell size={14} />}</button>
        {isStaff && actions(id, chName)}
      </div>
    );
  };

  return (
    <div className="flex w-[min(15rem,calc(100vw-76px))] shrink-0 flex-col border-r border-night-700 bg-night-900/50">
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-night-700 px-3">
        <span className="truncate font-display text-base font-semibold uppercase tracking-[0.12em] text-paper-100">
          {community.name}
        </span>
        {muted && <BellOff size={13} className="ml-1 shrink-0 text-paper-500" aria-label={t('nav.notificationsMuted')} />}
        <button
          onClick={() => setMenu(true)}
          className="ui-tool relative ml-1"
          title={t('nav.communityMenu')}
          aria-label={t('nav.communityMenu')}
        >
          <MoreVertical size={18} />
          {(community.pending_join_requests ?? 0) > 0 && (
            <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full border-2 border-night-900 bg-lamp-500 px-0.5 font-display text-[9px] font-bold text-night-950">
              {community.pending_join_requests}
            </span>
          )}
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-2 py-2">
        <div className="plate mb-1 flex items-center justify-between px-2">
          {t('nav.textRooms')}
          {isOwner && (
            <button
              onClick={() => { setError(null); setName(''); setModalType('text'); }}
              className="ui-tool"
              title={t('nav.addTextRoom')}
              aria-label={t('nav.addTextRoom')}
            >
              <Plus size={13} />
            </button>
          )}
        </div>
        <div className="mb-4 flex flex-col gap-0.5">{textChannels.map((c) => row(c.id, c.name))}</div>

        <div className="plate mb-1 flex items-center justify-between px-2">
          {t('nav.voiceRooms')}
          {isOwner && (
            <button
              onClick={() => { setError(null); setName(''); setModalType('voice'); }}
              className="ui-tool"
              title={t('nav.addVoiceRoom')}
              aria-label={t('nav.addVoiceRoom')}
            >
              <Plus size={13} />
            </button>
          )}
        </div>
        <div className="flex flex-col gap-0.5">
          {voiceChannels.map((c) => {
            const present = voicePresence[c.id] ?? [];
            const active = c.id === activeChannelId;
            return (
              <div key={c.id}>
                {editingId === c.id ? (
                  editor(c.id)
                ) : (
                  <div
                    className={`group flex items-center rounded-xl ${active ? 'bg-night-700 shadow-[inset_3px_0_var(--color-lamp-500)]' : 'hover:bg-night-800/70'}`}
                  >
                    <button
                      onClick={() => {
                        const v = useVoiceStore.getState();
                        // canlı DM aramasını sessizce öldürme — tek oda modeli
                        // gereği join teardownAll yapar; kullanıcıya sor.
                        // Önce SOR, onaylanınca git: odaya LANDING bile VoiceRoom'un
                        // otomatik katılışını tetikliyor, "vazgeç"e basılsa bile
                        // arama çoktan düşmüştü
                        if (
                          joinedVoice !== c.id &&
                          v.isDmCall &&
                          (!!v.room || v.callState?.phase === 'active' || v.callState?.phase === 'ringing')
                        ) {
                          setJoinConfirm(c.id);
                          return;
                        }
                        pick(c.id);
                        if (joinedVoice !== c.id) {
                          void useVoiceStore.getState().join(c.id).catch(() => {});
                        }
                      }}
                      aria-current={active ? 'page' : undefined}
                      className={`flex min-w-0 flex-1 min-h-10 items-center gap-2.5 rounded-xl px-3 py-1.5 text-left text-sm transition-colors ${
                        active ? 'font-semibold text-paper-50' : 'text-paper-300 hover:text-paper-100'
                      }`}
                    >
                      <Volume2 size={16} className="shrink-0 text-brass-400" aria-hidden />
                      <span className="flex-1 truncate">{c.name}</span>
                      {c.needs_rekey && <Lock size={12} className="shrink-0 text-lamp-500" aria-label={t('nav.keyNeedsRefresh')} />}
                      {present.length > 0 && (
                        <span className="font-display text-[10px] font-semibold text-lamp-400">{present.length}</span>
                      )}
                    </button>
                    {isStaff && actions(c.id, c.name)}
                  </div>
                )}
                {present.length > 0 && (
                  <div className="ml-7 flex flex-col py-0.5">
                    {present.map((p) => (
                      <span
                        key={p.user_id}
                        className={`flex items-center gap-1.5 py-0.5 text-xs ${
                          joinedVoice === c.id ? 'text-lamp-400' : 'text-paper-500'
                        }`}
                      >
                        <span className="inline-block h-1 w-1 rounded-full bg-current" aria-hidden />
                        {p.nick}
                        {p.deafened && <HeadphoneOff size={12} className="shrink-0 text-stamp-400" aria-label="kulaklık kapalı" />}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {settings && <CommunitySettings communityId={community.id} onClose={() => setSettings(false)} />}

      {menu && (
        <Modal title={community.name} onClose={() => setMenu(false)}>
          <div className="flex flex-col gap-2">
            {isStaff && (
              <button
                onClick={() => {
                  setMenu(false);
                  setSettings(true);
                }}
                className="btn-ghost justify-start"
              >
                <Settings size={14} />
                {t('nav.settings')}
              </button>
            )}
            <button
              onClick={() => toggleCommunityMute(community.id)}
              aria-pressed={muted}
              className="btn-ghost justify-start"
              title={t('nav.muteToggleTitle')}
            >
              {muted ? <BellOff size={14} /> : <Bell size={14} />}
              {muted ? t('nav.muteOn') : t('nav.muteOff')}
            </button>
            {isOwner ? (
              <button onClick={() => setConfirm('delete')} className="btn-ghost mt-3 justify-start text-stamp-400">
                {t('nav.deleteCommunity')}
              </button>
            ) : (
              <button onClick={() => setConfirm('leave')} className="btn-ghost mt-3 justify-start text-stamp-400">
                {t('nav.leaveCommunity')}
              </button>
            )}
          </div>
        </Modal>
      )}

      {confirm === 'leave' && (
        <ConfirmDialog
          title={t('nav.leaveTitle')}
          message={t('nav.leaveMessage', { name: community.name })}
          danger
          confirmLabel={t('nav.leaveConfirm')}
          onConfirm={() => {
            setConfirm(null);
            void leaveCommunity(community.id).catch((err) => toast.error(err instanceof Error ? err.message : t('common.error')));
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
      {joinConfirm && (
        <ConfirmDialog
          title={t('nav.endCallTitle')}
          message={t('nav.endCallConfirm')}
          danger
          confirmLabel={t('nav.endCallJoin')}
          onConfirm={() => {
            const id = joinConfirm;
            setJoinConfirm(null);
            pick(id);
            toast.info(t('nav.callEndedByJoin'));
            void useVoiceStore.getState().join(id).catch(() => {});
          }}
          onCancel={() => setJoinConfirm(null)}
        />
      )}
      {confirm === 'delete' && (
        <ConfirmDialog
          title={t('nav.deleteTitle')}
          message={t('nav.deleteMessage', { name: community.name })}
          danger
          confirmLabel={t('nav.deleteConfirm')}
          onConfirm={() => {
            setConfirm(null);
            void deleteCommunity(community.id).catch((err) => toast.error(err instanceof Error ? err.message : t('common.error')));
          }}
          onCancel={() => setConfirm(null)}
        />
      )}

      {confirmChannel && (
        <ConfirmDialog
          title={t('nav.deleteChannelTitle')}
          message={t('nav.deleteChannelMessage', { name: confirmChannel.name })}
          danger
          confirmLabel={t('nav.deleteConfirm')}
          onConfirm={() => {
            const ch = confirmChannel;
            setConfirmChannel(null);
            void deleteChannel(community.id, ch.id).catch((err) =>
              toast.error(err instanceof Error ? err.message : t('common.error')),
            );
          }}
          onCancel={() => setConfirmChannel(null)}
        />
      )}

      {modalType && (
        <Modal title={modalType === 'text' ? t('nav.newTextRoom') : t('nav.newVoiceRoom')} onClose={() => setModalType(null)}>
          <div className="flex flex-col gap-3">
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => name.trim() && e.key === 'Enter' && !e.nativeEvent.isComposing && void submit()}
              aria-label={t('nav.channelNamePlaceholder')}
              placeholder={t('nav.channelNamePlaceholder')}
              maxLength={64}
              className="input"
            />
            {error && <p role="alert" className="text-sm text-stamp-400">{error}</p>}
            <button onClick={() => void submit()} disabled={busy || !name.trim()} className="btn-lamp">
              {busy ? t('nav.creating') : t('nav.createChannel')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
