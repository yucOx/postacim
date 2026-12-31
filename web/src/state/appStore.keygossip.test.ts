import { expect, it, vi } from 'vitest';
import { useAppStore } from './appStore';
import { useAuthStore } from './authStore';
import { useSecurityStore } from './securityStore';
import { onServerEvent } from '../ws/socket';
import { toast } from '../components/Toast';
import { getSignKeys } from '../lib/signkeys';
import { gossipPayload, stopGossipLoop } from '../lib/keygossip';
import { requestPqForceRekey } from '../lib/pqWindowRekey';
import { generateSignIdentity } from '../crypto/identity';
import { b64, randomBytes } from '../crypto/bytes';
import { sodium, sodiumReady } from '../crypto/sodium';

vi.mock('../ws/socket', () => ({ onServerEvent: vi.fn(() => () => {}), wsSend: vi.fn() }));
vi.mock('../lib/signkeys', () => ({ getSignKeys: vi.fn() }));
vi.mock('../lib/pqWindowRekey', async (original) => ({
  ...await original<typeof import('../lib/pqWindowRekey')>(), requestPqForceRekey: vi.fn(),
}));

it('a member can sign an invented digest, so a single report stays neutral after sync', async () => {
  await sodiumReady;
  const peer = generateSignIdentity();
  vi.mocked(getSignKeys).mockReturnValue([peer.signPublicKey]);
  const sync = vi.fn(async () => {});
  const info = vi.spyOn(toast, 'info').mockImplementation(() => {});
  useAuthStore.setState({ user: { id: 'me', nick: 'Me', avatar_updated_at: null }, publicKey: randomBytes(32) });
  useSecurityStore.setState({ keylogHead: { id: 7, entry_hash: 'a'.repeat(64) }, runKeyLogCheck: sync });
  const unsubscribe = useAppStore.getState().wireEvents();
  try {
    const hash = 'b'.repeat(64);
    const signature = b64(sodium.crypto_sign_detached(gossipPayload(7, hash), peer.signPrivateKey));
    const receive = vi.mocked(onServerEvent).mock.calls.at(-1)![0];
    receive({ type: 'keylog_head', from: 'peer', community_id: 'c', signer_id: 'peer', signature, id: 7, hash });
    await Promise.resolve();
    expect(info).toHaveBeenCalledOnce();
    expect(sync).toHaveBeenCalledOnce();
    expect(useSecurityStore.getState()).toMatchObject({ keylogWarning: null, keylogForkWarning: null });
    expect(requestPqForceRekey).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
    stopGossipLoop();
    vi.restoreAllMocks();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useSecurityStore.setState(useSecurityStore.getInitialState(), true);
  }
});
