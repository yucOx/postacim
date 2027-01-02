import { epochSignKeys } from '../lib/rotation';
import { sodium } from './sodium';
import { openMetadata, sealMetadata } from './metadataIntegrity';
import { b64, toHex, unb64 } from './bytes';
import {
  DH_HEADER_LEN,
  DH_STEP_MSGS,
  chainSeed as ratchetChainSeed,
  decodeDhHeader,
  dhMsgKey,
  dhShared,
  dhStepRoot,
  dhStepMacKey,
  encodeDhHeader,
  skippedKeyCache,
} from './dhratchet';

export interface PlainMessage {
  t: 'msg';
  body: string;
  sent: number;
  /** v2 formatında: bu mesajın zincir index'i (gönderim sırası, sıfırdan başlar) */
  ratchet?: { i: number };
  /** v5 MAC binding, encrypted inside message body */
  device_id?: string;
  /** v6 sealed-sender binding, encrypted inside message body */
  sender_id?: string;
  /** v6 reply target identity, encrypted instead of server-resolved nick */
  reply_sender_id?: string;
  /** true when opened through legacy sender-candidate scan */
  sender_unverified?: boolean;
}

// AAD binds ciphertext to scope + channel + key epoch: the server cannot
// relocate a captured ciphertext into another context or replay it under
// another epoch. Scope: 'ch' = community channel, 'dm' = direct, 'gdm' = group DM.
export type MsgScope = 'ch' | 'dm' | 'gdm';
// optional client binding: a client-generated UUID + timestamp join the AAD so
// a malicious server cannot re-inject the same ciphertext as a "new" message or
// forge its send time. Absent binding keeps the legacy AAD (existing DB rows).
export interface MsgBinding {
  clientId: string;
  clientSentAt: number;
}
// (testler AAD şablonunu doğrudan doğruluyor)
export const aad = (
  scope: MsgScope,
  channelId: string,
  version: number,
  binding?: MsgBinding,
  // v2: ratchet index'i de AAD'ye girer — aynı ciphertext başka bir zincir
  // pozisyonunda oynatılamaz
  ratchetIdx?: number,
  // v4: DH ephemeral public hex de bağlanır — başlık takası imzada da düşer
  dhPubHex?: string,
): string => {
  let s = `${scope}:${channelId}:v${version}`;
  if (ratchetIdx != null) s += `:i${ratchetIdx}`;
  if (dhPubHex) s += `:d${dhPubHex}`;
  if (binding) s += `:${binding.clientId}:${binding.clientSentAt}`;
  return s;
};

// --- boyut padding'i (trafik analizi karşıtı) ---
// XChaCha20-Poly1305 içerik gizler ama ciphertext uzunluğu plaintext uzunluğunu
// ele verir; sunucu mesaj uzunluğu profili çıkarabilir. Çözüm: plaintext başına
// 1 magic byte (0x01) + 4 byte LE gövde uzunluğu eklenir ve toplam boyut bir
// bucket'a yuvarlanır (≤256B → 256, ≤1KiB → 1KiB, ≤4KiB → 4KiB, sonrası 4KiB
// adımlarla). Sunucu artık yalnız bucket'ı görür. Eski mesajlar (headersız,
// direkt JSON gövde) ilk byte'ları 0x01 olmadığı için aynen çözülmeye devam eder.
const PAD_MAGIC = 0x01;
// v2: ratchet'li mesaj — magic dışında düzen aynı (uzunluk header + gövde + padding)
const PAD_MAGIC_V2 = 0x02;
// v4: DH ratchet'li mesaj — iç düzen aynı; dışa 40B DH header eklenir (bkz. dhratchet.ts)
const PAD_MAGIC_V4 = 0x04;
// v5: DH ratchet payload plus participant MAC (MAC sits outside AEAD)
export const PAD_MAGIC_V5 = 0x05;
export const PAD_MAGIC_V6 = 0x06;
const HEADER_LEN = 5; // magic (1) + gövde uzunluğu LE (4)

// header dahil toplam boyutu ait olduğu bucket'a yuvarlar
function paddedSize(total: number): number {
  if (total <= 256) return 256;
  if (total <= 1024) return 1024;
  if (total <= 4096) return 4096;
  return Math.ceil(total / 4096) * 4096;
}

