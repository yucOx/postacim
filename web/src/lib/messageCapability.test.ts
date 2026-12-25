import { beforeEach, describe, expect, it } from 'vitest';
import { createMessageCapability, forgetMessageCapability, getMessageCapability } from './messageCapability';

describe('sealed message capabilities', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
      clear: () => data.clear(),
    } });
  });

  it('roundtrips opaque 32-byte bearer and consumes locally', () => {
    const token = createMessageCapability('client-1');
    expect(token).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(getMessageCapability('client-1')).toBe(token);
    forgetMessageCapability('client-1');
    expect(getMessageCapability('client-1')).toBeNull();
  });

  it('keeps capabilities isolated by client id', () => {
    const a = createMessageCapability('a');
    const b = createMessageCapability('b');
    expect(a).not.toBe(b);
    expect(getMessageCapability('a')).toBe(a);
    expect(getMessageCapability('b')).toBe(b);
  });
});
