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

/** Compromise-triggered rekeys are attacker-visible events; a hostile member
 *  can mint malformed dh_updates to force them. Rate-limit per channel:
 *  at most one forced rekey per window, independent of the in-flight gate. */
export const FORCE_REKEY_MIN_INTERVAL_MS = 60_000;
const lastForceAt = new Map<string, number>();

export function forceRekeyAllowed(channelId: string, now = Date.now()): boolean {
  const last = lastForceAt.get(channelId ?? '');
  if (last !== undefined && now - last < FORCE_REKEY_MIN_INTERVAL_MS) return false;
  lastForceAt.set(channelId ?? '', now);
  return true;
}

export function resetForceRekeyLimits(): void {
  lastForceAt.clear();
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

export interface PqCompromiseSignal {
  channelId?: string;
  userId?: string;
}

let forceHandler: ((signal: PqCompromiseSignal) => void) | null = null;

export function registerPqForceRekeyHandler(handler: (signal: PqCompromiseSignal) => void): void {
  forceHandler = handler;
}

export function requestPqForceRekey(signal: PqCompromiseSignal = {}): void {
  if (!forceRekeyAllowed(signal.channelId ?? '')) return;
  forceHandler?.(signal);
}
