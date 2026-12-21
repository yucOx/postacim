import { useEffect, useState } from 'react';
import { useAuthStore } from '../state/authStore';
import { b64 } from '../crypto/bytes';
import { safetyNumber } from '../lib/safety';
import { useT } from '../i18n/I18nProvider';
import Modal from './Modal';

export default function SafetyModal({
  peerId,
  peerNick,
  onClose,
}: {
  peerId: string;
  peerNick: string;
  onClose: () => void;
}): React.ReactNode {
  const { t } = useT();
  const publicKey = useAuthStore((s) => s.publicKey);
  const [digits, setDigits] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDigits(null);
    setError(null);
    if (!publicKey) {
      setError(t('safety.noKey'));
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const res = await fetch(`/api/users/${peerId}/pubkey`, { credentials: 'same-origin' });
        if (!res.ok) {
          if (alive) setError(t('safety.pubkeyFail'));
          return;
        }
        const { public_key } = (await res.json()) as { public_key: string };
        const n = await safetyNumber(b64(publicKey), public_key);
        if (alive) setDigits(n);
      } catch {
        if (alive) setError(t('safety.computeFail'));
      }
    })();
    return () => {
      alive = false;
    };
  }, [peerId, publicKey, t]);

  return (
    <Modal title={t('safety.title')} onClose={onClose}>
      <div className="flex w-full min-w-0 flex-col gap-3 [overflow-wrap:anywhere]">
        <p className="text-sm leading-relaxed text-paper-300">{t('safety.intro', { nick: peerNick })}</p>
        {digits ? (
          <div role="status" dir="ltr" className="select-all rounded-xl border border-brass-700/40 bg-night-950 px-3 py-3 text-center font-mono text-lg leading-relaxed font-semibold tracking-[0.08em] text-lamp-300 [overflow-wrap:normal]">
            {digits}
          </div>
        ) : error ? (
          <p role="alert" className="text-sm text-red-300">{error}</p>
        ) : (
          <p role="status" className="text-sm text-paper-400">{t('safety.loading')}</p>
        )}
        <p className="text-sm leading-relaxed text-paper-300">
          {t('safety.hint')}
        </p>
        <span className="sealed-band self-start">{t('safety.sealedBand')}</span>
      </div>
    </Modal>
  );
}
