import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inviteJoin, makeUser, signedBy, startServer, type TestServer, type TestUser } from './helpers';
import { b64, randomBytes } from '../../web/src/crypto/bytes';
import { wrapKeyFor } from '../../web/src/crypto/identity';

const wrapped = (u: TestUser, key = randomBytes(32)) => wrapKeyFor(key, b64(u.id.publicKey));
const SIGNATURE = 'A'.repeat(86) + '==';
type Row = { id: string; key_version: number; my_wrapped_key: string; signer_id: string | null; signature: string | null };
let srv: TestServer;
let owner: TestUser;
let member: TestUser;
let stranger: TestUser;
let communityId: string;
const channelId = crypto.randomUUID();

const channelRow = async (u: TestUser, id: string): Promise<Row> => {
  const boot = (await (await u.call('GET', '/bootstrap')).json()) as { communities: { channels: Row[] }[] };
  return boot.communities.flatMap((c) => c.channels).find((c) => c.id === id)!;
};
const rotate = (u: TestUser, body: unknown) => u.call('POST', `/channels/${channelId}/rotate`, body);

beforeAll(async () => {
  srv = await startServer();
  owner = await makeUser(srv.baseUrl, 'sigowner');
  member = await makeUser(srv.baseUrl, 'sigmember');
  stranger = await makeUser(srv.baseUrl, 'sigstranger');
  const created = await owner.call('POST', '/communities', {
    name: 'signed envelopes',
    channels: signedBy(owner, [{ id: channelId, name: 'general', type: 'text', wrapped_key: wrapped(owner) }]),
  });
  expect(created.status).toBe(201);
  const json = (await created.json()) as { community: { id: string }; channels: { id: string }[] };
  communityId = json.community.id;
  // imza kimliği kapsadığı için sunucu istemcinin seçtiği kimliği kullanmalı
  expect(json.channels[0]!.id).toBe(channelId);
  expect(await inviteJoin(owner, member, communityId, [{ channel_id: channelId, wrapped_key: wrapped(member) }])).toBe(204);
});
afterAll(() => srv?.stop());

