import { useEffect, useState } from 'react';
import { Ban, Check, Clock, Flag, Key, MessageSquare, Plus, ShieldCheck, User, UserPlus, Users, X } from 'lucide-react';
import { useAppStore } from '../state/appStore';
import { ensurePinned, isVerified, setVerified } from '../lib/keypins';
import ConfirmDialog from './ConfirmDialog';
import KeyFingerprintModal from './KeyFingerprintModal';
import Modal from './Modal';
import Avatar from './Avatar';
import OnlineDot from './OnlineDot';
import ReportModal from './ReportModal';
import { PigeonMark } from './Brand';
import { HOW_IT_WORKS_ROUTE } from '../router';
import { useT } from '../i18n/I18nProvider';

function NewGroupModal({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const friends = useAppStore((s) => s.friends);
  const createGroupDm = useAppStore((s) => s.createGroupDm);
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (id: string): void => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submit = async (): Promise<void> => {
    if (busy) return; // çift tık → grup iki kez oluştulmasın
    setBusy(true);
    setError(null);
    try {
      await createGroupDm(name.trim(), [...picked]);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('dmHome.newGroupModalTitle')} onClose={onClose}>
      <div className="flex w-full max-w-80 flex-col gap-3">
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('dmHome.groupNamePlaceholder')}
          maxLength={64}
          className="input"
        />
        <div className="max-h-56 overflow-y-auto">
          {friends.length === 0 && <p className="text-sm text-paper-500">{t('dmHome.noFriendsAlt')}</p>}
          {friends.map((f) => (
            <label key={f.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 hover:bg-night-800">
              <input type="checkbox" checked={picked.has(f.id)} onChange={() => toggle(f.id)} className="accent-lamp-500" />
              <span className="text-sm text-paper-300">{f.nick}</span>
            </label>
          ))}
        </div>
        {error && <p className="text-sm text-stamp-400">{error}</p>}
        <button
          onClick={() => void submit()}
          disabled={busy || !name.trim() || picked.size === 0}
          className="btn-lamp"
        >
          {busy ? t('dmHome.creatingGroup') : t('dmHome.createGroup', { n: picked.size })}
        </button>
        <p className="text-[11px] text-paper-500">{t('dmHome.keyRotationHint')}</p>
      </div>
    </Modal>
  );
}

// Discord arkadaş sekmesi düğmesi: alt çizgi aktifken lamba, bekleyen sayacı rozet
function TabBtn({
  active,
  onClick,
  icon,
  badge,
  children,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  badge?: number;
  children: React.ReactNode;
}): React.ReactNode {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-sm font-medium transition-colors ${
        active ? 'bg-night-800 text-paper-50' : 'text-paper-500 hover:bg-night-800/60 hover:text-paper-200'
      }`}
    >
      {icon}
      <span className="max-sm:sr-only">{children}</span>
      {!!badge && badge > 0 && (
        <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-lamp-500 px-1 font-display text-[9px] font-bold text-night-950">
          {badge > 99 ? '99+' : badge}
        </span>
      )}
    </button>
  );
}

type HomeTab = 'online' | 'all' | 'pending' | 'add';

export default function DmHome() {
  const { t } = useT();
  const friends = useAppStore((s) => s.friends);
  const incoming = useAppStore((s) => s.friendIncoming);
  const outgoing = useAppStore((s) => s.friendOutgoing);
  const dms = useAppStore((s) => s.dms);
  const gdms = useAppStore((s) => s.gdms);
  const online = useAppStore((s) => s.online);
  const publicKeys = useAppStore((s) => s.publicKeys);
  const openDm = useAppStore((s) => s.openDm);
  const sendFriendRequest = useAppStore((s) => s.sendFriendRequest);
  const acceptFriend = useAppStore((s) => s.acceptFriend);
  const declineFriend = useAppStore((s) => s.declineFriend);
  const unfriend = useAppStore((s) => s.unfriend);
  const blockUser = useAppStore((s) => s.blockUser);
  const [tab, setTab] = useState<HomeTab>('all');
  const [nick, setNick] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newGroup, setNewGroup] = useState(false);
  const [unfriendNick, setUnfriendNick] = useState<string | null>(null);
  // engelleme/raporlama hedefleri — satır eylemlerinden beslenir
  const [blockTarget, setBlockTarget] = useState<{ id: string; nick: string } | null>(null);
  const [reportTarget, setReportTarget] = useState<{ id: string; nick: string } | null>(null);
  // TOFU key pinning: peer keys fetched for plain DMs kept after unfriend
  const [fetchedPeerKeys, setFetchedPeerKeys] = useState<Record<string, string>>({});
  const [keyFlagged, setKeyFlagged] = useState<Record<string, boolean>>({});
  const [fingerprint, setFingerprint] = useState<{ id: string; nick: string; keyB64?: string } | null>(null);

  const onlineFriends = friends.filter((f) => online[f.id]);
  const pendingCount = incoming.length + outgoing.length;

  // a peer's key, wherever it is already available client-side
  const knownKey = (id: string): string | undefined =>
    friends.find((f) => f.id === id)?.public_key ?? publicKeys[id] ?? fetchedPeerKeys[id];

  const openFingerprint = (id: string, nick: string): void =>
    setFingerprint({ id, nick, keyB64: knownKey(id) });

  // TOFU sweep: pin every key visible client-side; flag mismatches for the banner
  useEffect(() => {
    let alive = true;
    void (async () => {
      const known = new Map<string, string>();
      for (const f of friends) known.set(f.id, f.public_key);
      for (const g of gdms) for (const m of g.members) known.set(m.id, m.public_key);
      // DM peers are normally friends; a DM kept after unfriend needs the pubkey endpoint
      const fetched: Record<string, string> = {};
      for (const d of dms) {
        if (known.has(d.peer.id)) continue;
        try {
          const res = await fetch(`/api/users/${d.peer.id}/pubkey`, { credentials: 'same-origin' });
          if (!res.ok) continue;
          const { public_key } = (await res.json()) as { public_key: string };
          fetched[d.peer.id] = public_key;
          known.set(d.peer.id, public_key);
        } catch {
          // network failure — this peer just skips the check this round
        }
      }
      const flagged: Record<string, boolean> = {};
      for (const [id, key] of known) {
        if (ensurePinned(id, key) === 'changed') flagged[id] = true;
      }
      if (!alive) return;
      if (Object.keys(fetched).length > 0) setFetchedPeerKeys((prev) => ({ ...prev, ...fetched }));
      setKeyFlagged(flagged);
    })();
    return () => {
      alive = false;
    };
  }, [friends, gdms, dms]);

  // flagged peers for the persistent warning banner, deduped by id
  const flaggedPeers = (() => {
    const byId = new Map<string, string>();
    for (const f of friends) if (keyFlagged[f.id]) byId.set(f.id, f.nick);
    for (const d of dms) if (keyFlagged[d.peer.id]) byId.set(d.peer.id, d.peer.nick);
    for (const g of gdms)
      for (const m of g.members) if (keyFlagged[m.id] && !byId.has(m.id)) byId.set(m.id, `${m.nick} (${g.name})`);
    return [...byId].map(([id, nick]) => ({ id, nick }));
  })();

  const submit = async (): Promise<void> => {
    if (busy) return; // Enter tuş tekrarı → istek iki kez gönderilmesin
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await sendFriendRequest(nick.trim());
      setMsg(t('dmHome.requestSent', { nick }));
      setNick('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const avatar = (label: string, id: string): React.ReactNode => <Avatar userId={id} label={label} size={32} />;

  // boş durum — liste boşken dev alanı dolduran merkezî kompozisyon:
  // ne burada olacak, neden değerli, tek dokunuşla ilk adım
  const emptyState = (
    <div className="flex flex-col items-center gap-3 py-20 text-center">
      <PigeonMark size={56} className="text-lamp-500" />
      <p className="font-display text-xl font-bold uppercase tracking-[0.1em] text-paper-100">
        {t('dmHome.noFriends')}
      </p>
      <p className="max-w-sm text-sm text-paper-400">{t('dmHome.noFriendsHint')}</p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <button type="button" onClick={() => setTab('add')} className="btn-lamp">
          <span className="flex items-center gap-1.5">
            <UserPlus size={14} />
            {t('dmHome.addFriend')}
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            location.hash = HOW_IT_WORKS_ROUTE;
          }}
          className="btn-ghost"
        >
          {t('how.title')}
        </button>
      </div>
    </div>
  );

  const friendRow = (f: (typeof friends)[number]): React.ReactNode => (
    <div
      key={f.id}
      className="group flex flex-wrap items-center gap-3 border-b border-night-800/60 px-3 py-2 last:border-b-0 hover:bg-night-800/60"
    >
      <span className="relative shrink-0">
        {avatar(f.nick, f.id)}
        <OnlineDot online={!!online[f.id]} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1">
          <span className={`truncate text-sm font-medium ${online[f.id] ? 'text-paper-100' : 'text-paper-500'}`}>
            {f.nick}
          </span>
          {isVerified(f.id) && !keyFlagged[f.id] && (
            // bant dışı doğrulanmış arkadaş — kalkan rozeti
            <span className="shrink-0" title={t('dm.verifiedBadge')}>
              <ShieldCheck size={12} className="text-brass-400" aria-label={t('dm.verifiedBadge')} />
            </span>
          )}
        </span>
        <span className="block text-[11px] text-paper-500">
          {online[f.id] ? t('presence.online') : t('presence.offline')}
        </span>
      </span>
      <div className="friend-actions flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 coarse-opacity">
        <button
          onClick={() => void openDm(f.id)}
          className="rounded-full border border-night-700 p-1.5 text-paper-500 transition-colors hover:border-lamp-500/60 hover:text-lamp-300"
          title={t('dmHome.message')}
          aria-label={t('dmHome.message')}
        >
          <MessageSquare size={13} />
        </button>
        <button
          onClick={() => openFingerprint(f.id, f.nick)}
          className="relative rounded-full border border-night-700 p-1.5 text-paper-500 transition-colors hover:border-lamp-500/60 hover:text-lamp-300"
          title={t('dmHome.fingerprint')}
          aria-label={t('dmHome.fingerprintOf', { name: f.nick })}
        >
          <Key size={13} />
          {keyFlagged[f.id] && (
            <span
              className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-stamp-500"
              aria-label={t('dmHome.keyChanged')}
            />
          )}
        </button>
        <button
          onClick={() => setUnfriendNick(f.nick)}
          className="rounded-full border border-night-700 p-1.5 text-paper-500 transition-colors hover:border-stamp-500/70 hover:text-stamp-400"
          title={t('dmHome.unfriendTitle')}
          aria-label={t('dmHome.unfriendOf', { name: f.nick })}
        >
          <X size={13} />
        </button>
        <button
          onClick={() => setBlockTarget({ id: f.id, nick: f.nick })}
          className="rounded-full border border-night-700 p-1.5 text-paper-500 transition-colors hover:border-stamp-500/70 hover:text-stamp-400"
          title={t('profile.blockOf', { name: f.nick })}
          aria-label={t('profile.blockOf', { name: f.nick })}
        >
          <Ban size={13} />
        </button>
        <button
          onClick={() => setReportTarget({ id: f.id, nick: f.nick })}
          className="rounded-full border border-night-700 p-1.5 text-paper-500 transition-colors hover:border-stamp-500/70 hover:text-stamp-400"
          title={t('profile.reportOf', { name: f.nick })}
          aria-label={t('profile.reportOf', { name: f.nick })}
        >
          <Flag size={13} />
        </button>
      </div>
    </div>
  );

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-5 p-3 sm:p-6">
        <div className="border-b border-night-700 pb-4">
          <h1 className="font-display text-2xl font-bold uppercase tracking-[0.1em] text-paper-50">
            {t('dmHome.title')}
          </h1>
          <p className="mt-1 text-xs text-paper-500">
            {t('dmHome.hint')}
          </p>
        </div>

        {flaggedPeers.length > 0 && (
          <div className="rounded border border-stamp-500/70 bg-night-950/70 p-3">
            <p className="text-sm font-semibold text-stamp-400">
              {t('dmHome.keyChangedBanner')}
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {flaggedPeers.map((p) => (
                <button
                  key={p.id}
                  onClick={() => openFingerprint(p.id, p.nick)}
                  className="btn-ghost !py-0.5 !text-xs hover:!border-stamp-500/70 hover:!text-stamp-400"
                >
                  {t('dmHome.verifyPeer', { name: p.nick })}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Discord araç çubuğu: solda görünümler, sağda EYLEM çipleri —
            iki eylem aynı çip dilini konuşur (tek düğme ailesi) */}
        <div className="friends-tabs flex flex-wrap items-center gap-1 border-b border-night-700 pb-2">
          <TabBtn active={tab === 'online'} onClick={() => setTab('online')} icon={<User size={14} />}>
            {t('dmHome.tabOnline')} {onlineFriends.length > 0 ? `— ${onlineFriends.length}` : ''}
          </TabBtn>
          <TabBtn active={tab === 'all'} onClick={() => setTab('all')} icon={<Users size={14} />}>
            {t('dmHome.tabAll')}
          </TabBtn>
          <TabBtn active={tab === 'pending'} onClick={() => setTab('pending')} icon={<Clock size={14} />} badge={pendingCount}>
            {t('dmHome.tabPending')}
          </TabBtn>
          <div className="flex-1" />
          <button
            type="button"
            onClick={() => setTab(tab === 'add' ? 'all' : 'add')}
            aria-pressed={tab === 'add'}
            className={`flex items-center gap-1.5 rounded border px-2 py-1.5 text-xs font-semibold uppercase tracking-[0.06em] transition-colors ${
              tab === 'add'
                ? 'border-lamp-500/70 bg-night-800 text-paper-50'
                : 'border-night-700 text-paper-300 hover:border-lamp-500/50 hover:text-lamp-300'
            }`}
          >
            <UserPlus size={14} />
            <span className="max-sm:sr-only">{t('dmHome.addFriend')}</span>
          </button>
          <button
            type="button"
            onClick={() => setNewGroup(true)}
            className="flex items-center gap-1.5 rounded border border-night-700 px-2 py-1.5 text-xs font-semibold uppercase tracking-[0.06em] text-paper-300 transition-colors hover:border-lamp-500/50 hover:text-lamp-300"
            title={t('dmHome.newGroupTitle')}
          >
            <Plus size={14} />
            <span className="max-sm:sr-only">{t('dmHome.newGroup')}</span>
          </button>
        </div>

        {tab === 'add' && (
          <section className="flex flex-col gap-2">
            <div className="flex gap-2">
              <input
                autoFocus
                value={nick}
                onChange={(e) => setNick(e.target.value)}
                onKeyDown={(e) => nick.trim() && e.key === 'Enter' && !e.nativeEvent.isComposing && void submit()}
                placeholder={t('dmHome.nickPlaceholder')}
                maxLength={24}
                className="input flex-1"
              />
              <button onClick={() => void submit()} disabled={busy || !nick.trim()} className="btn-lamp shrink-0">
                {t('dmHome.sendRequest')}
              </button>
            </div>
            {msg && <p className="text-sm text-lamp-300">{msg}</p>}
            {error && <p className="text-sm text-stamp-400">{error}</p>}
          </section>
        )}

        {tab === 'online' && (
          <section>
            {friends.length === 0 && emptyState}
            {friends.length > 0 && onlineFriends.length === 0 && (
              <p className="text-sm text-paper-500">{t('dmHome.emptyOnline')}</p>
            )}
            {onlineFriends.length > 0 && (
              <div className="overflow-hidden rounded-md border border-night-700/60 bg-night-900/40">
                {onlineFriends.map(friendRow)}
              </div>
            )}
          </section>
        )}

        {tab === 'all' && (
          <section>
            {friends.length === 0 && emptyState}
            {friends.length > 0 && (
              <div className="overflow-hidden rounded-md border border-night-700/60 bg-night-900/40">
                {[...friends]
                  .sort((a, b) => Number(!!online[b.id]) - Number(!!online[a.id]))
                  .map(friendRow)}
              </div>
            )}
          </section>
        )}

        {tab === 'pending' && (
          <section className="flex flex-col gap-4">
            <div>
              <h2 className="plate mb-2">{t('dmHome.incoming')}</h2>
              {incoming.length === 0 ? (
                <p className="text-sm text-paper-500">{t('dmHome.noIncoming')}</p>
              ) : (
                <div className="overflow-hidden rounded-md border border-night-700/60 bg-night-900/40">
                  {incoming.map((f) => (
                    <div
                      key={f.id}
                      className="flex items-center gap-3 border-b border-night-800/60 px-3 py-2 last:border-b-0 hover:bg-night-800/60"
                    >
                      <span className="relative shrink-0">{avatar(f.nick, f.id)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-paper-100">{f.nick}</span>
                        <span className="block text-[11px] text-paper-500">{t('dmHome.waiting')}</span>
                      </span>
                      <button
                        onClick={() => void acceptFriend(f.id)}
                        className="rounded-full border border-lamp-500/60 p-1.5 text-lamp-300 transition-colors hover:bg-lamp-500 hover:text-night-950"
                        title={t('dmHome.acceptTitle')}
                        aria-label={t('dmHome.accept')}
                      >
                        <Check size={14} />
                      </button>
                      <button
                        onClick={() => void declineFriend(f.id)}
                        className="rounded-full border border-night-700 p-1.5 text-paper-500 transition-colors hover:border-stamp-500/70 hover:bg-stamp-100 hover:text-stamp-400"
                        title={t('dmHome.declineTitle')}
                        aria-label={t('dmHome.decline')}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            {outgoing.length > 0 && (
              <div>
                <h2 className="plate mb-2">{t('dmHome.outgoing')}</h2>
                <div className="overflow-hidden rounded-md border border-night-700/60 bg-night-900/40">
                  {outgoing.map((f) => (
                    <div key={f.id} className="flex items-center gap-3 px-3 py-2">
                      <span className="relative shrink-0">{avatar(f.nick, f.id)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-paper-100">{f.nick}</span>
                        <span className="block text-[11px] text-paper-500">{t('dmHome.waiting')}</span>
                      </span>
                      <Clock size={13} className="text-paper-700" />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}
      </div>

      {newGroup && <NewGroupModal onClose={() => setNewGroup(false)} />}
      {fingerprint && (
        <KeyFingerprintModal
          peerId={fingerprint.id}
          peerNick={fingerprint.nick}
          peerPublicKeyB64={fingerprint.keyB64}
          verified={isVerified(fingerprint.id)}
          onVerified={() => setVerified(fingerprint.id, true)}
          onTrust={() => {
            // bant dışı karşılaştırma sonrası güven → kalıcı doğrulama işareti
            setVerified(fingerprint.id, true);
            setKeyFlagged((prev) => {
              if (!(fingerprint.id in prev)) return prev;
              const next = { ...prev };
              delete next[fingerprint.id];
              return next;
            });
          }}
          onClose={() => setFingerprint(null)}
        />
      )}
      {unfriendNick && (
        <ConfirmDialog
          title={t('dmHome.unfriendTitleModal')}
          message={t('dmHome.unfriendMessage', { name: unfriendNick })}
          danger
          confirmLabel={t('dmHome.unfriendConfirm')}
          onConfirm={() => {
            const f = friends.find((x) => x.nick === unfriendNick);
            if (f) void unfriend(f.id).catch(() => {});
          }}
          onCancel={() => setUnfriendNick(null)}
        />
      )}
      {blockTarget && (
        <ConfirmDialog
          title={t('profile.blockTitle')}
          message={t('profile.blockMessage', { name: blockTarget.nick })}
          danger
          confirmLabel={t('profile.blockConfirm')}
          onConfirm={() => {
            const target = blockTarget;
            setBlockTarget(null);
            void blockUser(target.id).catch(() => {});
          }}
          onCancel={() => setBlockTarget(null)}
        />
      )}
      {reportTarget && (
        <ReportModal
          userId={reportTarget.id}
          nick={reportTarget.nick}
          onClose={() => setReportTarget(null)}
        />
      )}
    </div>
  );
}
