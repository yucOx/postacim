import { Worker as NodeWorker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { randomBytes } from '../crypto/bytes';
import { generateSignIdentity } from '../crypto/identity';
import { sodium, sodiumReady } from '../crypto/sodium';
import { useAppStore } from './appStore';
import { useAuthStore } from './authStore';
import { onChatEvent, useChatStore } from './chatStore';
import { useDmChatStore } from './dmChatStore';

vi.mock('../api/client', () => ({ api: vi.fn() }));
vi.mock('../lib/signkeys', () => ({ refreshSignKeys: vi.fn(), resolveSignKeys: () => null }));
vi.mock('../ws/socket', () => ({ onServerEvent: (handler: unknown) => handler }));

await sodiumReady;

const initialApp = useAppStore.getState();
const initialAuth = useAuthStore.getState();
const signAda = generateSignIdentity();
const signBora = generateSignIdentity();

function makeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, String(value)),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
}

function makeWorkerTransport() {
  const worker = new NodeWorker(`
    const { parentPort, workerData } = require('node:worker_threads');
    require('tsx/cjs');
    globalThis.self = globalThis;
    globalThis.postMessage = data => parentPort.postMessage(data);
    require(workerData);
    parentPort.on('message', data => self.onmessage({ data }));
  `, { eval: true, workerData: fileURLToPath(new URL('../crypto/message.worker.ts', import.meta.url)) });
  const transport = {
    postMessage: (data: unknown) => worker.postMessage(data),
    terminate: () => void worker.terminate(),
  } as Worker;
  worker.on('message', data => transport.onmessage?.(new MessageEvent('message', { data })));
  worker.on('error', () => transport.onerror?.(new Event('error') as ErrorEvent));
  return { worker, transport };
}

function stubClientWindow(workerCtor: unknown) {
  const target = new EventTarget();
  vi.stubGlobal('window', {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    location: { hash: '', origin: 'https://test.invalid', pathname: '/', search: '', protocol: 'https:', host: 'test.invalid' },
  });
  vi.stubGlobal('Worker', workerCtor);
  vi.stubGlobal('localStorage', makeStorage());
  vi.stubGlobal('sessionStorage', makeStorage());
}

