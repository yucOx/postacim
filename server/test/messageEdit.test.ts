// Mesaj düzenleme (PATCH /messages/:scope/:channelId/:messageId): gönderen
// atfı, silinmiş satır, epoch/sürüm denetimi, WS message:edited dağıtımı.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, makeUser, inviteJoin, type TestServer, type TestUser } from './helpers';

let srv: TestServer;
let owner: TestUser;
let member: TestUser;
let comId: string;
let chId: string;

const CT = 'Q'.repeat(24);
const CT2 = 'R'.repeat(40);
const NONCE = 'N'.repeat(32);
const NONCE2 = 'M'.repeat(32);
const CID = '123e4567-e89b-41d3-a456-426614174111';
const AT = 1_700_000_000_000;
const W = (c: string): string => c.repeat(48);

beforeAll(async () => {
  srv = await startServer();
  owner = await makeUser(srv.baseUrl, 'eo');
  member = await makeUser(srv.baseUrl, 'em');
  const r = await owner.call('POST', '/communities', {
    name: 'edit-test',
    channels: [{ name: 'genel', type: 'text', wrapped_key: 'T'.repeat(48) }],
  });
  expect(r.status).toBe(201);
  const j = (await r.json()) as { community: { id: string }; channels: { id: string }[] };
  comId = j.community.id;
  chId = j.channels[0]!.id;
  expect(
    await inviteJoin(owner, member, comId, [{ channel_id: chId, wrapped_key: 'A'.repeat(48) }]),
  ).toBe(204);
});
afterAll(() => srv.stop());

async function post(u: TestUser, ct = CT): Promise<number> {
  const r = await u.call('POST', `/channels/${chId}/messages`, {
    key_version: 1,
    nonce: NONCE,
    ciphertext: ct,
  });
  expect(r.status).toBe(201);
  return ((await r.json()) as { id: number }).id;
}

// messages.test.ts ile aynı WS toplayıcı — auth + olay birikimi
async function wsCollect(token: string): Promise<{
  events: { type: string;[k: string]: unknown }[];
  close: () => void;
}> {
  const { WebSocket } = await import('ws');
  const ws = new WebSocket(srv.baseUrl.replace('/api', '').replace(/^http/, 'ws') + '/ws', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const events: { type: string;[k: string]: unknown }[] = [];
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('ws ready timeout')), 5000);
    ws.on('message', (d: { toString(): string }) => {
      const e = JSON.parse(d.toString()) as { type: string };
      if (e.type === 'ready') {
        clearTimeout(t);
        resolve();
      }
    });
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token })));
    ws.on('error', reject);
  });
  ws.on('message', (d: { toString(): string }) => {
    events.push(JSON.parse(d.toString()) as { type: string });
  });
  return { events, close: () => ws.close() };
}

