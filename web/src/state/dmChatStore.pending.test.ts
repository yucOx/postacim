import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { b64, randomBytes } from '../crypto/bytes';
import { dhAnchor, newDhEphemeral } from '../crypto/dhratchet';
import { generateIdentity, wrapKeyFor } from '../crypto/identity';
import { decryptText, DecryptError, encryptText, V5_V6_CUTOVER_MS } from '../crypto/message';
import { sodiumReady } from '../crypto/sodium';
import { useAppStore } from './appStore';
import { useAuthStore } from './authStore';
import { redecryptPending, useDmChatStore } from './dmChatStore';

vi.mock('../api/client', () => ({ api: vi.fn() }));
vi.mock('../lib/notify', () => ({ notifyIncomingMessage: vi.fn() }));
vi.mock('../lib/signkeys', () => ({ refreshSignKeys: vi.fn(), resolveSignKeys: () => null }));
vi.mock('../crypto/keyTransparency', () => ({ verifyBootstrapPublicKeysDetailed: async () => ({ ok: true, verifiedPublicKeys: {}, unverifiedUserIds: [] }) }));
vi.mock('../crypto/message', async (original) => {
  const mod = await original<typeof import('../crypto/message')>();
  return { ...mod, decryptText: vi.fn(mod.decryptText) };
});
let emit: (event: unknown) => void;
vi.mock('../ws/socket', () => ({ onServerEvent: (fn: typeof emit) => { emit = fn; return () => {}; } }));

await sodiumReady;
const bob = generateIdentity();
const alice = generateIdentity();
const epoch = randomBytes(32);
const dm = { id: 'dm_pending', peer: { id: 'alice', nick: 'Alice' }, key_version: 1,
  my_wrapped_key: wrapKeyFor(epoch, b64(bob.publicKey)), last_message_at: null };
const rows = () => useDmChatStore.getState().messages[dm.id]!;
function incoming(id: number) {
  const anchor = dhAnchor('dm', epoch, ['alice', 'bob']);
  const eph = newDhEphemeral();
  const enc = encryptText(dm.id, 1, epoch, 'hello', 'dm', undefined, false,
    { senderId: 'alice', index: 0 }, undefined,
    { dhPriv: eph.privateKey, dhPub: eph.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey },
    { deviceId: b64(randomBytes(16)) });
  return { type: 'dm:message', message: { id, channel_id: dm.id, key_version: 1,
    sender_id: null, nick: null, sent_at: Date.now(), ...enc } };
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(V5_V6_CUTOVER_MS + 1);
  vi.mocked(decryptText).mockClear();
  vi.mocked(api).mockResolvedValue(undefined);
  useAuthStore.setState({ ...bob, user: { id: 'bob', nick: 'Bob', avatar_updated_at: null } });
  useAppStore.setState({ dms: [dm], dmChannelKeys: {} });
  useDmChatStore.setState({ messages: {} });
  useDmChatStore.getState().wire();
});
afterEach(() => { vi.restoreAllMocks(); });

it('opens an early WS envelope once bootstrap unwraps the DM key', async () => {
  emit(incoming(1));
  expect(rows()[0]?.body).toBeNull();
  expect(decryptText).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ communities: [], public_keys: {}, dms: [dm],
    friends: { friends: [], incoming: [], outgoing: [] } });
  await useAppStore.getState().loadBootstrap();
  expect(rows()[0]).toMatchObject({ body: 'hello', senderId: 'alice', nick: 'Alice' });
});

function installKey() {
  useAppStore.setState({ dmChannelKeys: { [dm.id]: { 1: epoch } } });
}

it('keeps waiting without a key, scopes retries and removes successful rows', () => {
  emit(incoming(2));
  redecryptPending();
  installKey();
  redecryptPending('dm_other');
  expect(decryptText).not.toHaveBeenCalled();
  redecryptPending(dm.id);
  expect(rows()[0]?.body).toBe('hello');
  redecryptPending();
  expect(decryptText).toHaveBeenCalledTimes(1);
});

it('retries a transient decrypt error only after a successful rewrap', async () => {
  installKey();
  vi.mocked(decryptText).mockImplementationOnce(() => { throw new DecryptError(false); });
  emit(incoming(3));
  expect(rows()[0]?.body).toBeNull();
  const rewrap = () => useAppStore.getState().rewrapDmKeyFor(dm.id, 'alice', b64(alice.publicKey));
  vi.mocked(api).mockRejectedValueOnce(new Error('offline'));
  await expect(rewrap()).rejects.toThrow('offline');
  expect(decryptText).toHaveBeenCalledTimes(1);
  await rewrap();
  expect(rows()[0]?.body).toBe('hello');
  expect(decryptText).toHaveBeenCalledTimes(2);
});

it('never retries a permanent failure, including when the row arrives again', () => {
  installKey();
  vi.mocked(decryptText).mockImplementationOnce(() => { throw new DecryptError(true); });
  const event = incoming(4);
  emit(event);
  redecryptPending();
  emit(event);
  expect(rows()[0]?.body).toBeNull();
  expect(decryptText).toHaveBeenCalledTimes(1);
});

it('does not restore a message deleted while waiting for the key', () => {
  emit(incoming(5));
  emit({ type: 'message:deleted', channel_id: dm.id, id: 5 });
  installKey();
  redecryptPending();
  expect(rows()[0]).toMatchObject({ deleted: true, body: null });
  expect(decryptText).not.toHaveBeenCalled();
});

it('recovers early history rows if keys arrive between hydration batches', async () => {
  const messages = Array.from({ length: 9 }, (_, i) => incoming(10 + i).message);
  vi.mocked(api).mockImplementationOnce(async () => {
    setTimeout(() => {
      installKey();
      redecryptPending();
    }, 0);
    return { messages, has_more: false };
  });
  await useDmChatStore.getState().loadHistory(dm.id);
  expect(rows().map((row) => row.body)).toEqual(Array(9).fill('hello'));
});
