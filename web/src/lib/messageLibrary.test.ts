import { expect, it } from 'vitest';
import type { DisplayMessage } from '../state/chatStore';
import { changeIds, threadIndex } from './messageLibrary';

function row(id: number, parent?: number): DisplayMessage {
  return { id, nick: 'A', channelId: 'ch', senderId: 'a', body: 'note', sentAt: 1, reactions: [],
    replyTo: parent ? { id: parent, nick: 'A' } : null };
}

it('groups nested replies, independently of other conversations in the timeline', () => {
  const { root, threads } = threadIndex([row(1), row(2), row(3, 1), row(4, 3), row(5, 2)], 10);
  expect(root.get(4)).toBe(1);
  expect(threads.get(1)?.map(m => m.id)).toEqual([1, 3, 4]);
  expect(threads.get(2)).toHaveLength(2);
});

it('does not expose missing, deleted, locked or expired content', () => {
  const index = threadIndex([{ ...row(1), deleted: true }, { ...row(2), expiresAt: 5 }, { ...row(3), body: null },
    row(4, 1), row(5, 2), row(6, 3), row(7, 6)], 5);
  expect([...index.available.keys()]).toEqual([4, 5, 6, 7]);
  expect([...index.threads.keys()]).toEqual([6]);
});

it('deduplicates pin events and unpins only the target', () => {
  expect(changeIds([1, 2], 2, true)).toEqual([2, 1]);
  expect(changeIds([1, 2], 1, false)).toEqual([2]);
});