// --- per-gönderici simetrik hash-ratchet (backward secrecy) ---
// NOT: tam Signal Double Ratchet DEĞİL — DH adımı yok (grup ölçeğinde DH ratchet
// MLS gerektirir), yalnızca simetrik ileri-türetim zinciri.
//
// Zincir epoch anahtarından tamamen deterministik türetilir:
//   chain_seed = H(epoch_key || 'ratchet' || sender_user_id)
//   root_0     = chain_seed
//   root_i     = H(root_{i-1} || 'step')
//   msg_key_i  = H(root_i || 'msg')
// Nükleer avantaj: alıcıda kalıcı ratchet state YOKTUR — epoch anahtarı + mesaj
// index'i yeterli; F5 sonrası ve pagination doğal çalışır, cache yalnız hız içindir.
//
// Forward secrecy dürüst sınırı: msg_key_i kullanıldıktan sonra atılır ve root_i'den
// geriye (root_{i-1}, msg_key_{i-1}) türetilemez → güncel bir kök/msg anahtarı
// sızs bile GEÇMİŞ mesajlar korunur. Buna karşılık ileriye doğru kökler her zaman
// türetilebilir olduğundan gelecek korunmaz — tüm scope'lar bunu v4 DH adımıyla
// kapatır (aşağıda; kanal/gdm'de DH karşıtı epok çapasıdır, 5c).
// (Epoch anahtarının kendisi sızarsa zincir baştan türetilebilir; bu riski
// anahtar rotasyonu (epoch) sınırlar, ratchet değil.)
const enc = new TextEncoder();
const H = (data: Uint8Array): Uint8Array => sodium.crypto_generichash(32, data, null);
const le32 = (n: number): Uint8Array => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, true);
  return out;
};
const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

// kök önbelleği: per (epoch anahtarı, gönderici) — roots[i] = root_i.
// Bellekte tutulur, kalıcı değil; 32B/kök (10k mesaj ≈ 320KB — kabul).
// Zincir sayısı sınırlı: kötü niyetli üye çok sayıda sahte zincir açarak
// alıcı RAM'ini şişiremez — düşürülen zincirler deterministik türetilir.
const rootCache = new Map<string, Uint8Array[]>();
const ROOT_CACHE_MAX_CHAINS = 128;
export const rootCacheChainCount = (): number => rootCache.size;

/** zincirin i. kökü — gerekirse epoch anahtarından adım adım (yeniden) türetilir */
export function ratchetRoot(epochKey: Uint8Array, senderId: string, index: number): Uint8Array {
  const ck = `${b64(epochKey)}|${senderId}`;
  let roots = rootCache.get(ck);
  if (!roots) {
    if (rootCache.size >= ROOT_CACHE_MAX_CHAINS && !rootCache.has(ck)) {
      for (const oldest of rootCache.keys()) {
        rootCache.delete(oldest);
        if (rootCache.size < ROOT_CACHE_MAX_CHAINS) break;
      }
    }
    roots = [ratchetChainSeed(epochKey, senderId)];
    rootCache.set(ck, roots);
  }
  for (let i = roots.length; i <= index; i++) roots[i] = H(cat(roots[i - 1]!, enc.encode('step')));
  return roots[index]!;
}

/** i. mesajın AEAD anahtarı */
export function ratchetMsgKey(epochKey: Uint8Array, senderId: string, index: number): Uint8Array {
  return H(cat(ratchetRoot(epochKey, senderId, index), enc.encode('msg')));
}

// Old non-DH rows carry their index only inside the authenticated plaintext.
const LEGACY_INDICES = 100;
// Rows from before SIGN_CUTOVER_MS may sit deeper in the chain. The server
// stamps sent_at on arrival, so a member cannot push new junk into this scan.
const OLD_ROW_INDICES = 10_001;
function hasPaddedBody(frameBytes: number, overhead: number): boolean {
  const bytes = frameBytes - overhead - 16; // Poly1305
  return paddedSize(bytes) === bytes;
}

const MAX_INDEX = 10_000; // previous reader's non-DH limit
const FORMAT = { plain: 0, signed: 1, mac: 2, dhUnsigned: 3, dhSigned: 4, dhMac: 5 };

// v1.7.4 treats all 24 XChaCha nonce bytes as opaque. Keep 16 fresh random
// bytes per message. Use the rest for a marker, format + bounded offset,
// and a per-message keyed sender filter. Never trust a filter match as
// authentication: collisions must still pass AEAD and signature/MAC checks.
const MARKER = 0x50475637;
// Keep the offset opaque to the server even for sealed messages.
function indexMask(key: Uint8Array, nonce: Uint8Array): number {
  const mask = sodium.crypto_generichash(16, cat(enc.encode('pgv.index'), nonce.subarray(0, 16)), key);
  return (mask[0] << 8) | mask[1];
}

function senderFilter(key: Uint8Array, nonce: Uint8Array, sender: string): Uint8Array {
  return sodium.crypto_generichash(16, cat(enc.encode('pgv.lookup'), nonce.subarray(0, 22), enc.encode(sender)), key).subarray(0, 2);
}

