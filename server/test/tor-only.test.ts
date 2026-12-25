import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, startServer, type TestServer } from './helpers';

describe('Tor-only media kill switch', () => {
  let srv: TestServer;
  let user: Awaited<ReturnType<typeof makeUser>>;

  beforeAll(async () => {
    srv = await startServer({ env: { POSTACIM_ONION_ONLY: '1' } });
    user = await makeUser(srv.baseUrl, 'tor-only');
  });
  afterAll(() => srv.stop());

  it('advertises tor_only in bootstrap', async () => {
    const response = await user.call('GET', '/bootstrap');
    expect(response.status).toBe(200);
    expect((await response.json() as { tor_only: boolean }).tor_only).toBe(true);
  });

  it('rejects community and DM voice token minting', async () => {
    expect((await user.call('POST', '/channels/unknown/voice-token')).status).toBe(403);
    expect((await user.call('POST', '/dms/unknown/call-token')).status).toBe(403);
  });
});
