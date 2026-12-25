// Faz 5c — self-update duyurusu: doğrulama + TOFU pin (spec: docs/faz5-dh-ratchet-design.md §6).
// Ele geçirilen cihazın yerine geçmek isteyen kurban, YENİ bir DH public'ini
// Ed25519 imzalı duyuruyla yayınlar (WS dh_update relay — sunucu opak geçirir).
// Alıcı: kanonu ayrıştırır, imzayı anahtar defterindeki Ed25519 anahtarıyla
// doğrular, geçerliyse (kanal, gönderen) başına son duyuruyu pin'ler.
// UI metni yok — kayıt sessiz tutulur; kullanım Faz 6 gossip'ine bağlanır.
import { b64, unb64 } from '../crypto/bytes';
import { DH_UPDATE_DOMAIN, encodeDhUpdate, verifyDhUpdate } from '../crypto/dhratchet';
import { sodium } from '../crypto/sodium';
import { openMetadata, sealMetadata } from '../crypto/metadataIntegrity';

const SIG_LEN = 64;
const PUB_LEN = 32;
const enc = new TextEncoder();

export interface DhUpdateNotice {
  channelId: string;
  version: number;
  dhPub: Uint8Array;
  /** doğrulanmış kanon + imza — relay gövdesi (b64) */
  payloadB64: string;
  senderId?: string;
  deviceId?: Uint8Array;
  counter?: number;
}

export type IngestResult = 'ok' | 'malformed' | 'unknown-sender' | 'bad-signature' | 'stale' | 'fork';

/**
 * Faz 5d — hangi ingest sonucu güvenlik bandı tetikler? Yalnız 'bad-signature':
 * doğru boyutlu ama defter anahtarıyla doğrulanamayan duyuru = gerçek kriptografik
 * çelişki adayı. 'malformed' (boyut/b64 çöpü) ve 'unknown-sender' (defter kaydı
 * henüz senkronlanmamış) bant tetiklemez — herkesin duyurabileceği çöp frame'ler
 * kırmızı güvenlik uyarısını spam'e çevirmesin (dürüst takas: tam sessiz red).
 */
export function bandFromIngest(r: IngestResult): 'bad-signature' | null {
  return r === 'bad-signature' || r === 'fork' ? 'bad-signature' : null;
}

// TOFU pin: (kanal, gönderen) → son geçerli duyuru; localStorage'da sır yok
// (public key + epok numarası) — keypins.ts deseni, sır taşımaz
const STORE_KEY = 'pgv.dhupdates.v1';
type PinMap = Record<string, Record<string, { version: number; pub: string; senderId?: string; deviceId?: string; counter?: number }>>;

export interface DhUpdateBinding { senderId?: string; deviceId?: Uint8Array; counter?: number }

function loadPins(): PinMap {
  const raw = localStorage.getItem(STORE_KEY);
  const pins = openMetadata<PinMap>(raw, () => localStorage.removeItem?.(STORE_KEY));
  if (!pins || typeof pins !== 'object' || Array.isArray(pins)) return {};
  return pins;
}

/** kanonu ayrıştır + imzayı göndericinin defter anahtarlarıyla doğrula */
export function verifyNotice(
  channelId: string,
  payloadB64: string,
  signPublicKeys: Uint8Array[] | null,
  expected?: DhUpdateBinding,
): DhUpdateNotice | null {
  const payload = unb64(payloadB64);
  const domain = enc.encode(DH_UPDATE_DOMAIN);
  const ch = enc.encode(channelId);
  // kanon: domain ‖ utf8(channel_id) ‖ u32LE(version) ‖ dh_pub(32) ‖ imza(64)
  const baseLen = domain.length + ch.length + 4 + PUB_LEN;
  const hasExtension = payload.length > baseLen + SIG_LEN;
  if (payload.length < baseLen + SIG_LEN) return null;
  for (let i = 0; i < domain.length; i++) {
    if (payload[i] !== domain[i]) return null;
  }
  for (let i = 0; i < ch.length; i++) {
    if (payload[domain.length + i] !== ch[i]) return null; // frame kanalıyla uyuşmalı
  }
  const canonical = payload.slice(0, payload.length - SIG_LEN);
  const sig = payload.slice(payload.length - SIG_LEN);
  // dhPub sabit baz offset'ten okunur — binding uzantı kanonik sona eklenir;
  // "son 32B" okuması uzantıyla çöp döndürür (pin bozulur → meşru update fork sanılır)
  const dhPub = canonical.slice(domain.length + ch.length + 4, baseLen);
  const version = new DataView(canonical.buffer, canonical.byteOffset + domain.length + ch.length, 4).getUint32(0, true);
  if (!signPublicKeys || signPublicKeys.length === 0) return null;
  const ok = signPublicKeys.some((pk) => verifyDhUpdate(canonical, sig, pk));
  if (!ok) return null;
  if (!hasExtension) return { channelId, version, dhPub, payloadB64 };
  if (canonical.length < baseLen + 1 + 2 + 16 + 4) return null;
  let off = baseLen;
  if (canonical[off++] !== 1) return null;
  const senderLen = new DataView(canonical.buffer, canonical.byteOffset + off, 2).getUint16(0, true); off += 2;
  if (off + senderLen + 16 + 4 !== canonical.length) return null;
  const senderId = new TextDecoder().decode(canonical.slice(off, off + senderLen)); off += senderLen;
  const deviceId = canonical.slice(off, off + 16); off += 16;
  const counter = new DataView(canonical.buffer, canonical.byteOffset + off, 4).getUint32(0, true);
  if (expected?.senderId && expected.senderId !== senderId) return null;
  if (expected?.deviceId && b64(expected.deviceId) !== b64(deviceId)) return null;
  return { channelId, version, dhPub, payloadB64, senderId, deviceId, counter };
}