function markNonce(nonce: Uint8Array, key: Uint8Array, sender: string, format: number, offset: number) {
  const view = new DataView(nonce.buffer, nonce.byteOffset, nonce.length);
  view.setUint32(16, MARKER);
  view.setUint16(20, (format * (MAX_INDEX + 1) + offset) ^ indexMask(key, nonce));
  nonce.set(senderFilter(key, nonce, sender), 22);
}

function readHint(nonce: Uint8Array, key: Uint8Array) {
  if (nonce.length !== 24) throw new DecryptError();
  const view = new DataView(nonce.buffer, nonce.byteOffset, nonce.length);
  if (view.getUint32(16) !== MARKER) return null;
  const code = view.getUint16(20) ^ indexMask(key, nonce);
  const format = Math.floor(code / (MAX_INDEX + 1));
  const offset = code % (MAX_INDEX + 1);
  if (format > FORMAT.dhMac || (format >= FORMAT.dhUnsigned && offset >= DH_STEP_MSGS)) throw new DecryptError();
  return { format, offset };
}

// --- gönderen atfı: Ed25519 imzalı mesajlar (v3) ---
// signer verilirse AEAD çıktısına 64B detached imza eklenir: ciphertext ‖ sig.
// İmza girdisi = ciphertext baytları ‖ utf8(AAD) — AAD zaten scope, kanal,
// key_version, ratchet index ve client binding'i kapsar. Doğrulama, mesaj
// açılmadan ÖNCE göndericinin published Ed25519 anahtarıyla yapılır: sunucu
// sahte sender_id ile mesaj uyduramaz, ciphertext'i başka bağlama taşıyamaz.
//
// Geçiş dönemi: bu özellikten önceki mesajlar imzasızdır — SIGN_CUTOVER_MS'ten
// eski sunucu zaman damgalı imzasız mesajlar kabul edilir, sonrakiler reddedilir.
// (Sabit istemcide yaşar: dağıtım + 2 hafta hoşgörü.)
export const SIGN_CUTOVER_MS = Date.parse('2026-10-01T00:00:00Z');
const SIG_LEN = 64; // crypto_sign_BYTES
const MAC_LEN = 32;

export interface MacParams { deviceId: string; replySenderId?: string }

export interface SigContext {
  /** göndericinin anahtar defterindeki Ed25519 public key'leri (key değişimi
   *  olabileceği için dizi — herhangi biri doğrularsa geçerli); null/boş =
   *  gönderenin imza anahtarı bilinmiyor → imzalı mesaj reddedilir */
  signPublicKey: Uint8Array[] | null;
  /** sunucu zaman damgası — cutover kuralı buna bakar */
  sentAt: number;
}

// --- v4: DH ratchet (Faz 5b — spec: docs/faz5-dh-ratchet-design.md) ---
// ciphertext = DH header (40B: dh_pub ‖ j ‖ step_base, plaintext) ‖ AEAD ‖ [sig64].
// Anahtar: step_root_j = H(chain_seed ‖ 'dh' ‖ u32LE(j) ‖ X25519(dh_priv, peer_static))
//   → adım içi 'step'/'msg' zinciri. Gönderici ephemeral private'ı adım sonunda
//   atılır → gönderici tarafı tam FS; alıcı başlıktaki dh_pub + kendi static
//   private'ı ile stateless türetir. AAD'ye d<hex(dh_pub)> eklenir; imza girdisi
//   header ‖ ct ‖ AAD'dir (başlık da gönderen atfı kapsamında).
export interface DhSendParams {
  dhPriv: Uint8Array;
  dhPub: Uint8Array;
  dhStep: number;
  stepBase: number;
  /** karşı tarafın kimlik X25519 public'i (bootstrap public_keys) */
  peerStaticPub: Uint8Array;
}

export interface DhDecryptContext {
  /** alıcının kimlik X25519 private'ı — başlıktaki dh_pub ile DH çıktısını üretir */
  myPriv: Uint8Array;
}

// gönderici sayacı: index gizli değil (kaba kuvvetle zaten bilinir, zincir kökü
// tahmin edilemez) — localStorage'da per (channel, key_version) basit sayı.
// Gönderimde tüketilir; başarısız POST index'te boşluk bırakabilir, alıcı
// taraması boşlukları doğal atlar.
export function nextSendIndex(channelId: string, version: number): number {
  const k = `pgv.ratchet.${channelId}.${version}`;
  const parsed = openMetadata<number>(localStorage.getItem(k), () => localStorage.removeItem?.(k));
  const cur = parsed != null && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  localStorage.setItem(k, sealMetadata(cur + 1));
  return cur;
}

