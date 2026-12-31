// Kullanıcı engelleme (blok) + raporlama — kara-kutu.
// Etki matrisi: arkadaşlık isteği (iki yön) reddi, blok anında arkadaşlık
// düşüşü + bekleyen isteklerin otomatik silinmesi, DM açma/mevcut DM'e yazma
// (iki yön) 403, gDM'e ekleme reddi; gDM üyeliği ve topluluk mesajları ise
// bilinçli olarak etkilenmez. Rapor yalnız metadata kaydeder.
import Database from 'better-sqlite3';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, makeUser, inviteJoin, type TestServer, type TestUser, signedBy } from './helpers';

let srv: TestServer;
let alice: TestUser, bob: TestUser, carol: TestUser;

const W = (c: string): string => c.repeat(48);
const NONCE = 'A'.repeat(32);
const CT = 'Q'.repeat(24);

async function friend(a: TestUser, b: TestUser): Promise<void> {
  expect((await a.call('POST', '/friends/requests', { nick: b.nick })).status).toBe(204);
  expect((await b.call('POST', `/friends/requests/${a.userId}/accept`, {})).status).toBe(204);
}

async function openDm(a: TestUser, b: TestUser): Promise<string> {
  const r = await a.call('POST', '/dms', {
    user_id: b.userId,
    wrapped_keys: [
      { user_id: a.userId, wrapped_key: W('A') },
      { user_id: b.userId, wrapped_key: W('B') },
    ],
  });
  expect(r.status).toBe(201);
  return ((await r.json()) as { channel: { id: string } }).channel.id;
}

const friendsOf = async (u: TestUser): Promise<string[]> =>
  ((await (await u.call('GET', '/friends')).json()) as { friends: { id: string }[] }).friends.map(
    (f) => f.id,
  );

const db = (): Database.Database => new Database(path.join(srv.dataDir, 'posta.db'), { readonly: true });

beforeAll(async () => {
  srv = await startServer();
  alice = await makeUser(srv.baseUrl, 'ba');
  bob = await makeUser(srv.baseUrl, 'bb');
  carol = await makeUser(srv.baseUrl, 'bc');
  await friend(alice, bob);
  await friend(alice, carol);
  await friend(bob, carol);
});
afterAll(() => srv.stop());

describe('blok: temel akış', () => {
  it('kendini engelleme 400, olmayan kullanıcı 404', async () => {
    expect((await alice.call('POST', `/users/${alice.userId}/block`, {})).status).toBe(400);
    expect((await alice.call('POST', '/users/nope-user/block', {})).status).toBe(404);
  });

  it('blok arkadaşlığı düşürür, listede görünür, iki yönlü istek reddi', async () => {
    // carol → alice bekleyen istek bırakıp blok anında otomatik reddedildiğini görelim
    const dave = await makeUser(srv.baseUrl, 'bd');
    expect((await dave.call('POST', '/friends/requests', { nick: alice.nick })).status).toBe(204);

    expect((await alice.call('POST', `/users/${dave.userId}/block`, {})).status).toBe(204);
    // arkadaşlık yoktu zaten; bekleyen istek iki yönde silindi
    const fr = (await (await alice.call('GET', '/friends')).json()) as {
      incoming: { id: string }[];
      outgoing: { id: string }[];
    };
    expect(fr.incoming.some((f) => f.id === dave.userId)).toBe(false);
    // engellenen → engelleyen yönünde yeni istek 403
    expect((await dave.call('POST', '/friends/requests', { nick: alice.nick })).status).toBe(403);
    // engelleyen → engellenen yönü de 403 (blovkun anlamı kalmazdı)
    expect((await alice.call('POST', '/friends/requests', { user_id: dave.userId })).status).toBe(403);

    // engellenenler listesi
    const blocks = (await (await alice.call('GET', '/users/me/blocks')).json()) as {
      blocks: { id: string; nick: string }[];
    };
    expect(blocks.blocks.map((b) => b.id)).toContain(dave.userId);
    expect(blocks.blocks.find((b) => b.id === dave.userId)!.nick).toBe(dave.nick);
  });

  it('varsa arkadaşlık düşer; tekrar blok idempotent', async () => {
    expect((await alice.call('POST', `/users/${bob.userId}/block`, {})).status).toBe(204);
    expect((await friendsOf(alice))).not.toContain(bob.userId);
    expect((await friendsOf(bob))).not.toContain(alice.userId);
    // idempotent — ikinci blok yine 204
    expect((await alice.call('POST', `/users/${bob.userId}/block`, {})).status).toBe(204);
  });

  it('engelli çift arasında DM açılamaz (iki yön de)', async () => {
    expect((await alice.call('POST', '/dms', { user_id: bob.userId, wrapped_keys: [] })).status).toBe(403);
    expect((await bob.call('POST', '/dms', { user_id: alice.userId, wrapped_keys: [] })).status).toBe(403);
  });
});

