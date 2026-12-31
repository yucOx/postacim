import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { b64 } from '../../web/src/crypto/bytes';
import { deriveKeys } from '../../web/src/crypto/argon2';
import { makeUser, startServer, type TestServer, type TestUser } from './helpers';

let srv: TestServer;
const W = (c: string): string => c.repeat(48);
const NONCE = 'A'.repeat(32);
const CT = 'Q'.repeat(24);
const CT2 = 'R'.repeat(24);

async function friend(a: TestUser, b: TestUser): Promise<void> {
  expect((await a.call('POST', '/friends/requests', { nick: b.nick })).status).toBe(204);
  expect((await b.call('POST', `/friends/requests/${a.userId}/accept`, {})).status).toBe(204);
}

async function openDm(a: TestUser, b: TestUser): Promise<string> {
  const r = await a.call('POST', '/dms', {
    user_id: b.userId,
    wrapped_keys: [
      { user_id: a.userId, wrapped_key: W('A') },
      { user_id: b.userId, wrapped_key: W('B') },
    ],
  });
  expect(r.status).toBe(201);
  return ((await r.json()) as { channel: { id: string } }).channel.id;
}

async function wsCollect(token: string): Promise<{
  send: (frame: Record<string, unknown>) => void;
  events: { type: string; [key: string]: unknown }[];
  close: () => void;
}> {
  const { WebSocket } = await import('ws');
  const ws = new WebSocket(srv.baseUrl.replace('/api', '').replace(/^http/, 'ws') + '/ws', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const events: { type: string; [key: string]: unknown }[] = [];
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ws ready timeout')), 5000);
    ws.on('message', (d: { toString(): string }) => {
      const event = JSON.parse(d.toString()) as { type: string };
      if (event.type === 'ready') {
        clearTimeout(timer);
        resolve();
      }
    });
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token })));
    ws.on('error', reject);
  });
  ws.on('message', (d: { toString(): string }) => events.push(JSON.parse(d.toString())));
  return { send: (frame) => ws.send(JSON.stringify(frame)), events, close: () => ws.close() };
}

beforeAll(async () => {
  srv = await startServer();
});
afterAll(() => srv.stop());

describe('Y11 DM wrapped-key row protection (red phase)', () => {
  it('Y11 peer active wrapped_key survives a member write aimed at the peer', async () => {
    // Pre-fix failure: route updates any member row, so attacker value is served as peer key.
    const alice = await makeUser(srv.baseUrl, 'y11a');
    const bob = await makeUser(srv.baseUrl, 'y11b');
    await friend(alice, bob);
    const dmId = await openDm(alice, bob);
    const attack = await alice.call('POST', `/channels/${dmId}/wrapped-keys`, {
      wrapped_keys: [{ user_id: bob.userId, wrapped_key: W('X') }],
    });
    expect(attack.status).toBe(204);
    const boot = (await (await bob.call('GET', '/bootstrap')).json()) as {
      dms: { id: string; my_wrapped_key: string | null }[];
    };
    expect(boot.dms.find((dm) => dm.id === dmId)?.my_wrapped_key).toBe(W('B'));
  });

  it('Y11 blocked user cannot write peer wrapped_key row', async () => {
    // Pre-fix failure: blocked member still receives 204 and replaces peer active row.
    const alice = await makeUser(srv.baseUrl, 'y11c');
    const bob = await makeUser(srv.baseUrl, 'y11d');
    await friend(alice, bob);
    const dmId = await openDm(alice, bob);
    expect((await bob.call('POST', `/users/${alice.userId}/block`, {})).status).toBe(204);
    const attack = await alice.call('POST', `/channels/${dmId}/wrapped-keys`, {
      wrapped_keys: [{ user_id: bob.userId, wrapped_key: W('Y') }],
    });
    const boot = (await (await bob.call('GET', '/bootstrap')).json()) as {
      dms: { id: string; my_wrapped_key: string | null }[];
    };
    const peerKey = boot.dms.find((dm) => dm.id === dmId)?.my_wrapped_key;
    expect(attack.status >= 400 || peerKey === W('B')).toBe(true);
  });
});

