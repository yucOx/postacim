import Modal from './Modal';
import { useT } from '../i18n/I18nProvider';

export function IdentityRecoveryApproval({ changedAt, onApprove, onReject }: {
  changedAt: string;
  onApprove: () => void;
  onReject: () => void;
}): React.ReactNode {
  const { t } = useT();
  return <Modal title={t('recoveryIdentity.title')} onClose={onReject}>
    <p className="mb-4 text-sm">{t('recoveryIdentity.prompt', { date: changedAt })}</p>
    <div className="flex justify-end gap-2">
      <button className="rounded border px-3 py-1" onClick={onReject}>{t('recoveryIdentity.reject')}</button>
      <button className="rounded bg-stamp-500 px-3 py-1 text-white" onClick={onApprove}>{t('recoveryIdentity.approve')}</button>
    </div>
  </Modal>;
}
