import { useEffect, useState } from 'react';
import type { Room } from 'livekit-client';
import { useI18nStore } from '../i18n/store';
import { recording } from '../i18n/recording';
import { rtcMetrics, type Snapshot } from '../lib/rtcMetrics';

export default function CallStats({ room }: { room: Room }) {
  const copy = recording[useI18nStore(s => s.locale)];
  const [values, setValues] = useState<ReturnType<typeof rtcMetrics>>();
  useEffect(() => {
    let last: Snapshot = new Map();
    let stopped = false;
    let timer: number | undefined;
    async function read() {
      const current: Snapshot = new Map();
      const publications = Array.from(room.remoteParticipants.values()).flatMap(p => [...p.trackPublications.values()]);
      await Promise.allSettled(publications.map(async pub => {
        if (!pub.track || pub.isMuted) return;
        const report = await pub.track.getRTCStatsReport();
        report?.forEach(row => {
          if (row.type === 'inbound-rtp') current.set(pub.trackSid + '/' + row.id, row);
        });
      }));
      if (stopped) return;
      setValues(rtcMetrics(last, current));
      last = current;
      timer = window.setTimeout(read, 2000);
    }
    void read();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [room]);
  if (!values) return null;
  const { jitter, loss, kbps, streams } = values;
  return <details className="mb-2 rounded-lg bg-night-950 p-2 text-xs text-paper-300">
    <summary className="cursor-pointer">{copy.stats} · {streams} {copy.tracks}</summary>
    <dl className="mt-2 grid grid-cols-[1fr_auto] gap-1 tabular-nums">
      <dt>{copy.loss}</dt><dd>{loss == null ? '—' : loss.toFixed(1) + '%'}</dd>
      <dt>{copy.jitter}</dt><dd>{jitter == null ? '—' : Math.round(jitter) + ' ms'}</dd>
      <dt>{copy.rate}</dt><dd>{kbps == null ? '—' : Math.round(kbps) + ' kb/s'}</dd>
    </dl>
  </details>;
}
