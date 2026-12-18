// Kanal düzenle (PATCH /channels/:id) + kanal sil (DELETE /channels/:id):
// staff-only yazma, ad doğrulaması (1-64), son metin kanalı koruması, silme
// kaskadı (mesajlar + wrapped_channel_keys FK cascade, tepkiler rota katmanı).
import Database from 'better-sqlite3';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, makeUser, inviteJoin, type TestServer, type TestUser } from './helpers';

let srv: TestServer;
let owner: TestUser, admin: TestUser, member: TestUser;

const NONCE = 'A'.repeat(32);
const CT = 'Q'.repeat(24);
const W = (c: string): string => c.repeat(48);

let communityId = '';
let genel = ''; // korunacak tek metin kanalı
let duyuru = ''; // silinecek metin kanalı (mesaj + tepki dolu)
let sesli = ''; // silinecek sesli kanal

beforeAll(async () => {
  srv = await startServer();
  owner = await makeUser(srv.baseUrl, 'cm-o');
  admin = await makeUser(srv.baseUrl, 'cm-a');
  member = await makeUser(srv.baseUrl, 'cm-m');
  const r = await owner.call('POST', '/communities', {
    name: 'kanal yönetim test',
    channels: [
      { name: 'genel', type: 'text', wrapped_key: W('T') },
      { name: 'duyuru', type: 'text', wrapped_key: W('D') },
      { name: 'sesli', type: 'voice', wrapped_key: W('V') },
    ],
  });
  expect(r.status).toBe(201);
  const j = (await r.json()) as { community: { id: string }; channels: { id: string }[] };
  communityId = j.community.id;
  [genel, duyuru, sesli] = j.channels.map((c) => c.id);
  const keys = [
    { channel_id: genel, wrapped_key: W('1') },
    { channel_id: duyuru, wrapped_key: W('2') },
    { channel_id: sesli, wrapped_key: W('3') },
  ];
  expect(await inviteJoin(owner, admin, communityId, keys)).toBe(204);
  expect((await owner.call('POST', `/communities/${communityId}/admins`, { user_id: admin.userId })).status).toBe(204);
  expect(await inviteJoin(admin, member, communityId, keys)).toBe(204);
});
afterAll(() => srv.stop());

const db = (): Database.Database => new Database(path.join(srv.dataDir, 'posta.db'), { readonly: true });

describe('PATCH /channels/:id — yeniden adlandır', () => {
  it('üye olmayan ve staff olmayan 403; bilinmeyen kanal 404', async () => {
    expect((await member.call('PATCH', `/channels/${genel}`, { name: 'izinsiz' })).status).toBe(403);
    expect((await owner.call('PATCH', '/channels/11111111-1111-1111-1111-111111111111', { name: 'x' })).status).toBe(404);
  });

  it('ad doğrulaması: boş/65 karakter/bozuk tip → 400', async () => {
    expect((await owner.call('PATCH', `/channels/${genel}`, { name: '   ' })).status).toBe(400);
    expect((await owner.call('PATCH', `/channels/${genel}`, { name: 'x'.repeat(65) })).status).toBe(400);
    expect((await owner.call('PATCH', `/channels/${genel}`, { name: 42 })).status).toBe(400);
  });

  it('aynı ad+tip çakışması → 409', async () => {
    // UNIQUE(community_id, name, type): duyuru → genel çakışır
    expect((await owner.call('PATCH', `/channels/${duyuru}`, { name: 'genel' })).status).toBe(409);
    // farklı tip ile çakışmaz (sesli 'genel' adı alınabilir)
    expect((await owner.call('PATCH', `/channels/${sesli}`, { name: 'genel' })).status).toBe(204);
  });

  it('admin yeniden adlandırabilir; anahtarlar dokunulmaz', async () => {
    const before = (await (await member.call('GET', '/bootstrap')).json()) as {
      communities: { id: string; channels: { id: string; my_wrapped_key: string | null; key_version: number }[] }[];
    };
    expect((await admin.call('PATCH', `/channels/${duyuru}`, { name: 'duyurular' })).status).toBe(204);
    const after = (await (await member.call('GET', '/bootstrap')).json()) as {
      communities: {
        name: string;
        channels: { id: string; name: string; my_wrapped_key: string | null; key_version: number }[];
      }[];
    };
    const com = after.communities.find((c) => c.id === communityId)!;
    const ch = com.channels.find((c) => c.id === duyuru)!;
    expect(ch.name).toBe('duyurular');
    const b = before.communities.find((c) => c.id === communityId)!.channels.find((c) => c.id === duyuru)!;
    expect(ch.my_wrapped_key).toBe(b.my_wrapped_key);
    expect(ch.key_version).toBe(b.key_version);
    // adı geri al (sonraki testler 'duyuru' beklemiyor ama tutarlılık için)
    expect((await owner.call('PATCH', `/channels/${duyuru}`, { name: 'duyuru' })).status).toBe(204);
  });
});

