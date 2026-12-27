export interface ReviewSession {
  id: string;
  label: string;
  created_at: number;
  last_active: number;
  current: boolean;
}

export const reviewSeenKey = (userId: string): string => `pgv.session-review:${userId}:seen`;

export function consumeFirstLogin(userId: string, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): boolean {
  const key = reviewSeenKey(userId);
  if (storage.getItem(key) === '1') return false;
  storage.setItem(key, '1');
  return true;
}

export async function revokeReviewSession(
  session: ReviewSession,
  request: (path: string) => Promise<unknown>,
  onRemoved: (id: string) => void,
): Promise<void> {
  await request(`/sessions/${encodeURIComponent(session.id)}`);
  onRemoved(session.id);
}
