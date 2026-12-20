// Yayın izleyici sinyali (stream_watch — Go Live izleyici sayacı):
//  - izleyici sinyali yalnız kanalın SES PRESENCE üyelerine gider (topluluk
//    üyesi ama odada olmayan almaz)
//  - presence dışı gönderici reddedilir (relay yok)
//  - izlemeyi kapatınca watcher listeden düşer (on:false)
//  - izleyici odadan çıkınca girişleri kapanır (kalan üyelere on:false)
//  - yeni socket (F5) register anlık görüntüsüyle izleyiciyi geri alır
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, makeUser, inviteJoin, type TestServer, type TestUser } from './helpers';

let srv: TestServer;
let yayinci: TestUser, izleyici: TestUser, uye: TestUser;
let voiceCh: string;

async function wsCollect(token: string): Promise<{
  events: {
    type: string;
    channel_id?: string;
    streamer?: string;
    watcher?: string;
    on?: boolean;
  }[];
  send: (o: unknown) => void;
  close: () => void;
}> {
  const { WebSocket } = await import('ws');
  const ws = new WebSocket(srv.baseUrl.replace('/api', '').replace(/^http/, 'ws') + '/ws', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const events: { type: string; channel_id?: string; streamer?: string; watcher?: string; on?: boolean }[] = [];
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
  return { events, send: (o) => ws.send(JSON.stringify(o)), close: () => ws.close() };
}

const W = (c: string): string => c.repeat(48);

beforeAll(async () => {
  srv = await startServer();
  yayinci = await makeUser(srv.baseUrl, 'sw-y');
  izleyici = await makeUser(srv.baseUrl, 'sw-i');
  uye = await makeUser(srv.baseUrl, 'sw-m');
  const com = await yayinci.call('POST', '/communities', {
    name: 'yayin-oda',
    channels: [{ name: 'ses', type: 'voice', wrapped_key: W('Y') }],
  });
  expect(com.status).toBe(201);
  const comJ = (await com.json()) as { community: { id: string }; channels: { id: string }[] };
  voiceCh = comJ.channels[0]!.id;
  expect(
    await inviteJoin(yayinci, izleyici, comJ.community.id, [{ channel_id: voiceCh, wrapped_key: W('Y') }]),
  ).toBe(204);
  expect(
    await inviteJoin(yayinci, uye, comJ.community.id, [{ channel_id: voiceCh, wrapped_key: W('Y') }]),
  ).toBe(204);
});
afterAll(() => srv.stop());

describe('stream_watch', () => {
  it('sinyal kanalın ses presence üyelerine gider; odada olmayan üye almaz', async () => {
    const y = await wsCollect(yayinci.token);
    const i = await wsCollect(izleyici.token);
    const m = await wsCollect(uye.token);
    try {
      y.send({ type: 'voice_state', channel_id: voiceCh, state: 'joined' });
      i.send({ type: 'voice_state', channel_id: voiceCh, state: 'joined' });
      await new Promise((r) => setTimeout(r, 400));

      i.send({ type: 'stream_watch', channel_id: voiceCh, streamer: yayinci.userId, on: true });
      await new Promise((r) => setTimeout(r, 400));

      const relay = y.events.find(
        (e) => e.type === 'stream_watch' && e.watcher === izleyici.userId && e.on === true,
      );
      expect(relay).toBeDefined();
      expect(relay!.channel_id).toBe(voiceCh);
      expect(relay!.streamer).toBe(yayinci.userId);
      // topluluk üyesi ama ses odasında DEĞİL — sinyal sızmaz
      expect(m.events.some((e) => e.type === 'stream_watch')).toBe(false);
    } finally {
      y.close();
      i.close();
      m.close();
    }
  });

  it('presence dışı gönderici reddedilir', async () => {
    const y = await wsCollect(yayinci.token);
    const m = await wsCollect(uye.token);
    try {
      await new Promise((r) => setTimeout(r, 300));
      const before = y.events.length;
      // uye topluluk üyesi ama odada değil — sinyali sunucu düşürür
      m.send({ type: 'stream_watch', channel_id: voiceCh, streamer: yayinci.userId, on: true });
      await new Promise((r) => setTimeout(r, 400));
      expect(y.events.slice(before).some((e) => e.type === 'stream_watch')).toBe(false);
      expect(m.events.some((e) => e.type === 'stream_watch')).toBe(false);
    } finally {
      y.close();
      m.close();
    }
  });

  it('izlemeyi kapatınca watcher listeden düşer (on:false)', async () => {
    const y = await wsCollect(yayinci.token);
    const i = await wsCollect(izleyici.token);
    try {
      i.send({ type: 'stream_watch', channel_id: voiceCh, streamer: yayinci.userId, on: true });
      await new Promise((r) => setTimeout(r, 400));
      i.send({ type: 'stream_watch', channel_id: voiceCh, streamer: yayinci.userId, on: false });
      await new Promise((r) => setTimeout(r, 400));
      const off = y.events.find(
        (e) => e.type === 'stream_watch' && e.watcher === izleyici.userId && e.on === false,
      );
      expect(off).toBeDefined();
      expect(off!.channel_id).toBe(voiceCh);
    } finally {
      y.close();
      i.close();
    }
  });

  it('izleyici odadan çıkınca girişleri kapanır — kalan üyeye on:false', async () => {
    const y = await wsCollect(yayinci.token);
    const i = await wsCollect(izleyici.token);
    try {
      i.send({ type: 'stream_watch', channel_id: voiceCh, streamer: yayinci.userId, on: true });
      await new Promise((r) => setTimeout(r, 400));
      const before = y.events.length;
      i.send({ type: 'voice_state', channel_id: voiceCh, state: 'left' });
      await new Promise((r) => setTimeout(r, 400));
      const drop = y.events
        .slice(before)
        .find((e) => e.type === 'stream_watch' && e.watcher === izleyici.userId && e.on === false);
      expect(drop).toBeDefined();
    } finally {
      y.close();
      i.close();
    }
  });

  it('yeniden katılan izleyici anlık görüntüsünü alır (F5 + voice_state yeniden duyurusu)', async () => {
    const i = await wsCollect(izleyici.token);
    i.send({ type: 'voice_state', channel_id: voiceCh, state: 'joined' });
    await new Promise((r) => setTimeout(r, 400));
    i.send({ type: 'stream_watch', channel_id: voiceCh, streamer: yayinci.userId, on: true });
    await new Promise((r) => setTimeout(r, 400));
    // yayinci sayfayı yeniledi — yeni socket açılışta presence'u yoktur; ses
    // odasına yeniden katılınca (istemci ws-open'da voice_state yollar) mevcut
    // izleyici anlık görüntüsünü alır
    const y2 = await wsCollect(yayinci.token);
    try {
      y2.send({ type: 'voice_state', channel_id: voiceCh, state: 'joined' });
      await new Promise((r) => setTimeout(r, 400));
      const snap = y2.events.find(
        (e) => e.type === 'stream_watch' && e.watcher === izleyici.userId && e.on === true,
      );
      expect(snap).toBeDefined();
      expect(snap!.channel_id).toBe(voiceCh);
    } finally {
      y2.close();
      i.close();
    }
  });
  // --- DM araması: presence haritası yok — kitle aramanın iki tarafı ---
  describe('DM araması', () => {
    let dmId: string;
    beforeAll(async () => {
      expect((await yayinci.call('POST', '/friends/requests', { nick: izleyici.nick })).status).toBe(204);
      expect((await izleyici.call('POST', `/friends/requests/${yayinci.userId}/accept`, {})).status).toBe(204);
      const open = await yayinci.call('POST', '/dms', {
        user_id: izleyici.userId,
        wrapped_keys: [
          { user_id: yayinci.userId, wrapped_key: W('Y') },
          { user_id: izleyici.userId, wrapped_key: W('I') },
        ],
      });
      expect(open.status).toBe(201);
      dmId = ((await open.json()) as { channel: { id: string } }).channel.id;
    });

    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    it('sinyal aramanın iki tarafına gider', async () => {
      const y = await wsCollect(yayinci.token);
      const i = await wsCollect(izleyici.token);
      try {
        y.send({ type: 'dm:voice', channel_id: dmId, in: true });
        i.send({ type: 'dm:voice', channel_id: dmId, in: true });
        await wait(400);
        i.send({ type: 'stream_watch', channel_id: dmId, streamer: yayinci.userId, on: true });
        await wait(400);
        expect(y.events.some((e) => e.type === 'stream_watch' && e.channel_id === dmId && e.watcher === izleyici.userId && e.on === true)).toBe(true);
      } finally {
        y.close();
        i.close();
      }
    });

    it('arama odasında olmayan gönderen reddedilir', async () => {
      const y = await wsCollect(yayinci.token);
      const m = await wsCollect(uye.token);
      try {
        // uye bu DM'nin tarafı bile değil; ayrıca arama odasında da yok
        m.send({ type: 'stream_watch', channel_id: dmId, streamer: yayinci.userId, on: true });
        await wait(400);
        expect(m.events.some((e) => e.type === 'stream_watch')).toBe(false);
        expect(y.events.some((e) => e.type === 'stream_watch' && e.watcher === uye.userId)).toBe(false);
      } finally {
        y.close();
        m.close();
      }
    });

    it('yeniden katılan taraf anlık görüntüyü alır; aramadan ayrılan izleyici düşer', async () => {
      // izleyici hâlâ aramada ve izliyor (önceki test) — yayıncı yeni soketle
      // aramaya "yeniden katılıyor" (ws yeniden bağlanması dm:voice yeniden duyurur)
      const y = await wsCollect(yayinci.token);
      try {
        y.send({ type: 'dm:voice', channel_id: dmId, in: true });
        await wait(400);
        expect(y.events.some((e) => e.type === 'stream_watch' && e.channel_id === dmId && e.watcher === izleyici.userId && e.on === true)).toBe(true);
      } finally {
        y.close();
      }
      const y2 = await wsCollect(yayinci.token);
      const i = await wsCollect(izleyici.token);
      try {
        i.send({ type: 'dm:voice', channel_id: dmId, in: true });
        await wait(400);
        const before = y2.events.length;
        i.send({ type: 'dm:voice', channel_id: dmId, in: false }); // aramadan ayrıldı
        await wait(400);
        expect(
          y2.events.slice(before).some((e) => e.type === 'stream_watch' && e.channel_id === dmId && e.watcher === izleyici.userId && e.on === false),
        ).toBe(true);
      } finally {
        y2.close();
        i.close();
      }
    });

    it('yeni arama (call:ring) bayat izleyici durumunu kapatır', async () => {
      const y = await wsCollect(yayinci.token);
      const i = await wsCollect(izleyici.token);
      try {
        y.send({ type: 'dm:voice', channel_id: dmId, in: true });
        i.send({ type: 'dm:voice', channel_id: dmId, in: true });
        await wait(400);
        i.send({ type: 'stream_watch', channel_id: dmId, streamer: yayinci.userId, on: true });
        await wait(400);
        const before = y.events.length;
        y.send({ type: 'call:ring', channel_id: dmId }); // yeni arama
        await wait(400);
        expect(
          y.events.slice(before).some((e) => e.type === 'stream_watch' && e.channel_id === dmId && e.watcher === izleyici.userId && e.on === false),
        ).toBe(true);
      } finally {
        y.close();
        i.close();
      }
    });
  });
});