describe('signed wrapped-key envelopes', () => {
  it('keeps the signature on every path that stores a key: community, channel, invite, DM, group', async () => {
    expect(await channelRow(owner, channelId)).toMatchObject({ signer_id: owner.userId, signature: SIGNATURE });

    const second = crypto.randomUUID();
    const made = await owner.call('POST', `/communities/${communityId}/channels`, {
      channel_id: second, name: 'second', type: 'text',
      wrapped_keys: signedBy(owner, [owner, member].map((u) => ({ user_id: u.userId, wrapped_key: wrapped(u) }))),
    });
    expect(made.status).toBe(201);
    expect(await channelRow(member, second)).toMatchObject({ key_version: 1, signer_id: owner.userId, signature: SIGNATURE });

    const add = await owner.call('POST', `/communities/${communityId}/members`, {
      user_id: stranger.userId,
      wrapped_keys: signedBy(owner, [channelId, second].map((id) => ({ channel_id: id, wrapped_key: wrapped(stranger) }))),
    });
    const { code } = (await add.json()) as { code: string };
    const peek = (await (await stranger.call('GET', `/invites/${code}`)).json()) as { wrapped_keys: Row[] };
    expect(peek.wrapped_keys).toHaveLength(2);
    for (const key of peek.wrapped_keys) expect(key).toMatchObject({ signer_id: owner.userId, signature: SIGNATURE });

    expect((await owner.call('POST', '/friends/requests', { nick: member.nick })).status).toBe(204);
    expect((await member.call('POST', `/friends/requests/${owner.userId}/accept`, {})).status).toBe(204);
    const keys = signedBy(owner, [owner, member].map((u) => ({ user_id: u.userId, wrapped_key: wrapped(u) })));
    const dmId = `dm_${crypto.randomUUID()}`;
    const gdmId = `gdm_${crypto.randomUUID()}`;
    const dm = await owner.call('POST', '/dms', { channel_id: dmId, user_id: member.userId, wrapped_keys: keys });
    const gdm = await owner.call('POST', '/gdms', { channel_id: gdmId, name: 'g', member_ids: [member.userId], wrapped_keys: keys });
    expect(((await dm.json()) as { channel: { id: string } }).channel.id).toBe(dmId);
    expect(((await gdm.json()) as { channel: { id: string } }).channel.id).toBe(gdmId);
    const boot = (await (await member.call('GET', '/bootstrap')).json()) as { dms: Row[]; gdms: Row[] };
    expect(boot.dms.find((d) => d.id === dmId)).toMatchObject({ signer_id: owner.userId, signature: SIGNATURE });
    expect(boot.gdms.find((g) => g.id === gdmId)).toMatchObject({ signer_id: owner.userId, signature: SIGNATURE });
  });

  it('rejects malformed or already used client-chosen ids', async () => {
    const keys = signedBy(owner, [owner, member].map((u) => ({ user_id: u.userId, wrapped_key: wrapped(u) })));
    const make = (channel_id: unknown) =>
      owner.call('POST', `/communities/${communityId}/channels`, { channel_id, name: `c${Math.random()}`, type: 'text', wrapped_keys: keys });
    expect((await make(channelId)).status).toBe(409);
    for (const bad of ['', 'x', '../etc', `dm_${crypto.randomUUID()}`, 7, null]) expect((await make(bad)).status).toBe(400);
    expect((await owner.call('POST', '/gdms', { channel_id: crypto.randomUUID(), name: 'g', member_ids: [member.userId], wrapped_keys: keys })).status).toBe(400);
  });

  it('rotation needs the next version and a signature, and serves both current and history rows', async () => {
    const entries = (signer = owner) => signedBy(signer, [owner, member].map((u) => ({ user_id: u.userId, wrapped_key: wrapped(u) })));
    // eski istemci: güncel istemciler imzasız sürümü reddeder, kanal kapanmasın diye sunucu almaz
    const unsigned = [owner, member].map((u) => ({ user_id: u.userId, wrapped_key: wrapped(u) }));
    expect((await rotate(owner, { wrapped_keys: unsigned })).status).toBe(426);
    expect((await rotate(owner, { wrapped_keys: entries() })).status).toBe(409);
    expect((await rotate(owner, { key_version: 2, wrapped_keys: entries() })).status).toBe(204);
    // aynı sürümü gören ikinci yetkili/sekme: imzası v2 içindi, v3 olarak saklanmamalı
    expect((await rotate(owner, { key_version: 2, wrapped_keys: entries() })).status).toBe(409);
    expect(await channelRow(member, channelId)).toMatchObject({ key_version: 2, signer_id: owner.userId, signature: SIGNATURE });
    expect((await rotate(owner, { key_version: 3, wrapped_keys: entries() })).status).toBe(204);
    const boot = (await (await owner.call('GET', '/bootstrap')).json()) as { my_key_history: (Row & { channel_id: string })[] };
    const history = boot.my_key_history.filter((r) => r.channel_id === channelId);
    expect(history.map((r) => r.key_version).sort()).toEqual([1, 2]);
    for (const row of history) expect(row).toMatchObject({ signer_id: owner.userId, signature: SIGNATURE });
  });

  it('nobody can write a key in someone else\'s name', async () => {
    const keys = [owner, member].map((u) => ({ user_id: u.userId, wrapped_key: wrapped(u) }));
    expect((await rotate(owner, { key_version: 4, wrapped_keys: signedBy(member, keys) })).status).toBe(403);
    expect((await rotate(owner, { key_version: 4, wrapped_keys: signedBy(stranger, keys) })).status).toBe(403);
    expect(
      (await owner.call('POST', `/communities/${communityId}/channels`, { name: 'forged', type: 'text', wrapped_keys: signedBy(member, keys) })).status,
    ).toBe(400);
  });
});
