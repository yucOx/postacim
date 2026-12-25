import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMessageDelayStore, waitMessageDelay } from './messageDelayStore';

describe('message delay profile', () => {
  afterEach(() => { vi.useRealTimers(); useMessageDelayStore.getState().setDelay(0); });
  it('disabled sends immediately', async () => {
    vi.useFakeTimers();
    useMessageDelayStore.getState().setDelay(0);
    const done = vi.fn();
    void waitMessageDelay().then(done);
    await Promise.resolve();
    expect(done).toHaveBeenCalled();
  });
  it('bounded delay resolves within selected profile', async () => {
    vi.useFakeTimers();
    useMessageDelayStore.getState().setDelay(1000);
    const done = vi.fn();
    void waitMessageDelay(() => 0.5).then(done);
    vi.advanceTimersByTime(499);
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await Promise.resolve();
    expect(done).toHaveBeenCalled();
  });
});