describe('DELETE /channels/:id — sil + kaskad', () => {
  it('staff olmayan 403', async () => {
    expect((await member.call('DELETE', `/channels/${sesli}`)).status).toBe(403);
  });

  it('kaskad: mesajlar + wrapped keys FK, tepkiler rota katmanında gider', async () => {
    // duyuru'ya mesaj + tepki koy
    const msg = (await (await member.call('POST', `/channels/${duyuru}/messages`, {
      key_version: 1,
      nonce: NONCE,
      ciphertext: CT,
    })).json()) as { id: number };
    expect((await member.call('POST', `/channels/${duyuru}/messages/${msg.id}/reactions`, { emoji: '👍' })).status).toBe(204);
    // genel'e de bir mesaj — komşu kanal zarar görmemeli
    await owner.call('POST', `/channels/${genel}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT });
    const d = db();
    expect((d.prepare('SELECT COUNT(*) n FROM messages WHERE channel_id = ?').get(duyuru) as { n: number }).n).toBe(1);
    d.close();

    expect((await owner.call('DELETE', `/channels/${duyuru}`)).status).toBe(204);

    const d2 = db();
    const q = (sql: string): number => (d2.prepare(sql).get(duyuru) as { n: number }).n;
    expect(q('SELECT COUNT(*) n FROM messages WHERE channel_id = ?')).toBe(0);
    expect(q('SELECT COUNT(*) n FROM wrapped_channel_keys WHERE channel_id = ?')).toBe(0);
    expect(
      (
        d2
          .prepare("SELECT COUNT(*) n FROM reactions WHERE scope = 'channel' AND message_id = ?")
          .get(msg.id) as { n: number }
      ).n,
    ).toBe(0);
    // komşu kanal sağlam
    expect((d2.prepare('SELECT COUNT(*) n FROM messages WHERE channel_id = ?').get(genel) as { n: number }).n).toBe(1);
    expect(
      (d2.prepare('SELECT COUNT(*) n FROM wrapped_channel_keys WHERE channel_id = ?').get(genel) as { n: number }).n,
    ).toBe(3); // owner + admin + member
    d2.close();

    // bootstrap artık duyuru'yu listelemez
    const boot = (await (await member.call('GET', '/bootstrap')).json()) as {
      communities: { id: string; channels: { id: string }[] }[];
    };
    const ids = boot.communities.find((c) => c.id === communityId)!.channels.map((c) => c.id);
    expect(ids).toContain(genel);
    expect(ids).toContain(sesli);
    expect(ids).not.toContain(duyuru);
  });

  it('son metin kanalı silinemez → 400', async () => {
    expect((await owner.call('DELETE', `/channels/${genel}`)).status).toBe(400);
  });

  it('tek sesli kanal silinebilir → 204, topluluk yazı odasıyla kalır', async () => {
    expect((await owner.call('DELETE', `/channels/${sesli}`)).status).toBe(204);
    const boot = (await (await owner.call('GET', '/bootstrap')).json()) as {
      communities: { id: string; channels: { id: string; type: string }[] }[];
    };
    const com = boot.communities.find((c) => c.id === communityId)!;
    expect(com.channels.length).toBe(1);
    expect(com.channels[0]!.id).toBe(genel);
    // silinmiş kanala mesaj → 404
    expect((await owner.call('POST', `/channels/${sesli}/messages`, { key_version: 1, nonce: NONCE, ciphertext: CT })).status).toBe(404);
  });
});
