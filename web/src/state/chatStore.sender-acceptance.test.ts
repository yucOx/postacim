import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { randomBytes } from '../crypto/bytes';
import { dhAnchor, newDhEphemeral } from '../crypto/dhratchet';
import { generateSignIdentity } from '../crypto/identity';
import { decryptText, encryptText, PAD_MAGIC_V5, type MsgScope } from '../crypto/message';
import { sodium, sodiumReady } from '../crypto/sodium';
import { useAppStore } from './appStore';
import { useAuthStore } from './authStore';
import { amSender, useChatStore } from './chatStore';
import { useDmChatStore } from './dmChatStore';

vi.mock('../api/client', () => ({ api: vi.fn() }));
vi.mock('../lib/signkeys', () => ({ refreshSignKeys: vi.fn(), resolveSignKeys: vi.fn() }));
import { resolveSignKeys } from '../lib/signkeys';

await sodiumReady;
const initialApp = useAppStore.getState();
const initialAuth = useAuthStore.getState();
const sign = generateSignIdentity();
beforeEach(() => {
  vi.mocked(api).mockReset();
  vi.mocked(resolveSignKeys).mockReturnValue([sign.signPublicKey]);
  useAuthStore.setState({ user: { id: 'viewer', nick: 'Viewer', avatar_updated_at: null } });
  useChatStore.setState({ messages: {} });
  useDmChatStore.setState({ messages: {} });
});
afterEach(() => {
  useAppStore.setState(initialApp, true);
  useAuthStore.setState(initialAuth, true);
  vi.restoreAllMocks();
});

// Encode historical payloads before real encryption/signing/MAC generation.
// Current writer emits v6; legacy v4/v5 readers allow an extra body sender field.
// Keys and authentication remain real; decryptText and store pipeline are never mocked.
function legacyFrame(frameVersion: 4 | 5, id: string, scope: MsgScope, epoch: Uint8Array, sender: string, bodySender: string) {
  const encrypt = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt;
  const encode = new TextEncoder();
  const decode = new TextDecoder();
  const payloadWriter = vi.spyOn(sodium, 'crypto_aead_xchacha20poly1305_ietf_encrypt').mockImplementationOnce((payload, ...rest) => {
    const bytes = payload as Uint8Array;
    const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1, true);
    const plain = JSON.parse(decode.decode(bytes.slice(5, 5 + length)));
    const json = encode.encode(JSON.stringify({ ...plain, sender_id: bodySender }));
    const legacy = new Uint8Array(Math.max(bytes.length, json.length + 5));
    legacy[0] = frameVersion === 5 ? PAD_MAGIC_V5 : 4;
    new DataView(legacy.buffer).setUint32(1, json.length, true);
    legacy.set(json, 5);
    return encrypt(legacy, ...rest);
  });
  const anchor = dhAnchor(scope, epoch, scope === 'dm' ? ['server-sender', 'viewer'] : undefined);
  const eph = newDhEphemeral();
  try {
    return encryptText(id, 1, epoch, 'legacy message', scope, undefined, false,
      { senderId: sender, index: 0 }, frameVersion === 4 ? { signPrivateKey: sign.signPrivateKey } : undefined,
      { dhPriv: eph.privateKey, dhPub: eph.publicKey, dhStep: 0, stepBase: 0, peerStaticPub: anchor.publicKey },
      frameVersion === 5 ? { deviceId: 'acceptance-device' } : undefined);
  } finally {
    payloadWriter.mockRestore();
  }
}

it('opens a sealed channel send as another user with window but no Worker', async () => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('Worker', undefined);
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  try {
    const epoch = randomBytes(32);
    useAppStore.setState({
      channelKeys: { room: { 1: epoch } },
      communities: [{ id: 'community', name: 'Test', role: 'member',
        members: [{ id: 'ada', nick: 'Ada', role: 'member' }],
        channels: [{ id: 'room', name: 'Room', type: 'text', key_version: 1, needs_rekey: false, my_wrapped_key: null }],
      }],
    });
    const viewer = useAuthStore.getState();
    useAuthStore.setState({ ...sign, user: { id: 'ada', nick: 'Ada', avatar_updated_at: null } });
    await useChatStore.getState().send('room', 'selam');
    const { nonce, ciphertext, key_version, client_id, sent_at_client } = vi.mocked(api).mock.calls[0][1]!.body as Record<string, unknown>;

    useAuthStore.setState(viewer, true);
    useAppStore.setState({ channelKeys: { room: { 1: epoch.slice() } } });
    vi.mocked(api).mockResolvedValueOnce({ messages: [{
      id: 1, channel_id: 'room', sender_id: null, sent_at: Date.now(),
      nonce, ciphertext, key_version, client_id, sent_at_client,
    }], has_more: false });
    await useChatStore.getState().loadHistory('room');
    expect(useChatStore.getState().messages.room[0]).toMatchObject({ senderId: 'ada', body: 'selam' });
  } finally {
    vi.unstubAllGlobals();
  }
});

