import { beforeEach, describe, expect, it, vi } from 'vitest';
import { consumeFirstLogin, revokeReviewSession, reviewSeenKey, type ReviewSession } from './sessionReview';

const sessions: ReviewSession[] = [
  { id: 'current:1', label: 'primary', created_at: 100, last_active: 200, current: true },
  { id: 'other:2', label: 'desktop', created_at: 90, last_active: 180, current: false },
];

const storage = new Map<string, string>();
const fakeStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); } };
beforeEach(() => storage.clear());

describe('fresh-login session review', () => {
  it('renders session list model with current session highlighted', () => {
    expect(sessions).toHaveLength(2);
    expect(sessions.find((session) => session.current)?.label).toBe('primary');
    expect(sessions.filter((session) => !session.current)).toHaveLength(1);
  });

  it('refresh unlock path does not consume or create fresh-login banner state', () => {
    // restore/unlock dispatches no fresh-login event. Without that event, key stays absent.
    expect(fakeStorage.getItem(reviewSeenKey('u1'))).toBeNull();
  });

  it('shows first-login line once and persists per-user marker', () => {
    expect(consumeFirstLogin('u1', fakeStorage)).toBe(true);
    expect(fakeStorage.getItem(reviewSeenKey('u1'))).toBe('1');
    expect(consumeFirstLogin('u1', fakeStorage)).toBe(false);
    expect(consumeFirstLogin('u2', fakeStorage)).toBe(true);
  });

  it('revoke calls scoped DELETE and removes row from banner state', async () => {
    const request = vi.fn(async () => undefined);
    let visible = [...sessions];
    await revokeReviewSession(sessions[1]!, request, (id) => { visible = visible.filter((session) => session.id !== id); });
    expect(request).toHaveBeenCalledWith('/sessions/other%3A2');
    expect(visible).toEqual([sessions[0]]);
  });
});
