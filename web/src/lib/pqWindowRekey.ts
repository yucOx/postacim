/** PQ epoch window policy. Rekey remains owned by existing rekey paths. */
export const PQ_WINDOW_MS = 60 * 60 * 1000;
export const PQ_WINDOW_MESSAGES = 100;

export function shouldRekeyWindow(
  establishedAt: number,
  messageCount: number,
  now: number,
): boolean {
  if (!Number.isFinite(establishedAt) || !Number.isFinite(messageCount) || !Number.isFinite(now)) return false;
  if (messageCount < 0 || now < establishedAt) return false;
  return messageCount >= PQ_WINDOW_MESSAGES || now - establishedAt >= PQ_WINDOW_MS;
}

/** Prevents duplicate rekey requests while an existing request is in flight. */
export function createPqWindowGate(): {
  tryStart: (channelId: string) => boolean;
  finish: (channelId: string) => void;
} {
  const active = new Set<string>();
  return {
    tryStart: (channelId) => {
      if (active.has(channelId)) return false;
      active.add(channelId);
      return true;
    },
    finish: (channelId) => active.delete(channelId),
  };
}
