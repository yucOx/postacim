import { afterEach, describe, expect, it, vi } from 'vitest';
import { useNotificationCenter as center } from './notificationCenter';
import { parseAliases, saveAlias } from './friendAliases';

vi.mock('./authStore', () => ({ useAuthStore: vi.fn() }));

afterEach(() => {
  center.getState().reset(null);
  vi.unstubAllGlobals();
});

describe('session notifications', () => {
  const message = { channelId: 'dm', nick: 'M', title: 'R', body: 'private' };
  it('only keeps the last 50 metadata entries and clears on account change', () => {
    for (let i = 0; i < 51; i++) center.getState().add('user', { ...message, title: String(i) });
    expect(center.getState().items).toHaveLength(50);
    expect(center.getState().items[0]?.title).toBe('50');
    expect(JSON.stringify(center.getState().items)).not.toContain('private');
    center.getState().add('other', message);
    expect(center.getState().items).toHaveLength(1);
    center.getState().reset(null);
    expect(center.getState().items).toEqual([]);
  });
  it('reads one conversation or all, then clears', () => {
    center.getState().add('user', message);
    center.getState().add('user', { ...message, channelId: 'group' });
    center.getState().read('dm');
    expect(center.getState().items.map((n) => n.read)).toEqual([false, true]);
    center.getState().read();
    expect(center.getState().items.every((n) => n.read)).toBe(true);
    center.getState().clear();
    expect(center.getState().items).toEqual([]);
  });
});

describe('private aliases', () => {
  it('isolates accounts and removes empty names', () => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: data.get.bind(data), setItem: data.set.bind(data), removeItem: data.delete.bind(data) });
    vi.stubGlobal('window', new EventTarget());
    expect(saveAlias('a', 'friend', ' First ')).toBe(true);
    expect(saveAlias('b', 'friend', 'Second')).toBe(true);
    expect([...data.values()].map((raw) => parseAliases(raw).get('friend'))).toEqual(['First', 'Second']);
    expect(saveAlias('b', 'friend', ' ')).toBe(true);
    expect(data.size).toBe(1);
    expect(saveAlias('a', 'friend', 'x'.repeat(33))).toBe(false);
  });
  it('handles malformed or unavailable device storage', () => {
    expect(parseAliases('broken').size).toBe(0);
    expect(parseAliases('{"friend":42}').size).toBe(0);
    vi.stubGlobal('localStorage', undefined);
    expect(saveAlias('a', 'friend', 'name')).toBe(false);
  });
});
