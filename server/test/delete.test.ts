// Account deletion: one transaction wipes identity, authored messages, DMs
// and owned communities; gdm creator role transfers. Other users untouched.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { signWrappedKey } from '../../web/src/lib/keyenvelopes';
import { startServer, makeUser, inviteJoin, authMaterialFor, type TestServer, type TestUser } from './helpers';

let srv: TestServer;
let alice: TestUser, bob: TestUser;

const NONCE = 'A'.repeat(32);
const CT = 'Q'.repeat(24);
const W = (c: string): string => c.repeat(48);
const capabilityFor = (index: number): string => 'A'.repeat(42) + String.fromCharCode(65 + index) + '=';

function seedLegacyMessage(dataDir: string, channelId: string, table: 'messages' | 'gdm_messages', index: number): number {
  const database = new Database(path.join(dataDir, 'posta.db'));
  database.pragma('foreign_keys = OFF');
  const row = database
    .prepare(`INSERT INTO ${table}(channel_id, sender_id, key_version, nonce, ciphertext, sent_at, capability)
              VALUES (?, '__sealed__', 1, ?, ?, ?, ?)`)
    .run(channelId, NONCE, CT, Date.now(), capabilityFor(index));
  database.close();
  return Number(row.lastInsertRowid);
}

interface Channel {
  id: string;
  name: string;
  type: 'text' | 'voice';
  key_version: number;
  needs_rekey: boolean;
}

async function friend(a: TestUser, b: TestUser): Promise<void> {
  expect((await a.call('POST', '/friends/requests', { nick: b.nick })).status).toBe(204);
  expect((await b.call('POST', `/friends/requests/${a.userId}/accept`, {})).status).toBe(204);
}

async function createCommunity(u: TestUser, name: string): Promise<{ id: string; channels: Channel[] }> {
  const r = await u.call('POST', '/communities', {
    name,
    channels: [{ name: 'genel', type: 'text', wrapped_key: 'T'.repeat(48) }],
  });
  if (r.status !== 201) throw new Error(`createCommunity: ${r.status} ${await r.text()}`);
  const j = (await r.json()) as { community: { id: string }; channels: Channel[] };
  return { id: j.community.id, channels: j.channels };
}

beforeAll(async () => {
  srv = await startServer();
  alice = await makeUser(srv.baseUrl, 'da');
  bob = await makeUser(srv.baseUrl, 'db');
  await friend(alice, bob);
});

afterAll(() => (srv ? srv.stop() : undefined));