describe('kanal mesajı düzenleme', () => {
  it('gönderen düzenler: satır değişir, edited_at düşer, sent_at/reply kalır; WS tam satır yayınlar', async () => {
    const listener = await wsCollect(owner.token);
    // yanıt hedefli mesaj: reply_to düzenlemeden etkilenmemeli
    const target = await post(owner);
    const sent = await member.call('POST', `/channels/${chId}/messages`, {
      key_version: 1,
      nonce: NONCE,
      ciphertext: CT,
      reply_to: target,
    });
    expect(sent.status).toBe(201);
    const id = ((await sent.json()) as { id: number }).id;

    const edit = await member.call('PATCH', `/messages/ch/${chId}/${id}`, {
      key_version: 1,
      nonce: NONCE2,
      ciphertext: CT2,
      client_id: CID,
      sent_at_client: AT,
    });
    expect(edit.status).toBe(200);
    const ej = (await edit.json()) as { ok: boolean; edited_at: number };
    expect(ej.ok).toBe(true);
    expect(ej.edited_at).toBeGreaterThan(0);

    await new Promise((r) => setTimeout(r, 300));
    const ev = listener.events.find(
      (e) => e.type === 'message:edited' && (e.message as { id: number }).id === id,
    ) as unknown as { message: Record<string, unknown> } | undefined;
    expect(ev).toBeTruthy();
    expect(ev!.message['ciphertext']).toBe(CT2);
    expect(ev!.message['edited_at']).toBe(ej.edited_at);
    expect(ev!.message['nick']).toBe(member.nick);
    listener.close();

    const g = await member.call('GET', `/channels/${chId}/messages?limit=50`);
    const row = ((await g.json()) as {
      messages: {
        id: number; ciphertext: string; nonce: string; edited_at: number; sent_at: number;
        reply_to: number | null; client_id: string | null; deleted: number;
      }[];
    }).messages.find((m) => m.id === id)!;
    expect(row.ciphertext).toBe(CT2);
    expect(row.nonce).toBe(NONCE2);
    expect(row.edited_at).toBe(ej.edited_at);
    expect(row.client_id).toBe(CID);
    expect(row.reply_to).toBe(target);
    expect(row.deleted).toBe(0);
  });

  it('başkasının mesajı 403 — staff (admin) bile düzenleyemez (silmeden fark)', async () => {
    const admin = await makeUser(srv.baseUrl, 'ea');
    expect(
      await inviteJoin(owner, admin, comId, [{ channel_id: chId, wrapped_key: 'A'.repeat(48) }]),
    ).toBe(204);
    expect((await owner.call('POST', `/communities/${comId}/admins`, { user_id: admin.userId })).status).toBe(204);

    const theirs = await post(member);
    expect((await owner.call('PATCH', `/messages/ch/${chId}/${theirs}`, {
      key_version: 1, nonce: NONCE2, ciphertext: CT2,
    })).status).toBe(403);
    expect((await admin.call('PATCH', `/messages/ch/${chId}/${theirs}`, {
      key_version: 1, nonce: NONCE2, ciphertext: CT2,
    })).status).toBe(403);
  });

  it('silinmiş mesaj 400; üye olmayan 403; bilinmeyen id/scope 404', async () => {
    const id = await post(member);
    expect((await member.call('DELETE', `/messages/ch/${chId}/${id}`)).status).toBe(200);
    expect((await member.call('PATCH', `/messages/ch/${chId}/${id}`, {
      key_version: 1, nonce: NONCE2, ciphertext: CT2,
    })).status).toBe(400);

    const stranger = await makeUser(srv.baseUrl, 'ex');
    const alive = await post(member);
    expect((await stranger.call('PATCH', `/messages/ch/${chId}/${alive}`, {
      key_version: 1, nonce: NONCE2, ciphertext: CT2,
    })).status).toBe(403);

    expect((await member.call('PATCH', `/messages/ch/${chId}/999999999`, {
      key_version: 1, nonce: NONCE2, ciphertext: CT2,
    })).status).toBe(404);
    expect((await member.call('PATCH', `/messages/xx/${chId}/${alive}`, {
      key_version: 1, nonce: NONCE2, ciphertext: CT2,
    })).status).toBe(404);
  });

  it('bayat epoch 409; bozuk veri ve yarım bağlama 400', async () => {
    const id = await post(member);
    expect((await member.call('PATCH', `/messages/ch/${chId}/${id}`, {
      key_version: 2, nonce: NONCE2, ciphertext: CT2,
    })).status).toBe(409);
    expect((await member.call('PATCH', `/messages/ch/${chId}/${id}`, {
      key_version: 1, nonce: 'kısa', ciphertext: CT2,
    })).status).toBe(400);
    expect((await member.call('PATCH', `/messages/ch/${chId}/${id}`, {
      key_version: 1, nonce: NONCE2, ciphertext: CT2, client_id: CID,
    })).status).toBe(400);
    // başarısız denemeler satırı değiştirmedi
    const g = await member.call('GET', `/channels/${chId}/messages?limit=10`);
    const row = ((await g.json()) as { messages: { id: number; ciphertext: string; edited_at: number | null }[] })
      .messages.find((m) => m.id === id)!;
    expect(row.ciphertext).toBe(CT);
    expect(row.edited_at).toBeNull();
  });
});

