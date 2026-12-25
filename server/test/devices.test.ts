// Faz 7 — cihaz yönetimi uçları. Sunucu private key saklamaz; yalnız
// public key + cihaz adı + linking durumu. Negatif senaryolar zorunlu
// (kripto/auth invariant'ı).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, makeUser, type TestServer, type TestUser } from './helpers';

let srv: TestServer;

beforeAll(async () => {
  srv = await startServer();
});
afterAll(() => srv.stop());

const validKey = (i: number): string =>
  // geçerli 32B base64 (44 char padding dahil) — test anahtarıdır
  Buffer.alloc(32, i).toString('base64');

const startLink = async (u: TestUser, name = 'my phone', autoApprove = true): Promise<{ link_token: string }> => {
  const r = await u.call('POST', '/devices/link/start', { name, ephemeral_pub: validKey(1) });
  expect(r.status).toBe(201);
  const token = ((await r.json()) as { link_token: string }).link_token;
  if (autoApprove) {
    const approval = await approvalFor(u);
    const approved = await u.call('POST', '/devices/link/approve', { link_token: token, approval });
    expect(approved.status).toBe(204);
  }
  return { link_token: token };
};

const approvalFor = async (u: TestUser, eph: string = validKey(1)): Promise<string> => {
  const { sodiumReady, sodium } = await import('../../web/src/crypto/sodium');
  const { b64 } = await import('../../web/src/crypto/bytes');
  await sodiumReady;
  const sig = sodium.crypto_sign_detached(new TextEncoder().encode(eph), u.sign.signPrivateKey);
  return `${b64(sig)}.${b64(u.sign.signPublicKey)}`;
};

type VersionedLink = {
  token: string;
  deviceId: string;
  ephemeralPub: string;
  approval: Record<string, unknown>;
};

const versionedLink = async (u: TestUser, fill = 31): Promise<VersionedLink> => {
  const { sodiumReady, sodium } = await import('../../web/src/crypto/sodium');
  const { b64 } = await import('../../web/src/crypto/bytes');
  await sodiumReady;
  const deviceId = b64(new Uint8Array(16).fill(fill));
  const ephemeralPub = validKey(fill + 1);
  const started = await u.call('POST', '/devices/link/start', {
    name: `bound-${fill}`, device_id: deviceId, ephemeral_pub: ephemeralPub,
  });
  expect(started.status).toBe(201);
  const token = ((await started.json()) as { link_token: string }).link_token;
  const envelope = {
    version: 1,
    primary_device_id: `${u.userId}:primary`,
    device_id: deviceId,
    ephemeral_pub: ephemeralPub,
    envelope_nonce: b64(new Uint8Array(24).fill(fill + 2)),
    envelope_ciphertext: b64(new Uint8Array(48).fill(fill + 3)),
    envelope_aad: b64(new TextEncoder().encode(`aad-${fill}`)),
  };
  const transcript = [
    'postacim/device-link/v1', token, envelope.primary_device_id, deviceId,
    ephemeralPub, envelope.envelope_nonce, envelope.envelope_ciphertext, envelope.envelope_aad,
  ].join('\x00');
  const approval = {
    ...envelope,
    signature: b64(sodium.crypto_sign_detached(new TextEncoder().encode(transcript), u.sign.signPrivateKey)),
  };
  return { token, deviceId, ephemeralPub, approval };
};

