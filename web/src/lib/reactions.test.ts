import { describe, expect, it } from 'vitest';
import { applyRemote, type Reaction } from './reactions';

describe('sealed DM reaction delivery', () => {
  it('applies actorless DM reaction updates', () => {
    const base: Reaction[] = [{ emoji: '👍', count: 1, me: false }];
    expect(applyRemote(base, '❤️', 'add')).toEqual([
      { emoji: '👍', count: 1, me: false },
      { emoji: '❤️', count: 1, me: false },
    ]);
    expect(applyRemote(base, '👍', 'remove')).toEqual([]);
  });
});
