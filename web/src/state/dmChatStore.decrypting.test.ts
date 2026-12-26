import { describe, expect, it } from 'vitest';
import { runDecryptHydration } from './dmChatStore';

describe('DM decrypt hydration indicator', () => {
  it('transitions true to false after hydration completes', async () => {
    const states: boolean[] = [];
    await expect(runDecryptHydration((value) => states.push(value), async () => 'ready')).resolves.toBe('ready');
    expect(states).toEqual([true, false]);
  });

  it('clears indicator when hydration fails', async () => {
    const states: boolean[] = [];
    await expect(
      runDecryptHydration((value) => states.push(value), async () => { throw new Error('decrypt failed'); }),
    ).rejects.toThrow('decrypt failed');
    expect(states).toEqual([true, false]);
  });
});
