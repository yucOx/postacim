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
export const V5_V6_CUTOVER_MS = Date.parse('2026-12-26T00:00:00Z');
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

// alıcı tarama üst sınırı: index gövdenin içinde olduğundan alıcı onu ancak
// deneyerek bulur; bozuk/yabancı ciphertext sonsuz döngüye sokmasın diye
// bir epoch içinde bu kadar index'in ötesi "çözülemez" sayılır.
const MAX_RATCHET_SCAN = 10_000;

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
export const V5_CUTOVER_MS = Date.parse('2027-01-01T00:00:00Z');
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
  // verilirse v2 (ratchet'li) format: msg_key_index ile şifreler, index'i hem
  // gövdeye hem AAD'ye bağlar
  ratchet?: { senderId: string; index: number },
  // verilirse v3: AEAD çıktısına gönderenin Ed25519 imzası eklenir
  signer?: { signPrivateKey: Uint8Array },
  // verilirse v4: DH ratchet — başlık taşınır, anahtar DH zincirinden gelir
  dh?: DhSendParams,
  mac?: MacParams,
): { nonce: string; ciphertext: string } {
  if (mac && noPad) throw new Error('v5: padding gerekli');
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const useV6 = !!mac && Date.now() >= V5_V6_CUTOVER_MS;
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
  let aeadKey = ratchet ? ratchetMsgKey(key, ratchet.senderId, ratchet.index) : key;
  let aadStr = aad(scope, channelId, version, binding, ratchet?.index);
  if (dh && ratchet) {
    const l = ratchet.index - dh.stepBase;
    if (l < 0 || l >= DH_STEP_MSGS) throw new Error('v4: index adım dışında');
    const stepRoot = dhStepRoot(
      ratchetChainSeed(key, ratchet.senderId),
      dhShared(dh.dhPriv, dh.peerStaticPub),
      dh.dhStep,
    );
    aeadKey = dhMsgKey(stepRoot, l);
    aadStr = aad(scope, channelId, version, binding, ratchet.index, toHex(dh.dhPub));
    console.info('[enc-dh] aadTAIL=' + aadStr.slice(-110));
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
   *  katman bunu önbelleğe alıp 20k'lık legacy taramasını atlayabilir.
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
  console.info('[dec-flow] sender=' + String(senderId).slice(0, 10), 'ct=' + ct.length, 'dhCtx=' + (dhCtx ? 'VAR' : 'yok'), 'cands=' + (senderCandidates?.length ?? 0), 'sigCtx=' + (sigCtx ? (sigCtx.signPublicKey ? 'anahtarli' : 'null-obje') : 'yok'), 'scope=' + scope);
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
      console.info('[v5v] reject1 magic=' + pt[0] + ' device=' + (parsed.device_id ? 'var' : 'YOK') + ' expectedSender=' + (expectedSender || 'yok'));
      throw new DecryptError();
    }
    if (v6 && parsed.sender_id !== expectedSender) {
      console.info('[v5v] reject2 inner=' + String(parsed.sender_id).slice(0, 8) + ' vs expected=' + String(expectedSender).slice(0, 8));
      throw new DecryptError();
    }
    const expected = sodium.crypto_generichash(
      MAC_LEN,
      messageMacInput(channelId, version, scope, expectedSender, parsed.device_id, step, header, aadStr, body),
      messageMacKey(key, expectedSender, parsed.device_id, step),
    );
    if (!sodium.memcmp(expected, tag)) {
      console.info('[v5v] reject3 MAC', 'ch=' + channelId.slice(0, 10), 'kv=' + version, 'step=' + step, 'sender=' + String(expectedSender).slice(0, 8), 'dev=' + String(parsed.device_id).slice(0, 10), 'header=' + (header ? 'var' : 'null'), 'aad=' + aadStr.slice(0, 24));
      throw new DecryptError();
    }
    return parsed;
  };
  // v1 (epoch anahtarı) + v2 (ratchet taraması) yolu: hangi AAD ile açıldığını
  // da döner — v3 imzası tam bu AAD üzerinden doğrulanır
  const openAll = (bytes: Uint8Array): { pt: Uint8Array; aadUsed: string; scanIdx: number | null } | null => {
    const legacyAad = aad(scope, channelId, version, binding, undefined);
    const legacy = tryOpen(key, legacyAad, bytes);
    if (legacy) return { pt: legacy, aadUsed: legacyAad, scanIdx: null };
    if (!senderId) return null;
    // v2: index gövdenin içinde şifreli olduğundan alıcı onu deneyerek bulur —
    // aday index'ler 0'dan yukarı; AAD index'e bağlı olduğundan yalnız doğru
    // index MAC'ten geçer. Kökler önbellekte yoksa epoch anahtarından türetilir.
    for (let i = 0; i <= MAX_RATCHET_SCAN; i++) {
      const idxAad = aad(scope, channelId, version, binding, i);
      const pt = tryOpen(ratchetMsgKey(key, senderId, i), idxAad, bytes);
      if (pt) return { pt, aadUsed: idxAad, scanIdx: i };
    }
    return null;
  };
  // 1) v6 sealed-sender DH path. Sender is discovered from candidate members,
  // then checked again against the encrypted payload and MAC binding.
  if (!senderId && dhCtx && senderCandidates?.length && ct.length >= DH_HEADER_LEN + MAC_LEN + 16) {
    console.info('[dec-flow] sealed-DH branch GIRDI, head=' + String(decodeDhHeader(ct) ? 'ok' : 'null'));
    const head = decodeDhHeader(ct);
    if (head) {
      const body = ct.slice(DH_HEADER_LEN, ct.length - MAC_LEN);
      const tag = ct.slice(ct.length - MAC_LEN);
      for (const candidate of [...new Set(senderCandidates)].slice(0, 512)) {
        const seed = ratchetChainSeed(key, candidate);
        const dhOut = dhShared(dhCtx.myPriv, head.dhPub);
        const stepRoot = dhStepRoot(seed, dhOut, head.j);
        const stepId = `${b64(head.dhPub)}:${head.j}`;
        for (let l = 0; l < DH_STEP_MSGS; l++) {
          const idx = head.base + l;
          const aadStr = aad(scope, channelId, version, binding, idx, toHex(head.dhPub));
          const pt = tryOpen(skippedKeyCache.peek(candidate, stepId, l) ?? dhMsgKey(stepRoot, l), aadStr, body);
          if (!pt || pt[0] !== PAD_MAGIC_V6) continue;
          const parsed = verifyV5(pt, body, tag, idx, ct.slice(0, DH_HEADER_LEN), aadStr, candidate);
          return parsed;
        }
      }
    }
  }
  // 2) v4: DH header (40B) ‖ ct ‖ [sig 64] — dhCtx varken EN ÖNCE denenir.
  //    En fazla DH_STEP_MSGS deneme (ucuz). v4 ciphertext'i v1/v2/v3
  //    anahtarlarıyla asla açılmaz; openAll taraması (her çağrıda ≤10k deneme,
  //    aşağıda iki kez koşar) önce çalışırsa her mesaj ~20k gereksiz op yer ve
  //    geçmiş açılışı saniyelerce dondurur — v4 deploy'undan beri böyleydi.
  // Sealed-sender v6: satırda gönderen YOK ('__sealed__' → NULL) — DH zinciri
  // gönderen başına tohumlanır, alıcı adayları TEK TEK dener; yalnız gerçek
  // gönderenin tohumu MAC'i açar. Bilinen gönderen → tek deneme (eskisi gibi).
  if (dhCtx && ct.length >= DH_HEADER_LEN + 16) {
    const senderTry: string[] = senderId ? [senderId] : (senderCandidates ?? []);
    const headSealed = decodeDhHeader(ct);
    const dhOutSealed: Uint8Array | null = headSealed ? (() => {
      try {
        const out = dhShared(dhCtx.myPriv, headSealed.dhPub);
        return out.length === 32 ? out : null;
      } catch {
        return null;
      }
    })() : null;
    if (senderTry.length && headSealed && dhOutSealed) {
      // GEÇİCİ TELEMETRİ
      console.info('[v6dh] cand scan', senderTry.map((c) => c.slice(0, 8)).join(','), 'dhPub=' + b64(headSealed.dhPub).slice(0, 12), 'dhOut=' + b64(dhOutSealed).slice(0, 12), 'j=' + headSealed.j, 'base=' + headSealed.base);
      for (const cand of senderTry.slice(0, 512)) {
        const seed = ratchetChainSeed(key, cand);
        const head = headSealed;
        const dhOut = dhOutSealed;
        console.info('[v6dh] seed=' + b64(seed).slice(0, 12), 'cand=' + cand.slice(0, 8));
          const stepRoot = dhStepRoot(seed, dhOut, head.j);
        const stepId = `${b64(head.dhPub)}:${head.j}`;
        if (ct.length >= DH_HEADER_LEN + MAC_LEN + 16) {
          const body = ct.slice(DH_HEADER_LEN, ct.length - MAC_LEN);
          const tag = ct.slice(ct.length - MAC_LEN);
          for (let l = 0; l < DH_STEP_MSGS; l++) {
            const idx = head.base + l;
            const aadStr = aad(scope, channelId, version, binding, idx, toHex(head.dhPub));
            const cached = skippedKeyCache.peek(cand, stepId, l);
            const decKey = cached ?? dhMsgKey(stepRoot, l);
            if (l === 0) console.info('[dec-dh] cand=' + cand.slice(0, 8), 'aadTAIL=' + aadStr.slice(-110));
            const pt = tryOpen(decKey, aadStr, body);
            // v6 DH: gövde PAD_MAGIC_V6 taşır (sealed sender içeride) — V5 şartı
            // sealed v6 DM'leri buraya hiç sokmuyordu (2026-12-27 bulgusu)
            if (!pt || (pt[0] !== PAD_MAGIC_V5 && pt[0] !== PAD_MAGIC_V6)) continue;
            const parsed = verifyV5(pt, body, tag, idx, ct.slice(0, DH_HEADER_LEN), aadStr, cand);
            // tüketim YALNIZ tam doğrulama (AEAD + MAC) sonrası — erken tüketim
            // MAC başarısızlığında out-of-order teslimatı kalıcı kaybettirir
            skippedKeyCache.consume(cand, stepId, l);
            for (let skipped = 0; skipped < l; skipped++) {
              if (!skippedKeyCache.peek(cand, stepId, skipped)) skippedKeyCache.put(cand, stepId, skipped, dhMsgKey(stepRoot, skipped));
            }
            return parsed;
          }
        }
        for (const sigLen of [SIG_LEN, 0]) {
          if (ct.length < DH_HEADER_LEN + sigLen + 16) continue;
          const body = ct.slice(DH_HEADER_LEN, ct.length - sigLen);
          const sig = sigLen ? ct.slice(ct.length - sigLen) : null;
          for (let l = 0; l < DH_STEP_MSGS; l++) {
            const idx = head.base + l;
            const aadStr = aad(scope, channelId, version, binding, idx, toHex(head.dhPub));
            const cached = skippedKeyCache.peek(cand, stepId, l);
            const msgKey = cached ?? dhMsgKey(stepRoot, l);
            const pt = tryOpen(msgKey, aadStr, body);
            if (!pt) continue;
            if (sig) {
              // bilinen gönderen + v4 çerçeve + V5 dönemi damgası = geçersiz
              // (v5 cutover politikası — sealed aday yolu için uygulanmaz:
              //  masaüstü DM transport'u meşru olarak v4-framed imzalıdır)
              if (senderId && sigCtx && sigCtx.sentAt >= V5_CUTOVER_MS) throw new DecryptError();
              // sealed (senderId yok): imza anahtarı ADAYIN sign pub'ı — DI callback
              const candidates = senderId
                ? sigCtx?.signPublicKey
                : candidateSignKeys
                  ? candidateSignKeys(cand)
                  : null;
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
            } else if (senderId && sigCtx && sigCtx.sentAt >= SIGN_CUTOVER_MS) {
              throw new DecryptError(); // imzasız v4 — cutover sonrası kabul edilmez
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
            if (!senderId && cand) parsedSealed.sender_id = cand;
            return parsedSealed;
          }
        }
      }
    }
  }
  // v6 sealed-sender non-DH path.
  if (!senderId && senderCandidates?.length && ct.length > MAC_LEN + 16) {
    const body = ct.slice(0, ct.length - MAC_LEN);
    const tag = ct.slice(ct.length - MAC_LEN);
    for (const candidate of [...new Set(senderCandidates)].slice(0, 512)) {
      for (let i = 0; i <= MAX_RATCHET_SCAN; i++) {
        const aadStr = aad(scope, channelId, version, binding, i);
        const pt = tryOpen(ratchetMsgKey(key, candidate, i), aadStr, body);
        if (!pt || pt[0] !== PAD_MAGIC_V6) continue;
        return verifyV5(pt, body, tag, i, null, aadStr, candidate);
      }
    }
  }
  // v5 non-DH ratchet path, retained for callers that have not enabled DH yet.
  if (senderId && ct.length > MAC_LEN + 16) {
    const body = ct.slice(0, ct.length - MAC_LEN);
    const tag = ct.slice(ct.length - MAC_LEN);
    for (let i = 0; i <= MAX_RATCHET_SCAN; i++) {
      const aadStr = aad(scope, channelId, version, binding, i);
      const pt = tryOpen(ratchetMsgKey(key, senderId, i), aadStr, body);
      if (!pt || pt[0] !== PAD_MAGIC_V5) continue;
      return verifyV5(pt, body, tag, i, null, aadStr);
    }
  }
  // 2) imzasız yol: tam ciphertext (v1/v2). Cutover'dan sonra imzasız kabul edilmez.
  const legacy = openAll(ct);
  if (legacy) {
    if (sigCtx && sigCtx.sentAt >= V5_CUTOVER_MS) throw new DecryptError();
    if (sigCtx && sigCtx.sentAt >= SIGN_CUTOVER_MS) throw new DecryptError();
    return parseBody(legacy.pt, legacy.scanIdx);
  }
  // 3) v3: ciphertext ‖ signature — son 64B imza; gövde v1/v2 yollarından
  //    biriyle açılır, imza göndericinin published anahtarıyla doğrulanır.
  //    İmzalı/imzasız iki uzunluk denemesi v4'te; burada yalnız imzalı kabul.
  if (ct.length > SIG_LEN) {
    const body = ct.slice(0, ct.length - SIG_LEN);
    const sig = ct.slice(ct.length - SIG_LEN);
    const opened = openAll(body);
    if (opened) {
      const candidates = sigCtx?.signPublicKey;
      if (!candidates || candidates.length === 0) throw new DecryptError();
      if (sigCtx && sigCtx.sentAt >= V5_CUTOVER_MS) throw new DecryptError();
      const signed = cat(body, enc.encode(opened.aadUsed));
      const ok = candidates.some((pk) => {
        try {
          return sodium.crypto_sign_verify_detached(sig, signed, pk);
        } catch {
          return false;
        }
      });
      if (!ok) throw new DecryptError();
      return parseBody(opened.pt, opened.scanIdx);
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
