import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { inviteJoin, makeUser, startServer, type TestServer, type TestUser } from './helpers';

const NONCE = 'A'.repeat(32);
const CT = 'Q'.repeat(24);
const capabilityFor = (index: number): string => 'A'.repeat(42) + String.fromCharCode(65 + index) + '=';

let srv: TestServer;
let owner: TestUser;
let member: TestUser;
let channelId: string;

beforeAll(async () => {
  srv = await startServer();
  owner = await makeUser(srv.baseUrl, 'sealed-owner');
  member = await makeUser(srv.baseUrl, 'sealed-member');
  const created = await owner.call('POST', '/communities', {
    name: 'sealed-community',
    channels: [{ name: 'genel', type: 'text', wrapped_key: 'T'.repeat(48) }],
  });
  expect(created.status).toBe(201);
  const body = (await created.json()) as { community: { id: string }; channels: { id: string }[] };
  channelId = body.channels[0]!.id;
  expect(await inviteJoin(owner, member, body.community.id, [{ channel_id: channelId, wrapped_key: 'M'.repeat(48) }])).toBe(204);
});

afterAll(() => (srv ? srv.stop() : undefined));

describe('sealed sender shutdown', () => {
  it('stores authenticated sender for sealed channel messages', async () => {
    const sent = await owner.call('POST', `/channels/${channelId}/messages`, {
      sealed_sender: true,
      capability: capabilityFor(1),
      key_version: 1,
      nonce: NONCE,
      ciphertext: CT,
    });
    expect(sent.status).toBe(201);
    const history = await member.call('GET', `/channels/${channelId}/messages`);
    expect(history.status).toBe(200);
    const body = (await history.json()) as { messages: { sender_id: string; nick: string }[] };
    expect(body.messages.at(-1)).toMatchObject({ sender_id: owner.userId, nick: owner.nick });
  });

  it('stores authenticated sender for sealed DM and group messages', async () => {
    expect((await owner.call('POST', '/friends/requests', { nick: member.nick })).status).toBe(204);
    expect((await member.call('POST', `/friends/requests/${owner.userId}/accept`, {})).status).toBe(204);
    const dm = await owner.call('POST', '/dms', {
      user_id: member.userId,
      wrapped_keys: [
        { user_id: owner.userId, wrapped_key: 'A'.repeat(48) },
        { user_id: member.userId, wrapped_key: 'B'.repeat(48) },
      ],
    });
    expect(dm.status).toBe(201);
    const dmId = ((await dm.json()) as { channel: { id: string } }).channel.id;
    expect((await owner.call('POST', `/dms/${dmId}/messages`, {
      sealed_sender: true,
      capability: capabilityFor(2),
      key_version: 1,
      nonce: NONCE,
      ciphertext: CT,
    })).status).toBe(201);
    const gdm = await owner.call('POST', '/gdms', {
      name: 'sealed-group',
      member_ids: [member.userId],
      wrapped_keys: [
        { user_id: owner.userId, wrapped_key: 'C'.repeat(48) },
        { user_id: member.userId, wrapped_key: 'D'.repeat(48) },
      ],
    });
    expect(gdm.status).toBe(201);
    const gdmId = ((await gdm.json()) as { channel: { id: string } }).channel.id;
    expect((await owner.call('POST', `/gdms/${gdmId}/messages`, {
      sealed_sender: true,
      capability: capabilityFor(3),
      key_version: 1,
      nonce: NONCE,
      ciphertext: CT,
    })).status).toBe(201);
  });

  it('keeps legacy sealed rows anonymous beside new attributed rows', async () => {
    const database = new Database(path.join(srv.dataDir, 'posta.db'));
    database.pragma('foreign_keys = OFF');
    const legacy = database
      .prepare(`INSERT INTO messages(channel_id, sender_id, key_version, nonce, ciphertext, sent_at, capability)
                VALUES (?, '__sealed__', 1, ?, ?, ?, ?)`)
      .run(channelId, NONCE, CT, Date.now(), capabilityFor(4));
    database.close();
    expect(Number(legacy.lastInsertRowid)).toBeGreaterThan(0);
    const sent = await owner.call('POST', `/channels/${channelId}/messages`, {
      key_version: 1,
      nonce: NONCE,
      ciphertext: CT,
    });
    expect(sent.status).toBe(201);
    const history = await member.call('GET', `/channels/${channelId}/messages`);
    const body = (await history.json()) as { messages: { sender_id: string | null; nick: string | null }[] };
    expect(body.messages.at(-2)).toMatchObject({ sender_id: null, nick: null });
    expect(body.messages.at(-1)).toMatchObject({ sender_id: owner.userId, nick: owner.nick });
  });
});