/**
 * WS `dh_update` frame gövdesini işler: doğrular, pin'ler.
 * 'bad-signature' / 'malformed' duyuruları sessizce reddedilir — negatif
 * senaryo (yanlış Ed25519) testle sabitlidir.
 */
export function ingestDhUpdate(
  from: string,
  channelId: string,
  payloadB64: string,
  signPublicKeys: Uint8Array[] | null,
  expected?: DhUpdateBinding,
): IngestResult {
  let payload: Uint8Array;
  try {
    payload = unb64(payloadB64);
  } catch {
    return 'malformed';
  }
  const notice = verifyNotice(channelId, payloadB64, signPublicKeys, expected);
  if (!signPublicKeys || signPublicKeys.length === 0) return 'unknown-sender';
  if (!notice) {
    // biçim mi imza mı — ayrım yalnız geri dönüş değeri için
    const size = enc.encode(DH_UPDATE_DOMAIN).length + enc.encode(channelId).length + 4 + PUB_LEN + SIG_LEN;
    return payload.length === size ? 'bad-signature' : 'malformed';
  }
  try {
    const pins = loadPins();
    const bySender = pins[channelId] ?? {};
    // Faz 7: zincirler per-cihaz namespace'li (dhstep.ts) — pin slotu da
    // (kanal, gönderen, cihaz) olmalı; yoksa ikinci cihazın meşru rotasyonu
    // fork sanılır. deviceId'siz legacy duyurular eski tek slotta kalır.
    const slot = notice.deviceId ? `${from}\0${b64(notice.deviceId)}` : from;
    const previous = bySender[slot];
    if (previous) {
      if (previous.version === notice.version && previous.pub !== b64(notice.dhPub)) return 'fork';
      if (previous.version === notice.version && previous.pub === b64(notice.dhPub)) return 'stale';
      if (notice.version < previous.version) return 'stale';
      if (notice.version === previous.version && notice.counter != null && previous.counter != null && notice.counter <= previous.counter) return 'stale';
    }
    bySender[slot] = {
      version: notice.version,
      pub: b64(notice.dhPub),
      ...(notice.senderId ? { senderId: notice.senderId } : {}),
      ...(notice.deviceId ? { deviceId: b64(notice.deviceId) } : {}),
      ...(notice.counter != null ? { counter: notice.counter } : {}),
    };
    pins[channelId] = bySender;
    localStorage.setItem(STORE_KEY, sealMetadata(pins));
  } catch {
    // storage kapalı — doğrulama yine 'ok', pin bu oturumda düşmez
  }
  return 'ok';
}

/** testler için: pin deposunu sıfırla */
export function resetDhUpdatePins(): void {
  try {
    localStorage.removeItem(STORE_KEY);
  } catch {
    // yoksay
  }
}

// gönderici tarafı: payload = b64(encodeDhUpdate(channel, version, pub) ‖ Ed25519 imza)
export function encodeDhUpdatePayload(
  channelId: string,
  version: number,
  dhPub: Uint8Array,
  signPrivateKey: Uint8Array,
  binding?: Required<DhUpdateBinding>,
): string {
  let canonical = encodeDhUpdate(channelId, version, dhPub);
  if (binding) {
    const sender = enc.encode(binding.senderId);
    const ext = new Uint8Array(1 + 2 + sender.length + 16 + 4);
    ext[0] = 1;
    new DataView(ext.buffer).setUint16(1, sender.length, true);
    ext.set(sender, 3);
    ext.set(binding.deviceId, 3 + sender.length);
    new DataView(ext.buffer).setUint32(3 + sender.length + 16, binding.counter, true);
    canonical = new Uint8Array([...canonical, ...ext]);
  }
  const sig = sodium.crypto_sign_detached(canonical, signPrivateKey);
  const payload = new Uint8Array(canonical.length + sig.length);
  payload.set(canonical, 0);
  payload.set(sig, canonical.length);
  return b64(payload);
}