export function encryptText(
  channelId: string,
  version: number,
  key: Uint8Array,
  body: string,
  scope: MsgScope = 'ch',
  binding?: MsgBinding,
  // yalnız test için: eski (headersız) format üret
  noPad = false,
  // Bind the index to both body and AAD. Padded ratchet frames also
  // carry a lookup hint in the nonce for readers that understand it.
  ratchet?: { senderId: string; index: number },
  // verilirse v3: AEAD çıktısına gönderenin Ed25519 imzası eklenir
  signer?: { signPrivateKey: Uint8Array },
  // verilirse v4: DH ratchet — başlık taşınır, anahtar DH zincirinden gelir
  dh?: DhSendParams,
  mac?: MacParams,
): { nonce: string; ciphertext: string } {
  if (mac && noPad) throw new Error('v5: padding gerekli');
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const useV6 = !!mac && !!ratchet;
  const msg: PlainMessage = {
    t: 'msg', body, sent: Date.now(),
    ...(mac ? { device_id: mac.deviceId } : {}),
    ...(useV6 && ratchet ? { sender_id: ratchet.senderId } : {}),
    ...(useV6 && mac?.replySenderId ? { reply_sender_id: mac.replySenderId } : {}),
  };
  if (ratchet) msg.ratchet = { i: ratchet.index };
  const plain = enc.encode(JSON.stringify(msg));
  let payload = plain;
  if (!noPad) {
    payload = new Uint8Array(paddedSize(plain.length + HEADER_LEN));
    payload[0] = useV6 ? PAD_MAGIC_V6 : mac ? PAD_MAGIC_V5 : dh && ratchet ? PAD_MAGIC_V4 : ratchet ? PAD_MAGIC_V2 : PAD_MAGIC;
    new DataView(payload.buffer).setUint32(1, plain.length, true);
    payload.set(plain, HEADER_LEN);
  }
  const header = dh && ratchet ? encodeDhHeader(dh.dhPub, dh.dhStep, dh.stepBase) : null;
  if (ratchet) {
    const format = dh
      ? mac ? FORMAT.dhMac : signer ? FORMAT.dhSigned : FORMAT.dhUnsigned
      : mac ? FORMAT.mac : signer ? FORMAT.signed : FORMAT.plain;
    const offset = ratchet.index - (dh?.stepBase ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > (dh ? DH_STEP_MSGS - 1 : MAX_INDEX)) throw new Error('invalid ratchet index');
    if (!noPad) markNonce(nonce, key, ratchet.senderId, format, offset);
  }
  let aeadKey = ratchet && !dh ? ratchetMsgKey(key, ratchet.senderId, ratchet.index) : key;
  let aadStr = aad(scope, channelId, version, binding, ratchet?.index);
  if (dh && ratchet) {
    const l = ratchet.index - dh.stepBase;
    const stepRoot = dhStepRoot(
      ratchetChainSeed(key, ratchet.senderId),
      dhShared(dh.dhPriv, dh.peerStaticPub),
      dh.dhStep,
    );
    aeadKey = dhMsgKey(stepRoot, l);
    aadStr = aad(scope, channelId, version, binding, ratchet.index, toHex(dh.dhPub));
  }
  const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    payload,
    aadStr,
    null,
    nonce,
    aeadKey,
  );
  if (mac) {
    if (!ratchet) throw new Error('v5: ratchet gerekli');
    const macKey = messageMacKey(key, ratchet.senderId, mac.deviceId, ratchet.index);
    const macInput = messageMacInput(channelId, version, scope, ratchet.senderId, mac.deviceId, ratchet.index, header, aadStr, ct);
    const tag = sodium.crypto_generichash(32, macInput, macKey);
    return { nonce: b64(nonce), ciphertext: b64(header ? cat(header, ct, tag) : cat(ct, tag)) };
  }
  if (!signer) return { nonce: b64(nonce), ciphertext: b64(header ? cat(header, ct) : ct) };
  const sig = sodium.crypto_sign_detached(
    header ? cat(header, ct, enc.encode(aadStr)) : cat(ct, enc.encode(aadStr)),
    signer.signPrivateKey,
  );
  return { nonce: b64(nonce), ciphertext: b64(header ? cat(header, ct, sig) : cat(ct, sig)) };
}

export function messageMacKey(epochKey: Uint8Array, senderId: string, deviceId: string, step: number): Uint8Array {
  return dhStepMacKey(epochKey, senderId, deviceId, step);
}

