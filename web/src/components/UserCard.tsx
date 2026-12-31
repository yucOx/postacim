import FriendAliasEditor from './FriendAliasEditor';
import { ProfileDetails } from './ProfileDetails';
import { useMemo, useState } from 'react';
import { Ban, Crown, Flag, Key, MessageCircle, Star, UserPlus, X } from 'lucide-react';
import { useAppStore } from '../state/appStore';
import { useAuthStore } from '../state/authStore';
import { isVerified, setVerified } from '../lib/keypins';
import Avatar from './Avatar';
import ConfirmDialog from './ConfirmDialog';
import KeyFingerprintModal from './KeyFingerprintModal';
import Modal from './Modal';
import ReportModal from './ReportModal';
import { useT } from '../i18n/I18nProvider';

/** Discord-style user popout: click an avatar/nick in chat to see who it is —
 *  big avatar, role in the active community, key fingerprint, quick DM,
 *  friend request, block/report. */
export default function UserCard({ userId, nick, onClose }: { userId: string; nick: string; onClose: () => void }): React.ReactNode {
  const { t } = useT();
  const me = useAuthStore((s) => s.user);
  const publicKey = useAppStore((s) => s.publicKeys[userId]);
  const online = useAppStore((s) => !!s.online[userId]);
  // selector'da filter/map YENİ dizi üretir — zustand v5 + useSyncExternalStore
  // getSnapshot önbelleği her seferinde ıska → sonsuz re-render → React #185
  // → tüm uygulama siyah ekran (kullanıcı raporu). useMemo ile türet:
  const communities = useAppStore((s) => s.communities);
  const commonCommunities = useMemo(
    () => communities.filter((c) => c.members.some((m) => m.id === userId)).map((c) => c.name),
    [communities, userId],
  );
  const role = useAppStore(
    (s) => s.communities.find((c) => c.id === s.activeCommunityId)?.members.find((m) => m.id === userId)?.role ?? null,
  );
  const isFriend = useAppStore((s) => s.friends.some((f) => f.id === userId));
  const hasOutgoing = useAppStore((s) => s.friendOutgoing.some((f) => f.id === userId));
  const isBlocked = useAppStore((s) => s.blocks.some((b) => b.id === userId));
  const openDm = useAppStore((s) => s.openDm);
  const sendFriendRequestById = useAppStore((s) => s.sendFriendRequestById);
  const blockUser = useAppStore((s) => s.blockUser);
  const unblockUser = useAppStore((s) => s.unblockUser);
  const [fingerprint, setFingerprint] = useState(false);
  const [sent, setSent] = useState(false);
  const [friendBusy, setFriendBusy] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [actBusy, setActBusy] = useState(false);
  const [actionError, setActionError] = useState(false);
  const [avatarZoom, setAvatarZoom] = useState(false);
  const isMe = userId === me?.id;
  // istek bu modaldan gittiyse buton "gönderildi"ye döner (bootstrap'ten
  // gelen outgoing de aynı durumu yakalar — hangisi önce gelirse)
  const requestPending = hasOutgoing || sent;

  const onAddFriend = async (): Promise<void> => {
    setActionError(false);
    setFriendBusy(true);
    try {
      await sendFriendRequestById(userId);
      setSent(true);
    } catch {
      setActionError(true);
    } finally {
      setFriendBusy(false);
    }
  };

  const onMessage = async (): Promise<void> => {
    setActionError(false);
    setFriendBusy(true);
    try {
      await openDm(userId);
      onClose();
    } catch {
      setActionError(true);
    } finally {
      setFriendBusy(false);
    }
  };

  const onBlock = async (): Promise<void> => {
    setActionError(false);
    setActBusy(true);
    try {
      await blockUser(userId);
    } catch {
      setActionError(true);
    } finally {
      setConfirmBlock(false);
      setActBusy(false);
    }
  };

  const onUnblock = async (): Promise<void> => {
    setActionError(false);
    setActBusy(true);
    try {
      await unblockUser(userId);
    } catch {
      setActionError(true);
    } finally {
      setActBusy(false);
    }
  };

  return (
    <>
      <Modal title={t('userCard.title')} onClose={onClose}>
        <div className="mb-3 flex flex-col items-center gap-1.5 rounded-2xl border border-night-700 bg-night-800 p-4">
          {!isBlocked && <ProfileDetails key={userId} id={userId} />}
          <button
            type="button"
            className="cursor-zoom-in rounded-[30%] focus-visible:outline focus-visible:outline-2 focus-visible:outline-lamp-400"
            onClick={() => setAvatarZoom(true)}
            aria-label={`${nick} profil fotoğrafını büyüt`}
            title="Profil fotoğrafını büyüt"
          >
            <Avatar userId={userId} label={nick} size={64} className="!border-2" />
          </button>
          <span className="mt-1 flex max-w-full flex-wrap items-center justify-center gap-1.5 text-lg font-semibold text-paper-50 [overflow-wrap:anywhere]">
            {nick}
            {isBlocked && (
              <span className="rounded bg-stamp-100 px-1.5 py-0.5 font-display text-[9px] font-semibold uppercase tracking-[0.14em] text-stamp-400">
                {t('profile.blockedTag')}
              </span>
            )}
          </span>
          <span className={`flex items-center gap-1 text-[11px] ${online ? 'text-lamp-300' : 'text-paper-500'}`}>
            <span className={`size-2 rounded-full ${online ? 'bg-lamp-400' : 'bg-paper-600'}`} aria-hidden />
            {online ? 'çevrimiçi' : 'çevrimdışı'}
          </span>
          {commonCommunities.length > 0 && (
            <span className="max-w-full truncate text-[11px] text-paper-500" title={commonCommunities.join(', ')}>
              ortak topluluklar · {commonCommunities.slice(0, 3).join(' · ')}{commonCommunities.length > 3 ? ` +${commonCommunities.length - 3}` : ''}
            </span>
          )}
          {role && (
            <span className="flex items-center gap-1 text-xs text-paper-500">
              {role === 'owner' && <Crown size={11} className="text-lamp-500" aria-hidden />}
              {role === 'admin' && <Star size={10} className="text-brass-400" aria-hidden />}
              {role === 'owner' ? t('userCard.roleOwner') : role === 'admin' ? t('userCard.roleAdmin') : t('userCard.roleMember')}
            </span>
          )}
        </div>
        {!isMe && !isBlocked && isFriend && <FriendAliasEditor friendId={userId} />}
        <div className="flex flex-wrap gap-2">
          <button onClick={() => setFingerprint(true)} className="btn-ghost min-h-11 flex-1 basis-28">
            <Key size={16} className="shrink-0" />
            {t('userCard.fingerprint')}
          </button>
          {!isMe && !isBlocked && isFriend && (
            <button
              onClick={() => void onMessage()}
              disabled={friendBusy}
              className="btn-lamp min-h-11 flex-1 basis-28"
              title={t('userCard.openDm')}
            >
              <MessageCircle size={16} className="shrink-0" />
              {t('userCard.message')}
            </button>
          )}
          {!isMe && !isBlocked && !isFriend && !requestPending && (
            <button
              onClick={() => void onAddFriend()}
              disabled={friendBusy}
              className="btn-lamp min-h-11 flex-1 basis-28"
              title={t('userCard.addFriendTitle')}
            >
              <UserPlus size={16} className="shrink-0" />
              {t('userCard.addFriend')}
            </button>
          )}
          {!isMe && !isBlocked && !isFriend && requestPending && (
            <button disabled className="btn-ghost min-h-11 flex-1 basis-28 opacity-60" title={t('userCard.requestPendingTitle')}>
              <UserPlus size={16} className="shrink-0" />
              {t('userCard.requestPending')}
            </button>
          )}
        </div>
        {!isMe && (
          <div className="mt-3 flex flex-wrap gap-2 border-t border-night-700 pt-3">
            {isBlocked ? (
              <button
                onClick={() => void onUnblock()}
                disabled={actBusy}
                className="btn-ghost min-h-11 flex-1 basis-28 hover:!border-lamp-500/70 hover:!text-lamp-300"
                title={t('profile.unblockOf', { name: nick })}
              >
                <X size={16} className="shrink-0" />
                {t('profile.unblockAction')}
              </button>
            ) : (
              <button
                onClick={() => setConfirmBlock(true)}
                disabled={actBusy}
                className="btn-ghost min-h-11 flex-1 basis-28 hover:!border-stamp-500/70 hover:!text-stamp-400"
                title={t('profile.blockOf', { name: nick })}
              >
                <Ban size={16} className="shrink-0" />
                {t('profile.blockAction')}
              </button>
            )}
            <button
              onClick={() => setReporting(true)}
              className="btn-ghost min-h-11 flex-1 basis-28 hover:!border-stamp-500/70 hover:!text-stamp-400"
              title={t('profile.reportOf', { name: nick })}
            >
              <Flag size={16} className="shrink-0" />
              {t('profile.reportAction')}
            </button>
          </div>
        )}
        {actionError && <p role="alert" className="mt-2 text-sm text-red-300">{t('common.failed')}</p>}
        {isMe && <p className="mt-2 text-center text-xs text-paper-400">{t('userCard.isYou')}</p>}
      </Modal>
      {avatarZoom && (
        <Modal title={nick} onClose={() => setAvatarZoom(false)}>
          <div className="flex items-center justify-center p-2">
            <Avatar userId={userId} label={nick} size={320} className="!rounded-2xl !border-2" />
          </div>
        </Modal>
      )}
      {fingerprint && (
        <KeyFingerprintModal
          peerId={userId}
          peerNick={nick}
          peerPublicKeyB64={publicKey}
          verified={isVerified(userId)}
          onVerified={() => setVerified(userId, true)}
          onTrust={() => {
            // karşılaştırmadan kabul: yeni anahtar kullanılır ama doğrulanmış sayılmaz
            setVerified(userId, false);
          }}
          onClose={() => setFingerprint(false)}
        />
      )}
      {reporting && <ReportModal userId={userId} nick={nick} onClose={() => setReporting(false)} />}
      {confirmBlock && (
        <ConfirmDialog
          title={t('profile.blockTitle')}
          message={t('profile.blockMessage', { name: nick })}
          danger
          confirmLabel={t('profile.blockConfirm')}
          onConfirm={() => void onBlock()}
          onCancel={() => setConfirmBlock(false)}
        />
      )}
    </>
  );
}
