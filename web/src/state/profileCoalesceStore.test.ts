import { beforeEach, describe, expect, it, vi } from 'vitest';
import { profileCoalesceDelay, useProfileCoalesceStore } from './profileCoalesceStore';

describe('profile coalesce', () => {
  beforeEach(() => {
    vi.useRealTimers();
    const data = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
      clear: () => data.clear(),
    } });
    useProfileCoalesceStore.setState({ enabled: false });
  });

  it('uses 60–120 second bounded jitter', () => {
    expect(profileCoalesceDelay(() => 0)).toBe(60_000);
    expect(profileCoalesceDelay(() => 1)).toBe(120_000);
  });

  it('sends immediately while disabled', async () => {
    const run = vi.fn(async () => {});
    await useProfileCoalesceStore.getState().schedule('profile', run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('coalesces latest update while enabled', async () => {
    vi.useFakeTimers();
    useProfileCoalesceStore.setState({ enabled: true });
    const first = vi.fn(async () => {});
    const second = vi.fn(async () => {});
    const a = useProfileCoalesceStore.getState().schedule('profile', first, () => 0);
    const b = useProfileCoalesceStore.getState().schedule('profile', second, () => 0);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(a).resolves.toBeUndefined();
    await expect(b).resolves.toBeUndefined();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
