import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { b64, randomBytes } from '../crypto/bytes';
import { generateIdentity, generateSignIdentity, unwrapMyKey, wrapKeyFor } from '../crypto/identity';
import { decryptText, encryptText, type MsgScope } from '../crypto/message';
import { sodiumReady } from '../crypto/sodium';
import { signWrappedKey } from '../lib/keyenvelopes';
import { getSignKeys } from '../lib/signkeys';
import { resetSessionSecurity, useSecurityStore } from './securityStore';
import { useAppStore } from './appStore';
import { useAuthStore } from './authStore';

vi.mock('../api/client', () => ({ api: vi.fn() }));
vi.mock('../lib/signkeys', () => ({ refreshSignKeys: vi.fn(), getSignKeys: vi.fn() }));
vi.mock('../crypto/keyTransparency', () => ({
  verifyBootstrapPublicKeysDetailed: async () => ({ ok: true, verifiedPublicKeys: {}, unverifiedUserIds: [] }),
}));

await sodiumReady;
const identity = generateIdentity();
const peerSign = generateSignIdentity();
const seal = (key: Uint8Array) => wrapKeyFor(key, b64(identity.publicKey));
/** a new version only counts when another member signed it (K11) */
const signedByPeer = (channelId: string, version: number, key: Uint8Array) => {
  const { wrapped_key, signer_id, signature } = signWrappedKey(channelId, version, 'me', seal(key), 'peer', peerSign.signPrivateKey);
  return { my_wrapped_key: wrapped_key, signer_id, signature };
};
const peerMember = { id: 'peer', nick: 'Peer', public_key: b64(generateIdentity().publicKey) };
const initialApp = useAppStore.getState();
const initialAuth = useAuthStore.getState();
const bootstrap = () => ({
  communities: [{ id: 'community', name: 'Acceptance', role: 'owner', members: [], channels: [] as object[] }],
  public_keys: {}, friends: { friends: [], incoming: [], outgoing: [] },
  dms: [] as object[], gdms: [] as object[],
  my_key_history: [] as { channel_id: string; key_version: number; wrapped_key: string }[],
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getSignKeys).mockImplementation((userId) => (userId === 'peer' ? [peerSign.signPublicKey] : null));
  useAuthStore.setState({ ...initialAuth, ...identity, user: { id: 'me', nick: 'Me', public_key: b64(identity.publicKey), key_blob: '' } });
  useAppStore.setState({ ...initialApp, rewrapSelfKey: vi.fn(async () => {}) });
});
afterEach(() => {
  resetSessionSecurity();
  useAppStore.setState(initialApp, true);
  useAuthStore.setState(initialAuth, true);
});

function provesWorkingEpoch(id: string, version: number, expected: Uint8Array, actual: Uint8Array | undefined, scope: MsgScope) {
  expect(actual).toEqual(expected);
  const frame = encryptText(id, version, expected, 'readable history', scope);
  expect(decryptText(id, version, actual!, frame.nonce, frame.ciphertext, scope).body).toBe('readable history');
}

