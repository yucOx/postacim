import { describe, expect, it } from 'vitest';
import { readDesktopVersion } from '../lib/appVersion';

describe('settings desktop version indicator', () => {
  it('reads version exposed by Electron preload bridge', () => {
    expect(readDesktopVersion({ postacim: { version: '0.12.5' } })).toBe('0.12.5');
  });

  it('hides indicator when running outside Electron', () => {
    expect(readDesktopVersion(undefined)).toBeNull();
    expect(readDesktopVersion({ postacim: {} })).toBeNull();
  });
});
