import { useEffect, useState, type ReactNode } from 'react';
import { useAuthStore } from '../state/authStore';
import { unb64 } from '../crypto/bytes';
import { fingerprintPair, shortFingerprint } from '../crypto/fingerprint';
import { sasEmojiPair } from '../lib/sas';
import { getSignKeys } from '../lib/signkeys';
import { ensurePinned, pinKey, type PinStatus } from '../lib/keypins';
import Modal from './Modal';
import { toast } from './Toast';
import { useT } from '../i18n/I18nProvider';

/** fingerprint value block + copy button */
function CopyBlock({
  copyText,
  className = '',
  children,
}: {
  copyText: string;
  className?: string;
  children: ReactNode;
}): ReactNode {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(t('common.failed'));
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <div
        dir="ltr" className={`select-all rounded-xl border border-brass-700/40 bg-night-950/70 px-3 py-2 font-mono font-semibold text-lamp-300 ${className}`}
      >
        {children}
      </div>
      <button onClick={() => void copy()} aria-live="polite" className="btn-ghost self-end !py-0.5 !text-xs">
        {copied ? t('fingerprint.copied') : t('fingerprint.copy')}
      </button>
    </div>
  );
}

/** emoji SAS bloğu — damganın insan-gözü karşılığı. Glifler seçilemez
 *  (yanlışlıkla kopyalanan hex karışmasın); ayrı küçük düğme ister emojileri verir */
function EmojiSas({ emojis }: { emojis: string[] }): ReactNode {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(emojis.join(' '));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(t('common.failed'));
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <div
        dir="ltr"
        className="flex select-none flex-wrap justify-center gap-x-2 rounded-xl border border-brass-700/40 bg-night-950/70 px-3 py-2.5 text-3xl leading-none tracking-[0.1em]"
      >
        {emojis.map((e, i) => (
          <span key={i}>{e}</span>
        ))}
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs leading-relaxed text-paper-300">{t('fingerprint.emojiHint')}</p>
        <button onClick={() => void copy()} aria-live="polite" className="btn-ghost shrink-0 !py-0.5 !text-xs">
          {copied ? t('fingerprint.copied') : t('fingerprint.copyEmojis')}
        </button>
      </div>
    </div>
  );
}

