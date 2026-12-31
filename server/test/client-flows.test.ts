// Gerçek istemci (web store'ları) + gerçek sunucu. Birim testleri iki tarafı ayrı
// ayrı doğrularken aradaki sözleşme kırılabiliyor: imza bir tarafta 'pending'
// kimliğiyle atılıp öbür tarafta gerçek kimlikle doğrulanınca bütün birim
// testleri geçti ama DM, grup ve davet çalışmadı. Yeni bir anahtar/üyelik akışı
// eklerken buraya "iki kişi gerçekten yazışabiliyor mu" senaryosu ekle.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startServer, type TestServer } from './helpers';
import { b64, randomBytes } from '../../web/src/crypto/bytes';
import { wrapKeyFor } from '../../web/src/crypto/identity';
import { sodiumReady } from '../../web/src/crypto/sodium';

const PASSWORD = 'Uzun-Sifre-9417';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
let srv: TestServer;

async function loadModules() {
  vi.resetModules();
  const [auth, app, chat, dm, join, sec, invite] = await Promise.all([
    import('../../web/src/state/authStore'),
    import('../../web/src/state/appStore'),
    import('../../web/src/state/chatStore'),
    import('../../web/src/state/dmChatStore'),
    import('../../web/src/state/joinStore'),
    import('../../web/src/state/securityStore'),
    import('../../web/src/crypto/invite'),
  ]);
  return {
    auth: auth.useAuthStore,
    app: app.useAppStore,
    chat: chat.useChatStore,
    dm: dm.useDmChatStore,
    join: join.useJoinStore,
    sec: sec.useSecurityStore,
    parseInviteLink: invite.parseInviteLink,
  };
}

/** bir tarayıcı profili: kendi modülleri, deposu ve oturum çerezi var */
interface Client {
  nick: string;
  storage: Map<string, string>;
  session: Map<string, string>;
  cookie: string;
  ip: string;
  mods: Awaited<ReturnType<typeof loadModules>>;
}
let active: Client;
let nextIp = 1;
/** kötü sunucu: yanıtı istemciye varmadan değiştirir */
let tamper: ((path: string, json: any) => void) | null = null;

const storageOf = (pick: 'storage' | 'session') => ({
  getItem: (k: string) => active[pick].get(k) ?? null,
  setItem: (k: string, v: string) => void active[pick].set(k, String(v)),
  removeItem: (k: string) => void active[pick].delete(k),
  clear: () => active[pick].clear(),
  key: (i: number) => [...active[pick].keys()][i] ?? null,
  get length() {
    return active[pick].size;
  },
});

