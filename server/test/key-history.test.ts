import { afterAll, beforeAll, expect, it } from 'vitest';
import { inviteJoin, makeUser, signedBy, startServer, type TestServer, type TestUser } from './helpers';
import { b64, randomBytes } from '../../web/src/crypto/bytes';
import { wrapKeyFor } from '../../web/src/crypto/identity';

interface KeyRow { channel_id: string; key_version: number; wrapped_key: string; signer_id: string | null; signature: string | null }
interface Channel { id: string; key_version: number; my_wrapped_key: string | null }
interface Bootstrap {
  my_key_history: KeyRow[];
  communities: { id: string; channels: Channel[] }[];
  gdms: (Channel & { members: { id: string }[] })[];
}
let srv: TestServer;
let owner: TestUser, early: TestUser, late: TestUser, last: TestUser;
beforeAll(async () => {
  srv = await startServer();
  owner = await makeUser(srv.baseUrl, 'historyo');
  early = await makeUser(srv.baseUrl, 'historye');
  late = await makeUser(srv.baseUrl, 'historyl');
  last = await makeUser(srv.baseUrl, 'historyx');
});
afterAll(() => srv?.stop());

type Entry = { user_id: string; wrapped_key: string; signer_id?: string; signature?: string };
function epoch(users: TestUser[], key = randomBytes(32)): Entry[] {
  return users.map((u) => ({ user_id: u.userId, wrapped_key: wrapKeyFor(key, b64(u.id.publicKey)) }));
}
async function bootstrap(user: TestUser): Promise<Bootstrap> {
  const response = await user.call('GET', '/bootstrap');
  expect(response.status).toBe(200);
  return await response.json() as Bootstrap;
}
function history(boot: Bootstrap, id: string) {
  return boot.my_key_history.filter((row) => row.channel_id === id).sort((a, b) => a.key_version - b.key_version);
}
function row(id: string, version: number, keys: ReturnType<typeof epoch>, user: TestUser): KeyRow {
  const own = keys.find((k) => k.user_id === user.userId)!;
  return { channel_id: id, key_version: version, wrapped_key: own.wrapped_key, signer_id: own.signer_id ?? null, signature: own.signature ?? null };
}
function current(channel: Channel | undefined, id: string, version: number, keys: ReturnType<typeof epoch>, user: TestUser) {
  expect(channel).toMatchObject({ id, key_version: version, my_wrapped_key: row(id, version, keys, user).wrapped_key });
}

it('Y13/K13: channel returns only own old epochs, current key, and nothing after kick; rotates without PQ', async () => {
  const v1 = epoch([owner, early]);
  const created = await owner.call('POST', '/communities', {
    name: 'key-history', channels: [{ name: 'history', type: 'text', wrapped_key: v1[0]!.wrapped_key }],
  });
  expect(created.status).toBe(201);
  const { community, channels } = await created.json() as { community: { id: string }; channels: { id: string }[] };
  const id = channels[0]!.id;
  expect(await inviteJoin(owner, early, community.id, [{ channel_id: id, wrapped_key: v1[1]!.wrapped_key }])).toBe(204);
  expect(history(await bootstrap(owner), id)).toEqual([]);

  const key2 = randomBytes(32);
  // new versions must be signed (K11); the late member's own box arrives via invite
  const v2 = [...signedBy(owner, epoch([owner, early], key2)), ...epoch([late], key2)];
  expect((await owner.call('POST', `/channels/${id}/rotate`, { key_version: 2, wrapped_keys: v2.slice(0, 2) })).status).toBe(204);
  // Late member gets only their v2 sealed box, never another member's v1 row.
  expect(await inviteJoin(owner, late, community.id, [{ channel_id: id, wrapped_key: v2[2]!.wrapped_key }])).toBe(204);
  const lateAtJoin = await bootstrap(late);
  expect(history(lateAtJoin, id)).toEqual([]);
  current(lateAtJoin.communities.find((c) => c.id === community.id)?.channels.find((c) => c.id === id), id, 2, v2, late);

  const v3 = signedBy(owner, epoch([owner, early, late]));
  expect((await owner.call('POST', `/channels/${id}/rotate`, { key_version: 3, wrapped_keys: v3 })).status).toBe(204);
  for (const user of [owner, early, late]) {
    const boot = await bootstrap(user);
    expect(history(boot, id)).toEqual(user === late ? [row(id, 2, v2, user)] : [row(id, 1, v1, user), row(id, 2, v2, user)]);
    current(boot.communities.find((c) => c.id === community.id)?.channels.find((c) => c.id === id), id, 3, v3, user);
  }
  // Early member demonstrably had both old rows before removal.
  expect((await owner.call('DELETE', `/communities/${community.id}/members/${early.userId}`)).status).toBe(200);
  const kicked = await bootstrap(early);
  expect(history(kicked, id)).toEqual([]);
  expect(kicked.communities.some((c) => c.id === community.id)).toBe(false);
  expect((await early.call('GET', `/channels/${id}/my-key`)).status).toBe(403);
  expect(history(await bootstrap(owner), id)).toEqual([row(id, 1, v1, owner), row(id, 2, v2, owner)]);
});

it('Y13/K13: two GDM member-add rotations without PQ preserve only caller history; departed member gets nothing', async () => {
  for (const user of [early, late, last]) {
    expect((await owner.call('POST', '/friends/requests', { nick: user.nick })).status).toBe(204);
    expect((await user.call('POST', `/friends/requests/${owner.userId}/accept`, {})).status).toBe(204);
  }
  const v1 = epoch([owner, early]);
  const created = await owner.call('POST', '/gdms', { name: 'gdm-history', member_ids: [early.userId], wrapped_keys: v1 });
  expect(created.status).toBe(201);
  const { channel: { id } } = await created.json() as { channel: { id: string } };
  expect(history(await bootstrap(owner), id)).toEqual([]);
  const v2 = signedBy(owner, epoch([owner, early, late]));
  expect((await owner.call('POST', `/gdms/${id}/members`, { user_id: late.userId, key_version: 2, wrapped_keys: v2 })).status).toBe(204);
  const lateAtJoin = await bootstrap(late);
  expect(history(lateAtJoin, id)).toEqual([]);
  current(lateAtJoin.gdms.find((c) => c.id === id), id, 2, v2, late);
  const v3 = signedBy(owner, epoch([owner, early, late, last]));
  expect((await owner.call('POST', `/gdms/${id}/members`, { user_id: last.userId, key_version: 3, wrapped_keys: v3 })).status).toBe(204);
  for (const user of [owner, early, late, last]) {
    const boot = await bootstrap(user);
    const expected = user === last ? [] : user === late ? [row(id, 2, v2, user)] : [row(id, 1, v1, user), row(id, 2, v2, user)];
    expect(history(boot, id)).toEqual(expected);
    const group = boot.gdms.find((c) => c.id === id);
    current(group, id, 3, v3, user);
    expect(group!.members.map((m) => m.id).sort()).toEqual([owner, early, late, last].map((u) => u.userId).sort());
  }
  // GDM exposes leave, not kick; test revocation through its supported HTTP path.
  expect((await early.call('POST', `/gdms/${id}/leave`, {})).status).toBe(204);
  const departed = await bootstrap(early);
  expect(history(departed, id)).toEqual([]);
  expect(departed.gdms.some((c) => c.id === id)).toBe(false);
  expect((await early.call('GET', `/gdms/${id}/messages`)).status).toBe(404);
  expect(history(await bootstrap(owner), id)).toEqual([row(id, 1, v1, owner), row(id, 2, v2, owner)]);
});
