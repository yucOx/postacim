import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { b64, randomBytes } from '../crypto/bytes';
import { generateSignIdentity } from '../crypto/identity';
import { sodium, sodiumReady } from '../crypto/sodium';
import type * as Messages from '../crypto/message';

vi.mock('../api/client', () => ({ api: vi.fn(), ApiError: class extends Error {} }));
const listeners = vi.hoisted(() => new Set<(event: unknown) => void>());
vi.mock('../ws/socket', () => ({
  onServerEvent: (handle: (event: unknown) => void) => { listeners.add(handle); return () => listeners.delete(handle); },
  wsSend: vi.fn(),
  onWsStatus: vi.fn(),
}));

await sodiumReady;
let messages: typeof Messages;
// module state (shared worker, "unavailable" flag) must not leak between cases
beforeEach(async () => { vi.resetModules(); messages = await import('../crypto/message'); await (await import('../crypto/sodium')).sodiumReady; });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); listeners.clear(); });

const key = randomBytes(32);
const row = (body: string) => messages.encryptText('room', 1, key, body, 'ch', undefined, false, { senderId: 'alice', index: 3 }, undefined, undefined, { deviceId: 'primary' });
const open = (create: () => Worker, body: string) => {
  const frame = row(body);
  return messages.decryptInWorker(create, 'room', 1, key, frame.nonce, frame.ciphertext, 'ch', undefined, 'alice');
};
const silentWorker = () => ({ postMessage: vi.fn(), terminate: vi.fn() }) as unknown as Worker;

it('opens rows on this thread when the worker script can no longer be loaded', async () => {
  const worker = silentWorker();
  const create = vi.fn(() => worker);
  const waiting = [open(create, 'one'), open(create, 'two')];
  worker.onerror!(new Event('error') as ErrorEvent);
  expect((await Promise.all(waiting)).map((m) => m.body)).toEqual(['one', 'two']);
  expect((await open(create, 'three')).body).toBe('three');
  expect(create).toHaveBeenCalledTimes(1);
});

it('opens rows on this thread when a worker cannot be created at all', async () => {
  expect((await open(() => { throw new Error('blocked'); }, 'one')).body).toBe('one');
});

it('drops the worker and its pending rows when the session locks', async () => {
  const worker = silentWorker();
  const waiting = open(() => worker, 'secret');
  messages.stopDecryptWorker();
  await expect(waiting).rejects.toMatchObject({ permanent: false });
  expect(worker.terminate).toHaveBeenCalled();
  worker.onmessage!(new MessageEvent('message', { data: { id: 1, opened: { body: 'secret' } } }));
  const next = silentWorker();
  const create = vi.fn(() => next);
  void open(create, 'after').catch(() => {});
  expect(create).toHaveBeenCalledTimes(1);
  messages.stopDecryptWorker();
});

it('still opens rows deep in the chain from before the signing cutover, and only those', () => {
  const signer = generateSignIdentity();
  const index = 1500;
  const nonce = randomBytes(24);
  const payload = new Uint8Array(256);
  const body = new TextEncoder().encode(JSON.stringify({ t: 'msg', body: 'september', sent: 1, ratchet: { i: index } }));
  payload[0] = 2;
  new DataView(payload.buffer).setUint32(1, body.length, true);
  payload.set(body, 5);
  const ct = b64(sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(payload,
    messages.aad('ch', 'room', 1, undefined, index), null, nonce, messages.ratchetMsgKey(key, 'alice', index)));
  const openAt = (sentAt: number) => messages.decryptText('room', 1, key, b64(nonce), ct, 'ch', undefined, 'alice', { signPublicKey: [signer.signPublicKey], sentAt });
  expect(openAt(messages.SIGN_CUTOVER_MS - 1).body).toBe('september');
  const opens = vi.spyOn(sodium, 'crypto_aead_xchacha20poly1305_ietf_decrypt');
  expect(() => openAt(messages.SIGN_CUTOVER_MS)).toThrow();
  expect(opens.mock.calls.length).toBeLessThanOrEqual(102);
});

it.each(['room', 'dm_room'])('keeps a message that arrives while history is being decrypted (%s)', async (channel) => {
  const jobs: (() => void)[] = [];
  vi.stubGlobal('Worker', class {
    onmessage?: (event: MessageEvent) => void;
    postMessage({ id, args }: Messages.DecryptRequest) {
      jobs.push(() => this.onmessage?.(new MessageEvent('message', { data: { id, opened: messages.decryptText(...args) } })));
    }
    terminate() {}
  });
  const { api } = await import('../api/client');
  const { useAppStore } = await import('./appStore');
  const store = channel.startsWith('dm_')
    ? (await import('./dmChatStore')).useDmChatStore
    : (await import('./chatStore')).useChatStore;
  useAppStore.setState({ channelKeys: { [channel]: { 1: key } }, dmChannelKeys: { [channel]: { 1: key } } });
  const scope = channel.startsWith('dm_') ? 'dm' : 'ch';
  const wire = (id: number, body: string) => ({
    id, channel_id: channel, key_version: 1, sender_id: 'alice', sent_at: messages.SIGN_CUTOVER_MS + id, client_id: null,
    ...messages.encryptText(channel, 1, key, body, scope, undefined, false, { senderId: 'alice', index: id }, undefined, undefined, { deviceId: 'primary' }),
  });
  vi.mocked(api).mockResolvedValue({ messages: [wire(1, 'history')], has_more: false });
  store.setState({ messages: { [channel]: [] } });
  const unsubscribe = store.getState().wire();
  const loading = store.getState().loadHistory(channel);
  await vi.waitFor(() => expect(jobs).toHaveLength(1));
  for (const emit of listeners) emit({ type: scope === 'dm' ? 'dm:message' : 'message:new', message: wire(2, 'live') });
  await vi.waitFor(() => expect(jobs).toHaveLength(2));
  jobs[1]!();
  await vi.waitFor(() => expect(store.getState().messages[channel]).toHaveLength(1));
  jobs[0]!();
  await loading;
  unsubscribe();
  expect(store.getState().messages[channel]!.map((m) => m.body)).toEqual(['history', 'live']);
});