describe('blok: açık DM kilidi', () => {
  let dmId: string;

  it('bloktan önce açılan DM iki yön için kilitlenir, geçmiş okunur kalır', async () => {
    // engeli kaldır + tekrar arkadaş ol (akış gerçek kullanımı izlesin)
    expect((await alice.call('DELETE', `/users/${bob.userId}/block`)).status).toBe(204);
    await friend(alice, bob);
    dmId = await openDm(alice, bob);
    expect(
      (await alice.call('POST', `/dms/${dmId}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT })).status,
    ).toBe(201);
    // bob engeller → iki yön de yazamaz
    expect((await bob.call('POST', `/users/${alice.userId}/block`, {})).status).toBe(204);
    expect(
      (await bob.call('POST', `/dms/${dmId}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT })).status,
    ).toBe(403);
    expect(
      (await alice.call('POST', `/dms/${dmId}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT })).status,
    ).toBe(403);
    // geçmiş satırı duruyor — okuma kilitlenmedi (yalnız yazışma kapalı)
    const hist = await alice.call('GET', `/dms/${dmId}/messages`);
    expect(hist.status).toBe(200);
    expect(((await hist.json()) as { messages: unknown[] }).messages.length).toBeGreaterThan(0);
  });

  it('unblock sonrası yeniden arkadaş olunca mesaj akar', async () => {
    expect((await bob.call('DELETE', `/users/${alice.userId}/block`)).status).toBe(204);
    // olmayan engeli kaldırma 404
    expect((await bob.call('DELETE', `/users/${alice.userId}/block`)).status).toBe(404);
    await friend(alice, bob);
    expect(
      (await alice.call('POST', `/dms/${dmId}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT })).status,
    ).toBe(201);
  });
});

describe('blok: grup DM kapsamı', () => {
  let gid: string;
  let newcomer: TestUser;

  it('engelli kişi yeni gruba alınamaz', async () => {
    expect((await alice.call('POST', `/users/${bob.userId}/block`, {})).status).toBe(204);
    expect(
      (
        await alice.call('POST', '/gdms', {
          name: 'grup-x',
          member_ids: [bob.userId],
          wrapped_keys: [
            { user_id: alice.userId, wrapped_key: W('A') },
            { user_id: bob.userId, wrapped_key: W('B') },
          ],
        })
      ).status,
    ).toBe(403);
  });

  it('mevcut gDM üyeliği etkilenmez — engelli çift grupta yazmaya devam eder', async () => {
    // carol ile (engelsiz) grup kur; bob'u da üye yapmadan önce engeli kaldır
    expect((await alice.call('DELETE', `/users/${bob.userId}/block`)).status).toBe(204);
    await friend(alice, bob); // blok arkadaşlığı düşürmüştü
    const create = await alice.call('POST', '/gdms', {
      name: 'üçlü',
      member_ids: [bob.userId, carol.userId],
      wrapped_keys: [
        { user_id: alice.userId, wrapped_key: W('A') },
        { user_id: bob.userId, wrapped_key: W('B') },
        { user_id: carol.userId, wrapped_key: W('C') },
      ],
    });
    expect(create.status).toBe(201);
    gid = ((await create.json()) as { channel: { id: string } }).channel.id;

    // bob engelini alice'e geri taksın → grup üyelikleri yerinde kalır
    expect((await bob.call('POST', `/users/${alice.userId}/block`, {})).status).toBe(204);
    expect(
      (await alice.call('POST', `/gdms/${gid}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT })).status,
    ).toBe(201);
    expect(
      (await bob.call('POST', `/gdms/${gid}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT })).status,
    ).toBe(201);
  });

  it('engelli kullanıcı gruba eklenemez (üye ekleme yolu)', async () => {
    newcomer = await makeUser(srv.baseUrl, 'bn');
    await friend(carol, newcomer);
    // newcomer, alice'i engeller → alice newcomer'ı gruba ekleyemez
    expect((await newcomer.call('POST', `/users/${alice.userId}/block`, {})).status).toBe(204);
    // newcomer, alice'i engelledi → alice newcomer'ı gruba ekleyemez
    const add = await alice.call('POST', `/gdms/${gid}/members`, {
      user_id: newcomer.userId,
      key_version: 2,
      wrapped_keys: signedBy(alice, [
        { user_id: alice.userId, wrapped_key: W('D') },
        { user_id: bob.userId, wrapped_key: W('E') },
        { user_id: carol.userId, wrapped_key: W('F') },
        { user_id: newcomer.userId, wrapped_key: W('G') },
      ]),
    });
    expect(add.status).toBe(403);
    // carol (engelsiz) ekleyebilir
    const add2 = await carol.call('POST', `/gdms/${gid}/members`, {
      user_id: newcomer.userId,
      key_version: 2,
      wrapped_keys: signedBy(carol, [
        { user_id: alice.userId, wrapped_key: W('D') },
        { user_id: bob.userId, wrapped_key: W('E') },
        { user_id: carol.userId, wrapped_key: W('F') },
        { user_id: newcomer.userId, wrapped_key: W('G') },
      ]),
    });
    expect(add2.status).toBe(204);
    expect((await newcomer.call('DELETE', `/users/${alice.userId}/block`)).status).toBe(204);
  });
});

