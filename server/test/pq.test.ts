import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, startServer, type TestServer, type TestUser } from './helpers';

let srv: TestServer;
let user: TestUser;
const pqKey = Buffer.alloc(1184, 7).toString('base64');

beforeAll(async () => {
  srv = await startServer();
  user = await makeUser(srv.baseUrl, 'pq');
});

afterAll(() => srv?.stop());

describe('per-device PQ public keys', () => {
  it('legacy device starts NULL and valid key registration is distributed in bootstrap', async () => {
    const before = (await (await user.call('GET', '/devices')).json()) as { devices: { id: string; pq_public_key: string | null }[] };
    expect(before.devices[0]!.pq_public_key).toBeNull();
    expect((await user.call('POST', '/devices/me/pq-key', { pq_public_key: pqKey })).status).toBe(204);
    const boot = (await (await user.call('GET', '/bootstrap')).json()) as { pq_public_keys: Record<string, { device_id: string; pq_public_key: string }[]> };
    expect(boot.pq_public_keys[user.userId]![0]!.pq_public_key).toBe(pqKey);
  });

  it('rejects invalid key size and malformed key', async () => {
    expect((await user.call('POST', '/devices/me/pq-key', { pq_public_key: 'A'.repeat(1584) })).status).toBe(400);
    expect((await user.call('POST', '/devices/me/pq-key', { pq_public_key: pqKey.slice(0, -4) })).status).toBe(400);
  });

  it('bootstrap is requester-scoped: unrelated PQ-less users are never distributed', async () => {
    const other = await makeUser(srv.baseUrl, 'pqnull');
    const boot = (await (await user.call('GET', '/bootstrap')).json()) as { pq_public_keys: Record<string, unknown> };
    // alakasız kullanıcı bootstrap'ta hiç görünmez — pqUserIds yalnız
    // topluluk üyeleri ve DM/GDM peer'larını kapsar
    expect(boot.pq_public_keys[other.userId]).toBeUndefined();
  });
});