function messageMacInput(
  channelId: string,
  version: number,
  scope: MsgScope,
  senderId: string,
  deviceId: string,
  step: number,
  dhHeader: Uint8Array | null,
  aadStr: string,
  ciphertext: Uint8Array,
): Uint8Array {
  const lp = (value: Uint8Array): Uint8Array => new Uint8Array([value.length & 0xff, (value.length >>> 8) & 0xff, ...value]);
  return cat(
    new Uint8Array([version & 0xff]), lp(enc.encode(channelId)), lp(enc.encode(scope)),
    lp(enc.encode(senderId)), lp(enc.encode(deviceId)), le32(step),
    lp(dhHeader ?? new Uint8Array()), lp(enc.encode(aadStr)), lp(ciphertext),
  );
}

export class DecryptError extends Error {
  /** true = tam bağlamla (anahtar+çapa+imza anahtarları elverişliyken) hiçbir
   *  yol açamadı — aynı satırı yeniden denemek aynı sonucu verir. Çağıran
   *  katman bunu önbelleğe alıp legacy taramasını atlayabilir.
   *  false = bağlam eksikti (anahtar/çapa/imza anahtarları sonra gelebilir) */
  permanent: boolean;
  constructor(permanent = false) {
    super('mesaj çözülemedi');
    this.permanent = permanent;
  }
}

