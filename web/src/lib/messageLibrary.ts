import type { DisplayMessage } from '../state/chatStore';
import { isExpired } from './ttl';

export function threadIndex(messages: DisplayMessage[], now: number) {
  const available = new Map<number, DisplayMessage>();
  const root = new Map<number, number>();
  const threads = new Map<number, DisplayMessage[]>();
  // Replies reference earlier rows. Missing or expired parents start a new branch.
  for (const m of messages) {
    if (m.deleted || m.body == null || isExpired(m.expiresAt, now)) continue;
    available.set(m.id, m);
    const id = (m.replyTo && root.get(m.replyTo.id)) ?? m.id;
    root.set(m.id, id);
    if (id === m.id) continue;
    const branch = threads.get(id) ?? [available.get(id)!];
    branch.push(m);
    threads.set(id, branch);
  }
  return { available, root, threads };
}

export function readFavorites(key: string): number[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(data) ? [...new Set(data.filter(v => Number.isSafeInteger(v) && v > 0))] : [];
  } catch { return []; }
}

export function changeIds(ids: number[], id: number, active: boolean) {
  const rest = ids.filter(value => value !== id);
  return active ? [id, ...rest] : rest;
}
