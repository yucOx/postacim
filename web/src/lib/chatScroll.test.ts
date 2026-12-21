import { describe, expect, it } from 'vitest';
import { atLatest, countIncoming } from './chatScroll';

describe('chat scroll', () => {
  it('treats a small bottom gap or a short conversation as caught up', () => {
    expect(atLatest({ scrollHeight: 500, clientHeight: 500, scrollTop: 0 })).toBe(true);
    expect(atLatest({ scrollHeight: 900, clientHeight: 500, scrollTop: 380 })).toBe(true);
    expect(atLatest({ scrollHeight: 900, clientHeight: 500, scrollTop: 300 })).toBe(false);
  });

  it('ignores older history, your own messages and deleted or expired messages', () => {
    const messages = [
      { id: 2, senderId: 'other' },
      { id: 10, senderId: 'other' },
      { id: 11, senderId: 'me' },
      { id: 12, senderId: 'other', deleted: true },
      { id: 14, senderId: 'other', expiresAt: 900 },
      { id: 15, senderId: 'other', expiresAt: 1200 },
    ];
    expect(countIncoming(messages, 2, 'me', 1000)).toBe(2);
    expect(countIncoming(messages, 15, 'me', 1000)).toBe(0);
  });
});