export function decryptText(
  channelId: string,
  version: number,
  key: Uint8Array,
  nonceB64: string,
  ciphertextB64: string,
  scope: MsgScope = 'ch',
  binding?: MsgBinding,
  // v2 mesajlar için göndericinin zincirini türetmek üzere user id
  senderId?: string,
  // v3 doğrulama + cutover bağlamı; verilmezse imzasız mesajlar koşulsuz kabul
  sigCtx?: SigContext,
  // v4 okuma yolu: alıcının kimlik private'ı — verilmezse v4 denenmez
  dhCtx?: DhDecryptContext,
  senderCandidates?: string[],
  candidateSignKeys?: (candidateId: string) => Uint8Array[] | null,
): PlainMessage {
  const nonce = unb64(nonceB64);
  const ct = unb64(ciphertextB64);
  const hint = readHint(nonce, key);
  const matches = (id: string) => !hint || sodium.memcmp(senderFilter(key, nonce, id), nonce.subarray(22));
  const senders = (senderId ? [senderId] : [...new Set(senderCandidates)].slice(0, 512)).filter(matches);
  const start = hint?.offset ?? 0;
  const oldRow = !!senderId && !!sigCtx && sigCtx.sentAt < SIGN_CUTOVER_MS;
  const end = hint ? start + 1 : oldRow ? OLD_ROW_INDICES : LEGACY_INDICES;
  const dhEnd = hint ? start + 1 : DH_STEP_MSGS;
  const isPadded = (extra: number) => hasPaddedBody(ct.length, extra);
  const tryOpen = (k: Uint8Array, aadStr: string, bytes: Uint8Array): Uint8Array | null => {
    try {
      return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
        null,
        bytes,
        aadStr,
        nonce,
        k,
      );
    } catch {
      return null;
    }
  };
  const verifyV5 = (pt: Uint8Array, body: Uint8Array, tag: Uint8Array, step: number, header: Uint8Array | null, aadStr: string, expectedSender = senderId): PlainMessage => {
    const parsed = parseBody(pt, step);
    const v6 = pt[0] === PAD_MAGIC_V6;
    if ((pt[0] !== PAD_MAGIC_V5 && !v6) || !parsed.device_id || !expectedSender) {
      throw new DecryptError();
    }
    if (v6 && parsed.sender_id !== expectedSender) {
      throw new DecryptError();
    }
    const expected = sodium.crypto_generichash(
      MAC_LEN,
      messageMacInput(channelId, version, scope, expectedSender, parsed.device_id, step, header, aadStr, body),
      messageMacKey(key, expectedSender, parsed.device_id, step),
    );
    if (!sodium.memcmp(expected, tag)) {
      throw new DecryptError();
    }
    return parsed;
  };
  // v1 (epoch anahtarı) + v2 (ratchet taraması) yolu: hangi AAD ile açıldığını
  // da döner — v3 imzası tam bu AAD üzerinden doğrulanır
  const openAll = (bytes: Uint8Array, scan: boolean): { pt: Uint8Array; aadUsed: string; scanIdx: number | null } | null => {
    const legacyAad = aad(scope, channelId, version, binding, undefined);
    const legacy = hint ? null : tryOpen(key, legacyAad, bytes);
    if (legacy) return { pt: legacy, aadUsed: legacyAad, scanIdx: null };
    if (!scan || !senderId || !senders.length) return null;
    // v2: index gövdenin içinde şifreli olduğundan alıcı onu deneyerek bulur —
    // aday index'ler 0'dan yukarı; AAD index'e bağlı olduğundan yalnız doğru
    // index MAC'ten geçer. Kökler önbellekte yoksa epoch anahtarından türetilir.
    for (let i = start; i < end; i++) {
      const idxAad = aad(scope, channelId, version, binding, i);
      const pt = tryOpen(ratchetMsgKey(key, senderId, i), idxAad, bytes);
      if (pt) return { pt, aadUsed: idxAad, scanIdx: i };
    }
    return null;
  };
  // DH header carries step base, not the per-message offset. Unmarked
  // padded frames can be routed by their distinct trailer lengths.
  const dhMac = hint ? hint.format === FORMAT.dhMac : isPadded(DH_HEADER_LEN + MAC_LEN);
  const dhSigned = isPadded(DH_HEADER_LEN + SIG_LEN) && (!hint || hint.format === FORMAT.dhSigned);
  const dhUnsigned = !senderId && isPadded(DH_HEADER_LEN) && (!hint || hint.format === FORMAT.dhUnsigned || hint.format === FORMAT.dhSigned);
  if (dhCtx && senders.length && (dhMac || dhSigned || dhUnsigned)) {
    const headSealed = decodeDhHeader(ct);
    const dhOutSealed: Uint8Array | null = headSealed ? (() => {
      try {
        const out = dhShared(dhCtx.myPriv, headSealed.dhPub);
        return out.length === 32 ? out : null;
      } catch {
        return null;
      }
    })() : null;
    if (headSealed && dhOutSealed) {
      for (const cand of senders) {
        const seed = ratchetChainSeed(key, cand);
        const head = headSealed;
        const dhOut = dhOutSealed;
        const stepRoot = dhStepRoot(seed, dhOut, head.j);
        const stepId = `${b64(head.dhPub)}:${head.j}`;
        if (dhMac && ct.length >= DH_HEADER_LEN + MAC_LEN + 16) {
          const body = ct.slice(DH_HEADER_LEN, ct.length - MAC_LEN);
          const tag = ct.slice(ct.length - MAC_LEN);
          for (let l = start; l < dhEnd; l++) {
            const idx = head.base + l;
            const aadStr = aad(scope, channelId, version, binding, idx, toHex(head.dhPub));
            const cached = skippedKeyCache.peek(cand, stepId, l);
            const decKey = cached ?? dhMsgKey(stepRoot, l);
            const pt = tryOpen(decKey, aadStr, body);
            // v6 DH: gövde PAD_MAGIC_V6 taşır (sealed sender içeride) — V5 şartı
            // sealed v6 DM'leri buraya hiç sokmuyordu (2026-12-27 bulgusu)
            if (!pt || (pt[0] !== PAD_MAGIC_V5 && pt[0] !== PAD_MAGIC_V6)) continue;
            const parsed = verifyV5(pt, body, tag, idx, ct.slice(0, DH_HEADER_LEN), aadStr, cand);
            // tüketim YALNIZ tam doğrulama (AEAD + MAC) sonrası — erken tüketim
            // MAC başarısızlığında out-of-order teslimatı kalıcı kaybettirir
            if (!senderId) parsed.sender_unverified = true;
            skippedKeyCache.consume(cand, stepId, l);
            for (let skipped = 0; skipped < l; skipped++) {
              if (!skippedKeyCache.peek(cand, stepId, skipped)) skippedKeyCache.put(cand, stepId, skipped, dhMsgKey(stepRoot, skipped));
            }
            return parsed;
          }
        }
        if (dhSigned || dhUnsigned) {
          const sigLen = dhSigned ? SIG_LEN : 0;
          if (ct.length < DH_HEADER_LEN + sigLen + 16) continue;
          const body = ct.slice(DH_HEADER_LEN, ct.length - sigLen);
          const sig = sigLen ? ct.slice(ct.length - sigLen) : null;
          for (let l = start; l < dhEnd; l++) {
            const idx = head.base + l;
            const aadStr = aad(scope, channelId, version, binding, idx, toHex(head.dhPub));
            const cached = skippedKeyCache.peek(cand, stepId, l);
            const msgKey = cached ?? dhMsgKey(stepRoot, l);
            const pt = tryOpen(msgKey, aadStr, body);
            if (!pt) continue;
            if (sig) {
              // sealed (senderId yok): imza anahtarı ADAYIN sign pub'ı — DI callback
              const candidates = epochSignKeys((senderId
                ? sigCtx?.signPublicKey
                : candidateSignKeys
                  ? candidateSignKeys(cand)
                  : null) ?? null,channelId,version);
              if (!candidates || candidates.length === 0) throw new DecryptError();
              const signed = cat(ct.slice(0, DH_HEADER_LEN), body, enc.encode(aadStr));
              const ok = candidates.some((pk) => {
                try {
                  return sodium.crypto_sign_verify_detached(sig, signed, pk);
                } catch {
                  return false;
                }
              });
              if (!ok) throw new DecryptError();
            } else if (senderId) {
              throw new DecryptError(); // known-sender v4 frames must be signed
            }
            // Preserve keys for earlier out-of-order messages in RAM only.
            for (let skipped = 0; skipped < l; skipped++) {
              if (!skippedKeyCache.peek(cand, stepId, skipped)) {
                skippedKeyCache.put(cand, stepId, skipped, dhMsgKey(stepRoot, skipped));
              }
            }
            const parsedSealed = parseBody(pt, idx);
            // sealed v4: gönderen payload'da YOK — imzayı doğrulayan aday GERÇEK
            // gönderendir; çözülen kimliği döndür (2026-12-27 masaüstü bulgusu)
            if (!senderId && cand) { parsedSealed.sender_id = cand; parsedSealed.sender_unverified = true; }
            return parsedSealed;
          }
        }
      }
    }
  }
  if ((hint ? hint.format === FORMAT.mac : isPadded(MAC_LEN)) && ct.length > MAC_LEN + 16) {
    const body = ct.slice(0, ct.length - MAC_LEN);
    const tag = ct.slice(ct.length - MAC_LEN);
    for (const candidate of senders) {
      for (let i = start; i < end; i++) {
        const aadStr = aad(scope, channelId, version, binding, i);
        const pt = tryOpen(ratchetMsgKey(key, candidate, i), aadStr, body);
        if (!pt || (!senderId && pt[0] !== PAD_MAGIC_V6)) continue;
        const parsed = verifyV5(pt, body, tag, i, null, aadStr, candidate);
        if (!senderId) parsed.sender_unverified = true;
        return parsed;
      }
    }
  }
  // 2) imzasız yol: tam ciphertext (v1/v2). Cutover'dan sonra imzasız kabul edilmez.
  const unsigned = !hint || hint.format === FORMAT.plain || (hint.format === FORMAT.signed && isPadded(0));
  const legacy = unsigned ? openAll(ct, isPadded(0)) : null;
  if (legacy) {
    if (senderId && sigCtx && sigCtx.sentAt >= SIGN_CUTOVER_MS) throw new DecryptError();
    const parsed = parseBody(legacy.pt, legacy.scanIdx);
    if (!senderId) parsed.sender_unverified = true;
    return parsed;
  }
  // 3) v3: ciphertext ‖ signature — son 64B imza; gövde v1/v2 yollarından
  //    biriyle açılır, imza göndericinin published anahtarıyla doğrulanır.
  //    İmzalı/imzasız iki uzunluk denemesi v4'te; burada yalnız imzalı kabul.
  if (ct.length > SIG_LEN && (!hint || (hint.format === FORMAT.signed && isPadded(SIG_LEN)))) {
    const body = ct.slice(0, ct.length - SIG_LEN);
    const sig = ct.slice(ct.length - SIG_LEN);
    const opened = openAll(body, isPadded(SIG_LEN));
    if (opened) {
      const candidates = epochSignKeys(sigCtx?.signPublicKey ?? null,channelId,version);
      if (!candidates || candidates.length === 0) throw new DecryptError();
      if (senderId && sigCtx && sigCtx.sentAt >= SIGN_CUTOVER_MS) throw new DecryptError();
      const signed = cat(body, enc.encode(opened.aadUsed));
      const ok = candidates.some((pk) => {
        try {
          return sodium.crypto_sign_verify_detached(sig, signed, pk);
        } catch {
          return false;
        }
      });
      if (!ok) throw new DecryptError();
      const parsed = parseBody(opened.pt, opened.scanIdx);
      if (!senderId) parsed.sender_unverified = true;
      return parsed;
    }
  }
  // hiçbir yol açamadı: kalıcılık, bağlamın eksik olup olmamasına bağlı —
  // v4 biçimli bir satırı çapasız denediysek (dhCtx yok) çapa sonradan
  // gelebilir; imza anahtarları eksikse sync sonrası doğrulama mümkün.
  // İkisi de tamamsa sonuç deterministiktir: kalıcı.
  const fullAttempt =
    (!!dhCtx || ct.length < DH_HEADER_LEN + 16) &&
    (!sigCtx || (!!sigCtx.signPublicKey && sigCtx.signPublicKey.length > 0));
  throw new DecryptError(fullAttempt);
}