/** istemciyi öne alır — depo, çerez ve istekler ondan gider */
const as = (c: Client) => {
  active = c;
  return c.mods;
};
const open = async (nick: string, profile?: Client): Promise<Client> => {
  const c = { nick, storage: profile?.storage ?? new Map(), session: new Map(), cookie: '', ip: `10.77.${nextIp++}.1` } as unknown as Client;
  active = c;
  c.mods = await loadModules();
  return c;
};
const signUp = async (nick: string): Promise<Client> => {
  const c = await open(nick);
  await as(c).auth.getState().register(nick, PASSWORD);
  await as(c).app.getState().loadBootstrap();
  return c;
};
/** aynı profil, sayfa yenilenmiş: bellek gider, localStorage kalır */
const reload = async (c: Client): Promise<Client> => {
  const fresh = await open(c.nick, c);
  await as(fresh).auth.getState().login(c.nick, PASSWORD);
  await as(fresh).app.getState().loadBootstrap();
  await wait(200); // girişte tetiklenen anahtar tazeleme bitsin
  return fresh;
};
const sync = async (...clients: Client[]) => {
  for (const c of clients) await as(c).app.getState().loadBootstrap();
};
const id = (c: Client): string => c.mods.auth.getState().user!.id;
const befriend = async (a: Client, b: Client) => {
  await as(a).app.getState().sendFriendRequest(b.nick);
  await as(b).app.getState().acceptFriend(id(a));
  await sync(a, b);
};
const join = async (c: Client, link: string): Promise<string> => {
  const invite = c.mods.parseInviteLink(link)!;
  as(c).join.getState().reset();
  await as(c).join.getState().start(invite.code, invite.ephPriv, invite.signPub);
  await as(c).join.getState().complete();
  return c.mods.join.getState().status;
};
const community = async (owner: Client, name: string) => {
  await as(owner).app.getState().createCommunity(name);
  const com = owner.mods.app.getState().communities.find((x) => x.name === name)!;
  const link = await as(owner).app.getState().createInvite(com.id, {});
  return { id: com.id, text: com.channels.find((x) => x.type === 'text')!.id, link };
};
type Row = { nick: string; body: string | null; system?: boolean };
const lines = (rows: Row[] | undefined) => (rows ?? []).filter((m) => !m.system).map((m) => `${m.nick}: ${m.body}`);
const readDm = async (c: Client, chat: string) => {
  await as(c).dm.getState().loadHistory(chat);
  return lines(c.mods.dm.getState().messages[chat] as Row[]);
};
const readChannel = async (c: Client, channel: string) => {
  await as(c).chat.getState().loadHistory(channel);
  return lines(c.mods.chat.getState().messages[channel] as Row[]);
};
const warning = (c: Client) => {
  const { keylogWarning, untrustedKeyWarning } = c.mods.sec.getState();
  return keylogWarning ?? untrustedKeyWarning;
};
const expectNoWarnings = (c: Client) => {
  const { keylogWarning, untrustedKeyWarning } = c.mods.sec.getState();
  expect(keylogWarning).toBeNull();
  expect(untrustedKeyWarning).toBeNull();
};
const expectUntrustedEnvelope = (c: Client) => {
  expect(c.mods.sec.getState().keylogWarning).toBeNull();
  expect(warning(c)).toBe('güvenilmez sohbet anahtarı reddedildi');
};

beforeAll(async () => {
  await sodiumReady;
  const target = new EventTarget();
  const location = { hash: '', origin: 'https://test.invalid', pathname: '/', search: '', protocol: 'https:', host: 'test.invalid' };
  vi.stubGlobal('localStorage', storageOf('storage'));
  vi.stubGlobal('sessionStorage', storageOf('session'));
  vi.stubGlobal('location', location);
  vi.stubGlobal('window', {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    setTimeout, clearTimeout, setInterval, clearInterval, location,
  });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const me = active;
    const path = String(url);
    if (path.startsWith(srv.baseUrl)) return realFetch(url, init);
    if (!path.startsWith('/api')) throw new TypeError('dış ağ kapalı'); // bağımsız checkpoint yok
    const res = await realFetch(srv.baseUrl + path.slice(4), {
      ...init,
      headers: { ...(init.headers as Record<string, string>), cookie: me.cookie, 'x-forwarded-for': me.ip },
    });
    const cookie = res.headers.get('set-cookie');
    if (cookie) me.cookie = cookie.split(';')[0]!;
    if (!tamper || !res.ok || (init.method ?? 'GET') !== 'GET') return res;
    const json = await res.json();
    tamper(path, json);
    return new Response(JSON.stringify(json), { status: res.status, headers: { 'content-type': 'application/json' } });
  });
  srv = await startServer({ env: { REGISTER_RATE_PER_HOUR: '100' } });
}, 60_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await srv?.stop();
});