beforeEach(() => {
  vi.mocked(api).mockReset();
  vi.mocked(api).mockResolvedValue(undefined);
  useChatStore.setState({ messages: {}, hasMore: {} });
  useDmChatStore.setState({ messages: {}, hasMore: {}, decrypting: {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
  useAppStore.setState(initialApp, true);
  useAuthStore.setState(initialAuth, true);
  vi.restoreAllMocks();
});

async function roundtripScenario(mode: 'no-worker' | 'non-function-worker' | 'worker') {
  const epochDm = randomBytes(32);
  const epochGdm = randomBytes(32);
  const epochCh = randomBytes(32);
  const dmId = 'dm_ada_bora';
  const gdmId = 'gdm_group';
  const chId = 'ch_room';

  const workerHandle = mode === 'worker' ? makeWorkerTransport() : null;
  const createWorker = vi.fn();
  stubClientWindow(
    mode === 'worker'
      ? class {
          constructor(url: URL) {
            createWorker(url.pathname);
            return workerHandle!.transport;
          }
        }
      : mode === 'non-function-worker'
        ? {}
        : undefined,
  );
  try {
    // Sender: ada
    useAuthStore.setState({ ...signAda, deviceId: null, user: { id: 'ada', nick: 'ada', avatar_updated_at: null } });
    useAppStore.setState({
      dms: [{ id: dmId, peer: { id: 'bora', nick: 'bora' }, key_version: 1, my_wrapped_key: null, last_message_at: null }],
      gdms: [{ id: gdmId, name: 'grup', key_version: 1, creator_id: 'ada', rotation_pending: false, my_wrapped_key: null, last_message_at: null, members: [{ id: 'ada', nick: 'ada' }, { id: 'bora', nick: 'bora' }] }],
      dmChannelKeys: { [dmId]: { 1: epochDm }, [gdmId]: { 1: epochGdm } },
      channelKeys: { [chId]: { 1: epochCh } },
      communities: [{
        id: 'com',
        name: 'topluluk',
        role: 'owner',
        members: [{ id: 'ada', nick: 'ada', role: 'owner' }, { id: 'bora', nick: 'bora', role: 'member' }],
        channels: [{ id: chId, name: 'genel', type: 'text', key_version: 1, needs_rekey: false, my_wrapped_key: null }],
      }],
      publicKeys: {},
    });

    await useDmChatStore.getState().send(dmId, 'selam');
    await useDmChatStore.getState().send(dmId, 'ikinci');
    await useDmChatStore.getState().send(gdmId, 'gruba selam');
    await useDmChatStore.getState().send(gdmId, 'gruba iki');
    await useChatStore.getState().send(chId, 'hâlâ açık');
    await useChatStore.getState().send(chId, 'kanal iki');

    const dmCalls = vi.mocked(api).mock.calls.filter(([url]) => url === `/dms/${dmId}/messages`);
    const gdmCalls = vi.mocked(api).mock.calls.filter(([url]) => url === `/gdms/${gdmId}/messages`);
    const chCalls = vi.mocked(api).mock.calls.filter(([url]) => url === `/channels/${chId}/messages`);
    const dm1 = dmCalls[0]![1]!.body as Record<string, unknown>;
    const dm2 = dmCalls[1]![1]!.body as Record<string, unknown>;
    const gdm1 = gdmCalls[0]![1]!.body as Record<string, unknown>;
    const gdm2 = gdmCalls[1]![1]!.body as Record<string, unknown>;
    const ch1 = chCalls[0]![1]!.body as Record<string, unknown>;
    const ch2 = chCalls[1]![1]!.body as Record<string, unknown>;

    // Receiver: bora (fresh key copies, no sender ephemeral cache)
    useAuthStore.setState({ ...signBora, deviceId: null, user: { id: 'bora', nick: 'bora', avatar_updated_at: null } });
    useAppStore.setState({
      dms: [{ id: dmId, peer: { id: 'ada', nick: 'ada' }, key_version: 1, my_wrapped_key: null, last_message_at: null }],
      gdms: [{ id: gdmId, name: 'grup', key_version: 1, creator_id: 'ada', rotation_pending: false, my_wrapped_key: null, last_message_at: null, members: [{ id: 'ada', nick: 'ada' }, { id: 'bora', nick: 'bora' }] }],
      dmChannelKeys: { [dmId]: { 1: epochDm.slice() }, [gdmId]: { 1: epochGdm.slice() } },
      channelKeys: { [chId]: { 1: epochCh.slice() } },
      communities: [{
        id: 'com',
        name: 'topluluk',
        role: 'member',
        members: [{ id: 'ada', nick: 'ada', role: 'owner' }, { id: 'bora', nick: 'bora', role: 'member' }],
        channels: [{ id: chId, name: 'genel', type: 'text', key_version: 1, needs_rekey: false, my_wrapped_key: null }],
      }],
    });

    const opens = vi.spyOn(sodium, 'crypto_aead_xchacha20poly1305_ietf_decrypt');
    const now = Date.now();
    const row = (id: number, channelId: string, body: Record<string, unknown>, sealed: boolean) => ({
      id,
      channel_id: channelId,
      sender_id: sealed ? null : 'ada',
      nick: sealed ? null : 'ada',
      sent_at: now + id,
      key_version: body.key_version,
      nonce: body.nonce,
      ciphertext: body.ciphertext,
      client_id: body.client_id,
      sent_at_client: body.sent_at_client,
      reactions: [],
    });

    vi.mocked(api).mockResolvedValueOnce({
      messages: [row(1, dmId, dm1, false), row(2, dmId, dm2, true)],
      has_more: false,
    });
    await useDmChatStore.getState().loadHistory(dmId);
    expect(useDmChatStore.getState().messages[dmId]?.map((m) => [m.senderId, m.body])).toEqual([
      ['ada', 'selam'],
      ['ada', 'ikinci'],
    ]);

    vi.mocked(api).mockResolvedValueOnce({
      messages: [row(3, gdmId, gdm1, false), row(4, gdmId, gdm2, true)],
      has_more: false,
    });
    await useDmChatStore.getState().loadHistory(gdmId);
    expect(useDmChatStore.getState().messages[gdmId]?.map((m) => [m.senderId, m.body])).toEqual([
      ['ada', 'gruba selam'],
      ['ada', 'gruba iki'],
    ]);

    vi.mocked(api).mockResolvedValueOnce({
      messages: [row(5, chId, ch1, false), row(6, chId, ch2, true)],
      has_more: false,
    });
    await useChatStore.getState().loadHistory(chId);
    expect(useChatStore.getState().messages[chId]?.map((m) => [m.senderId, m.body])).toEqual([
      ['ada', 'hâlâ açık'],
      ['ada', 'kanal iki'],
    ]);

    if (mode === 'worker') {
      expect(createWorker).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/message\.worker\.ts$/));
      expect(opens).not.toHaveBeenCalled();
    } else {
      const handler = async () => {};
      expect(onChatEvent(handler)).toBe(handler);
    }
  } finally {
    await workerHandle?.worker.terminate();
  }
}

describe('cross-client send/receive decrypt across DM, GDM and channel', () => {
  it('decrypts with window defined and Worker undefined (client-flows environment)', async () => {
    await roundtripScenario('no-worker');
  });

  it('falls back synchronously when Worker is not a function', async () => {
    await roundtripScenario('non-function-worker');
  });

  it('decrypts through message.worker.ts when Worker is available', async () => {
    await roundtripScenario('worker');
  });
});