describe('DELETE /users/me', () => {
  it('setup: both sides leave data behind', async () => {
    // bob's community + his own message — must survive alice's deletion
    const bc = await createCommunity(bob, 'bob-com');
    await bob.call('POST', `/channels/${bc.channels[0]!.id}/messages`, {
      key_version: 1,
      nonce: NONCE,
      ciphertext: CT,
    });
    expect(await inviteJoin(bob, alice, bc.id, [
      { channel_id: bc.channels[0]!.id, wrapped_key: 'A'.repeat(48) },
    ])).toBe(204);
    // alice's message inside bob's community
    expect(
      (await alice.call('POST', `/channels/${bc.channels[0]!.id}/messages`, {
        sealed_sender: true,
        capability: capabilityFor(1),
        key_version: 1,
        nonce: NONCE,
        ciphertext: CT,
      })).status,
    ).toBe(201);
    // alice's own community
    await alice.call('POST', '/communities', {
      name: 'alice-com',
      channels: [{ name: 'genel', type: 'text', wrapped_key: 'T'.repeat(48) }],
    });
    // gdm created by alice with bob; alice sends a message
    const gdm = await alice.call('POST', '/gdms', {
      name: 'ikili',
      member_ids: [bob.userId],
      wrapped_keys: [
        { user_id: alice.userId, wrapped_key: W('A') },
        { user_id: bob.userId, wrapped_key: W('B') },
      ],
    });
    expect(gdm.status).toBe(201);
    const gdmId = ((await gdm.json()) as { channel: { id: string } }).channel.id;
    expect(
      (await alice.call('POST', `/gdms/${gdmId}/messages`, {
        sealed_sender: true,
        capability: capabilityFor(2),
        key_version: 1,
        nonce: NONCE,
        ciphertext: CT,
      })).status,
    ).toBe(201);
    const ownerRow = seedLegacyMessage(srv.dataDir, bc.channels[0]!.id, 'messages', 3);
    expect((await bob.call('DELETE', `/messages/ch/${bc.channels[0]!.id}/${ownerRow}`)).status).toBe(200);
    const memberRow = seedLegacyMessage(srv.dataDir, bc.channels[0]!.id, 'messages', 4);
    expect((await alice.call('DELETE', `/messages/ch/${bc.channels[0]!.id}/${memberRow}`)).status).toBe(403);
    const creatorRow = seedLegacyMessage(srv.dataDir, gdmId, 'gdm_messages', 5);
    expect((await alice.call('DELETE', `/messages/gdm/${gdmId}/${creatorRow}`)).status).toBe(200);
    // dm alice ↔ bob with an authored message
    const dm = await alice.call('POST', '/dms', {
      user_id: bob.userId,
      wrapped_keys: [
        { user_id: alice.userId, wrapped_key: W('A') },
        { user_id: bob.userId, wrapped_key: W('B') },
      ],
    });
    expect(dm.status).toBe(201);
    const dmId = ((await dm.json()) as { channel: { id: string } }).channel.id;
    expect(
      (await alice.call('POST', `/dms/${dmId}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT })).status,
    ).toBe(201);
  });

  it('wipes the account + authored data; creator role transfers; bob untouched', async () => {
    expect((await alice.call('DELETE', '/users/me', { auth_material: await authMaterialFor(alice) })).status).toBe(200);
    // identity + sessions gone
    expect((await alice.call('GET', '/auth/me')).status).toBe(401);
    // bob's community survives; alice's community does not; alice's message
    // rows are gone from bob's channel history
    const boot = (await (await bob.call('GET', '/bootstrap')).json()) as {
      gdms: { name: string; rotation_pending: boolean }[];
      communities: { name: string; channels: Channel[] }[];
    };
    expect(boot.communities.some((c) => c.name === 'alice-com')).toBe(false);
    const bobCom = boot.communities.find((c) => c.name === 'bob-com')!;
    expect(bobCom).toBeTruthy();
    expect(bobCom.channels[0]!.needs_rekey).toBe(true);
    expect(boot.gdms.find((g) => g.name === 'ikili')?.rotation_pending).toBe(true);
    const hist = (await (await bob.call('GET', `/channels/${bobCom.channels[0]!.id}/messages`)).json()) as {
      messages: { sender_id: string | null; deleted: number }[];
    };
    // Tombstoned rows remain visible in history listings.
    expect(hist.messages).toHaveLength(3);
    expect(hist.messages.filter((m) => m.sender_id === bob.userId)).toHaveLength(1);
    expect(hist.messages.filter((m) => m.sender_id === null)).toHaveLength(2);
    expect(hist.messages.filter((m) => m.sender_id === null && m.deleted === 1)).toHaveLength(1);
    expect(hist.messages.filter((m) => m.sender_id === null && m.deleted === 0)).toHaveLength(1);
    expect(hist.messages.some((m) => m.sender_id === alice.userId)).toBe(false);
    // dm channel deleted for both sides
    const dms = (await (await bob.call('GET', '/dms')).json()) as { dms: unknown[] };
    expect(dms.dms).toHaveLength(0);
    // gdm survives; creator role handed to bob; alice no longer a member
    const gdms = (await (await bob.call('GET', '/gdms')).json()) as {
      gdms: { creator_id: string; members: { id: string }[] }[];
    };
    expect(gdms.gdms).toHaveLength(1);
    expect(gdms.gdms[0]!.creator_id).toBe(bob.userId);
    expect(gdms.gdms[0]!.members.some((m) => m.id === alice.userId)).toBe(false);
  });

  it('marks a non-creator departure and allows just one rotation at the pending version', async () => {
    const departing = await makeUser(srv.baseUrl, 'depart');
    await friend(bob, departing);
    const created = await bob.call('POST', '/gdms', {
      name: 'member departure',
      member_ids: [departing.userId],
      wrapped_keys: [
        { user_id: bob.userId, wrapped_key: W('B') },
        { user_id: departing.userId, wrapped_key: W('D') },
      ],
    });
    expect(created.status).toBe(201);
    const { channel } = await created.json() as { channel: { id: string } };
    const pending = async () => {
      const boot = await bob.call('GET', '/bootstrap');
      expect(boot.status).toBe(200);
      const { gdms } = await boot.json() as { gdms: { id: string; rotation_pending: boolean }[] };
      return gdms.find((group) => group.id === channel.id)?.rotation_pending;
    };
    expect(await pending()).toBe(false);
    expect((await departing.call('DELETE', '/users/me', { auth_material: await authMaterialFor(departing) })).status).toBe(200);
    expect(await pending()).toBe(true);
    const rotate = () => bob.call('POST', `/gdms/${channel.id}/rotate`, {
      key_version: 2,
      wrapped_keys: [signWrappedKey(channel.id, 2, bob.userId, W('R'), bob.userId, bob.sign.signPrivateKey)],
    });
    expect((await rotate()).status).toBe(204);
    expect(await pending()).toBe(false);
    expect((await rotate()).status).toBe(409);
  });
});