describe('iki gerçek istemci yazışıyor', () => {
  it('DM ve grup: herkes ilk mesajı okur, yanıt yazar, sayfayı yenileyince de okur', async () => {
    const ada = await signUp('ada');
    const bora = await signUp('bora');
    const cem = await signUp('cem');
    await befriend(ada, bora);
    await befriend(ada, cem);

    await as(ada).app.getState().openDm(id(bora));
    const dm = ada.mods.app.getState().dms[0]!.id;
    await as(ada).dm.getState().send(dm, 'selam');
    await sync(bora);
    expect(await readDm(bora, dm)).toEqual(['ada: selam']);
    await as(bora).dm.getState().send(dm, 'merhaba');

    await as(ada).app.getState().createGroupDm('grup', [id(bora), id(cem)]);
    const group = ada.mods.app.getState().gdms[0]!.id;
    await as(ada).dm.getState().send(group, 'gruba selam');
    await sync(bora, cem);
    await as(cem).dm.getState().send(group, 'buradayım');

    for (const c of [await reload(ada), await reload(bora)]) {
      expect(await readDm(c, dm)).toEqual(['ada: selam', 'bora: merhaba']);
      expect(await readDm(c, group)).toEqual(['ada: gruba selam', 'cem: buradayım']);
      expectNoWarnings(c);
    }
  }, 60_000);

  it('grubu kuran ayrılınca kalanlar anahtarı yeniler, sahiplik geçer, geçmiş okunur', async () => {
    const kuran = await signUp('kuran');
    const eski = await signUp('eskiuye');
    const yeni = await signUp('yeniuye');
    for (const [a, b] of [[kuran, eski], [kuran, yeni], [eski, yeni]] as const) await befriend(a, b);
    await as(kuran).app.getState().createGroupDm('grup', [id(eski)]);
    const group = kuran.mods.app.getState().gdms[0]!.id;
    await as(kuran).dm.getState().send(group, 'bir');
    await as(kuran).app.getState().addGdmMember(group, id(yeni));
    await as(kuran).dm.getState().send(group, 'iki');
    await sync(eski, yeni);
    await as(kuran).app.getState().leaveGdm(group);

    await sync(eski, yeni);
    await vi.waitFor(async () => {
      await sync(eski);
      expect(eski.mods.app.getState().gdms[0]).toMatchObject({ key_version: 3, rotation_pending: false, creator_id: id(eski) });
    }, { timeout: 10_000, interval: 300 });
    await sync(yeni);
    await as(yeni).dm.getState().send(group, 'üç');
    // 2. dönemin anahtarını imzalayan artık üye değil; mesajlar yine de açılmalı
    const tazelenmis = await reload(eski);
    expect(await readDm(tazelenmis, group)).toEqual(['kuran: bir', 'kuran: iki', 'yeniuye: üç']);
    expectNoWarnings(tazelenmis);
  }, 60_000);
});

describe('topluluk', () => {
  it('davet linki, uygulama içi davet ve üye atma sonrası yazışma', async () => {
    const sahip = await signUp('sahip');
    const uye = await signUp('uyebir');
    const atilan = await signUp('atilan');
    const cagrilan = await signUp('cagrilan');
    const com = await community(sahip, 'topluluk');
    expect(com.link).toMatch(/#\/davet\/[A-Za-z0-9]+\/[A-Za-z0-9_-]+\?k=[A-Za-z0-9_-]{43}$/);
    expect(await join(uye, com.link)).toBe('joined');
    expect(await join(atilan, com.link)).toBe('joined');

    await as(sahip).app.getState().addMember(com.id, 'cagrilan');
    as(sahip);
    const { invites } = (await (await fetch(`/api/communities/${com.id}/invites`)).json()) as { invites: { code: string; target_nick: string | null }[] };
    expect(await join(cagrilan, `#/davet/${invites.find((i) => i.target_nick === 'cagrilan')!.code}`)).toBe('joined');

    await sync(sahip, uye);
    await as(uye).chat.getState().send(com.text, 'atılmadan önce');
    await as(sahip).app.getState().removeMember(com.id, id(atilan));
    await sync(sahip, uye);
    await as(sahip).chat.getState().send(com.text, 'atıldıktan sonra');
    const tazelenmis = await reload(uye);
    expect(await readChannel(tazelenmis, com.text)).toEqual(['uyebir: atılmadan önce', 'sahip: atıldıktan sonra']);
    expectNoWarnings(tazelenmis);
  }, 60_000);

  it('iki sekme aynı anda yenilerse kanal kimseye kapanmaz', async () => {
    const sahip = await signUp('ciftsekme');
    const uye = await signUp('uyeiki');
    const com = await community(sahip, 'yaris');
    expect(await join(uye, com.link)).toBe('joined');
    const sekme = await reload(sahip);
    await sync(sahip);

    // ikisi de aynı sürümü görmüş durumda: istekleri kapıda buluştur
    const outer = globalThis.fetch;
    const statuses: number[] = [];
    let waiting = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const rotate = String(url).endsWith('/rotate');
      const me = active;
      if (rotate && waiting < 2) {
        waiting += 1;
        if (waiting === 2) release();
        await Promise.race([gate, wait(5_000)]);
        active = me;
      }
      const res = await outer(url as never, init);
      if (rotate) statuses.push(res.status);
      return res;
    });
    try {
      const first = as(sahip).app.getState().rekeyAffected(com.id, [com.text]);
      await vi.waitFor(() => expect(waiting).toBe(1), { timeout: 5_000 });
      const second = as(sekme).app.getState().rekeyAffected(com.id, [com.text]);
      await Promise.all([first, second]);
    } finally {
      vi.stubGlobal('fetch', outer);
    }
    expect(statuses.sort()).toEqual([204, 409]);
    await sync(sahip, sekme, uye);
    await as(uye).chat.getState().send(com.text, 'hâlâ açık');
    expect(await readChannel(sekme, com.text)).toEqual(['uyeiki: hâlâ açık']);
    expectNoWarnings(uye);
  }, 60_000);
});

