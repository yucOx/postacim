import { useState } from 'react';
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
  const isMe = userId === me?.id;
  // istek bu modaldan gittiyse buton "gönderildi"ye döner (bootstrap'ten
  // gelen outgoing de aynı durumu yakalar — hangisi önce gelirse)
  const requestPending = hasOutgoing || sent;

  const onAddFriend = async (): Promise<void> => {
    setFriendBusy(true);
    try {
      await sendFriendRequestById(userId);
      setSent(true);
    } catch {
      // hata toast'u api katmanında; burada sessiz kal
    } finally {
      setFriendBusy(false);
    }
  };

  const onBlock = async (): Promise<void> => {
    setActBusy(true);
    try {
      await blockUser(userId);
      setConfirmBlock(false);
    } catch {
      // hata toast'u api katmanında
    } finally {
      setActBusy(false);
    }
  };

  const onUnblock = async (): Promise<void> => {
    setActBusy(true);
    try {
      await unblockUser(userId);
    } catch {
      // hata toast'u api katmanında
    } finally {
      setActBusy(false);
    }
  };

  return (
    <>
      <Modal title={t('userCard.title')} onClose={onClose}>
        <div className="flex flex-col items-center gap-1 pb-3">
          <Avatar userId={userId} label={nick} size={64} className="!border-2" />
          <span className="mt-1 flex items-center gap-1.5 font-display text-base font-semibold text-paper-50">
            {nick}
            {isBlocked && (
              <span className="rounded bg-stamp-100 px-1.5 py-0.5 font-display text-[9px] font-semibold uppercase tracking-[0.14em] text-stamp-400">
                {t('profile.blockedTag')}
              </span>
            )}
          </span>
          {role && (
            <span className="flex items-center gap-1 text-xs text-paper-500">
              {role === 'owner' && <Crown size={11} className="text-lamp-500" aria-hidden />}
              {role === 'admin' && <Star size={10} className="text-brass-400" aria-hidden />}
              {role === 'owner' ? t('userCard.roleOwner') : role === 'admin' ? t('userCard.roleAdmin') : t('userCard.roleMember')}
            </span>
          )}
        </div>
        <div className="flex gap-2">
          <button onClick={() => setFingerprint(true)} className="btn-ghost flex-1">
            <Key size={13} />
            {t('userCard.fingerprint')}
          </button>
          {!isMe && !isBlocked && isFriend && (
            <button
              onClick={() => void openDm(userId).finally(onClose)}
              className="btn-lamp flex-1"
              title={t('userCard.openDm')}
            >
              <MessageCircle size={13} />
              {t('userCard.message')}
            </button>
          )}
          {!isMe && !isBlocked && !isFriend && !requestPending && (
            <button
              onClick={() => void onAddFriend()}
              disabled={friendBusy}
              className="btn-lamp flex-1"
              title={t('userCard.addFriendTitle')}
            >
              <UserPlus size={13} />
              {t('userCard.addFriend')}
            </button>
          )}
          {!isMe && !isBlocked && !isFriend && requestPending && (
            <button disabled className="btn-ghost flex-1 opacity-60" title={t('userCard.requestPendingTitle')}>
              <UserPlus size={13} />
              {t('userCard.requestPending')}
            </button>
          )}
        </div>
        {!isMe && (
          <div className="mt-2 flex gap-2">
            {isBlocked ? (
              <button
                onClick={() => void onUnblock()}
                disabled={actBusy}
                className="btn-ghost flex-1 hover:!border-lamp-500/70 hover:!text-lamp-300"
                title={t('profile.unblockOf', { name: nick })}
              >
                <X size={13} />
                {t('profile.unblockAction')}
              </button>
            ) : (
              <button
                onClick={() => setConfirmBlock(true)}
                disabled={actBusy}
                className="btn-ghost flex-1 hover:!border-stamp-500/70 hover:!text-stamp-400"
                title={t('profile.blockOf', { name: nick })}
              >
                <Ban size={13} />
                {t('profile.blockAction')}
              </button>
            )}
            <button
              onClick={() => setReporting(true)}
              className="btn-ghost flex-1 hover:!border-stamp-500/70 hover:!text-stamp-400"
              title={t('profile.reportOf', { name: nick })}
            >
              <Flag size={13} />
              {t('profile.reportAction')}
            </button>
          </div>
        )}
        {isMe && <p className="mt-2 text-center text-xs text-paper-700">{t('userCard.isYou')}</p>}
      </Modal>
      {fingerprint && (
        <KeyFingerprintModal
          peerId={userId}
          peerNick={nick}
          peerPublicKeyB64={publicKey}
          verified={isVerified(userId)}
          onVerified={() => setVerified(userId, true)}
          onTrust={() => {
            // bant dışı karşılaştırma sonrası güven → kalıcı doğrulama işareti
            setVerified(userId, true);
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
