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
  // tam paket paralel yükünde WS frame'leri 5 sn'yi aşabiliyor — bütçe 15 sn
  while (!events.some((e) => e.type === type)) {
    if (Date.now() - t0 > 15000) throw new Error(`${type} gelmedi`);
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

  it('görünmez mod: online duyurusu yok, snapshot dışında, açınca geri gelir', async () => {
    // baris dinleyici; ayse bağlı ve görünür
    const a = await wsCollect(ayse.token);
    const b = await wsCollect(baris.token);
    // koşullu bekle — sabit süre paralel yük altında flake yapar
    await waitFor(b.events, 'presence:snapshot');
    expect(
      (b.events.find((e) => e.type === 'presence:snapshot') as { online: string[] }).online,
    ).toContain(ayse.userId);

    // ayse görünmez: baris'a online:false duyurusu anında gider
    expect((await ayse.call('POST', '/users/me/presence', { hidden: true })).status).toBe(200);
    await waitFor(b.events, 'presence:update');
    const off = b.events.find(
      (e) => e.type === 'presence:update' && e.user_id === ayse.userId && e.online === false,
    );
    expect(off).toBeDefined();

    // geçersiz gövde reddedilir
    expect((await ayse.call('POST', '/users/me/presence', { hidden: 'evet' })).status).toBe(400);

    // görünmez iken baris offline duyurusu ALMAZ (zaten düşük görünüyor)
    const bEvCount = b.events.length;
    a.close();
    await new Promise((r) => setTimeout(r, 300));
    expect(b.events.length).toBe(bEvCount);

    // görünmez iken yeniden bağlanma: baris'a online duyurusu GİTMEZ
    const a2 = await wsCollect(ayse.token);
    await new Promise((r) => setTimeout(r, 300));
    expect(
      b.events.some((e) => e.type === 'presence:update' && e.user_id === ayse.userId && e.online === true),
    ).toBe(false);

    // baris yeni soket: snapshot'ta ayse YOK
    const b2 = await wsCollect(baris.token);
    // sabit 200ms beklemek paralel yük altında flake yapıyordu — koşullu bekle
    await waitFor(b2.events, 'presence:snapshot');
    expect(
      (b2.events.find((e) => e.type === 'presence:snapshot') as { online: string[] }).online,
    ).not.toContain(ayse.userId);
    b2.close();
    b.close();

    // bootstrap tercihi taşır
    const boot = await ayse.call('GET', '/bootstrap');
    expect(((await boot.json()) as { presence_hidden: boolean }).presence_hidden).toBe(true);

    // baris tekrar bağlanır — ayse görünür olunca online duyurusunu canlı alsın
    const b3 = await wsCollect(baris.token);
    expect((await ayse.call('POST', '/users/me/presence', { hidden: false })).status).toBe(200);
    await waitFor(b3.events, 'presence:update');
    const on = b3.events.find(
      (e) => e.type === 'presence:update' && e.user_id === ayse.userId && e.online === true,
    );
    expect(on).toBeDefined();
    a2.close();
    b3.close();
  });

  it('ses odası snapshot: F5 sonrası odadakiler katılmadan listelenir', async () => {
    // ortak topluluk + tek ses odası; baris consent-invite ile üye
    const com = await ayse.call('POST', '/communities', {
      name: 'ses-snap',
      channels: [{ name: 'ses', type: 'voice', wrapped_key: 'Y'.repeat(48) }],
    });
    expect(com.status).toBe(201);
    const comJ = (await com.json()) as { community: { id: string }; channels: { id: string; type: string }[] };
    const voiceCh = comJ.channels[0]!.id;
    const { inviteJoin } = await import('./helpers');
    // inviteJoin: davet + hedef complete — son adım 204 döner
    expect(
      await inviteJoin(ayse, baris, comJ.community.id, [{ channel_id: voiceCh, wrapped_key: 'Y'.repeat(48) }]),
    ).toBe(204);

    // ayse ses odasına girer, sonra bağlantısını koparır (F5 simülasyonu) —
    // grace penceresi içinde hâlâ odada sayılır
    const { WebSocket } = await import('ws');
    const ws = new WebSocket(srv.baseUrl.replace('/api', '').replace(/^http/, 'ws') + '/ws', {
      headers: { Authorization: `Bearer ${ayse.token}` },
    });
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('ws ready timeout')), 5000);
      ws.on('message', (d: { toString(): string }) => {
        if ((JSON.parse(d.toString()) as { type: string }).type === 'ready') {
          clearTimeout(t);
          resolve();
        }
      });
      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: ayse.token })));
      ws.on('error', reject);
    });
    ws.send(JSON.stringify({ type: 'voice_state', channel_id: voiceCh, state: 'joined' }));
    await new Promise((r) => setTimeout(r, 300));
    ws.close();

    // baris bağlanır (F5): katılmadan önce odada ayse listelenmeli
    const b = await wsCollect(baris.token);
    await new Promise((r) => setTimeout(r, 300));
    const snap = b.events.find(
      (e) => e.type === 'voice:update' && e.channel_id === voiceCh,
    ) as { participants: { user_id: string }[] } | undefined;
    expect(snap).toBeDefined();
    expect(snap!.participants.map((p) => p.user_id)).toContain(ayse.userId);
    b.close();
  });
});