// header (v1: 0x01 / v2: 0x02 / v4: 0x04 + uzunluk; eski: headersız) + JSON + scan çelişki kontrolü
function parseBody(pt: Uint8Array, scanIdx: number | null): PlainMessage {
  let body = pt;
  if (pt.length >= HEADER_LEN && (pt[0] === PAD_MAGIC || pt[0] === PAD_MAGIC_V2 || pt[0] === PAD_MAGIC_V4 || pt[0] === PAD_MAGIC_V5 || pt[0] === PAD_MAGIC_V6)) {
    const len = new DataView(pt.buffer, pt.byteOffset, pt.byteLength).getUint32(1, true);
    body = pt.subarray(HEADER_LEN, HEADER_LEN + len);
  }
  let msg: PlainMessage;
  try {
    msg = JSON.parse(new TextDecoder().decode(body)) as PlainMessage;
  } catch {
    throw new DecryptError();
  }
  // tarama yoluyla açıldıysa gövdedeki index şifreleme index'iyle uyuşmalı
  if (scanIdx != null && msg.ratchet?.i !== scanIdx) throw new DecryptError();
  return msg;
}

type DecryptArgs = Parameters<typeof decryptText>;
export interface DecryptRequest {
  id: number;
  args: DecryptArgs;
  keys?: Map<string, Uint8Array[] | null>;
}
export type DecryptResponse = { id: number; opened: PlainMessage } | { id: number; permanent: boolean };

