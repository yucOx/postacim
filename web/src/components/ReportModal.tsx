import { useState } from 'react';
import { Flag } from 'lucide-react';
import Modal from './Modal';
import { useAppStore } from '../state/appStore';
import { useT } from '../i18n/I18nProvider';

export type ReportReason = 'spam' | 'harassment' | 'impersonation' | 'other';

/** "Rapor et" mini modalı — sabit neden seçici. Zero-knowledge: rapor
 *  yalnız metadata taşır (kim, kimi, neden, zaman); mesaj içeriği E2EE
 *  olduğundan zaten sunucuya hiç gitmemiştir, bu formda da gidmez. */
export default function ReportModal({
  userId,
  nick,
  onClose,
}: {
  userId: string;
  nick: string;
  onClose: () => void;
}): React.ReactNode {
  const { t } = useT();
  const reportUser = useAppStore((s) => s.reportUser);
  const [reason, setReason] = useState<ReportReason>('spam');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await reportUser(userId, reason);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('profile.reportFail'));
      setBusy(false);
    }
  };

  const options: { key: ReportReason; label: string }[] = [
    { key: 'spam', label: t('profile.reportSpam') },
    { key: 'harassment', label: t('profile.reportHarassment') },
    { key: 'impersonation', label: t('profile.reportImpersonation') },
    { key: 'other', label: t('profile.reportOther') },
  ];

  return (
    <Modal title={t('profile.reportTitle')} onClose={onClose}>
      <div className="flex w-72 flex-col gap-3">
        <p className="text-[11px] text-paper-500">{t('profile.reportIntro', { name: nick })}</p>
        <div className="flex flex-col gap-1">
          {options.map((o) => (
            <label
              key={o.key}
              className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm text-paper-300 transition-colors hover:bg-night-800"
            >
              <input
                type="radio"
                name={`report-reason-${userId}`}
                checked={reason === o.key}
                onChange={() => setReason(o.key)}
                className="accent-lamp-500"
              />
              {o.label}
            </label>
          ))}
        </div>
        {error && <p className="text-sm text-stamp-400">{error}</p>}
        <button onClick={() => void submit()} disabled={busy} className="btn-stamp">
          <Flag size={13} className="inline" />
          {busy ? '…' : t('profile.reportSubmit')}
        </button>
      </div>
    </Modal>
  );
}
