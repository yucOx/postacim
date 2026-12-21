import { useCallback, useSyncExternalStore } from 'react';
import { Signal, SignalHigh, SignalLow, SignalZero } from 'lucide-react';
import type { Participant } from 'livekit-client';
import { useI18nStore } from '../i18n/store';
import { callStatus, watchConnection } from '../lib/callStatus';

const signals = {
  excellent: [Signal, 'text-verify-400'],
  good: [SignalHigh, 'text-verify-400'],
  poor: [SignalLow, 'text-lamp-400'],
  lost: [SignalZero, 'text-stamp-400'],
} as const;

export default function ConnectionBadge({ participant, detailed = false }: { participant: Participant; detailed?: boolean }) {
  const copy = callStatus[useI18nStore((s) => s.locale)];
  const subscribe = useCallback((notify: () => void) => watchConnection(participant, notify), [participant]);
  const quality = useSyncExternalStore(subscribe, () => participant.connectionQuality);
  if (!quality || quality === 'unknown') return null;
  const [Icon, color] = signals[quality];
  return (
    <span className={`pointer-events-auto inline-flex shrink-0 items-center gap-2 ${color}`}
      title={copy[quality]} role="img" aria-label={copy[quality]}>
      <Icon aria-hidden size={detailed ? 17 : 14} />
      {detailed && copy[quality]}
    </span>
  );
}
