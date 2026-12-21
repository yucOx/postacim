import { describe, expect, it } from 'vitest';
import { chord, defaults, reserved, shortcutLabel, validBindings } from './shortcuts';

describe('keyboard shortcuts', () => {
  const key = { key: 'k', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false };
  it('accepts Control or Command and exact Shift state', () => {
    expect(chord(key)).toBe(defaults.quick);
    expect(chord({ ...key, ctrlKey: false, metaKey: true })).toBe(defaults.quick);
    expect(chord({ ...key, key: 'D', shiftKey: true })).toBe(defaults.deafen);
  });
  it('skips plain text, composition keys, AltGr and additional modifiers', () => {
    expect(chord({ ...key, ctrlKey: false })).toBe('');
    expect(chord({ ...key, key: 'Process' })).toBe('');
    expect(chord({ ...key, altKey: true })).toBe('');
    expect(chord({ ...key, metaKey: true })).toBe('');
  });
  it('preserves editing commands and rejects malformed or duplicate bindings', () => {
    for (const binding of ['V', 'A', 'Shift+V', 'Escape', 'F', 32, null]) {
      expect(validBindings({ ...defaults, quick: binding })).toEqual(defaults);
    }
    expect(Object.values(defaults).every(key => !reserved(key))).toBe(true);
  });
  it('persists custom and unassigned shortcuts without introducing empty labels', () => {
    const custom = { ...defaults, mic: '', deafen: '', quick: 'Shift+B' };
    expect(validBindings(custom)).toEqual(custom);
    expect(shortcutLabel(custom.mic)).toBe('');
    expect(shortcutLabel(custom.quick)).toContain('Shift+B');
  });
});
