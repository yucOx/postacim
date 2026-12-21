import { isExpired } from './ttl';

export function atLatest(list: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>) {
  return list.scrollHeight - list.scrollTop - list.clientHeight < 60;
}

export function countIncoming(
  messages: readonly { id: number; senderId: string; deleted?: boolean; expiresAt?: number | null }[],
  readThrough: number,
  myId: string | undefined,
  now: number,
) {
  let total = 0;
  for (const m of messages) {
    if (m.id > readThrough && m.senderId !== myId && !m.deleted && !isExpired(m.expiresAt, now)) total++;
  }
  return total;
}
