// Aktiflik (presence): "kim bağlı, kim değil" — canlı WS varlığı.
//  - register anlık görüntüsü (presence:snapshot): topluluk üyesi + arkadaşlardan
//    kimler bağlı, yeni socket'e doğru kuruluşta gönderilir
//  - ilk soket açılışı kitleye presence:update { online: true } duyurur
//  - çoklu sekme: bir sekme kapansa da kullanıcı çevrimiçi kalır (duyru gelmez)
//  - kitle sınırı: topluluk üyeliği/arkadaşlık yoksa presence sızmaz
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, makeUser, type TestServer, type TestUser } from './helpers';

let srv: TestServer;
let ayse: TestUser, baris: TestUser, yabanci: TestUser;

async function friend(a: TestUser, b: TestUser): Promise<void> {
  expect((await a.call('POST', '/friends/requests', { nick: b.nick })).status).toBe(204);
  expect((await b.call('POST', `/friends/requests/${a.userId}/accept`, {})).status).toBe(204);
}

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

const waitFor = async (events: { type: string }[], type: string): Promise<void> => {
  const t0 = Date.now();
  while (!events.some((e) => e.type === type)) {
    if (Date.now() - t0 > 5000) throw new Error(`${type} gelmedi`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

beforeAll(async () => {
  srv = await startServer();
  ayse = await makeUser(srv.baseUrl, 'pr-a');
  baris = await makeUser(srv.baseUrl, 'pr-b');
  yabanci = await makeUser(srv.baseUrl, 'pr-x');
  await friend(ayse, baris);
});
afterAll(() => srv.stop());

describe('presence', () => {
  it('snapshot + online duyurusu + çoklu sekme + kitle sınırı', async () => {
    // ayse ilk bağlanan: baris henüz yokken snapshot'ı boş
    const a = await wsCollect(ayse.token);
    await new Promise((r) => setTimeout(r, 200));
    const snapA = a.events.find((e) => e.type === 'presence:snapshot') as
      | { online: string[] }
      | undefined;
    expect(snapA).toBeDefined();
    expect(snapA!.online).toEqual([]);

    // baris bağlanınca ayse online duyurusunu alır (arkadaş kitle)
    const b = await wsCollect(baris.token);
    await waitFor(a.events, 'presence:update');
    const upd = a.events.find((e) => e.type === 'presence:update') as { user_id: string; online: boolean };
    expect(upd.user_id).toBe(baris.userId);
    expect(upd.online).toBe(true);

    // baris'ın snapshot'ı: ayse'yi bağlı görür
    await new Promise((r) => setTimeout(r, 200));
    const snapB = b.events.find((e) => e.type === 'presence:snapshot') as { online: string[] } | undefined;
    expect(snapB).toBeDefined();
    expect(snapB!.online).toContain(ayse.userId);

    // çoklu sekme: baris ikinci soket açıp birincisini kapatsın — ayse
    // hâlâ çevrimiçi görsün (offline duyurusu gelmez)
    const b2 = await wsCollect(baris.token);
    await new Promise((r) => setTimeout(r, 200));
    b.close();
    await new Promise((r) => setTimeout(r, 300));
    expect(a.events.some((e) => e.type === 'presence:update' && e.online === false)).toBe(false);
    b2.close();

    // kitle sınırı: yabancı (arkadaş değil, ortak topluluk yok) bağlanınca
    // ayse'ye hiçbir presence frame'i gitmez
    const before = a.events.filter((e) => e.type.startsWith('presence')).length;
    const x = await wsCollect(yabanci.token);
    await new Promise((r) => setTimeout(r, 300));
    const after = a.events.filter((e) => e.type.startsWith('presence')).length;
    expect(after).toBe(before);
    x.close();
    a.close();
  });
});