describe.each(['ch', 'dm'] as const)('K1 %s actual history display pipeline', (scope) => {
  it.each([4, 5] as const)('v%i body sender cannot replace server sender for name/avatar/alignment', async (version) => {
    const id = `${scope}_sender_v${version}`;
    const epoch = randomBytes(32);
    const serverSender = 'server-sender';
    const bodySender = 'viewer';
    const frame = legacyFrame(version, id, scope, epoch, serverSender, bodySender);
    const anchor = dhAnchor(scope, epoch, scope === 'dm' ? [serverSender, bodySender] : undefined);
    // Prove fixture opens and actually carries conflicting sender metadata.
    expect(decryptText(id, 1, epoch, frame.nonce, frame.ciphertext, scope, undefined, serverSender,
      { signPublicKey: [sign.signPublicKey], sentAt: Date.parse('2026-12-25') }, { myPriv: anchor.privateKey }))
      .toMatchObject({ body: 'legacy message', sender_id: bodySender });
    useAppStore.setState({
      channelKeys: { [id]: { 1: epoch } }, dmChannelKeys: { [id]: { 1: epoch } },
      communities: [{ id: 'community', name: 'Test', role: 'member', channels: [], members: [{ id: serverSender, nick: 'Server Sender', role: 'member' }] }],
      dms: [{ id, peer: { id: serverSender, nick: 'Server Sender' }, key_version: 1, my_wrapped_key: null, last_message_at: null }], gdms: [],
    });
    vi.mocked(api).mockResolvedValueOnce({ messages: [{ id: version, channel_id: id, key_version: 1,
      sender_id: serverSender, nick: 'Server Sender', sent_at: Date.parse('2026-12-25'), ...frame }], has_more: false });
    const store = scope === 'ch' ? useChatStore : useDmChatStore;
    await store.getState().loadHistory(id);
    const displayed = store.getState().messages[id]![0]!;
    expect(displayed).toMatchObject({ body: 'legacy message', senderId: serverSender, nick: 'Server Sender' });
    // MessageRow uses senderId for Avatar and amSender for own-message alignment.
    expect(displayed.senderId).not.toBe(bodySender);
    expect(amSender(displayed)).toBe(false);
    useAuthStore.setState({ user: { id: serverSender, nick: 'Server Sender', avatar_updated_at: null } });
    expect(amSender(displayed)).toBe(true);
    expect(api).toHaveBeenCalledExactlyOnceWith(`${scope === 'ch' ? '/channels' : '/dms'}/${id}/messages?limit=50`);
  });
});

it.each(['ch', 'dm'])('%s keeps renewals across history replacement and store reload', async (scope) => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  try {
    const store = scope === 'ch' ? useChatStore : useDmChatStore;
    const id = scope === 'ch' ? 'channel' : 'dm_channel';
    vi.mocked(api).mockResolvedValue({ messages: [], has_more: false });
    store.getState().addSystemLine(id, 'X sohbet anahtarını yeniledi');
    await store.getState().loadHistory(id);
    expect(store.getState().messages[id]).toHaveLength(1);
    store.setState({ messages: {} });
    await store.getState().loadHistory(id);
    expect(store.getState().messages[id]).toMatchObject([{ system: true, body: 'X sohbet anahtarını yeniledi' }]);
    vi.mocked(api).mockResolvedValueOnce({ messages: [
      { id: 12, channel_id: id, sent_at: Date.now() + 1000, deleted: true },
    ], has_more: true });
    await store.getState().loadHistory(id);
    expect(store.getState().messages[id]?.map((row) => row.id)).toEqual([expect.any(Number), 12]);
    await store.getState().loadOlder(id);
    expect(api).toHaveBeenLastCalledWith(expect.stringContaining('before=12&limit=50'));
    useAuthStore.setState({ user: { id: 'another', nick: 'Another', avatar_updated_at: null } });
    await store.getState().loadHistory(id);
    expect(store.getState().messages[id]).toEqual([]);
    await store.getState().loadHistory('other');
    expect(store.getState().messages.other).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});