describe('Y15 blocked DM delivery and reaction constraints (red phase)', () => {
  it('Y15 blocked sender is rejected for DM ring and typing WS events', async () => {
    // Pre-fix failure: WS relays call:ring, dm:voice and typing despite recipient block.
    const alice = await makeUser(srv.baseUrl, 'y15a');
    const bob = await makeUser(srv.baseUrl, 'y15b');
    await friend(alice, bob);
    const dmId = await openDm(alice, bob);
    expect((await bob.call('POST', `/users/${alice.userId}/block`, {})).status).toBe(204);
    const listener = await wsCollect(bob.token);
    const before = listener.events.length;
    const sender = await wsCollect(alice.token);
    sender.send({ type: 'call:ring', channel_id: dmId });
    sender.send({ type: 'dm:voice', channel_id: dmId, in: true });
    sender.send({ type: 'typing', channel_id: dmId });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(listener.events.slice(before).some((e) => e.type === 'call:incoming')).toBe(false);
    expect(listener.events.slice(before).some((e) => e.type === 'channel:typing')).toBe(false);
    expect(listener.events.slice(before).some((e) => e.type === 'dm:voice')).toBe(false);
    sender.close();
    listener.close();
  });

  it('Y15 blocked sender reaction post rejects non-emoji text and any reaction', async () => {
    // Pre-fix failure: DM reaction route accepts arbitrary text and ignores block state.
    const alice = await makeUser(srv.baseUrl, 'y15c');
    const bob = await makeUser(srv.baseUrl, 'y15d');
    await friend(alice, bob);
    const dmId = await openDm(alice, bob);
    const sent = await alice.call('POST', `/dms/${dmId}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT });
    const msgId = ((await sent.json()) as { id: number }).id;
    expect((await bob.call('POST', `/users/${alice.userId}/block`, {})).status).toBe(204);
    expect((await alice.call('POST', `/dms/${dmId}/messages/${msgId}/reactions`, { emoji: 'plain text' })).status).toBeGreaterThanOrEqual(400);
    expect((await alice.call('POST', `/dms/${dmId}/messages/${msgId}/reactions`, { emoji: '👍' })).status).toBeGreaterThanOrEqual(400);
  });

  it('Y15 allows five distinct DM reactions per user and frees a slot on removal', async () => {
    const alice = await makeUser(srv.baseUrl, 'y15e');
    const bob = await makeUser(srv.baseUrl, 'y15f');
    await friend(alice, bob);
    const dmId = await openDm(alice, bob);
    const sent = await alice.call('POST', `/dms/${dmId}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT });
    const msgId = ((await sent.json()) as { id: number }).id;
    const path = `/dms/${dmId}/messages/${msgId}/reactions`;
    const add = (emoji: string) => bob.call('POST', path, { emoji });
    const remove = (emoji: string) => bob.call('DELETE', `${path}?emoji=${encodeURIComponent(emoji)}`);
    expect((await add('plain text')).status).toBe(400);
    for (const emoji of ['👍', '😀', '🔥', '🎉', '👏']) {
      expect((await add(emoji)).status).toBe(204);
    }
    const sixth = await add('🚀');
    expect(sixth.status).toBe(400);
    expect(await sixth.json()).toEqual({ error: 'mesajda emoji sınırı' });
    expect((await remove('👍')).status).toBe(204);
    expect((await add('🚀')).status).toBe(204);
    expect((await remove('🚀')).status).toBe(204);
    expect((await add('👍')).status).toBe(204);
  });

  it('Y15 blocked sender cannot edit an existing DM message', async () => {
    // Pre-fix failure: DM edit checks authorship but not recipient block state.
    const alice = await makeUser(srv.baseUrl, 'y15g');
    const bob = await makeUser(srv.baseUrl, 'y15h');
    await friend(alice, bob);
    const dmId = await openDm(alice, bob);
    const sent = await alice.call('POST', `/dms/${dmId}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT });
    const msgId = ((await sent.json()) as { id: number }).id;
    expect((await bob.call('POST', `/users/${alice.userId}/block`, {})).status).toBe(204);
    expect((await alice.call('PATCH', `/messages/dm/${dmId}/${msgId}`, { key_version: 1, nonce: NONCE, ciphertext: CT2 })).status).toBeGreaterThanOrEqual(400);
  });

  it('Y15 community invite to blocked target is rejected and emits no popup', async () => {
    // Pre-fix failure: member invite route creates invite and community:invite popup without block check.
    const inviter = await makeUser(srv.baseUrl, 'y15i');
    const target = await makeUser(srv.baseUrl, 'y15j');
    const community = await inviter.call('POST', '/communities', { name: 'Y15 invite', channels: [{ name: 'general', type: 'text', wrapped_key: W('T') }] });
    const communityId = ((await community.json()) as { community: { id: string } }).community.id;
    expect((await target.call('POST', `/users/${inviter.userId}/block`, {})).status).toBe(204);
    const listener = await wsCollect(target.token);
    const invite = await inviter.call('POST', `/communities/${communityId}/members`, { user_id: target.userId, wrapped_keys: [{ channel_id: ((await (await inviter.call('GET', '/bootstrap')).json()) as { communities: { id: string; channels: { id: string }[] }[] }).communities.find((c) => c.id === communityId)!.channels[0]!.id, wrapped_key: W('K') }] });
    expect(invite.status).toBeGreaterThanOrEqual(400);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(listener.events.some((e) => e.type === 'community:invite')).toBe(false);
    listener.close();
  });
});

describe('Y17 account deletion proof (red phase)', () => {
  it('Y17 deletion without password proof is rejected and account survives', async () => {
    // Pre-fix failure: no PIN means open session can delete without any proof.
    const user = await makeUser(srv.baseUrl, 'y17a');
    expect((await user.call('DELETE', '/users/me')).status).toBeGreaterThanOrEqual(400);
    expect((await user.call('GET', '/auth/me')).status).toBe(200);
  });

  it('Y17 deletion with correct auth material succeeds', async () => {
    // Pre-fix failure: endpoint does not accept password auth material as deletion proof.
    const user = await makeUser(srv.baseUrl, 'y17b');
    const authMaterial = b64((await deriveKeys(user.password, user.salt)).authMaterial);
    expect((await user.call('DELETE', '/users/me', { auth_material: authMaterial })).status).toBe(200);
  });

  it('Y17 deletion with wrong proof is rejected and account survives', async () => {
    // Pre-fix failure: no-PIN account ignores wrong proof and deletes anyway.
    const user = await makeUser(srv.baseUrl, 'y17c');
    expect((await user.call('DELETE', '/users/me', { auth_material: 'wrong-proof' })).status).toBeGreaterThanOrEqual(400);
    expect((await user.call('GET', '/auth/me')).status).toBe(200);
  });
});
