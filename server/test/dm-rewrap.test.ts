import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, startServer, type TestServer, type TestUser } from './helpers';

let srv: TestServer;
let alice: TestUser;
let bob: TestUser;
let mallory: TestUser;
let dmId: string;

const wrapped = (ch: string): string => ch.repeat(48);

beforeAll(async () => {
  srv = await startServer();
  alice = await makeUser(srv.baseUrl, 'rw-a');
  bob = await makeUser(srv.baseUrl, 'rw-b');
  mallory = await makeUser(srv.baseUrl, 'rw-m');
  expect((await alice.call('POST', '/friends/requests', { nick: bob.nick })).status).toBe(204);
  expect((await bob.call('POST', `/friends/requests/${alice.userId}/accept`, {})).status).toBe(204);
  const opened = await alice.call('POST', '/dms', {
    user_id: bob.userId,
    wrapped_keys: [
      { user_id: alice.userId, wrapped_key: wrapped('A') },
      { user_id: bob.userId, wrapped_key: wrapped('B') },
    ],
  });
  expect(opened.status).toBe(201);
  dmId = ((await opened.json()) as { channel: { id: string } }).channel.id;
});

afterAll(() => srv.stop());

describe('DM wrapped-key recovery', () => {
  it('lets a DM member replace an existing current-epoch wrap', async () => {
    const r = await alice.call('POST', `/channels/${dmId}/wrapped-keys`, {
      wrapped_keys: [{ user_id: bob.userId, wrapped_key: wrapped('C') }],
    });
    expect(r.status).toBe(204);
  });

  it('rejects a non-member writer', async () => {
    const r = await mallory.call('POST', `/channels/${dmId}/wrapped-keys`, {
      wrapped_keys: [{ user_id: bob.userId, wrapped_key: wrapped('D') }],
    });
    expect(r.status).toBe(403);
  });

  it('rejects payload entries for users outside the DM', async () => {
    const r = await alice.call('POST', `/channels/${dmId}/wrapped-keys`, {
      wrapped_keys: [{ user_id: mallory.userId, wrapped_key: wrapped('E') }],
    });
    expect(r.status).toBe(400);
  });
});