describe('DM + GDM düzenleme', () => {
  it('dm: alıcı 403, gönderen 200, sürüm uyuşmazlığı 400; olay iki tarafa gider', async () => {
    const alice = await makeUser(srv.baseUrl, 'eda');
    const bob = await makeUser(srv.baseUrl, 'edb');
    expect((await alice.call('POST', '/friends/requests', { nick: bob.nick })).status).toBe(204);
    expect((await bob.call('POST', `/friends/requests/${alice.userId}/accept`, {})).status).toBe(204);
    const open = await alice.call('POST', '/dms', {
      user_id: bob.userId,
      wrapped_keys: [
        { user_id: alice.userId, wrapped_key: W('A') },
        { user_id: bob.userId, wrapped_key: W('B') },
      ],
    });
    expect(open.status).toBe(201);
    const dmId = ((await open.json()) as { channel: { id: string } }).channel.id;
    const sent = await alice.call('POST', `/dms/${dmId}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT });
    expect(sent.status).toBe(201);
    const msgId = ((await sent.json()) as { id: number }).id;

    const listener = await wsCollect(bob.token);
    expect((await bob.call('PATCH', `/messages/dm/${dmId}/${msgId}`, {
      key_version: 1, nonce: NONCE2, ciphertext: CT2,
    })).status).toBe(403);
    // dm POST gibi: sürüm uyuşmazlığı 400 (409 dönüşüm döngüsü yok)
    expect((await alice.call('PATCH', `/messages/dm/${dmId}/${msgId}`, {
      key_version: 2, nonce: NONCE2, ciphertext: CT2,
    })).status).toBe(400);
    const ok = await alice.call('PATCH', `/messages/dm/${dmId}/${msgId}`, {
      key_version: 1, nonce: NONCE2, ciphertext: CT2, client_id: CID, sent_at_client: AT,
    });
    expect(ok.status).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    const ev = listener.events.find(
      (e) => e.type === 'message:edited' && (e.message as { id: number }).id === msgId,
    );
    expect(ev).toBeTruthy();
    listener.close();
    const hist = (await (await bob.call('GET', `/dms/${dmId}/messages`)).json()) as {
      messages: { id: number; ciphertext: string; edited_at: number }[];
    };
    const row = hist.messages.find((m) => m.id === msgId)!;
    expect(row.ciphertext).toBe(CT2);
    expect(row.edited_at).toBeGreaterThan(0);
  });

  it('gdm: kurucu bile başkasının mesajını düzenleyemez; üye kendi mesajını düzenler', async () => {
    const ga = await makeUser(srv.baseUrl, 'ega');
    const gb = await makeUser(srv.baseUrl, 'egb');
    expect((await ga.call('POST', '/friends/requests', { nick: gb.nick })).status).toBe(204);
    expect((await gb.call('POST', `/friends/requests/${ga.userId}/accept`, {})).status).toBe(204);
    const create = await ga.call('POST', '/gdms', {
      name: 'edit-grup',
      member_ids: [gb.userId],
      wrapped_keys: [
        { user_id: ga.userId, wrapped_key: W('G') },
        { user_id: gb.userId, wrapped_key: W('H') },
      ],
    });
    expect(create.status).toBe(201);
    const gid = ((await create.json()) as { channel: { id: string } }).channel.id;
    const sent = await gb.call('POST', `/gdms/${gid}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT });
    expect(sent.status).toBe(201);
    const msgId = ((await sent.json()) as { id: number }).id;

    // silmede kurucu yetkiliydi; düzenlemede yalnız gönderen
    expect((await ga.call('PATCH', `/messages/gdm/${gid}/${msgId}`, {
      key_version: 1, nonce: NONCE2, ciphertext: CT2,
    })).status).toBe(403);
    expect((await gb.call('PATCH', `/messages/gdm/${gid}/${msgId}`, {
      key_version: 1, nonce: NONCE2, ciphertext: CT2,
    })).status).toBe(200);
    const hist = (await (await ga.call('GET', `/gdms/${gid}/messages`)).json()) as {
      messages: { id: number; ciphertext: string; edited_at: number }[];
    };
    const row = hist.messages.find((m) => m.id === msgId)!;
    expect(row.ciphertext).toBe(CT2);
    expect(row.edited_at).toBeGreaterThan(0);
  });
});