describe('blok: topluluk kapsamı (bilinçli olarak etkilenmez)', () => {
  it('aynı toplulukta engelli çift kanala yazmaya devam eder', async () => {
    expect((await alice.call('POST', `/users/${bob.userId}/block`, {})).status).toBe(204);
    const com = await carol.call('POST', '/communities', {
      name: 'blok-topluluk',
      channels: [{ name: 'genel', type: 'text', wrapped_key: W('T') }],
    });
    expect(com.status).toBe(201);
    const comJ = (await com.json()) as { community: { id: string }; channels: { id: string }[] };
    const cid = comJ.community.id;
    const ch = comJ.channels[0]!.id;
    expect(await inviteJoin(carol, alice, cid, [{ channel_id: ch, wrapped_key: W('A') }])).toBe(204);
    expect(await inviteJoin(carol, bob, cid, [{ channel_id: ch, wrapped_key: W('B') }])).toBe(204);
    expect(
      (await alice.call('POST', `/channels/${ch}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT })).status,
    ).toBe(201);
    expect(
      (await bob.call('POST', `/channels/${ch}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT })).status,
    ).toBe(201);
    expect((await alice.call('DELETE', `/users/${bob.userId}/block`)).status).toBe(204);
  });
});

describe('rapor', () => {
  it('geçerli neden 204 + satır metadata ile düşer; geçersiz neden 400', async () => {
    expect((await alice.call('POST', `/users/${carol.userId}/report`, { reason: 'spam' })).status).toBe(204);
    expect((await alice.call('POST', `/users/${carol.userId}/report`, { reason: ' harassment ' })).status).toBe(400);
    expect((await alice.call('POST', `/users/${carol.userId}/report`, { reason: 'serbest metin' })).status).toBe(400);
    expect((await alice.call('POST', `/users/${carol.userId}/report`, {})).status).toBe(400);
    expect((await alice.call('POST', `/users/${alice.userId}/report`, { reason: 'other' })).status).toBe(400);
    expect((await alice.call('POST', '/users/nope-user/report', { reason: 'other' })).status).toBe(404);

    // DB'de yalnız tek satır: reporter, reported, enum neden — içerik alanı yok
    const rows = db()
      .prepare('SELECT reporter_id, reported_id, reason FROM reports WHERE reporter_id = ?')
      .all(alice.userId) as { reporter_id: string; reported_id: string; reason: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reported_id).toBe(carol.userId);
    expect(rows[0]!.reason).toBe('spam');
    // dört enum değerinin hepsi kabul
    for (const reason of ['harassment', 'impersonation', 'other']) {
      expect((await alice.call('POST', `/users/${bob.userId}/report`, { reason })).status).toBe(204);
    }
    const total = db()
      .prepare('SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ?')
      .get(alice.userId) as { n: number };
    expect(total.n).toBe(4);
  });
});
