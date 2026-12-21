import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearDrafts, draftKey, sendDraft, updateDraft, useDrafts } from './drafts';

const key = draftKey('me', 'dm', 'one');
const get = (id = key) => useDrafts.getState().entries.get(id);

describe('session drafts', () => {
  beforeEach(clearDrafts);

  it('scopes text by user, conversation and kind, dropping empty drafts', () => {
    updateDraft(key, 'hello');
    expect(get()?.text).toBe('hello');
    expect(get(draftKey('me', 'channel', 'one'))).toBeUndefined();
    expect(get(draftKey('me', 'dm', 'two'))).toBeUndefined();
    expect(get(draftKey('another', 'dm', 'one'))).toBeUndefined();
    updateDraft(key, '');
    expect(get()).toBeUndefined();
  });

  it('clears only the sent draft and ignores duplicate submits', async () => {
    const other = draftKey('me', 'dm', 'two');
    updateDraft(key, '  hello  ');
    updateDraft(other, 'two');
    const send = vi.fn(async () => {});
    await Promise.all([sendDraft(key, send), sendDraft(key, send)]);
    expect(send).toHaveBeenCalledExactlyOnceWith('hello');
    expect(get()).toBeUndefined();
    expect(get(other)?.text).toBe('two');
  });

  it('restores the original, untrimmed draft when send fails', async () => {
    updateDraft(key, ' hello ');
    await expect(sendDraft(key, async () => { throw Error('offline'); })).rejects.toThrow('offline');
    expect(get()?.text).toBe(' hello ');
    expect(get()?.sending).toBeNull();
  });

  it.each([true, false])('does not overwrite typing during a send (failure=%s)', async (fail) => {
    updateDraft(key, 'one');
    const pending = sendDraft(key, async () => {
      await Promise.resolve();
      if (fail) throw Error('offline');
    });
    updateDraft(key, 'two');
    await pending.catch(() => {});
    expect(get()?.text).toBe('two');
    expect(get()?.sending).toBeNull();
  });

  it('ignores late failures after sign-out, even during a new send with the same ID', async () => {
    updateDraft(key, 'session one');
    const pending = sendDraft(key, async () => { throw Error('offline'); });
    clearDrafts();
    updateDraft(key, 'session two');
    const next = sendDraft(key, async () => {
      await pending.catch(() => {});
      expect(get()?.sending).toBeTruthy();
    });
    await next;
    expect(get()).toBeUndefined();
  });
});
