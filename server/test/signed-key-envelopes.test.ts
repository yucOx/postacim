import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { inviteJoin, makeUser, startServer, type TestServer, type TestUser } from './helpers';
import { b64, randomBytes } from '../../web/src/crypto/bytes';
import { wrapKeyFor } from '../../web/src/crypto/identity';

const wrapped = (u: TestUser, key = randomBytes(32)) => wrapKeyFor(key, b64(u.id.publicKey));
let srv: TestServer;
let owner: TestUser;
let member: TestUser;
let stranger: TestUser;
let communityId: string;
let channelId: string;

beforeAll(async () => {
  srv = await startServer();
  owner = await makeUser(srv.baseUrl, 'sigowner');
  member = await makeUser(srv.baseUrl, 'sigmember');
  stranger = await makeUser(srv.baseUrl, 'sigstranger');
  const created = await owner.call('POST', '/communities', { name: 'signed envelopes', channels: [{ name: 'general', type: 'text', wrapped_key: wrapped(owner) }] });
  expect(created.status).toBe(201);
  const json = await created.json() as { community: { id: string }; channels: { id: string }[] };
  communityId = json.community.id;
  channelId = json.channels[0]!.id;
  expect(await inviteJoin(owner, member, communityId, [{ channel_id: channelId, wrapped_key: wrapped(member) }])).toBe(204);
});
afterAll(() => srv?.stop());

describe('signed wrapped-key envelopes', () => {
  it('stores and serves signer metadata in current and history rows', async () => {
    const v2 = [owner, member].map((u) => ({ user_id: u.userId, wrapped_key: wrapped(u), signer_id: owner.userId, signature: 'sig-v2' }));
    expect((await owner.call('POST', `/channels/${channelId}/rotate`, { wrapped_keys: v2 })).status).toBe(204);
    const v3 = [owner, member].map((u) => ({ user_id: u.userId, wrapped_key: wrapped(u), signer_id: owner.userId, signature: 'sig-v3' }));
    expect((await owner.call('POST', `/channels/${channelId}/rotate`, { wrapped_keys: v3 })).status).toBe(204);
    const boot = await (await owner.call('GET', '/bootstrap')).json() as { communities: { channels: { id: string; my_wrapped_key: string; signer_id: string; signature: string }[] }[]; my_key_history: { channel_id: string; key_version: number; signer_id: string | null; signature: string | null }[] };
    const ch = boot.communities.flatMap((c) => c.channels).find((c) => c.id === channelId)!;
    expect(ch.signer_id).toBe(owner.userId);
    expect(ch.signature).toBe('sig-v3');
    const history = boot.my_key_history.filter((r) => r.channel_id === channelId);
    expect(history.find((r) => r.key_version === 1)).toMatchObject({ signer_id: null, signature: null });
    expect(history.find((r) => r.key_version === 2)).toMatchObject({ signer_id: owner.userId, signature: 'sig-v2' });
  });

  it('rejects signer mismatch and non-member signer with 403', async () => {
    const badAuth = [{ user_id: owner.userId, wrapped_key: wrapped(owner), signer_id: member.userId, signature: 'bad' }, { user_id: member.userId, wrapped_key: wrapped(member) }];
    expect((await owner.call('POST', `/channels/${channelId}/rotate`, { wrapped_keys: badAuth })).status).toBe(403);
    const badMember = [{ user_id: owner.userId, wrapped_key: wrapped(owner), signer_id: stranger.userId, signature: 'bad' }, { user_id: member.userId, wrapped_key: wrapped(member) }];
    expect((await owner.call('POST', `/channels/${channelId}/rotate`, { wrapped_keys: badMember })).status).toBe(403);
  });

  it('keeps unsigned legacy writes successful and returns null attribution', async () => {
    const v = [owner, member].map((u) => ({ user_id: u.userId, wrapped_key: wrapped(u) }));
    expect((await owner.call('POST', `/channels/${channelId}/rotate`, { wrapped_keys: v })).status).toBe(204);
    const boot = await (await owner.call('GET', '/bootstrap')).json() as { communities: { channels: { id: string; signer_id: string | null; signature: string | null }[] }[] };
    const ch = boot.communities.flatMap((c) => c.channels).find((c) => c.id === channelId)!;
    expect(ch.signer_id).toBeNull();
    expect(ch.signature).toBeNull();
  });

  it('includes inviter fingerprint and null for legacy inviter', async () => {
    const created = await owner.call('POST', '/communities', { name: 'invite fp', channels: [{ name: 'general', type: 'text', wrapped_key: wrapped(owner) }] });
    const c = await created.json() as { community: { id: string }; channels: { id: string }[] };
    expect((await owner.call('POST', `/communities/${c.community.id}/join-password`, { kdf_salt: 'a'.repeat(32), verifier_input: 'V'.repeat(44), wrapped_keys: [{ channel_id: c.channels[0]!.id, key_version: 1, wrapped_key: wrapped(owner) }] })).status).toBe(204);
    const inv = await owner.call('POST', `/communities/${c.community.id}/invites`, { wrapped_keys: [{ channel_id: c.channels[0]!.id, key_version: 1, wrapped_key: wrapped(owner) }] });
    const code2 = (await inv.json() as { invite: { code: string } }).invite.code;
    const signedPeek = await stranger.call('GET', `/invites/${code2}`);
    expect((await signedPeek.json()).inviter_sign_key_fingerprint).toBeTruthy();
    const signedRedeem = await stranger.call('POST', `/invites/${code2}/redeem-password`, { auth_material: 'V'.repeat(44) });
    expect(signedRedeem.status).toBe(200);
    expect((await signedRedeem.json()).inviter_sign_key_fingerprint).toBeTruthy();
    const db = new Database(`${srv.dataDir}/posta.db`);
    db.prepare('UPDATE users SET sign_public_key = NULL WHERE id = ?').run(owner.userId);
    db.close();
    const legacyPeek = await stranger.call('GET', `/invites/${code2}`);
    expect((await legacyPeek.json()).inviter_sign_key_fingerprint).toBeNull();
    const legacyRedeem = await stranger.call('POST', `/invites/${code2}/redeem-password`, { auth_material: 'V'.repeat(44) });
    expect((await legacyRedeem.json()).inviter_sign_key_fingerprint).toBeNull();
  });
});
