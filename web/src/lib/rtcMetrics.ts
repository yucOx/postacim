export type Inbound = Pick<RTCInboundRtpStreamStats, 'timestamp' | 'bytesReceived' | 'packetsReceived' | 'packetsLost' | 'jitter'>;
export type Snapshot = Map<string, Inbound>;

export function rtcMetrics(previous: Snapshot, current: Snapshot) {
  let received = 0;
  let lost = 0;
  let kbps: number | null = null;
  let jitter: number | null = null;
  for (const [id, sample] of current) {
    if (sample.jitter != null) jitter = Math.max(jitter ?? 0, sample.jitter * 1000);
    const old = previous.get(id);
    if (!old || sample.timestamp <= old.timestamp) continue;
    if (sample.bytesReceived != null && old.bytesReceived != null && sample.bytesReceived >= old.bytesReceived) {
      kbps = (kbps ?? 0) + 8 * (sample.bytesReceived - old.bytesReceived) / (sample.timestamp - old.timestamp);
    }
    if (sample.packetsReceived == null || old.packetsReceived == null || sample.packetsReceived < old.packetsReceived ||
        sample.packetsLost == null || old.packetsLost == null) continue;
    received += sample.packetsReceived - old.packetsReceived;
    lost += Math.max(0, sample.packetsLost - old.packetsLost);
  }
  return { streams: current.size, kbps, jitter, loss: received + lost ? 100 * lost / (received + lost) : null };
}
