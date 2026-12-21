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
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    if (busy || !reason) return;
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
      <div className="flex w-full min-w-0 flex-col gap-3 [overflow-wrap:anywhere]">
        <p className="text-sm leading-relaxed text-paper-300">{t('profile.reportIntro', { name: nick })}</p>
        <fieldset disabled={busy} aria-label={t('profile.reportTitle')} className="flex min-w-0 flex-col gap-1.5">
          {options.map((o) => (
            <label
              key={o.key}
              className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-night-700 px-3 py-2 text-sm text-paper-200 transition-colors hover:bg-night-800 has-checked:border-lamp-500 has-checked:bg-lamp-100 has-checked:text-lamp-300"
            >
              <input
                type="radio"
                name={`report-reason-${userId}`}
                checked={reason === o.key}
                onChange={() => setReason(o.key)}
                className="size-4 shrink-0 accent-lamp-500"
              />
              {o.label}
            </label>
          ))}
        </fieldset>
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <button onClick={() => void submit()} disabled={busy || !reason} aria-busy={busy} className="btn-stamp min-h-11 disabled:opacity-50">
          <Flag size={13} className="inline" />
          {busy ? t('confirm.busy') : t('profile.reportSubmit')}
        </button>
      </div>
    </Modal>
  );
}
