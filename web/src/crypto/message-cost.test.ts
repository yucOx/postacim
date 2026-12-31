import { Worker as NodeWorker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { sodium, sodiumReady } from './sodium';
import { b64, randomBytes, unb64 } from './bytes';
import { clearDhKeyCaches, dhAnchor, newDhEphemeral } from './dhratchet';
import * as messages from './message';
import { api } from '../api/client';
import { useAppStore } from '../state/appStore';
import { useChatStore } from '../state/chatStore';
import { useDmChatStore } from '../state/dmChatStore';

vi.mock('../api/client', () => ({ api: vi.fn() }));
vi.mock('../lib/signkeys', () => ({ resolveSignKeys: () => null }));

await sodiumReady;
afterEach(() => vi.restoreAllMocks());

it.each([false, true])('bounds corrupt current message derivations (DH %s)', (dh) => {
  const key = randomBytes(32);
  const anchor = dhAnchor('ch', key);
  const eph = newDhEphemeral();
  const frame = messages.encryptText('room', 1, key, 'x'.repeat(60000), 'ch', undefined, false,
    { senderId: 'alice', index: 7 }, undefined, dh ? {
      dhPriv: eph.privateKey, dhPub: eph.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey,
    } : undefined, { deviceId: 'primary' });
  const ct = unb64(frame.ciphertext);
  ct[50] ^= 1;
  const hashes = vi.spyOn(sodium, 'crypto_generichash');
  const opens = vi.spyOn(sodium, 'crypto_aead_xchacha20poly1305_ietf_decrypt');
  expect(() => messages.decryptText('room', 1, key, frame.nonce, b64(ct), 'ch', undefined,
    undefined, undefined, { myPriv: anchor.privateKey }, ['bob', 'alice'])).toThrow(messages.DecryptError);
  expect(hashes.mock.calls.length).toBeLessThanOrEqual(10);
  expect(opens).toHaveBeenCalledTimes(1);
});

it('derives one message key at the last DH offset even with a cold chain', () => {
  const key = randomBytes(32);
  const anchor = dhAnchor('ch', key);
  const eph = newDhEphemeral();
  const frame = messages.encryptText('room', 1, key, 'cold', 'ch', undefined, false,
    { senderId: 'alice', index: 10099 }, undefined, {
      dhPriv: eph.privateKey, dhPub: eph.publicKey, dhStep: 100, stepBase: 10000, peerStaticPub: anchor.publicKey,
    }, { deviceId: 'primary' });
  clearDhKeyCaches();
  const ct = unb64(frame.ciphertext);
  ct[50] ^= 1;
  const hashes = vi.spyOn(sodium, 'crypto_generichash');
  expect(() => messages.decryptText('room', 1, key, frame.nonce, b64(ct), 'ch', undefined,
    'alice', undefined, { myPriv: anchor.privateKey })).toThrow(messages.DecryptError);
  // Distinguish the chain's sequential "step" hashes from per-index "msg" keys.
  const label = new TextDecoder();
  expect(hashes.mock.calls.filter(([, input]) =>
    input instanceof Uint8Array && input.length === 35 && label.decode(input.subarray(32)) === 'msg',
  )).toHaveLength(1);
});

it('bounds unmarked legacy ratchet scans and still opens headerless JSON', () => {
  const key = randomBytes(32);
  const old = messages.encryptText('room', 1, key, 'old', 'ch', undefined, true);
  expect(messages.decryptText('room', 1, key, old.nonce, old.ciphertext, 'ch', undefined, 'alice').body).toBe('old');
  const opens = vi.spyOn(sodium, 'crypto_aead_xchacha20poly1305_ietf_decrypt');
  expect(() => messages.decryptText('room', 1, key, old.nonce, b64(randomBytes(272)), 'ch', undefined, 'alice')).toThrow();
  expect(opens.mock.calls.length).toBeLessThanOrEqual(102);
});

it('queues legacy decryption without running sodium on UI thread', async () => {
  const key = randomBytes(32);
  const frame = messages.encryptText('room', 1, key, 'legacy', 'ch', undefined, true);
  const opens = vi.spyOn(sodium, 'crypto_aead_xchacha20poly1305_ietf_decrypt');
  // Run the actual worker entry point with a Node transport for Vitest.
  const worker = new NodeWorker(`
    const { parentPort, workerData } = require('node:worker_threads');
    require('tsx/cjs');
    globalThis.self = globalThis;
    globalThis.postMessage = data => parentPort.postMessage(data);
    require(workerData);
    parentPort.on('message', data => self.onmessage({ data }));
  `, { eval: true, workerData: fileURLToPath(new URL('./message.worker.ts', import.meta.url)) });
  const transport = {
    postMessage: (data: unknown) => worker.postMessage(data),
    terminate: () => void worker.terminate(),
  } as Worker;
  worker.on('message', data => transport.onmessage?.(new MessageEvent('message', { data })));
  worker.on('error', () => transport.onerror?.(new Event('error') as ErrorEvent));
  const initialApp = useAppStore.getState();
  const initialChat = useChatStore.getState();
  const initialDm = useDmChatStore.getState();
  const createWorker = vi.fn();
  vi.stubGlobal('Worker', class {
    constructor(url: URL) {
      createWorker(url.pathname);
      return transport;
    }
  });
  try {
    useAppStore.setState({
      channelKeys: { room: { 1: key } },
      dmChannelKeys: { dm_room: { 1: key } },
    });
    for (const [channel, scope, store] of [
      ['room', 'ch', useChatStore], ['dm_room', 'dm', useDmChatStore],
    ] as const) {
      const row = messages.encryptText(channel, 1, key, 'history', scope, undefined, true);
      vi.mocked(api).mockResolvedValueOnce({ messages: [{
        id: 1, channel_id: channel, key_version: 1, sender_id: 'alice',
        sent_at: messages.SIGN_CUTOVER_MS - 1, ...row,
      }], has_more: false });
      await store.getState().loadHistory(channel);
      expect(store.getState().messages[channel]?.[0]?.body).toBe('history');
      expect(opens).not.toHaveBeenCalled();
    }
    expect(createWorker).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/message\.worker\.ts$/));
    const pending = messages.decryptInWorker(() => transport,
      'room', 1, key, frame.nonce, frame.ciphertext, 'ch', undefined, 'alice');
    expect(opens).not.toHaveBeenCalled();
    await expect(pending).resolves.toMatchObject({ body: 'legacy' });
    const junk = messages.decryptInWorker(() => transport,
      'room', 1, key, frame.nonce, b64(randomBytes(61456)), 'ch', undefined, 'alice',
      undefined, { myPriv: randomBytes(32) });
    await expect(junk).rejects.toMatchObject({ permanent: true });
    expect(opens).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    useAppStore.setState(initialApp, true);
    useChatStore.setState(initialChat, true);
    useDmChatStore.setState(initialDm, true);
    await worker.terminate();
  }
});

it('opens an unmarked padded v2 row at the last legacy index', () => {
  const key = randomBytes(32);
  const nonce = randomBytes(24);
  const payload = new Uint8Array(256);
  const body = new TextEncoder().encode(JSON.stringify({ t: 'msg', body: 'old', sent: 1, ratchet: { i: 99 } }));
  payload[0] = 2;
  new DataView(payload.buffer).setUint32(1, body.length, true);
  payload.set(body, 5);
  const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(payload,
    messages.aad('ch', 'room', 1, undefined, 99), null, nonce, messages.ratchetMsgKey(key, 'alice', 99));
  expect(messages.decryptText('room', 1, key, b64(nonce), b64(ct), 'ch', undefined, 'alice').body).toBe('old');
});