export default function KeyFingerprintModal({
  peerId,
  peerNick,
  peerPublicKeyB64,
  onTrust,
  onVerified,
  onClose,
}: {
  peerId: string;
  peerNick: string;
  /** key already known client-side (friend / gdm / bootstrap); absent → pubkey endpoint */
  peerPublicKeyB64?: string;
  /** fired after "yine de güven" re-pins, so lists can drop their red flag */
  onTrust?: () => void;
  /** peer bu cihazda bant dışı doğrulanmış mı — doğrulama göstergesi için */
  verified?: boolean;
  /** kullanıcı eşleşmeyi onayladı (bant dışı karşılaştırma) — çağıran kalıcı işareti atar */
  onVerified?: (keyB64: string) => void;
  onClose: () => void;
}): ReactNode {
  const { t } = useT();
  const myPublicKey = useAuthStore((s) => s.publicKey);
  const mySignPublicKey = useAuthStore((s) => s.signPublicKey);
  const [status, setStatus] = useState<PinStatus | 'loading' | 'error'>('loading');
  const [peerKeyB64, setPeerKeyB64] = useState<string | null>(null);
  const [short, setShort] = useState<string | null>(null);
  const [full, setFull] = useState<string | null>(null);
  const [sas, setSas] = useState<string[] | null>(null);

  useEffect(() => {
    setStatus('loading');
    setPeerKeyB64(null);
    setShort(null);
    setFull(null);
    setSas(null);
    if (!myPublicKey) {
      setStatus('error');
      return;
    }
    let alive = true;
    void (async () => {
      try {
        let key = peerPublicKeyB64;
        if (!key) {
          const res = await fetch(`/api/users/${peerId}/pubkey`, { credentials: 'same-origin' });
          if (!res.ok) throw new Error('pubkey alınamadı');
          ({ public_key: key } = (await res.json()) as { public_key: string });
        }
        // TOFU: first sighting is stored silently; a change keeps the old pin
        const pinStatus = ensurePinned(peerId, key);
        // Ekrandaki numara, düğmelerin onaylayacağı anahtarın numarasıdır. Anahtar
        // değiştiyse YENİ anahtar gösterilir: eskisi gösterilseydi saldırıda
        // numaralar tutar, kullanıcı saldırganın anahtarını onaylamış olurdu.
        const peerBytes = unb64(key);
        // damga imza anahtarlarını da kapsar; karşı taraf birden çok yayınladıysa
        // (anahtar yenilemesi) en güncel olanı esas alınır
        const peerSign = getSignKeys(peerId)?.at(-1) ?? null;
        const [s, f, e] = await Promise.all([
          Promise.resolve(shortFingerprint(peerBytes)),
          fingerprintPair(myPublicKey, peerBytes, mySignPublicKey, peerSign),
          // SAS damgayla AYNI kanonik girdiden → emoji eşleşmesi ⇔ 40 hane eşleşmesi
          sasEmojiPair(myPublicKey, peerBytes, mySignPublicKey, peerSign),
        ]);
        if (!alive) return;
        setPeerKeyB64(key);
        setShort(s);
        setFull(f);
        setSas(e);
        setStatus(pinStatus);
      } catch {
        if (alive) setStatus('error');
      }
    })();
    return () => {
      alive = false;
    };
  }, [peerId, peerPublicKeyB64, myPublicKey, mySignPublicKey]);

  const trust = (): void => {
    if (!peerKeyB64) return;
    pinKey(peerId, peerKeyB64); // overwrite only here, after explicit consent
    setStatus('same');
    onTrust?.();
  };

  const confirmCompared = (): void => {
    if (!peerKeyB64) return;
    pinKey(peerId, peerKeyB64);
    setStatus('same');
    onVerified?.(peerKeyB64);
  };

  return (
    <Modal title={t('fingerprint.title')} onClose={onClose}>
      <div className="flex w-full min-w-0 flex-col gap-3 [overflow-wrap:anywhere]">
        <p className="text-xs leading-relaxed text-paper-300">{t('fingerprint.withPeer', { name: peerNick })}</p>

        {status === 'loading' && <p role="status" className="text-sm text-paper-400">{t('fingerprint.loading')}</p>}
        {status === 'error' && <p role="alert" className="text-sm text-red-300">{t('fingerprint.keyError')}</p>}

        {sas && <EmojiSas emojis={sas} />}

        {short && (
          <CopyBlock copyText={short.replace(/ /g, '')} className="text-center text-lg tracking-[0.12em]">
            {short}
          </CopyBlock>
        )}
        {full && (
          <CopyBlock
            copyText={full.replace(/ /g, '')}
            className="flex flex-wrap justify-center gap-x-2 gap-y-0.5 text-sm tracking-[0.08em]"
          >
            {full.split(' ').map((g, i) => (
              <span key={i}>{g}</span>
            ))}
          </CopyBlock>
        )}

        {status === 'changed' && (
          <div role="alert" className="rounded-xl border border-stamp-500/70 bg-night-950/70 p-3">
            <p className="text-sm font-semibold text-stamp-400">
              {t('fingerprint.changed')}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-paper-300">
              {t('fingerprint.changedHint')}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                onClick={trust}
                className="btn-ghost hover:!border-stamp-500/70 hover:!text-stamp-400"
              >
                {t('fingerprint.trustAnyway')}
              </button>
              <button onClick={confirmCompared} className="btn-lamp">
                {t('fingerprint.compareConfirmed')}
              </button>
              <button onClick={onClose} className="btn-lamp">
                {t('fingerprint.close')}
              </button>
            </div>
          </div>
        )}

        {status === 'same' && full && (
          <>
            <p className="text-xs leading-relaxed text-paper-300">{t('fingerprint.same')}</p>
            <button onClick={confirmCompared} className="btn-lamp self-start">{t('fingerprint.compareConfirmed')}</button>
          </>
        )}
        {status === 'new' && full && (
          <button onClick={confirmCompared} className="btn-lamp self-start">{t('fingerprint.compareConfirmed')}</button>
        )}
        <span className="sealed-band self-start">{t('fingerprint.sealed')}</span>
      </div>
    </Modal>
  );
}
