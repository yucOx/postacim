import { afterAll, beforeAll, expect, it } from 'vitest';
import { makeUser, startServer, type TestServer, type TestUser } from './helpers';
import { b64 } from '../../web/src/crypto/bytes';
import { deriveKeys, newKdfSaltHex } from '../../web/src/crypto/argon2';
import { generateIdentity, sealIdentityBlob } from '../../web/src/crypto/identity';

let srv: TestServer;
let user: TestUser;
beforeAll(async () => {
  // Four total registrations in this acceptance flow: initial account plus
  // three further successes, then the fourth attempt is rejected.
  srv = await startServer({ env: { REGISTER_RATE_PER_HOUR: '4' } });
  user = await makeUser(srv.baseUrl, 'httpsec');
});
afterAll(() => srv?.stop());

it.each(['%61pi', '%61%70%69', 'a%70i'])('Y23: /%s requires a session before lookup or pubkey handlers', async (api) => {
  const origin = new URL(srv.baseUrl).origin;
  for (const [path, expected] of [
    [`/users/lookup?nick=${user.nick}`, { id: user.userId, nick: user.nick, public_key: b64(user.id.publicKey) }],
    [`/users/${user.userId}/pubkey`, { public_key: b64(user.id.publicKey) }],
  ] as const) {
    // Positive control proves this encoded URL reaches a real, populated route.
    const allowed = await fetch(`${origin}/${api}${path}`, {
      headers: { cookie: `pgv_session=${user.token}`, 'x-forwarded-for': user.ip },
    });
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual(expected);
    const denied = await fetch(`${origin}/${api}${path}`);
    expect(denied.status).toBe(401);
    expect(await denied.json()).toEqual({ error: 'oturum gerekli' });
  }
  const bootstrap = await fetch(`${origin}/${api}/bootstrap`);
  expect(bootstrap.status).toBe(401);
  expect(await bootstrap.json()).toEqual({ error: 'oturum gerekli' });
  const health = await fetch(`${origin}/${api}/health`);
  expect(health.status).toBe(200);
  expect(await health.json()).toEqual({ ok: true });
});

it('K10: registration limit follows IP across existing, replaced and absent cookies', async () => {
  const salt = newKdfSaltHex();
  const { authMaterial, kek } = await deriveKeys('registration-acceptance-password', salt);
  let sequence = 0;
  const register = (ip: string, cookie?: string) => {
    const identity = generateIdentity();
    return fetch(`${srv.baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify({
        nick: `reglimit${++sequence}`, kdf_salt: salt, auth_material: b64(authMaterial),
        public_key: b64(identity.publicKey), key_blob: sealIdentityBlob(identity.privateKey, kek),
      }),
    });
  };
  const ip = user.ip;
  let cookie = `pgv_session=${user.token}`;
  let replacement = cookie;
  // Initial account registration consumed first slot. Three more registrations
  // succeed while each response issues a fresh session cookie.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const response = await register(ip, cookie);
    expect(response.status).toBe(201);
    replacement = /pgv_session=[^;]+/.exec(response.headers.get('set-cookie') ?? '')![0];
    cookie = replacement;
  }
  expect((await register(ip, cookie)).status).toBe(429);
  expect((await register(ip, replacement)).status).toBe(429);
  expect((await register(ip)).status).toBe(429);
  // A genuinely different IP still has its own bucket, despite the same cookie.
  expect((await register('10.253.254.2', cookie)).status).toBe(201);
});