let decryptWorker: Worker | undefined;
let workerUnavailable = false;
let requestId = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
interface DecryptJob {
  args: DecryptArgs;
  resolve: (message: PlainMessage) => void;
  reject: (error: unknown) => void;
}
const pending = new Map<number, DecryptJob>();

function dropWorker(): DecryptJob[] {
  clearTimeout(idleTimer);
  decryptWorker?.terminate();
  decryptWorker = undefined;
  const jobs = [...pending.values()];
  pending.clear();
  return jobs;
}

/** Lock/logout: the worker holds its own copies of chain keys. Drop them, and
 *  do not let a late answer put plaintext back into a locked session. */
export function stopDecryptWorker(): void {
  for (const job of dropWorker()) job.reject(new DecryptError());
}

function decryptHere(job: DecryptJob): void {
  try {
    job.resolve(decryptText(...job.args));
  } catch (error) {
    job.reject(error);
  }
}

// The worker script is fetched again after every idle period. An open tab
// whose release was replaced, or that is offline, can no longer load it. That
// is not a decryption failure: open the rows here until the next reload.
function workerFailed(): void {
  workerUnavailable = true;
  for (const job of dropWorker()) decryptHere(job);
}

export function decryptInWorker(create: () => Worker, ...args: DecryptArgs): Promise<PlainMessage> {
  const id = ++requestId;
  return new Promise((resolve, reject) => {
    const job: DecryptJob = { args: [...args], resolve, reject };
    if (workerUnavailable) return decryptHere(job);
    if (!decryptWorker) {
      let worker: Worker;
      try {
        worker = create();
      } catch {
        workerUnavailable = true;
        return decryptHere(job);
      }
      worker.onmessage = ({ data }: MessageEvent<DecryptResponse>) => {
        const answered = pending.get(data.id);
        pending.delete(data.id);
        // Release the worker's in-memory key caches between bursts of activity.
        if (!pending.size && worker === decryptWorker) {
          clearTimeout(idleTimer);
          idleTimer = setTimeout(dropWorker, 15_000);
        }
        if ('opened' in data) answered?.resolve(data.opened);
        else answered?.reject(new DecryptError(data.permanent));
      };
      worker.onerror = worker.onmessageerror = () => {
        if (worker === decryptWorker) workerFailed();
      };
      decryptWorker = worker;
    }
    // Functions cannot cross structured clone. Only signed sealed DH rows
    // need the public-key directory, never the local signing private key.
    const lookup = args[11];
    args[11] = undefined;
    const encoded = args[4];
    const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
    const frameBytes = Math.floor((encoded.length - padding) * 3 / 4);
    const keys = lookup && !args[7] && hasPaddedBody(frameBytes, DH_HEADER_LEN + SIG_LEN)
      ? new Map([...new Set(args[10])].slice(0, 512).map(candidate => [candidate, lookup(candidate)]))
      : undefined;
    clearTimeout(idleTimer);
    pending.set(id, job);
    decryptWorker.postMessage({ id, args, keys } satisfies DecryptRequest);
  });
}
