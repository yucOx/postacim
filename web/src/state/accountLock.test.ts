import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from './authStore';
import { messages } from '../i18n/store';

describe('account lock client flow', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('derives auth material from password and sends only the server contract', async () => {
    const calls: { path: string; body?: Record<string, unknown> }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input, 'http://localhost').pathname;
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      calls.push({ path, body });
      if (path.endsWith('/auth/kdf-params')) return new Response(JSON.stringify({ kdf_salt: 'a'.repeat(32) }), { status: 200 });
      return new Response(null, { status: 204 });
    }));
    useAuthStore.setState({ user: { id: 'u', nick: 'alice', avatar_updated_at: null } });
    await useAuthStore.getState().setupAccountLock('123456', 'test-password');
    const lock = calls.find((c) => c.path.endsWith('/auth/lock'))!;
    expect(lock.body).toEqual({ pin: '123456', auth_material: expect.stringMatching(/^[A-Za-z0-9+/]+=*$/) });
    expect(lock.body).not.toHaveProperty('password');
  });

  it('has a localized cooldown message with seconds placeholder', () => {
    expect(messages('tr').settings.security.accountLockCooldown).toContain('{seconds}');
    expect(messages('en').settings.security.accountLockCooldown).toContain('{seconds}');
  });
});
