// Faz 5c — self-update duyuru işleme: kanon ayrıştırma, Ed25519 reddi, TOFU pin.
// Negatif senaryolar şart: kripto değişikliği = yanlış anahtar/kanal reddi testli.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { b64, toHex, unb64 } from '../crypto/bytes';
import { generateSignIdentity } from '../crypto/identity';
import { newDhEphemeral } from '../crypto/dhratchet';
import { sodium, sodiumReady } from '../crypto/sodium';
import { encodeDhUpdatePayload, bandFromIngest, ingestDhUpdate, resetDhUpdatePins, verifyNotice } from './dhupdate';

await sodiumReady;

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});

const alice = generateSignIdentity();
const CH = 'ch_dhupd';

beforeEach(() => {
  store.clear();
  resetDhUpdatePins();
});

const payloadOf = (channelId = CH, version = 3, sign = alice.signPrivateKey, pub = newDhEphemeral().publicKey): string =>
  encodeDhUpdatePayload(channelId, version, pub, sign);

describe('dh_update duyurusu', () => {
  it('geçerli duyuru doğrulanır, alanlar ayrışır ve pin düşer', () => {
    const pub = newDhEphemeral().publicKey;
    const payload = payloadOf(CH, 5, alice.signPrivateKey, pub);
    const notice = verifyNotice(CH, payload, [alice.signPublicKey]);
    expect(notice).not.toBeNull();
    expect(notice!.channelId).toBe(CH);
    expect(notice!.version).toBe(5);
    expect(toHex(notice!.dhPub)).toBe(toHex(pub));
    // defterde birden çok anahtar (yenilenme) — herhangi biri doğrular
    expect(verifyNotice(CH, payload, [generateSignIdentity().signPublicKey, alice.signPublicKey])).not.toBeNull();
    expect(ingestDhUpdate('u_victim', CH, payload, [alice.signPublicKey])).toBe('ok');
    const persisted = JSON.parse(store.get('pgv.dhupdates.v1')!);
    expect(persisted.v).toBe(2);
    expect(persisted.payload).toEqual({
      [CH]: { u_victim: { version: 5, pub: b64(pub) } },
    });
  });

  it('yanlış Ed25519 anahtarı reddedilir (bad-signature, pin düşmez)', () => {
    const payload = payloadOf();
    expect(verifyNotice(CH, payload, [generateSignIdentity().signPublicKey])).toBeNull();
    expect(ingestDhUpdate('u_fake', CH, payload, [generateSignIdentity().signPublicKey])).toBe('bad-signature');
    expect(store.get('pgv.dhupdates.v1')).toBeUndefined();
  });

  it('duyuru pub/imza baytı bozulursa imza düşer', () => {
    const payload = payloadOf();
    const raw = unb64(payload);
    raw[raw.length - 65] ^= 1; // imzadan hemen önceki son pub baytı
    expect(ingestDhUpdate('u_x', CH, b64(raw), [alice.signPublicKey])).toBe('bad-signature');
  });

  it('başka kanal için üretilen payload frame kanalıyla uyuşmazsa reddedilir', () => {
    const payload = payloadOf('ch_other', 3); // aynı uzunlukta kanal adı → boyut testi geçmez
    expect(ingestDhUpdate('u_v', CH, payload, [alice.signPublicKey])).toBe('bad-signature');
    const longer = payloadOf('ch_other_xlong', 3); // farklı uzunluk → biçim reddi
    expect(ingestDhUpdate('u_v', CH, longer, [alice.signPublicKey])).toBe('malformed');
  });

  it('kırpık / bozuk gövde malformed', () => {
    expect(ingestDhUpdate('u_v', CH, payloadOf().slice(0, -8), [alice.signPublicKey])).toBe('malformed');
    expect(ingestDhUpdate('u_v', CH, '!!!@', [alice.signPublicKey])).toBe('malformed');
  });

  it('gönderenin defter anahtarı bilinmiyorsa unknown-sender (koşulsuz red)', () => {
    expect(ingestDhUpdate('u_ghost', CH, payloadOf(), null)).toBe('unknown-sender');
    expect(ingestDhUpdate('u_ghost', CH, payloadOf(), [])).toBe('unknown-sender');
  });

  it('aynı epoch/public için tekrar ve aynı epoch farklı public fork olarak reddedilir', () => {
    const first = payloadOf(CH, 7);
    expect(ingestDhUpdate('u_victim', CH, first, [alice.signPublicKey])).toBe('ok');
    expect(ingestDhUpdate('u_victim', CH, first, [alice.signPublicKey])).toBe('stale');
    expect(ingestDhUpdate('u_victim', CH, payloadOf(CH, 7), [alice.signPublicKey])).toBe('fork');
    expect(bandFromIngest('fork')).toBe('bad-signature');
  });

  it('genişletilmiş duyuru sender/device/counter alanlarını imzaya bağlar', () => {
    const device = new Uint8Array(16).fill(4);
    const payload = encodeDhUpdatePayload(CH, 8, newDhEphemeral().publicKey, alice.signPrivateKey, {
      senderId: 'u_bound', deviceId: device, counter: 1,
    });
    expect(verifyNotice(CH, payload, [alice.signPublicKey], { senderId: 'u_bound', deviceId: device })?.counter).toBe(1);
    expect(verifyNotice(CH, payload, [alice.signPublicKey], { senderId: 'u_other' })).toBeNull();
    expect(ingestDhUpdate('u_bound', CH, payload, [alice.signPublicKey], { senderId: 'u_bound' })).toBe('ok');
    expect(ingestDhUpdate('u_bound', CH, payload, [alice.signPublicKey], { senderId: 'u_bound' })).toBe('stale');
  });

  it('per-cihaz slot: ikinci cihazın meşru rotasyonu fork değildir', () => {
    const devA = new Uint8Array(16).fill(1);
    const devB = new Uint8Array(16).fill(2);
    const encBound = (device: Uint8Array, counter: number, version: number, pub = newDhEphemeral().publicKey): string =>
      encodeDhUpdatePayload(CH, version, pub, alice.signPrivateKey, { senderId: 'u_multi', deviceId: device, counter });
    const pubA = newDhEphemeral().publicKey;
    expect(ingestDhUpdate('u_multi', CH, encBound(devA, 1, 9, pubA), [alice.signPublicKey], { senderId: 'u_multi' })).toBe('ok');
    // ikinci cihaz, aynı epoch, farklı anahtar — ayrı slot, meşru (fork YOK)
    expect(ingestDhUpdate('u_multi', CH, encBound(devB, 1, 9), [alice.signPublicKey], { senderId: 'u_multi' })).toBe('ok');
    // birebir replay → stale; aynı slotta aynı epoch farklı anahtar → fork
    expect(ingestDhUpdate('u_multi', CH, encBound(devA, 2, 9, pubA), [alice.signPublicKey], { senderId: 'u_multi' })).toBe('stale');
    expect(ingestDhUpdate('u_multi', CH, encBound(devA, 3, 9), [alice.signPublicKey], { senderId: 'u_multi' })).toBe('fork');
    // aynı cihaz yeni epoch → slot ilerler
    expect(ingestDhUpdate('u_multi', CH, encBound(devA, 4, 10), [alice.signPublicKey], { senderId: 'u_multi' })).toBe('ok');
  });

  it('counter sürüm değişse bile geriye gidemez', () => {
    const device = new Uint8Array(16).fill(8);
    const bound = (version: number, counter: number) => encodeDhUpdatePayload(CH, version, newDhEphemeral().publicKey, alice.signPrivateKey, { senderId: 'u_counter', deviceId: device, counter });
    expect(ingestDhUpdate('u_counter', CH, bound(1, 10), [alice.signPublicKey], { senderId: 'u_counter' })).toBe('ok');
    expect(ingestDhUpdate('u_counter', CH, bound(2, 1), [alice.signPublicKey], { senderId: 'u_counter' })).toBe('stale');
  });

  it('pin metadata byte flip ve eski şema sessizce kabul edilmez', () => {
    const payload = payloadOf(CH, 9);
    expect(ingestDhUpdate('u_victim', CH, payload, [alice.signPublicKey])).toBe('ok');
    const raw = JSON.parse(store.get('pgv.dhupdates.v1')!);
    const flipped = unb64(raw.mac);
    flipped[0] ^= 1;
    raw.mac = b64(flipped);
    store.set('pgv.dhupdates.v1', JSON.stringify(raw));
    expect(ingestDhUpdate('u_victim', CH, payload, [alice.signPublicKey])).toBe('ok');
    expect(JSON.parse(store.get('pgv.dhupdates.v1')!).v).toBe(2);
    store.set('pgv.dhupdates.v1', JSON.stringify({ [CH]: {} }));
    resetDhUpdatePins();
    expect(store.get('pgv.dhupdates.v1')).toBeUndefined();
  });
});

// Faz 5d — ingest sonucu → SecurityStore kırmızı bant eşlemesi:
// yalnız kriptografik çelişki (imza reddi) bant üretir; çöp frame spam'i
// güvenlik uyarısını enflasyonuna kapatılır
describe('bant eşlemesi (bandFromIngest)', () => {
  it('yalnız bad-signature bant tetikler; ok/malformed/unknown-sender sessiz', () => {
    expect(bandFromIngest('bad-signature')).toBe('bad-signature');
    expect(bandFromIngest('ok')).toBeNull();
    expect(bandFromIngest('malformed')).toBeNull();
    expect(bandFromIngest('unknown-sender')).toBeNull();
  });
});
