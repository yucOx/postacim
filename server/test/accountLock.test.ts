import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, makeUser, type TestServer, type TestUser } from './helpers';

let srv: TestServer;
let user: TestUser;

beforeAll(async () => {
  srv = await startServer();
  user = await makeUser(srv.baseUrl, 'lock');
});

afterAll(() => srv?.stop());

async function authMaterialFor(u: TestUser): Promise<string> {
  const { deriveKeys } = await import('../../web/src/crypto/argon2');
  const { b64 } = await import('../../web/src/crypto/bytes');
  return b64((await deriveKeys(u.password, u.salt)).authMaterial);
}

describe('account registration lock', () => {
  it('sets, changes, reports and removes independent PIN', async () => {
    expect((await user.call('POST', '/auth/lock/status')).status).toBe(200);
    expect(((await (await user.call('POST', '/auth/lock/status')).json()) as { configured: boolean }).configured).toBe(false);

    expect((await user.call('POST', '/auth/lock', { pin: '12345', auth_material: await authMaterialFor(user) })).status).toBe(400);
    expect((await user.call('POST', '/auth/lock', { pin: '123456', auth_material: await authMaterialFor(user) })).status).toBe(204);
    expect(((await (await user.call('POST', '/auth/lock/status')).json()) as { configured: boolean }).configured).toBe(true);

    expect((await user.call('POST', '/auth/lock', { pin: '654321', old_pin: '000000' })).status).toBe(401);
    expect((await user.call('POST', '/auth/lock', { pin: '654321', old_pin: '123456' })).status).toBe(204);
    expect((await user.call('DELETE', '/auth/lock', { pin: '654321' })).status).toBe(204);
    expect(((await (await user.call('POST', '/auth/lock/status')).json()) as { configured: boolean }).configured).toBe(false);
  });

  it('rejects account deletion without PIN and accepts it with PIN', async () => {
    const u = await makeUser(srv.baseUrl, 'lockdel');
    expect((await u.call('POST', '/auth/lock', { pin: '123456', auth_material: await authMaterialFor(u) })).status).toBe(204);
    expect((await u.call('DELETE', '/users/me')).status).toBe(403);
    expect((await u.call('DELETE', '/users/me', { pin: '123456', auth_material: await authMaterialFor(u) })).status).toBe(200);
  });
});
