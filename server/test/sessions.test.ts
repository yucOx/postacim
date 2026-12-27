import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { b64 } from '../../web/src/crypto/bytes';
import { deriveKeys } from '../../web/src/crypto/argon2';
import { startServer, makeUser, type TestServer, type TestUser } from './helpers';

let srv: TestServer;
let alice: TestUser;
let bob: TestUser;
const openSocket = (u: TestUser): Promise<WebSocket> => new Promise((resolve, reject) => {
  const ws = new WebSocket(srv.baseUrl.replace('/api', '').replace(/^http/, 'ws') + '/ws');
  const timer = setTimeout(() => { ws.close(); reject(new Error('WS auth ready timeout')); }, 3_000);
  ws.once('error', (error) => { clearTimeout(timer); reject(error); });
  ws.once('open', () => {
    ws.send(JSON.stringify({ type: 'auth', token: u.token }));
    ws.once('message', (raw) => {
      clearTimeout(timer);
      const frame = JSON.parse(raw.toString()) as { type?: string };
      if (frame.type !== 'ready') { ws.close(); reject(new Error('WS auth did not return ready')); return; }
      resolve(ws);
    });
  });
});
const loginAgain = async (u: TestUser): Promise<string> => {
  const { authMaterial } = await deriveKeys(u.password, u.salt);
  const response = await fetch(`${srv.baseUrl}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nick: u.nick, auth_material: b64(authMaterial) }) });
  expect(response.status).toBe(200);
  return /pgv_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')![1]!;
};

beforeAll(async () => { srv = await startServer(); alice = await makeUser(srv.baseUrl, 'sess-a'); bob = await makeUser(srv.baseUrl, 'sess-b'); });
afterAll(() => srv.stop());

describe('active sessions privacy contract', () => {
  it('K1 lists only owner sessions and K2 has no UA/OS/IP metadata', async () => {
    await loginAgain(alice);
    const response = await alice.call('GET', '/sessions/active');
    expect(response.status).toBe(200);
    const body = await response.json() as { sessions: Record<string, unknown>[] };
    expect(body.sessions.length).toBeGreaterThanOrEqual(2);
    for (const session of body.sessions) {
      expect(session).toEqual(expect.objectContaining({ id: expect.any(String), label: expect.any(String), created_at: expect.any(Number), last_active: expect.any(Number), current: expect.any(Boolean) }));
      expect(session).not.toHaveProperty('ip');
      expect(session).not.toHaveProperty('user_agent');
      expect(session).not.toHaveProperty('os');
      expect(session).not.toHaveProperty('ua');
    }
    const other = await bob.call('GET', '/sessions/active');
    const otherBody = await other.json() as { sessions: { id: string }[] };
    expect(otherBody.sessions.every((s) => !body.sessions.some((a) => a.id === s.id))).toBe(true);
  });

  it('K4 emits session:new only to the same user', async () => {
    const aliceWs = await openSocket(alice);
    const bobWs = await openSocket(bob);
    const nextSessionEvent = (ws: WebSocket): Promise<Record<string, unknown>> => new Promise((resolve) => {
      const onMessage = (raw: WebSocket.RawData): void => {
        const frame = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (frame.type === 'session:new') { ws.off('message', onMessage); resolve(frame); }
      };
      ws.on('message', onMessage);
    });
    const event = nextSessionEvent(aliceWs);
    let bobEvent = false;
    bobWs.on('message', (raw) => { if ((JSON.parse(raw.toString()) as { type?: string }).type === 'session:new') bobEvent = true; });
    await loginAgain(alice);
    const frame = await Promise.race([event, new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000))]);
    expect(frame).toMatchObject({ type: 'session:new', label: expect.any(String), time: expect.any(Number) });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(bobEvent).toBe(false);
    aliceWs.close(); bobWs.close();
  });

  it('revocation closes session websocket and invalidates its token', async () => {
    const token = await loginAgain(alice);
    const second = { ...alice, token } as TestUser;
    const ws = await openSocket(second);
    const currentWs = await openSocket(alice);
    const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
    const currentClosed = new Promise<number>((resolve) => currentWs.once('close', (code) => resolve(code)));
    const listed = await alice.call('GET', '/sessions/active');
    const body = await listed.json() as { sessions: { id: string; current: boolean; created_at: number }[] };
    const target = body.sessions.filter((session) => !session.current).sort((a, b) => b.created_at - a.created_at)[0];
    expect(target).toBeTruthy();
    const revoked = await alice.call('DELETE', `/sessions/${encodeURIComponent(target!.id)}`);
    expect(revoked.status).toBe(204);
    expect(await Promise.race([closed, new Promise<number>((resolve) => setTimeout(() => resolve(-1), 1000))])).toBe(4003);
    expect(await Promise.race([currentClosed, new Promise<number>((resolve) => setTimeout(() => resolve(-1), 1000))])).toBe(-1);
    currentWs.close();
    const auth = await fetch(`${srv.baseUrl}/auth/me`, { headers: { cookie: `pgv_session=${token}` } });
    expect(auth.status).toBe(401);
  });
});