describe('kötü sunucu', () => {
  it('kendi ürettiği kanal/DM anahtarını sayfa yenilendikten sonra da kabul ettiremez', async () => {
    const kurban = await signUp('kurban');
    const dost = await signUp('dost');
    await befriend(dost, kurban);
    const com = await community(dost, 'hedef');
    expect(await join(kurban, com.link)).toBe('joined');
    await as(dost).app.getState().openDm(id(kurban));
    const dm = dost.mods.app.getState().dms[0]!.id;
    await sync(kurban);

    const fake = randomBytes(32);
    const sealed = wrapKeyFor(fake, b64(kurban.mods.auth.getState().publicKey!));
    const held = (c: Client) =>
      [c.mods.app.getState().channelKeys[com.text], c.mods.app.getState().dmChannelKeys[dm]]
        .flatMap((epochs) => Object.values(epochs ?? {}))
        .some((key) => b64(key) === b64(fake));
    for (const bump of [1, 0]) {
      tamper = (path, json) => {
        if (path.endsWith('/my-key')) Object.assign(json, { wrapped_key: sealed, signer_id: null, signature: null });
        if (path !== '/api/bootstrap') return;
        for (const row of [...json.communities.flatMap((c: any) => c.channels), ...json.dms]) {
          if (row.id !== com.text && row.id !== dm) continue;
          Object.assign(row, { my_wrapped_key: sealed, key_version: row.key_version + bump, signer_id: null, signature: null });
        }
      };
      try {
        await sync(kurban);
        expect(held(kurban)).toBe(false);
        const fresh = await reload(kurban);
        expect(held(fresh)).toBe(false);
        expectUntrustedEnvelope(fresh);
        // reddedilen anahtar /my-key üzerinden de geri gelmemeli
        await expect(as(fresh).chat.getState().send(com.text, 'gizli')).rejects.toThrow();
        await expect(as(fresh).dm.getState().send(dm, 'gizli')).rejects.toThrow();
        expect(held(fresh)).toBe(false);
      } finally {
        tamper = null;
      }
    }
  }, 60_000);

  it('kanalı atılan üyenin bildiği eski anahtara geri döndüremez, geçmişten yeni anahtar sokamaz', async () => {
    const sahip = await signUp('gerisahip');
    const uye = await signUp('geriuye');
    const com = await community(sahip, 'geri');
    expect(await join(uye, com.link)).toBe('joined');
    await as(uye).chat.getState().send(com.text, 'bir');
    await sync(sahip);
    await as(sahip).app.getState().rekeyAffected(com.id, [com.text]);
    await sync(sahip, uye);
    const row = (json: any) => json.communities.flatMap((c: any) => c.channels).find((c: any) => c.id === com.text);
    const fake = wrapKeyFor(randomBytes(32), b64(uye.mods.auth.getState().publicKey!));
    const rollback = (json: any) => {
      const old = json.my_key_history.find((h: any) => h.channel_id === com.text && h.key_version === 1);
      Object.assign(row(json), { key_version: 1, my_wrapped_key: old.wrapped_key, signer_id: old.signer_id, signature: old.signature });
    };
    const inject = (json: any) => json.my_key_history.push({ channel_id: com.text, key_version: 7, wrapped_key: fake, signer_id: null, signature: null });
    const promote = (json: any) => Object.assign(row(json), { key_version: 7, my_wrapped_key: fake, signer_id: null, signature: null });

    for (const steps of [[rollback], [inject, promote]]) {
      const fresh = await reload(uye);
      try {
        for (const step of steps) {
          tamper = (path, json) => { if (path === '/api/bootstrap') step(json); };
          await sync(fresh);
        }
        await expect(as(fresh).chat.getState().send(com.text, 'gizli')).rejects.toThrow(/doğrulanamadı|could not be verified/);
        expectUntrustedEnvelope(fresh);
      } finally {
        tamper = null;
      }
      // sunucu düzelince sohbet kaldığı yerden devam eder
      await sync(fresh);
      await as(fresh).chat.getState().send(com.text, 'iki');
    }
    expect(await readChannel(await reload(uye), com.text)).toEqual(['geriuye: bir', 'geriuye: iki', 'geriuye: iki']);
  }, 60_000);

  it('davetteki kanal anahtarını değiştirirse katılım durur', async () => {
    const sahip = await signUp('davetci');
    const gelen = await signUp('davetli');
    const com = await community(sahip, 'davet');
    const ephPub = b64((await import('../../web/src/crypto/invite')).ephemeralPublicKey(sahip.mods.parseInviteLink(com.link)!.ephPriv!));
    for (const stripped of [true, false]) {
      tamper = (path, json) => {
        if (!/^\/api\/invites\/[^/]+$/.test(path)) return;
        for (const key of json.wrapped_keys) {
          key.wrapped_key = wrapKeyFor(randomBytes(32), ephPub);
          if (stripped) Object.assign(key, { signer_id: null, signature: null });
        }
      };
      try {
        expect(await join(gelen, com.link)).toBe('idle');
        expect(gelen.mods.join.getState().error).toContain('davet imza anahtarı');
      } finally {
        tamper = null;
      }
    }
    expect(await join(gelen, com.link)).toBe('joined');
  }, 60_000);
});

it('aynı hesabın eski sürümü DM anahtarını imzasız yeniden paketlerse yeni sürüm okumaya devam eder', async () => {
  const ben = await signUp('ikicihaz');
  const dost = await signUp('karsitaraf');
  await befriend(dost, ben);
  await as(dost).app.getState().openDm(id(ben));
  const dm = dost.mods.app.getState().dms[0]!.id;
  await as(dost).dm.getState().send(dm, 'okunuyor mu');
  await sync(ben);
  const key = ben.mods.app.getState().dmChannelKeys[dm]![1]!;
  // v1.7.4 masaüstü her girişte bunu yapar: aynı anahtar, yeni zarf, imza yok
  as(ben);
  const res = await fetch(`/api/channels/${dm}/wrapped-keys`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wrapped_keys: [{ user_id: id(ben), wrapped_key: wrapKeyFor(key, b64(ben.mods.auth.getState().publicKey!)) }] }),
  });
  expect(res.status).toBe(204);
  const fresh = await reload(ben);
  expect(await readDm(fresh, dm)).toEqual(['karsitaraf: okunuyor mu']);
  expectNoWarnings(fresh);
}, 60_000);