describe('bootstrap security acceptance', () => {
  it('keeps rollback warnings through history reads until a signed current envelope is accepted', async () => {
    const data = bootstrap();
    const id = 'ch_rollback';
    const old = randomBytes(32);
    useAppStore.setState({ channelKeys: { [id]: { 1: old, 2: randomBytes(32) } } });
    data.communities[0]!.members = [peerMember] as never;
    const channel = { id, name: 'Channel', type: 'text', key_version: 1, my_wrapped_key: seal(old) };
    data.communities[0]!.channels.push(channel);
    data.my_key_history.push({ channel_id: id, key_version: 1, wrapped_key: seal(old) });
    vi.mocked(api).mockResolvedValueOnce(data);
    await useAppStore.getState().loadBootstrap();
    expect(useSecurityStore.getState().untrustedKeyWarning).toBeTruthy();

    const current = randomBytes(32);
    data.communities[0]!.channels = [{ ...channel, key_version: 3, ...signedByPeer(id, 3, current) }];
    vi.mocked(api).mockResolvedValueOnce(data);
    await useAppStore.getState().loadBootstrap();
    expect(useAppStore.getState().channelKeys[id]?.[3]).toEqual(current);
    expect(useSecurityStore.getState().untrustedKeyWarning).toBeNull();
  });

  it('K15: corrupt channel, DM and group envelopes affect only their own version', async () => {
    const data = bootstrap();
    const good = randomBytes(32);
    const old = randomBytes(32);
    // Valid envelope for another recipient: real unwrap failure, not a mocked exception.
    const corrupt = wrapKeyFor(randomBytes(32), b64(generateIdentity().publicKey));
    expect(() => unwrapMyKey(corrupt, identity.publicKey, identity.privateKey)).toThrow();
    for (const [prefix, target] of [['ch', data.communities[0]!.channels], ['dm', data.dms], ['gdm', data.gdms]] as const) {
      for (const bad of [true, false]) {
        target.push({ id: `${prefix}_${bad ? 'bad' : 'good'}`, name: 'conversation', type: 'text',
          key_version: 2, my_wrapped_key: bad ? corrupt : seal(good), members: [],
          peer: { id: 'peer', nick: 'Peer' }, last_message_at: null });
      }
    }
    useAppStore.setState({ channelKeys: { ch_bad: { 1: old } }, dmChannelKeys: { dm_bad: { 1: old }, gdm_bad: { 1: old } } });
    vi.mocked(api).mockResolvedValueOnce(data);
    await useAppStore.getState().loadBootstrap();
    const state = useAppStore.getState();
    expect(state.loaded).toBe(true);
    expect(state.communities[0]!.channels).toHaveLength(2);
    expect(state.dms).toHaveLength(2);
    expect(state.gdms).toHaveLength(2);
    for (const scope of ['ch', 'dm', 'gdm'] as const) {
      const map = scope === 'ch' ? state.channelKeys : state.dmChannelKeys;
      expect(map[`${scope}_bad`]?.[2]).toBeUndefined();
      provesWorkingEpoch(`${scope}_bad`, 1, old, map[`${scope}_bad`]?.[1], scope);
      provesWorkingEpoch(`${scope}_good`, 2, good, map[`${scope}_good`]?.[2], scope);
    }
    expect(api).toHaveBeenCalledExactlyOnceWith('/bootstrap');
  });

  it('Y13: history epochs go to correct maps; memory and current envelopes win collisions', async () => {
    const data = bootstrap();
    const history = randomBytes(32);
    const memory = randomBytes(32);
    const current = randomBytes(32);
    useAppStore.setState({ channelKeys: { ch_history: { 7: memory } }, dmChannelKeys: { gdm_history: { 7: memory } } });
    data.communities[0]!.members = [peerMember] as never;
    data.communities[0]!.channels.push({ id: 'ch_history', name: 'History', type: 'text', key_version: 8, ...signedByPeer('ch_history', 8, current) });
    data.gdms.push({ id: 'gdm_history', name: 'History', members: [peerMember], key_version: 8, ...signedByPeer('gdm_history', 8, current) });
    for (const id of ['ch_history', 'gdm_history']) {
      for (const version of [3, 7, 8]) data.my_key_history.push({ channel_id: id, key_version: version, wrapped_key: seal(history) });
    }
    data.my_key_history.unshift({ channel_id: 'ch_corrupt_history', key_version: 4, wrapped_key: seal(history).slice(3) });
    vi.mocked(api).mockResolvedValueOnce(data);
    await useAppStore.getState().loadBootstrap();
    const { loaded, channelKeys, dmChannelKeys } = useAppStore.getState();
    expect(loaded).toBe(true);
    for (const [id, map, otherMap, scope] of [
      ['ch_history', channelKeys, dmChannelKeys, 'ch'],
      ['gdm_history', dmChannelKeys, channelKeys, 'gdm'],
    ] as const) {
      expect(otherMap[id]).toBeUndefined();
      expect(Object.keys(map[id]!)).toEqual(['3', '7', '8']);
      provesWorkingEpoch(id, 3, history, map[id]?.[3], scope);
      provesWorkingEpoch(id, 7, memory, map[id]?.[7], scope);
      provesWorkingEpoch(id, 8, current, map[id]?.[8], scope);
    }
    expect(channelKeys.ch_corrupt_history).toBeUndefined();
  });
});
