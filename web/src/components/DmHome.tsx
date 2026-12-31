import FriendAliasEditor from './FriendAliasEditor';
import { useFriendAliases } from '../state/friendAliases';
import { useEffect, useState } from 'react';
import { Ban, Check, Clock, Flag, Key, MessageSquare, MoreHorizontal, Search, ShieldCheck, UserPlus, Users, X } from 'lucide-react';
import { useAppStore } from '../state/appStore';
import { ensurePinned, isVerified, setVerified } from '../lib/keypins';
import ConfirmDialog from './ConfirmDialog';
import KeyFingerprintModal from './KeyFingerprintModal';
import Modal from './Modal';
import Avatar from './Avatar';
import OnlineDot from './OnlineDot';
import ReportModal from './ReportModal';
import { toast } from './Toast';
import { PigeonMark } from './Brand';
import { HOW_IT_WORKS_ROUTE } from '../router';
import { useT } from '../i18n/I18nProvider';

function NewGroupModal({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const aliases = useFriendAliases();
  const friends = useAppStore((s) => s.friends);
  const createGroupDm = useAppStore((s) => s.createGroupDm);
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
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
          aria-label={t('dmHome.groupNamePlaceholder')}
          placeholder={t('dmHome.groupNamePlaceholder')}
          maxLength={64}
          className="input"
        />
        <FriendSearch value={query} onChange={setQuery} />
        <div className="max-h-56 overflow-y-auto">
          {friends.length === 0 && <p className="text-sm text-paper-500">{t('dmHome.noFriendsAlt')}</p>}
          {friends.length > 0 && !friends.some(f => matches(f.nick, query) || matches(aliases.get(f.id) ?? '', query)) && <p className="p-3 text-sm text-paper-400">{t('chat.searchNone')}</p>}
          {friends.filter(f => matches(f.nick, query) || matches(aliases.get(f.id) ?? '', query)).map((f) => (
            <label key={f.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl px-2 py-1 hover:bg-night-800">
              <input type="checkbox" checked={picked.has(f.id)} onChange={() => toggle(f.id)} className="size-4 accent-lamp-500" />
              <span className="truncate text-sm text-paper-300">{aliases.has(f.id) ? `${aliases.get(f.id)} · @${f.nick}` : f.nick}</span>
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

const matches = (name: string, query: string) =>
  name.toLowerCase().includes(query.trim().toLowerCase());

function FriendSearch({ value, onChange }: { value: string; onChange: (q: string) => void }) {
  const { t } = useT();
  return (
    <label className="relative block">
      <Search size={17} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-paper-400" />
      <input type="search" className="input h-11 !pl-10" value={value}
        placeholder={t('dmHome.find')} aria-label={t('dmHome.find')}
        onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

type HomeTab = 'online' | 'all' | 'pending';

export default function DmHome() {
  const { t } = useT();
  const aliases = useFriendAliases();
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
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [actions, setActions] = useState<(typeof friends)[number] | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const showAdd = () => {
    setMsg(null);
    setError(null);
    setAdding(true);
  };
  const run = async (id: string, fn: () => Promise<unknown>) => {
    if (working) return;
    setWorking(id);
    try {
      await fn();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setWorking(null);
    }
  };
  const [nick, setNick] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newGroup, setNewGroup] = useState(false);
  const [unfriendTarget, setUnfriendTarget] = useState<(typeof friends)[number] | null>(null);
  // engelleme/raporlama hedefleri — satır eylemlerinden beslenir
  const [blockTarget, setBlockTarget] = useState<{ id: string; nick: string } | null>(null);
  const [reportTarget, setReportTarget] = useState<{ id: string; nick: string } | null>(null);
  // TOFU key pinning: peer keys fetched for plain DMs kept after unfriend
  const [fetchedPeerKeys, setFetchedPeerKeys] = useState<Record<string, string>>({});
  const [keyFlagged, setKeyFlagged] = useState<Record<string, boolean>>({});
  const [fingerprint, setFingerprint] = useState<{ id: string; nick: string; keyB64?: string } | null>(null);

  const onlineFriends = friends.filter((f) => online[f.id]);
  const visible = (tab === 'online' ? onlineFriends : friends)
    .filter(f => matches(f.nick, query) || matches(aliases.get(f.id) ?? '', query))
    .sort((a, b) => Number(!!online[b.id]) - Number(!!online[a.id]) || (aliases.get(a.id) ?? a.nick).localeCompare(aliases.get(b.id) ?? b.nick));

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

  const avatar = (label: string, id: string): React.ReactNode => <Avatar userId={id} label={label} size={40} />;

  // boş durum — liste boşken dev alanı dolduran merkezî kompozisyon:
  // ne burada olacak, neden değerli, tek dokunuşla ilk adım
  const emptyState = (
    <div className="flex flex-col items-center gap-3 py-12 text-center">
      <PigeonMark size={56} className="text-lamp-500" />
      <p className="font-display text-xl font-bold uppercase tracking-[0.1em] text-paper-100">
        {t('dmHome.noFriends')}
      </p>
      <p className="max-w-sm text-sm text-paper-400">{t('dmHome.noFriendsHint')}</p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <button type="button" onClick={showAdd} className="btn-lamp">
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
    <div key={f.id} className="friend-row">
      <button className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left" disabled={!!working}
        onClick={() => void run(f.id, () => openDm(f.id))}>
        <span className="relative shrink-0">{avatar(f.nick, f.id)}<OnlineDot online={!!online[f.id]} /></span>
        <span className="min-w-0">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-[15px] font-semibold text-paper-50">{aliases.get(f.id) ?? f.nick}</span>
            {isVerified(f.id) && !keyFlagged[f.id] && <ShieldCheck size={15} aria-label={t('dm.verifiedBadge')} className="text-verify-400" />}
          </span>
          <span className="block truncate text-xs text-paper-400">{aliases.has(f.id) && `@${f.nick} · `}{t(online[f.id] ? 'presence.online' : 'presence.offline')}</span>
        </span>
      </button>
      {keyFlagged[f.id] && (
        <button className="ui-tool !text-stamp-400" onClick={() => openFingerprint(f.id, f.nick)}
          title={t('dmHome.keyChanged')} aria-label={t('dmHome.fingerprintOf', { name: f.nick })}><Key size={18} /></button>
      )}
      <button className="ui-tool" disabled={!!working} onClick={() => void run(f.id, () => openDm(f.id))}
        aria-label={t('dmHome.messageTo', { name: f.nick })} title={t('dmHome.message')}>
        <MessageSquare size={18} />
      </button>
      <button className="ui-tool" onClick={() => setActions(f)} aria-haspopup="dialog"
        aria-label={t('dmHome.options', { name: f.nick })} title={t('dmHome.options', { name: f.nick })}>
        <MoreHorizontal size={19} />
      </button>
    </div>
  );

  return (
    <div className="friends-home flex min-h-0 flex-1 flex-col">
      <div className="friends-header">
        <h1 className="flex items-center gap-2 font-semibold text-paper-50"><Users size={20} />{t('dmHome.title')}</h1>
        <div className="friends-tabs" role="group" aria-label={t('dmHome.title')}>
          <button aria-pressed={tab === 'all'} onClick={() => setTab('all')}>{t('dmHome.tabAll')}</button>
          <button aria-pressed={tab === 'online'} onClick={() => setTab('online')}>
            {t('dmHome.tabOnline')} <span>{onlineFriends.length}</span>
          </button>
          <button aria-pressed={tab === 'pending'} onClick={() => setTab('pending')}>
            {t('dmHome.tabPending')}{incoming.length > 0 && <span className="request-count">{incoming.length}</span>}
          </button>
        </div>
        <div className="friends-create">
          {friends.length > 0 && (
            <button type="button" className="ui-tool" onClick={() => setNewGroup(true)}
              title={t('dmHome.newGroupTitle')} aria-label={t('dmHome.newGroup')}>
              <Users size={17} /><span>{t('dmHome.newGroup')}</span>
            </button>
          )}
          <button className="btn-lamp" onClick={showAdd}><UserPlus size={16} />{t('dmHome.addFriend')}</button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-5xl flex-col gap-4 p-3 sm:p-6">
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

          {tab !== 'pending' && (friends.length === 0 ? emptyState : (
            <>
              <FriendSearch value={query} onChange={setQuery} />
              <section>
                <h2 className="mb-2 flex items-center gap-2 px-2 text-sm font-medium text-paper-300">
                  {t(tab === 'online' ? 'dmHome.tabOnline' : 'dmHome.friends')}
                  <span className="text-xs tabular-nums text-paper-400">{visible.length}</span>
                </h2>
                {visible.map(friendRow)}
                {!visible.length && (
                  <div role="status" className="flex flex-col items-center gap-4 py-10 text-sm text-paper-400">
                    {query.trim() ? t('chat.searchNone') : t('dmHome.emptyOnline')}
                    <button className="btn-ghost" onClick={() => { setTab('all'); setQuery(''); }}>{t('dmHome.tabAll')}</button>
                  </div>
                )}
              </section>
            </>
          ))}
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
                          disabled={!!working}
                          onClick={() => void run(f.id, () => acceptFriend(f.id))}
                          className="ui-tool rounded-full border border-lamp-500/60 p-1.5 text-lamp-300 transition-colors hover:bg-lamp-500 hover:text-night-950"
                          title={t('dmHome.acceptTitle')}
                          aria-label={t('dmHome.accept')}
                        >
                          <Check size={14} />
                        </button>
                        <button
                          disabled={!!working}
                          onClick={() => void run(f.id, () => declineFriend(f.id))}
                          className="ui-tool rounded-full border border-night-700 p-1.5 text-paper-500 transition-colors hover:border-stamp-500/70 hover:bg-stamp-100 hover:text-stamp-400"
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

      </div>
      {adding && (
        <Modal title={t('dmHome.addFriend')} onClose={() => setAdding(false)}>
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (nick.trim()) void submit(); }}>
            <p className="text-sm text-paper-300">{t('dmHome.noFriendsHint')}</p>
            <input autoFocus value={nick} disabled={busy} onChange={(e) => setNick(e.target.value)}
              placeholder={t('dmHome.nickPlaceholder')} aria-label={t('dmHome.nickPlaceholder')} maxLength={24} className="input" />
            <button disabled={busy || !nick.trim()} className="btn-lamp">{t('dmHome.sendRequest')}</button>
            {msg && <p role="status" className="text-sm text-verify-400">{msg}</p>}
            {error && <p role="alert" className="text-sm text-stamp-400">{error}</p>}
          </form>
        </Modal>
      )}
      {actions && (
        <Modal title={actions.nick} onClose={() => setActions(null)}>
          <FriendAliasEditor friendId={actions.id} />
          <div className="friend-options">
            <button onClick={() => { setActions(null); openFingerprint(actions.id, actions.nick); }}>
              <Key size={16} />{t('dmHome.fingerprint')}
            </button>
            <button onClick={() => { setActions(null); setReportTarget(actions); }}>
              <Flag size={16} />{t('profile.reportOf', { name: actions.nick })}
            </button>
            <button onClick={() => { setActions(null); setUnfriendTarget(actions); }}>
              <X size={16} />{t('dmHome.unfriendTitle')}
            </button>
            <button onClick={() => { setActions(null); setBlockTarget(actions); }}>
              <Ban size={16} />{t('profile.blockOf', { name: actions.nick })}
            </button>
          </div>
        </Modal>
      )}
      {newGroup && <NewGroupModal onClose={() => setNewGroup(false)} />}
      {fingerprint && (
        <KeyFingerprintModal
          peerId={fingerprint.id}
          peerNick={fingerprint.nick}
          peerPublicKeyB64={fingerprint.keyB64}
          verified={isVerified(fingerprint.id)}
          onVerified={() => setVerified(fingerprint.id, true)}
          onTrust={() => {
            // karşılaştırmadan kabul: yeni anahtar kullanılır ama doğrulanmış sayılmaz
            setVerified(fingerprint.id, false);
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
      {unfriendTarget && (
        <ConfirmDialog
          title={t('dmHome.unfriendTitleModal')}
          message={t('dmHome.unfriendMessage', { name: unfriendTarget.nick })}
          danger
          confirmLabel={t('dmHome.unfriendConfirm')}
          onConfirm={() => {
            setUnfriendTarget(null);
            void run(unfriendTarget.id, () => unfriend(unfriendTarget.id));
          }}
          onCancel={() => setUnfriendTarget(null)}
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
            void run(target.id, () => blockUser(target.id));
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
