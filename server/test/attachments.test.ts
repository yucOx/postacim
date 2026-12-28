// Şifreli dosya eki (schema v21): multipart mesaj POST'u + attachments satırı,
// GET üyelik denetimi, bayt roundtrip'i, boyut tavanı (413), "herkes için
// sil" kaskadı + saklama politikası (retention/kotalar, v23). Sunucu içeriği
// göremez — testler yalnız taşınan bayt ve metadata üzerinden doğrular
// (zero-knowledge sözleşmesi korunur).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import path from 'node:path';
import { authMaterialFor, startServer, makeUser, inviteJoin, type TestServer, type TestUser } from './helpers';

let srv: TestServer;
let owner: TestUser;
let member: TestUser;
let outsider: TestUser;
let comId: string;
let chId: string;
let dmId: string;

const CT = 'Q'.repeat(24);
const NONCE = 'N'.repeat(32);

// multipart mesaj POST'u — istemci deseni: alanlar + `file` parçası
async function postWithFile(
  u: TestUser,
  path: string,
  attachmentId: string,
  bytes: Uint8Array,
  opts: { attachmentIdField?: string | null; expiresAt?: number; baseUrl?: string } = {},
): Promise<Response> {
  const fd = new FormData();
  fd.append('key_version', '1');
  fd.append('nonce', NONCE);
  fd.append('ciphertext', CT);
  fd.append('client_id', '123e4567-e89b-41d3-a456-426614174000');
  fd.append('sent_at_client', String(Date.now()));
  if (opts.expiresAt !== undefined) fd.append('expires_at', String(opts.expiresAt));
  if (opts.attachmentIdField !== null) fd.append('attachment_id', opts.attachmentIdField ?? attachmentId);
  fd.append('file', new Blob([new Uint8Array(bytes)]), 'test.bin');
  return fetch((opts.baseUrl ?? srv.baseUrl) + path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u.token}`, 'x-forwarded-for': u.ip },
    body: fd,
  });
}

async function getAttachment(u: TestUser, scope: string, id: string, baseUrl: string = srv.baseUrl): Promise<Response> {
  return fetch(`${baseUrl}/${scope}/attachments/${id}`, {
    headers: { Authorization: `Bearer ${u.token}`, 'x-forwarded-for': u.ip },
  });
}

async function friend(a: TestUser, b: TestUser): Promise<void> {
  expect((await a.call('POST', '/friends/requests', { nick: b.nick })).status).toBe(204);
  expect((await b.call('POST', `/friends/requests/${a.userId}/accept`, {})).status).toBe(204);
}

beforeAll(async () => {
  srv = await startServer();
  owner = await makeUser(srv.baseUrl, 'ao');
  member = await makeUser(srv.baseUrl, 'am');
  outsider = await makeUser(srv.baseUrl, 'ax');
  const r = await owner.call('POST', '/communities', {
    name: 'ek-test',
    channels: [{ name: 'genel', type: 'text', wrapped_key: 'T'.repeat(48) }],
  });
  expect(r.status).toBe(201);
  const j = (await r.json()) as { community: { id: string }; channels: { id: string }[] };
  comId = j.community.id;
  chId = j.channels[0]!.id;
  expect(await inviteJoin(owner, member, comId, [{ channel_id: chId, wrapped_key: 'A'.repeat(48) }])).toBe(204);
  // DM tarafı için arkadaş + kanal
  await friend(owner, member);
  const open = await owner.call('POST', '/dms', {
    user_id: member.userId,
    wrapped_keys: [
      { user_id: owner.userId, wrapped_key: 'D'.repeat(48) },
      { user_id: member.userId, wrapped_key: 'E'.repeat(48) },
    ],
  });
  expect(open.status).toBe(201);
  dmId = ((await open.json()) as { channel: { id: string } }).channel.id;
});
afterAll(() => srv.stop());

describe('multipart mesaj + ek roundtrip (ch)', () => {
  it('üye gönderir → 201, blob bayt bayt döner, boyut kaydı taşınır', async () => {
    const bytes = new Uint8Array(2048);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
    const id = crypto.randomUUID();
    const r = await postWithFile(member, `/channels/${chId}/messages`, id, bytes);
    expect(r.status).toBe(201);
    const g = await getAttachment(member, 'ch', id);
    expect(g.status).toBe(200);
    expect(g.headers.get('content-type')).toBe('application/octet-stream');
    expect(g.headers.get('cache-control')).toBe('private, no-store');
    const back = new Uint8Array(await g.arrayBuffer());
    expect(back.length).toBe(bytes.length);
    expect(Array.from(back)).toEqual(Array.from(bytes));
    // mesaj satırı da normal döner — history'de zarf ciphertext olarak görünür
    const h = await member.call('GET', `/channels/${chId}/messages?limit=5`);
    expect(h.status).toBe(200);
  });

  it("topluluk dışı GET 403, POST 403 — üyelik denetimi mesaj route'uyla aynı", async () => {
    const id = crypto.randomUUID();
    const r = await postWithFile(owner, `/channels/${chId}/messages`, id, new Uint8Array(64));
    expect(r.status).toBe(201);
    expect((await getAttachment(outsider, 'ch', id)).status).toBe(403);
    const r2 = await postWithFile(outsider, `/channels/${chId}/messages`, crypto.randomUUID(), new Uint8Array(64));
    expect(r2.status).toBe(403);
  });

  it('attachment_id olmadan multipart 400 reddedilir', async () => {
    const r = await postWithFile(member, `/channels/${chId}/messages`, 'x', new Uint8Array(16), {
      attachmentIdField: '',
    });
    // boş dize alanı gönderilmez → attachment_id yok → 400
    expect(r.status).toBe(400);
  });
});

describe('DM ek roundtrip + taraf denetimi', () => {
  it("dm: gönderen taraf blob'u alır; DM dışı 404 görür", async () => {
    const bytes = new Uint8Array(300);
    const id = crypto.randomUUID();
    const r = await postWithFile(owner, `/dms/${dmId}/messages`, id, bytes);
    expect(r.status).toBe(201);
    const g = await getAttachment(member, 'dm', id);
    expect(g.status).toBe(200);
    const back = new Uint8Array(await g.arrayBuffer());
    expect(Array.from(back)).toEqual(Array.from(bytes));
    expect((await getAttachment(outsider, 'dm', id)).status).toBe(404);
  });
});

describe('"herkes için sil" kaskadı', () => {
  it('mesaj silinince blob da düşer — GET 404', async () => {
    const id = crypto.randomUUID();
    const r = await postWithFile(member, `/channels/${chId}/messages`, id, new Uint8Array(128));
    const mid = ((await r.json()) as { id: number }).id;
    expect((await getAttachment(member, 'ch', id)).status).toBe(200);
    const del = await member.call('DELETE', `/messages/ch/${chId}/${mid}`);
    expect(del.status).toBe(200);
    expect((await getAttachment(member, 'ch', id)).status).toBe(404);
  });

  it('dm yolunda da kaskad çalışır', async () => {
    const id = crypto.randomUUID();
    const r = await postWithFile(owner, `/dms/${dmId}/messages`, id, new Uint8Array(64));
    const mid = ((await r.json()) as { id: number }).id;
    expect((await getAttachment(owner, 'dm', id)).status).toBe(200);
    expect((await owner.call('DELETE', `/messages/dm/${dmId}/${mid}`)).status).toBe(200);
    expect((await getAttachment(owner, 'dm', id)).status).toBe(404);
  });
});

describe('boyut tavanı (PGV_MAX_ATTACHMENT_MB)', () => {
  it('tavan üstü dosya 413 ile reddedilir', async () => {
    const small = await startServer({ env: { PGV_MAX_ATTACHMENT_MB: '1', REGISTER_RATE_PER_HOUR: '5000' } });
    try {
      const o = await makeUser(small.baseUrl, 'lo');
      const c = await o.call('POST', '/communities', {
        name: 'limit-test',
        channels: [{ name: 'genel', type: 'text', wrapped_key: 'T'.repeat(48) }],
      });
      const cid = ((await c.json()) as { channels: { id: string }[] }).channels[0]!.id;
      const fd = new FormData();
      fd.append('key_version', '1');
      fd.append('nonce', NONCE);
      fd.append('ciphertext', CT);
      fd.append('attachment_id', crypto.randomUUID());
      fd.append('file', new Blob([new Uint8Array(2 * 1024 * 1024)]), 'buyuk.bin');
      const r = await fetch(`${small.baseUrl}/channels/${cid}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${o.token}`, 'x-forwarded-for': o.ip },
        body: fd,
      });
      expect(r.status).toBe(413);
      // tavan içi dosya hâlâ geçer
      const ok = await fetch(`${small.baseUrl}/channels/${cid}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${o.token}`, 'x-forwarded-for': o.ip },
        body: (() => {
          const f2 = new FormData();
          f2.append('key_version', '1');
          f2.append('nonce', NONCE);
          f2.append('ciphertext', CT);
          f2.append('attachment_id', crypto.randomUUID());
          f2.append('file', new Blob([new Uint8Array(512 * 1024)]), 'kucuk.bin');
          return f2;
        })(),
      });
      expect(ok.status).toBe(201);
    } finally {
      await small.stop();
    }
  });
});

describe('geriye dönük uyum', () => {
  it("multipart'sız JSON POST eskisi gibi çalışır", async () => {
    const r = await member.call('POST', `/channels/${chId}/messages`, {
      key_version: 1,
      nonce: NONCE,
      ciphertext: CT,
    });
    expect(r.status).toBe(201);
  });

  it('TTL janitoru tombstone öncesi ek blob\'unu düşürür — zarf yoksa blob da yok', async () => {
    // hızlı süpürme janitoruyla ikinci kara-kutu sunucu (kara-kutu desen)
    const sweep = await startServer({ env: { MESSAGE_TTL_SWEEP_MS: '250' } });
    try {
      const o2 = await makeUser(sweep.baseUrl, 'to');
      const m2 = await makeUser(sweep.baseUrl, 'tm');
      const c2 = (await (await o2.call('POST', '/communities', {
        name: 'ttl-ek',
        channels: [{ name: 'genel', type: 'text', wrapped_key: 'T'.repeat(48) }],
      })).json()) as { community: { id: string }; channels: { id: string }[] };
      expect(await inviteJoin(o2, m2, c2.community.id, [{ channel_id: c2.channels[0]!.id, wrapped_key: 'A'.repeat(48) }])).toBe(204);
      const id = crypto.randomUUID();
      const r = await postWithFile(m2, `/channels/${c2.channels[0]!.id}/messages`, id, new Uint8Array(64), {
        expiresAt: Date.now() + 400,
        baseUrl: sweep.baseUrl,
      });
      expect(r.status).toBe(201);
      expect((await getAttachment(m2, 'ch', id, sweep.baseUrl)).status).toBe(200);
      // janitor süpürdü: zarf (ciphertext) gitti — anahtar içerideydi, blob ölü ağırlık olmasın
      await new Promise((res) => setTimeout(res, 1600));
      expect((await getAttachment(m2, 'ch', id, sweep.baseUrl)).status).toBe(404);
    } finally {
      await sweep.stop();
    }
  });

  it('hesap silme göndericinin tüm eklerini süpürür', async () => {
    const gone = await makeUser(srv.baseUrl, 'asil');
    expect(await inviteJoin(owner, gone, comId, [{ channel_id: chId, wrapped_key: 'G'.repeat(48) }])).toBe(204);
    const id = crypto.randomUUID();
    const r = await postWithFile(gone, `/channels/${chId}/messages`, id, new Uint8Array(32));
    expect(r.status).toBe(201);
    expect((await getAttachment(gone, 'ch', id)).status).toBe(200);
    expect((await gone.call('DELETE', '/users/me', { auth_material: await authMaterialFor(gone) })).status).toBe(200);
    // mesaj satırları gitti — yetim blob'lar da gitmeli
    expect((await getAttachment(member, 'ch', id)).status).toBe(404);
  });
});

// saklama politikası: retention süpürmesi + kullanıcı/sunucu kotaları.
// Desen: ikinci kara-kutu sunucu + env override; retention testi süpürme
// aralığını PGV_ATTACHMENT_SWEEP_MS ile kısaltır, created_at dataDir
// DB'sinden geriye çekilir (TTL testindeki MESSAGE_TTL_SWEEP_MS deseni).
describe('saklama politikası: kotalar + retention (v23)', () => {
  // ikinci sunucuda tek kullanıcılı topluluk + kanal kur — kota testlerinde tekrar
  async function soloChannel(baseUrl: string, nick: string): Promise<{ u: TestUser; chId: string }> {
    const u = await makeUser(baseUrl, nick);
    const c = await u.call('POST', '/communities', {
      name: 'saklama-' + nick,
      channels: [{ name: 'genel', type: 'text', wrapped_key: 'T'.repeat(48) }],
    });
    expect(c.status).toBe(201);
    const chId = ((await c.json()) as { channels: { id: string }[] }).channels[0]!.id;
    return { u, chId };
  }

  it('bootstrap retention alanını taşır — default 30', async () => {
    const bs = await member.call('GET', '/bootstrap');
    expect(bs.status).toBe(200);
    expect(((await bs.json()) as { attachment_retention_days: number }).attachment_retention_days).toBe(30);
  });

  it('kullanıcı kotası: dolunca 413 ve mesaj satırı da açılmaz (atomik)', async () => {
    const q = await startServer({ env: { PGV_USER_ATTACHMENT_QUOTA_MB: '1' } });
    try {
      const { u, chId } = await soloChannel(q.baseUrl, 'ku');
      const half = new Uint8Array(600 * 1024);
      expect((await postWithFile(u, `/channels/${chId}/messages`, crypto.randomUUID(), half, { baseUrl: q.baseUrl })).status).toBe(201);
      // 600KB + 600KB = 1.2MB > 1MB kota → 413
      const r2 = await postWithFile(u, `/channels/${chId}/messages`, crypto.randomUUID(), half, { baseUrl: q.baseUrl });
      expect(r2.status).toBe(413);
      expect(((await r2.json()) as { error: string }).error).toBe('ek kotası doldu — eski ekler süresi dolunca yer açılır');
      // hızlı red insert'ten önce: history'de yalnız ilk mesaj var
      const h = await u.call('GET', `/channels/${chId}/messages?limit=50`);
      expect(((await h.json()) as { messages: unknown[] }).messages).toHaveLength(1);
    } finally {
      await q.stop();
    }
  });

  it('sunucu geneli tavan: kapasite dolunca başka kullanıcı da 413 alır', async () => {
    const q = await startServer({ env: { PGV_TOTAL_ATTACHMENT_QUOTA_MB: '1' } });
    try {
      const a = await soloChannel(q.baseUrl, 'ta');
      const b = await soloChannel(q.baseUrl, 'tb');
      const half = new Uint8Array(600 * 1024);
      expect((await postWithFile(a.u, `/channels/${a.chId}/messages`, crypto.randomUUID(), half, { baseUrl: q.baseUrl })).status).toBe(201);
      // sunucu toplamı 1MB'ı aştı — kullanıcı kotası ayrı, tavan genel
      const r2 = await postWithFile(b.u, `/channels/${b.chId}/messages`, crypto.randomUUID(), half, { baseUrl: q.baseUrl });
      expect(r2.status).toBe(413);
      expect(((await r2.json()) as { error: string }).error).toBe('sunucu ek deposu dolu');
    } finally {
      await q.stop();
    }
  });

  it('retention: süre dolan blob süpürülür, mesaj zarfı tombstone olmadan kalır', async () => {
    // hızlı süpürme janitoru (250ms) + 1 günlük retention
    const q = await startServer({ env: { PGV_ATTACHMENT_RETENTION_DAYS: '1', PGV_ATTACHMENT_SWEEP_MS: '250' } });
    try {
      const { u, chId } = await soloChannel(q.baseUrl, 'rt');
      const bs = await u.call('GET', '/bootstrap');
      expect(((await bs.json()) as { attachment_retention_days: number }).attachment_retention_days).toBe(1);
      const id = crypto.randomUUID();
      const r = await postWithFile(u, `/channels/${chId}/messages`, id, new Uint8Array(64), { baseUrl: q.baseUrl });
      expect(r.status).toBe(201);
      const mid = ((await r.json()) as { id: number }).id;
      expect((await getAttachment(u, 'ch', id, q.baseUrl)).status).toBe(200);
      // created_at'i 2 gün geriye çek (dataDir DB'si — kara-kutu desen)
      const Database = (await import('better-sqlite3')).default;
      const db = new Database(path.join(q.dataDir, 'posta.db'));
      db.prepare('UPDATE attachments SET created_at = ? WHERE id = ?').run(Date.now() - 2 * 86_400_000, id);
      db.close();
      await new Promise((res) => setTimeout(res, 1600));
      // ek öldü, zarf yaşıyor — tombstone değil, ciphertext dolu
      expect((await getAttachment(u, 'ch', id, q.baseUrl)).status).toBe(404);
      const h = await u.call('GET', `/channels/${chId}/messages?limit=10`);
      const row = ((await h.json()) as { messages: { id: number; deleted: number; ciphertext: string | null }[] }).messages.find((m) => m.id === mid);
      expect(row).toBeDefined();
      expect(row!.deleted).toBe(0);
      expect(row!.ciphertext).toBe(CT);
    } finally {
      await q.stop();
    }
  });

  it('0 = sınırsız: kota denetimi atlanır, retention süpürmesi no-op', async () => {
    const q = await startServer({
      env: {
        PGV_USER_ATTACHMENT_QUOTA_MB: '0',
        PGV_TOTAL_ATTACHMENT_QUOTA_MB: '0',
        PGV_ATTACHMENT_RETENTION_DAYS: '0',
        PGV_ATTACHMENT_SWEEP_MS: '250',
      },
    });
    try {
      const { u, chId } = await soloChannel(q.baseUrl, 'sz');
      const bs = await u.call('GET', '/bootstrap');
      expect(((await bs.json()) as { attachment_retention_days: number }).attachment_retention_days).toBe(0);
      // 1.2MB — 1MB'lık kota olsaydı ikincisi 413 düşerdi (yukarıdaki test)
      const half = new Uint8Array(600 * 1024);
      expect((await postWithFile(u, `/channels/${chId}/messages`, crypto.randomUUID(), half, { baseUrl: q.baseUrl })).status).toBe(201);
      expect((await postWithFile(u, `/channels/${chId}/messages`, crypto.randomUUID(), half, { baseUrl: q.baseUrl })).status).toBe(201);
      // 2 gün yaşlandırılmış blob silinmez — retention kapalı
      const id = crypto.randomUUID();
      expect((await postWithFile(u, `/channels/${chId}/messages`, id, new Uint8Array(64), { baseUrl: q.baseUrl })).status).toBe(201);
      const Database = (await import('better-sqlite3')).default;
      const db = new Database(path.join(q.dataDir, 'posta.db'));
      db.prepare('UPDATE attachments SET created_at = ? WHERE id = ?').run(Date.now() - 2 * 86_400_000, id);
      db.close();
      await new Promise((res) => setTimeout(res, 1600));
      expect((await getAttachment(u, 'ch', id, q.baseUrl)).status).toBe(200);
    } finally {
      await q.stop();
    }
  });
});