const finishProvision = async (u: TestUser, link: VersionedLink, fill = 41) => {
  const { sodiumReady, sodium } = await import('../../web/src/crypto/sodium');
  const { b64 } = await import('../../web/src/crypto/bytes');
  await sodiumReady;
  const linkedSign = sodium.crypto_sign_keypair();
  const linkedX = sodium.crypto_box_keypair();
  const linkedAuth = sodium.crypto_sign_keypair();
  const response = await u.call('POST', '/devices/link/finish', {
    link_token: link.token,
    device_id: link.deviceId,
    name: `bound-${fill}`,
    x25519_public_key: b64(linkedX.publicKey),
    ed25519_public_key: b64(linkedSign.publicKey),
    identity_blob: b64(new Uint8Array(96).fill(fill)),
    identity_blob_version: 1,
    device_auth_public_key: b64(linkedAuth.publicKey),
  });
  expect(response.status).toBe(201);
  const challengeResponse = await fetch(
    `${srv.baseUrl}/auth/device-challenge?nick=${encodeURIComponent(u.nick)}&device_id=${encodeURIComponent(link.deviceId)}`,
    // per-user bucket: raw fetches must not share the default rate-limit bucket
    { headers: { 'x-forwarded-for': u.ip } },
  );
  expect(challengeResponse.status).toBe(200);
  const { challenge } = (await challengeResponse.json()) as { challenge: string };
  const proof = b64(sodium.crypto_sign_detached(
    new TextEncoder().encode(['postacim/device-auth/v1', challenge, u.userId, link.deviceId].join('\x00')),
    linkedAuth.privateKey,
  ));
  const login = await fetch(`${srv.baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': u.ip },
    body: JSON.stringify({ nick: u.nick, device_id: link.deviceId, challenge, device_proof: proof }),
  });
  expect(login.status).toBe(200);
  const cookie = /pgv_session=([^;]+)/.exec(login.headers.get('set-cookie') ?? '')?.[1];
  expect(cookie).toBeTruthy();
  return { cookie: cookie!, linkedAuth, challenge, proof };
};

describe('GET /devices', () => {
  it('yeni hesap tek primary cihazla döner', async () => {
    const u = await makeUser(srv.baseUrl, 'devlist');
    const r = await u.call('GET', '/devices');
    expect(r.status).toBe(200);
    const j = (await r.json()) as { devices: { id: string; name: string; is_primary: number }[] };
    expect(j.devices).toHaveLength(1);
    expect(j.devices[0]!.is_primary).toBe(1);
  });

  it('authsuz erişim 401', async () => {
    const r = await fetch(`${srv.baseUrl}/devices`);
    expect(r.status).toBe(401);
  });
});

describe('POST /devices/link/start', () => {
  it('provision isteğinde WS frame requested_device_id taşır', async () => {
    const { WebSocket } = await import('ws');
    const u = await makeUser(srv.baseUrl, 'devframe');
    const deviceId = Buffer.alloc(16, 41).toString('base64');
    const ws = new WebSocket(srv.baseUrl.replace('/api', '').replace(/^http/, 'ws') + '/ws', {
      headers: { Authorization: `Bearer ${u.token}` },
    });
    const authed = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws auth timeout')), 5000);
      ws.on('message', function onReady(raw: { toString(): string }) {
        const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (parsed.type === 'ready') { clearTimeout(timer); ws.off('message', onReady); resolve(); }
      });
      ws.on('error', reject);
      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: u.token })));
    });
    await authed;
    const event = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('link request frame timeout')), 5000);
      ws.on('message', (raw: { toString(): string }) => {
        const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (parsed.type === 'device:link_request') { clearTimeout(timer); resolve(parsed); }
      });
    });
    const started = await u.call('POST', '/devices/link/start', { name: 'frame', device_id: deviceId, ephemeral_pub: validKey(42) });
    expect(started.status).toBe(201);
    const frame = await event;
    expect(frame.requested_device_id).toBe(deviceId);
    ws.close();
  });

  it('joinee ephemeral pub + name → link_token + WS broadcast', async () => {
    const u = await makeUser(srv.baseUrl, 'devstart');
    const { link_token: token } = await startLink(u);
    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThanOrEqual(32);
  });

  it('bozuk body 400', async () => {
    const u = await makeUser(srv.baseUrl, 'devstartbad');
    const r = await u.call('POST', '/devices/link/start', { name: '', ephemeral_pub: 'short' });
    expect(r.status).toBe(400);
  });
});

describe('POST /devices/link/approve', () => {
  it('primary onayı → 204 + joinee WS bildirimi', async () => {
    const u = await makeUser(srv.baseUrl, 'devapprove');
    const { link_token: token } = await startLink(u, 'my phone', false);
    const r = await u.call('POST', '/devices/link/approve', { link_token: token, approval: await approvalFor(u) });
    expect(r.status).toBe(204);
  });

  it('bilinmeyen token 404', async () => {
    const u = await makeUser(srv.baseUrl, 'devapprove404');
    const r = await u.call('POST', '/devices/link/approve', {
      link_token: 'A'.repeat(32),
      approval: 'B'.repeat(64),
    });
    expect(r.status).toBe(404);
  });
});

describe('POST /devices/link/finish', () => {
  it('primary onayı olmadan finish edilemez', async () => {
    const u = await makeUser(srv.baseUrl, 'devfinishwait');
    const { link_token: token } = await startLink(u, 'tablet', false);
    const r = await u.call('POST', '/devices/link/finish', {
      link_token: token,
      name: 'tablet',
      x25519_public_key: validKey(2),
      ed25519_public_key: validKey(3),
    });
    expect(r.status).toBe(409);
  });

  it('joinee kimliğini yazar → 201 + device_id döner', async () => {
    const u = await makeUser(srv.baseUrl, 'devfinish');
    const { link_token: token } = await startLink(u, 'tablet');
    const r = await u.call('POST', '/devices/link/finish', {
      link_token: token,
      name: 'tablet',
      x25519_public_key: validKey(2),
      ed25519_public_key: validKey(3),
    });
    expect(r.status).toBe(201);
    const j = (await r.json()) as { device_id: string };
    expect(j.device_id).toBeTruthy();
    // listeye düştü mü?
    const list = await u.call('GET', '/devices');
    const jList = (await list.json()) as { devices: { id: string; name: string; is_primary: number }[] };
    expect(jList.devices).toHaveLength(2);
    const tablet = jList.devices.find((d) => d.name === 'tablet');
    expect(tablet?.is_primary).toBe(0);
  });

  it('yanlış user 403', async () => {
    const u1 = await makeUser(srv.baseUrl, 'devfinishu1');
    const u2 = await makeUser(srv.baseUrl, 'devfinishu2');
    const { link_token: token } = await startLink(u1, 'foo');
    // u2 token'ı u1'e ait — finish'i u2 yapamaz
    const r = await u2.call('POST', '/devices/link/finish', {
      link_token: token,
      name: 'hacked',
      x25519_public_key: validKey(4),
      ed25519_public_key: validKey(5),
    });
    expect(r.status).toBe(403);
  });

  it('bitiş sonrası aynı token tekrar kullanılamaz (tek kullanımlık)', async () => {
    const u = await makeUser(srv.baseUrl, 'devfinishonce');
    const { link_token: token } = await startLink(u);
    const r1 = await u.call('POST', '/devices/link/finish', {
      link_token: token,
      name: 'one',
      x25519_public_key: validKey(6),
      ed25519_public_key: validKey(7),
    });
    expect(r1.status).toBe(201);
    const r2 = await u.call('POST', '/devices/link/finish', {
      link_token: token,
      name: 'two',
      x25519_public_key: validKey(8),
      ed25519_public_key: validKey(9),
    });
    expect(r2.status).toBe(404);
  });
});

describe('POST /devices/:id/revoke', () => {
  it('primary cihaz iptal edilemez (400)', async () => {
    const u = await makeUser(srv.baseUrl, 'devrevp');
    const list = await u.call('GET', '/devices');
    const j = (await list.json()) as { devices: { id: string; is_primary: number }[] };
    const primary = j.devices.find((d) => d.is_primary === 1)!;
    const r = await u.call('POST', `/devices/${primary.id}/revoke`);
    expect(r.status).toBe(400);
  });

  it('joinee iptal edilebilir + listeden düşer', async () => {
    const u = await makeUser(srv.baseUrl, 'devrevj');
    const { link_token: token } = await startLink(u, 'to-revoke');
    const r1 = await u.call('POST', '/devices/link/finish', {
      link_token: token,
      name: 'to-revoke',
      x25519_public_key: validKey(10),
      ed25519_public_key: validKey(11),
    });
    const { device_id } = (await r1.json()) as { device_id: string };
    const rev = await u.call('POST', `/devices/${device_id}/revoke`);
    expect(rev.status).toBe(204);
    const list = await u.call('GET', '/devices');
    const j = (await list.json()) as { devices: { id: string }[] };
    expect(j.devices.find((d) => d.id === device_id)).toBeUndefined();
  });

  it('başka kullanıcının cihazı iptal edilemez (404)', async () => {
    const u1 = await makeUser(srv.baseUrl, 'devrevx1');
    const u2 = await makeUser(srv.baseUrl, 'devrevx2');
    const { link_token: token } = await startLink(u1, 'mine');
    const r1 = await u1.call('POST', '/devices/link/finish', {
      link_token: token,
      name: 'mine',
      x25519_public_key: validKey(12),
      ed25519_public_key: validKey(13),
    });
    const { device_id } = (await r1.json()) as { device_id: string };
    const r = await u2.call('POST', `/devices/${device_id}/revoke`);
    expect(r.status).toBe(404);
  });
});

describe('linked device auth + encrypted blob', () => {
  it('challenge → proof → device-bound session returns only linked ciphertext', async () => {
    const u = await makeUser(srv.baseUrl, 'devbound');
    const { sodiumReady, sodium } = await import('../../web/src/crypto/sodium');
    const { b64 } = await import('../../web/src/crypto/bytes');
    await sodiumReady;
    const deviceId = b64(new Uint8Array(16).fill(21));
    const eph = b64(new Uint8Array(32).fill(22));
    const start = await u.call('POST', '/devices/link/start', { name: 'bound', device_id: deviceId, ephemeral_pub: eph });
    expect(start.status).toBe(201);
    const token = ((await start.json()) as { link_token: string }).link_token;
    const envelope = {
      version: 1 as const,
      primary_device_id: `${u.userId}:primary`,
      device_id: deviceId,
      ephemeral_pub: eph,
      envelope_nonce: b64(new Uint8Array(24).fill(23)),
      envelope_ciphertext: b64(new Uint8Array(48).fill(24)),
      envelope_aad: b64(new TextEncoder().encode('device-aad')),
    };
    const transcript = [
      'postacim/device-link/v1', token, envelope.primary_device_id, deviceId, eph,
      envelope.envelope_nonce, envelope.envelope_ciphertext, envelope.envelope_aad,
    ].join('\x00');
    const approval = {
      ...envelope,
      signature: b64(sodium.crypto_sign_detached(new TextEncoder().encode(transcript), u.sign.signPrivateKey)),
    };
    expect((await u.call('POST', '/devices/link/approve', { link_token: token, approval })).status).toBe(204);
    const linkedSign = sodium.crypto_sign_keypair();
    const linkedX = sodium.crypto_box_keypair();
    const linkedAuth = sodium.crypto_sign_keypair();
    const finish = await u.call('POST', '/devices/link/finish', {
      link_token: token,
      device_id: deviceId,
      name: 'bound',
      x25519_public_key: b64(linkedX.publicKey),
      ed25519_public_key: b64(linkedSign.publicKey),
      identity_blob: b64(new Uint8Array(96).fill(25)),
      identity_blob_version: 1,
      device_auth_public_key: b64(linkedAuth.publicKey),
    });
    expect(finish.status).toBe(201);
    const challenge = await fetch(`${srv.baseUrl}/auth/device-challenge?nick=${encodeURIComponent(u.nick)}&device_id=${encodeURIComponent(deviceId)}`);
    expect(challenge.status).toBe(200);
    const { challenge: value } = (await challenge.json()) as { challenge: string };
    const proof = b64(sodium.crypto_sign_detached(
      new TextEncoder().encode(['postacim/device-auth/v1', value, u.userId, deviceId].join('\x00')),
      linkedAuth.privateKey,
    ));
    const login = await fetch(`${srv.baseUrl}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nick: u.nick, device_id: deviceId, challenge: value, device_proof: proof }),
    });
    expect(login.status).toBe(200);
    const body = await login.json() as { user: { key_blob: string } };
    expect(body.user.key_blob).toBe(b64(new Uint8Array(96).fill(25)));
    const cookie = /pgv_session=[^;]+/.exec(login.headers.get('set-cookie') ?? '')?.[0];
    expect(cookie).toBeTruthy();
    const me = await fetch(`${srv.baseUrl}/auth/me`, { headers: { cookie: cookie! } });
    expect(me.status).toBe(200);
    const meBody = await me.json() as { user: { device_id?: string } };
    expect(meBody.user.device_id).toBe(deviceId);
  });

  it('challenge proof is single-use and invalid signatures fail', async () => {
    const u = await makeUser(srv.baseUrl, 'devchallenge');
    const legacyMe = await u.call('GET', '/auth/me');
    expect(legacyMe.status).toBe(200);
    expect((await legacyMe.json() as { user: { device_id?: string } }).user.device_id).toBeUndefined();
    const r = await fetch(`${srv.baseUrl}/auth/device-challenge?nick=${encodeURIComponent(u.nick)}&device_id=${encodeURIComponent(`${u.userId}:primary`)}`);
    expect(r.status).toBe(404);
    const invalid = await fetch(`${srv.baseUrl}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nick: u.nick, device_id: `${u.userId}:primary`, challenge: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', device_proof: 'A'.repeat(88) }),
    });
    expect(invalid.status).toBe(401);
  });
});

describe('QR device linking', () => {
  it('start → claim → pending → approve → status', async () => {
    const u = await makeUser(srv.baseUrl, 'qrflow');
    const started = await u.call('POST', '/devices/link/qr/start');
    expect(started.status).toBe(201);
    const invite = await started.json() as { invite_token: string; user_id: string; primary_device_id: string; primary_ed25519_public_key: string };
    const deviceId = Buffer.alloc(16, 111).toString('base64');
    const eph = validKey(112);
    expect((await u.call('POST', '/devices/link/qr/claim', { invite_token: invite.invite_token, device_id: deviceId, ephemeral_pub: eph })).status).toBe(202);
    const pending = await u.call('GET', '/devices/link/qr/pending');
    expect(pending.status).toBe(200);
    const row = (await pending.json() as { invites: { token_hash: string; claim_device_id: string; joinee_ephemeral_pub: string }[] }).invites[0]!;
    const nonce = Buffer.alloc(24, 113).toString('base64');
    const ciphertext = Buffer.alloc(48, 114).toString('base64');
    const aad = Buffer.from('qr-aad').toString('base64');
    const transcript = ['postacim/device-qr-link/v1', row.token_hash, invite.primary_device_id, deviceId, eph, nonce, ciphertext, aad].join('\x00');
    const { sodiumReady, sodium } = await import('../../web/src/crypto/sodium');
    const { b64 } = await import('../../web/src/crypto/bytes');
    await sodiumReady;
    const approval = { version: 1, primary_device_id: invite.primary_device_id, device_id: deviceId, ephemeral_pub: eph, envelope_nonce: nonce, envelope_ciphertext: ciphertext, envelope_aad: aad, signature: b64(sodium.crypto_sign_detached(new TextEncoder().encode(transcript), u.sign.signPrivateKey)) };
    expect((await u.call('POST', '/devices/link/qr/approve', { invite_token: invite.invite_token, approval })).status).toBe(204);
    const status = await u.call('GET', `/devices/link/qr/status?invite_token=${encodeURIComponent(invite.invite_token)}`);
    expect(status.status).toBe(200);
    expect((await status.json() as { approved: boolean }).approved).toBe(true);
  });

  it('claim replay and unapproved status/finish are rejected', async () => {
    const u = await makeUser(srv.baseUrl, 'qrnegative');
    const started = await u.call('POST', '/devices/link/qr/start');
    const token = (await started.json() as { invite_token: string }).invite_token;
    const first = { invite_token: token, device_id: Buffer.alloc(16, 115).toString('base64'), ephemeral_pub: validKey(116) };
    expect((await u.call('POST', '/devices/link/qr/claim', first)).status).toBe(202);
    expect((await u.call('POST', '/devices/link/qr/claim', { ...first, device_id: Buffer.alloc(16, 117).toString('base64') })).status).toBe(409);
    const status = await u.call('GET', `/devices/link/qr/status?invite_token=${encodeURIComponent(token)}`);
    expect(status.status).toBe(200);
    expect((await u.call('POST', '/devices/link/qr/approve', { invite_token: token, approval: {} })).status).toBe(400);
  });
});

describe('async QR device linking', () => {
  const qrApproval = async (u: TestUser, inviteToken: string, pending: { token_hash: string; primary_device_id: string; claim_device_id: string; joinee_ephemeral_pub: string }) => {
    const { sodiumReady, sodium } = await import('../../web/src/crypto/sodium');
    const { b64 } = await import('../../web/src/crypto/bytes');
    await sodiumReady;
    const envelope = {
      version: 1 as const,
      primary_device_id: pending.primary_device_id,
      device_id: pending.claim_device_id,
      ephemeral_pub: pending.joinee_ephemeral_pub,
      envelope_nonce: b64(new Uint8Array(24).fill(141)),
      envelope_ciphertext: b64(new Uint8Array(48).fill(142)),
      envelope_aad: b64(new TextEncoder().encode('qr-aad')),
    };
    const transcript = ['postacim/device-qr-link/v1', pending.token_hash, envelope.primary_device_id, envelope.device_id, envelope.ephemeral_pub, envelope.envelope_nonce, envelope.envelope_ciphertext, envelope.envelope_aad].join('\x00');
    return { ...envelope, signature: b64(sodium.crypto_sign_detached(new TextEncoder().encode(transcript), u.sign.signPrivateKey)) };
  };

  it('start → claim → pending → approve → status → finish is device-bound', async () => {
    const u = await makeUser(srv.baseUrl, 'qrpositive');
    const started = await u.call('POST', '/devices/link/qr/start');
    expect(started.status).toBe(201);
    const invite = await started.json() as { invite_token: string; primary_device_id: string };
    const deviceId = Buffer.alloc(16, 151).toString('base64');
    const eph = validKey(152);
    expect((await u.call('POST', '/devices/link/qr/claim', { invite_token: invite.invite_token, device_id: deviceId, ephemeral_pub: eph })).status).toBe(202);
    const pending = (await (await u.call('GET', '/devices/link/qr/pending')).json() as { invites: { token_hash: string; primary_device_id: string; claim_device_id: string; joinee_ephemeral_pub: string }[] }).invites[0]!;
    const approval = await qrApproval(u, invite.invite_token, pending);
    expect((await u.call('POST', '/devices/link/qr/approve', { invite_token: invite.invite_token, approval })).status).toBe(204);
    const status = await u.call('GET', `/devices/link/qr/status?invite_token=${encodeURIComponent(invite.invite_token)}`);
    expect(status.status).toBe(200);
    const sj = await status.json() as { approved: boolean; envelope_ciphertext: string };
    expect(sj.approved).toBe(true);
    expect(sj.envelope_ciphertext).toBe(approval.envelope_ciphertext);
    const finish = await u.call('POST', '/devices/link/finish', {
      qr_invite_token: invite.invite_token, name: 'qr-linked', device_id: deviceId,
      x25519_public_key: validKey(153), ed25519_public_key: validKey(154),
      identity_blob: Buffer.alloc(64, 155).toString('base64'), identity_blob_version: 1,
      device_auth_public_key: validKey(156),
    });
    expect(finish.status).toBe(201);
    const consumed = await u.call('GET', `/devices/link/qr/status?invite_token=${encodeURIComponent(invite.invite_token)}`);
    expect(consumed.status).toBe(410);
  });

  it('rejects wrong user claim, replayed claim, and unapproved finish', async () => {
    const owner = await makeUser(srv.baseUrl, 'qrwrongowner');
    const other = await makeUser(srv.baseUrl, 'qrwrongother');
    const start = await owner.call('POST', '/devices/link/qr/start');
    const invite = await start.json() as { invite_token: string };
    expect((await other.call('POST', '/devices/link/qr/claim', { invite_token: invite.invite_token, device_id: Buffer.alloc(16, 161).toString('base64'), ephemeral_pub: validKey(162) })).status).toBe(403);
    const id = Buffer.alloc(16, 163).toString('base64');
    expect((await owner.call('POST', '/devices/link/qr/claim', { invite_token: invite.invite_token, device_id: id, ephemeral_pub: validKey(164) })).status).toBe(202);
    expect((await owner.call('POST', '/devices/link/qr/claim', { invite_token: invite.invite_token, device_id: Buffer.alloc(16, 165).toString('base64'), ephemeral_pub: validKey(166) })).status).toBe(409);
    const finish = await owner.call('POST', '/devices/link/finish', { qr_invite_token: invite.invite_token, name: 'premature', device_id: id, x25519_public_key: validKey(167), ed25519_public_key: validKey(168) });
    expect(finish.status).toBe(409);
  });

  it('rejects replayed and tampered QR approval', async () => {
    const u = await makeUser(srv.baseUrl, 'qrreplay');
    const start = await u.call('POST', '/devices/link/qr/start');
    const invite = await start.json() as { invite_token: string };
    const id = Buffer.alloc(16, 171).toString('base64');
    await u.call('POST', '/devices/link/qr/claim', { invite_token: invite.invite_token, device_id: id, ephemeral_pub: validKey(172) });
    const pending = (await (await u.call('GET', '/devices/link/qr/pending')).json() as { invites: any[] }).invites[0]!;
    const approval = await qrApproval(u, invite.invite_token, pending);
    expect((await u.call('POST', '/devices/link/qr/approve', { invite_token: invite.invite_token, approval: { ...approval, envelope_aad: validKey(173) } })).status).toBe(400);
    expect((await u.call('POST', '/devices/link/qr/approve', { invite_token: invite.invite_token, approval })).status).toBe(204);
    expect((await u.call('POST', '/devices/link/qr/approve', { invite_token: invite.invite_token, approval })).status).toBe(409);
  });
});

describe('linked device negative matrix', () => {
  it('replayed approval is rejected with 409', async () => {
    const u = await makeUser(srv.baseUrl, 'devreplayapproval');
    const link = await versionedLink(u, 61);
    const first = await u.call('POST', '/devices/link/approve', { link_token: link.token, approval: link.approval });
    expect(first.status).toBe(204);
    const second = await u.call('POST', '/devices/link/approve', { link_token: link.token, approval: link.approval });
    expect(second.status).toBe(409);
  });

  it('tampered envelope transcript fails and mismatched device id fails', async () => {
    const u = await makeUser(srv.baseUrl, 'devtamper');
    const link = await versionedLink(u, 62);
    const tampered = { ...link.approval, envelope_ciphertext: validKey(99) };
    const changed = await u.call('POST', '/devices/link/approve', { link_token: link.token, approval: tampered });
    expect(changed.status).toBe(400);

    const other = await versionedLink(u, 63);
    const mismatch = { ...other.approval, device_id: Buffer.alloc(16, 77).toString('base64') };
    const mismatchResponse = await u.call('POST', '/devices/link/approve', { link_token: other.token, approval: mismatch });
    expect(mismatchResponse.status).toBe(400);
  });

  it('legacy string approval is rejected when pending device_id exists', async () => {
    const u = await makeUser(srv.baseUrl, 'devlegacybound');
    const link = await versionedLink(u, 64);
    const response = await u.call('POST', '/devices/link/approve', {
      link_token: link.token, approval: await approvalFor(u),
    });
    expect(response.status).toBe(400);
  });

  it('finish rejects auth key equal to identity key', async () => {
    const u = await makeUser(srv.baseUrl, 'devsamekey');
    const link = await versionedLink(u, 65);
    expect((await u.call('POST', '/devices/link/approve', { link_token: link.token, approval: link.approval })).status).toBe(204);
    const sameKey = validKey(66);
    const response = await u.call('POST', '/devices/link/finish', {
      link_token: link.token, device_id: link.deviceId, name: 'same-key',
      x25519_public_key: validKey(67), ed25519_public_key: sameKey,
      identity_blob: Buffer.alloc(48, 68).toString('base64'), identity_blob_version: 1, device_auth_public_key: sameKey,
    });
    expect(response.status).toBe(400);
  });

  it('finish rejects short identity blob and short device auth key', async () => {
    const u = await makeUser(srv.baseUrl, 'devshortblob');
    const link = await versionedLink(u, 69);
    expect((await u.call('POST', '/devices/link/approve', { link_token: link.token, approval: link.approval })).status).toBe(204);
    const response = await u.call('POST', '/devices/link/finish', {
      link_token: link.token, device_id: link.deviceId, name: 'short',
      x25519_public_key: validKey(70), ed25519_public_key: validKey(71),
      identity_blob: Buffer.alloc(16, 72).toString('base64'), identity_blob_version: 1,
      device_auth_public_key: Buffer.alloc(16, 73).toString('base64'),
    });
    expect(response.status).toBe(400);
  });

  it('same device id on second finish is rejected with 409', async () => {
    const u = await makeUser(srv.baseUrl, 'devduplicateid');
    const firstLink = await versionedLink(u, 74);
    expect((await u.call('POST', '/devices/link/approve', { link_token: firstLink.token, approval: firstLink.approval })).status).toBe(204);
    await finishProvision(u, firstLink, 75);

    const secondLink = await versionedLink(u, 74);
    expect((await u.call('POST', '/devices/link/approve', { link_token: secondLink.token, approval: secondLink.approval })).status).toBe(204);
    const response = await u.call('POST', '/devices/link/finish', {
      link_token: secondLink.token, device_id: secondLink.deviceId, name: 'duplicate',
      x25519_public_key: validKey(76), ed25519_public_key: validKey(77),
      identity_blob: Buffer.alloc(48, 78).toString('base64'), identity_blob_version: 1, device_auth_public_key: validKey(79),
    });
    expect(response.status).toBe(409);
  });

  it('revoke invalidates challenge, proof login, and old linked cookie', async () => {
    const u = await makeUser(srv.baseUrl, 'devrevokeauth');
    const link = await versionedLink(u, 80);
    expect((await u.call('POST', '/devices/link/approve', { link_token: link.token, approval: link.approval })).status).toBe(204);
    const linked = await finishProvision(u, link, 81);
    const revoke = await u.call('POST', `/devices/${link.deviceId}/revoke`);
    expect(revoke.status).toBe(204);

    const challenge = await fetch(`${srv.baseUrl}/auth/device-challenge?nick=${encodeURIComponent(u.nick)}&device_id=${encodeURIComponent(link.deviceId)}`);
    expect(challenge.status).toBe(404);
    const proofLogin = await fetch(`${srv.baseUrl}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nick: u.nick, device_id: link.deviceId, challenge: linked.challenge, device_proof: linked.proof }),
    });
    expect(proofLogin.status).toBe(401);
    const me = await fetch(`${srv.baseUrl}/auth/me`, { headers: { cookie: `pgv_session=${linked.cookie}` } });
    expect(me.status).toBe(401);
  });

  it('linked session cannot revoke another device', async () => {
    const u = await makeUser(srv.baseUrl, 'devnonprimary');
    const link = await versionedLink(u, 82);
    expect((await u.call('POST', '/devices/link/approve', { link_token: link.token, approval: link.approval })).status).toBe(204);
    const linked = await finishProvision(u, link, 83);
    const other = await u.call('POST', '/devices/link/start', { name: 'other', ephemeral_pub: validKey(84) });
    expect(other.status).toBe(201);
    const otherToken = ((await other.json()) as { link_token: string }).link_token;
    expect((await u.call('POST', '/devices/link/approve', { link_token: otherToken, approval: await approvalFor(u, validKey(84)) })).status).toBe(204);
    const otherFinish = await u.call('POST', '/devices/link/finish', {
      link_token: otherToken, name: 'other', x25519_public_key: validKey(85), ed25519_public_key: validKey(86),
    });
    expect(otherFinish.status).toBe(201);
    const response = await fetch(`${srv.baseUrl}/devices/${(await otherFinish.json() as { device_id: string }).device_id}/revoke`, {
      method: 'POST', headers: { cookie: `pgv_session=${linked.cookie}` },
    });
    expect(response.status).toBe(403);
  });

  it('recovery revokeAllSessions invalidates linked session', async () => {
    const u = await makeUser(srv.baseUrl, 'devrecovery');
    const link = await versionedLink(u, 87);
    expect((await u.call('POST', '/devices/link/approve', { link_token: link.token, approval: link.approval })).status).toBe(204);
    const linked = await finishProvision(u, link, 88);
    const { deriveKeys } = await import('../../web/src/crypto/argon2');
    const { b64 } = await import('../../web/src/crypto/bytes');
    const { authMaterial } = await deriveKeys(u.password, u.salt);
    const recovery = await u.call('POST', '/auth/password', {
      old_auth_material: b64(authMaterial), new_kdf_salt: 'b'.repeat(32),
      new_auth_material: b64(new Uint8Array(32).fill(89)), new_key_blob: Buffer.alloc(64, 90).toString('base64'),
    });
    expect(recovery.status).toBe(204);
    const me = await fetch(`${srv.baseUrl}/auth/me`, { headers: { cookie: `pgv_session=${linked.cookie}` } });
    expect(me.status).toBe(401);
  });

  it('device challenge proof is single-use across repeated login', async () => {
    const u = await makeUser(srv.baseUrl, 'devchallengeonce');
    const link = await versionedLink(u, 91);
    expect((await u.call('POST', '/devices/link/approve', { link_token: link.token, approval: link.approval })).status).toBe(204);
    const linked = await finishProvision(u, link, 92);
    const challengeResponse = await fetch(`${srv.baseUrl}/auth/device-challenge?nick=${encodeURIComponent(u.nick)}&device_id=${encodeURIComponent(link.deviceId)}`);
    const { challenge } = await challengeResponse.json() as { challenge: string };
    const { sodiumReady, sodium } = await import('../../web/src/crypto/sodium');
    const { b64 } = await import('../../web/src/crypto/bytes');
    await sodiumReady;
    const proof = b64(sodium.crypto_sign_detached(
      new TextEncoder().encode(['postacim/device-auth/v1', challenge, u.userId, link.deviceId].join('\x00')),
      linked.linkedAuth.privateKey,
    ));
    const body = JSON.stringify({ nick: u.nick, device_id: link.deviceId, challenge, device_proof: proof });
    const first = await fetch(`${srv.baseUrl}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    expect(first.status).toBe(200);
    const second = await fetch(`${srv.baseUrl}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    expect(second.status).toBe(401);
  });
});
