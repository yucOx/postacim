import { useEffect, useState } from 'react';
import { Ban, Crown, Key, MoreHorizontal, ShieldCheck, Star, UserPlus, X } from 'lucide-react';
import { useAppStore } from '../state/appStore';
import { useAuthStore } from '../state/authStore';
import { ensurePinned, isVerified, setVerified } from '../lib/keypins';
import ConfirmDialog from './ConfirmDialog';
import KeyFingerprintModal from './KeyFingerprintModal';
import UserCard from './UserCard';
import Modal from './Modal';
import { toast } from './Toast';
import Avatar from './Avatar';
import OnlineDot from './OnlineDot';
import { useT } from '../i18n/I18nProvider';

export default function MemberList() {
  const { t } = useT();
  const community = useAppStore((s) => s.communities.find((c) => c.id === s.activeCommunityId));
  const publicKeys = useAppStore((s) => s.publicKeys);
  const online = useAppStore((s) => s.online);
  const addMember = useAppStore((s) => s.addMember);
  const removeMember = useAppStore((s) => s.removeMember);
  const banMember = useAppStore((s) => s.banMember);
  const setRole = useAppStore((s) => s.setRole);
  const me = useAuthStore((s) => s.user);
  const [managingId, setManagingId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [nick, setNick] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // hooks stay above the early return — community can disappear mid-session
  const [pendingAct, setPendingAct] = useState<{ fn: () => Promise<void>; text: string; label: string } | null>(null);
  const [fingerprint, setFingerprint] = useState<{ id: string; nick: string; keyB64?: string } | null>(null);
  const [card, setCard] = useState<{ id: string; nick: string } | null>(null);
  const [keyFlagged, setKeyFlagged] = useState<Set<string>>(new Set());

  // TOFU sweep over member keys; bootstrap feeds publicKeys for every member
  useEffect(() => {
    if (!community) return;
    const flagged = new Set<string>();
    for (const m of community.members) {
      const pk = publicKeys[m.id];
      if (pk && ensurePinned(m.id, pk) === 'changed') flagged.add(m.id);
    }
    setKeyFlagged(flagged);
  }, [community, publicKeys]);

  if (!community) return <div className="w-56 shrink-0 border-l border-night-700 bg-night-900/50" />;

  const myRole = community.role;
  const isOwner = myRole === 'owner';
  const isStaff = isOwner || myRole === 'admin';
  const canManage = (m: (typeof community.members)[number]) =>
    isStaff && m.id !== me?.id && m.role !== 'owner' && (isOwner || m.role !== 'admin');
  const managing = community.members.find((m) => m.id === managingId && canManage(m));

  const submit = async (): Promise<void> => {
    if (busy || !nick.trim()) return; // Enter tuş tekrarı → davet iki kez gönderilmesin
    setBusy(true);
    setError(null);
    try {
      const invited = await addMember(community.id, nick.trim());
      // consent: üye eklenmedi, hedefe onay daveti gitti
      toast.success(t('members.inviteSent', { name: invited }));
      setAdding(false);
      setNick('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const runAct = async (fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('common.failed'));
    } finally {
      setPendingAct(null);
    }
  };
  const act = (fn: () => Promise<void>, label: string, text: string): void => {
    setManagingId(null);
    setPendingAct({ fn, label, text });
  };

  return (
    <div className="flex w-[min(18rem,calc(100vw-16px))] shrink-0 xl:w-64 flex-col border-l border-night-700 bg-night-900/50">
      <div className="plate flex h-14 shrink-0 items-center justify-between border-b border-night-700 px-4">
        {t('members.roster', { n: community.members.length })}
        {isStaff && (
          <button
            onClick={() => { setError(null); setNick(''); setAdding(true); }}
            className="ui-tool"
            title={t('members.addMember')}
            aria-label={t('members.addMember')}
          >
            <UserPlus size={17} />
          </button>
        )}
      </div>
      <div className="flex-1 overflow-y-auto p-2">
        {/* aktiflik: çevrimiçiler üstte (JS sort kararlı — aynı grupta mevcut sıra korunur) */}
        {[...community.members]
          .sort((a, b) => Number(!!online[b.id]) - Number(!!online[a.id]))
          .map((m) => {
          return (
            <div key={m.id} className="flex items-center gap-0.5 rounded-xl px-1 py-1 hover:bg-night-800 focus-within:bg-night-800">
              <button
                onClick={() => setCard({ id: m.id, nick: m.nick })}
                className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg text-left"
                title={t('members.memberCardTitle', { name: m.nick })}
                aria-label={t('members.memberCard', { name: m.nick })}
              >
                <span className="relative shrink-0">
                  <Avatar userId={m.id} label={m.nick} size={32} />
                  <OnlineDot online={!!online[m.id]} />
                </span>
                <span
                  className={`min-w-0 flex-1 truncate text-sm ${
                    m.id === me?.id ? 'text-paper-100' : online[m.id] ? 'text-paper-300' : 'text-paper-500'
                  }`}
                >
                  {m.nick}
                </span>
              </button>
              {isVerified(m.id) && !keyFlagged.has(m.id) && (
                // bant dışı doğrulanmış üye — kalkan rozeti
                <span className="shrink-0" title={t('members.verifiedBadge')}>
                  <ShieldCheck size={11} className="text-brass-400" aria-label={t('members.verifiedBadge')} />
                </span>
              )}
              {m.role === 'owner' && <Crown size={12} className="shrink-0 text-lamp-500" aria-label={t('members.roleOwner')} />}
              {m.role === 'admin' && <Star size={11} className="shrink-0 text-brass-400" aria-label={t('members.roleAdmin')} />}
              {m.id !== me?.id && (
                <button
                  onClick={() => setFingerprint({ id: m.id, nick: m.nick, keyB64: publicKeys[m.id] })}
                  className="relative ui-tool"
                  title={t('members.fingerprint')}
                  aria-label={t('members.fingerprintOf', { name: m.nick })}
                >
                  <Key size={15} />
                  {keyFlagged.has(m.id) && (
                    <span
                      className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-stamp-500"
                      aria-label={t('members.keyChanged')}
                    />
                  )}
                </button>
              )}
              {canManage(m) && (
                <button
                  className="ui-tool"
                  aria-haspopup="dialog"
                  aria-label={`${m.nick} · ${t('nav.settings')}`}
                  title={t('nav.settings')}
                  onClick={() => setManagingId(m.id)}
                >
                  <MoreHorizontal size={17} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {managing && (
        <Modal title={managing.nick} onClose={() => setManagingId(null)}>
          <div className="grid gap-2">
            {isOwner && (
              <button
                className="btn-ghost justify-start"
                onClick={() => {
                  const label = t(managing.role === 'member' ? 'members.makeAdmin' : 'members.removeAdmin');
                  act(() => setRole(community.id, managing.id, managing.role === 'member'), label, `${managing.nick} · ${label}`);
                }}
              >
                <Star size={16} />
                {t(managing.role === 'member' ? 'members.makeAdmin' : 'members.removeAdmin')}
              </button>
            )}
            <button
              className="btn-ghost justify-start"
              onClick={() => act(() => removeMember(community.id, managing.id), t('members.kick'), t('members.kickConfirm', { name: managing.nick }))}
            >
              <X size={16} /> {t('members.kick')}
            </button>
            <button
              className="btn-ghost justify-start text-stamp-400"
              onClick={() => act(() => banMember(community.id, managing.id), t('members.kickBan'), t('members.kickBanConfirm', { name: managing.nick }))}
            >
              <Ban size={16} /> {t('members.kickBan')}
            </button>
          </div>
        </Modal>
      )}

      {adding && (
        <Modal title={t('members.addTitle')} onClose={() => setAdding(false)}>
          <div className="flex flex-col gap-3">
            <input
              autoFocus
              value={nick}
              onChange={(e) => setNick(e.target.value)}
              onKeyDown={(e) => nick.trim() && e.key === 'Enter' && !e.nativeEvent.isComposing && void submit()}
              aria-label={t('members.nickPlaceholder')}
              placeholder={t('members.nickPlaceholder')}
              maxLength={24}
              className="input"
            />
            <p className="text-xs text-paper-500">
              {t('members.addHint')}
            </p>
            {error && <p role="alert" className="text-sm text-stamp-400">{error}</p>}
            <button onClick={() => void submit()} disabled={busy || !nick.trim()} className="btn-lamp">
              {busy ? t('members.adding') : t('members.add')}
            </button>
          </div>
        </Modal>
      )}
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
              if (!prev.has(fingerprint.id)) return prev;
              const next = new Set(prev);
              next.delete(fingerprint.id);
              return next;
            });
          }}
          onClose={() => setFingerprint(null)}
        />
      )}
      {pendingAct && (
        <ConfirmDialog
          title={t('members.confirmTitle')}
          message={pendingAct.text}
          danger
          confirmLabel={pendingAct.label}
          onConfirm={() => void runAct(pendingAct.fn)}
          onCancel={() => setPendingAct(null)}
        />
      )}
      {card && <UserCard userId={card.id} nick={card.nick} onClose={() => setCard(null)} />}
    </div>
  );
}
