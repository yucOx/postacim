import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSecurityStore } from './securityStore';
vi.mock('../lib/pqWindowRekey', () => ({ requestPqForceRekey: vi.fn() }));
vi.mock('../lib/keytransparency', () => ({ syncKeyLog: vi.fn(), headFingerprint: () => 'stamp' }));
vi.mock('../lib/keygossip', () => ({ publishKeylogHead: vi.fn() }));
vi.mock('../crypto/bytes', () => ({ b64: () => 'key' }));
beforeEach(() => useSecurityStore.setState({ keylogWarning: null, keylogForkWarning: null }));
describe('KT warning classification', () => {
  it('bootstrap inclusion failure is generic KT warning, not view-split fork', () => {
    useSecurityStore.getState().flagKeylogWarning('bootstrap inclusion failed');
    const state = useSecurityStore.getState();
    expect(state.keylogWarning).toBe('bootstrap inclusion failed');
    expect(state.keylogForkWarning).toBeNull();
  });
  it('same-range conflicting gossip remains fork warning', () => {
    useSecurityStore.getState().flagKeylogFork('id=183 hash=deadbeef');
    const state = useSecurityStore.getState();
    expect(state.keylogForkWarning).toContain('id=183');
    expect(state.keylogWarning).toBeNull();
  });
});
