// Emoji SAS (short authentication string) — Element/Matrix tarzı, insan gözüyle
// hızlıca karşılaştırılabilir doğrulama katmanı. 40 haneli damga veya 16 hanelik
// hex'i satır satır okumak hataya açıktır; emoji dizisi iki ekranı yan yana
// tutarak saniyeler içinde karşılaştırılır. Türetim: SHA-256(girdi) → ilk N
// bayt → bayt başına 64'lük sabit havuzdan bir emoji (2^6 → mod yansız).
//
// Havuz ilkesi (Element'in SAS havuzu yaklaşımına benzer): tek bakışta
// ayırt edilebilen, evrensel anlaşılır, kültürel/dini/politik yükü olmayan
// emojiler — ulaşım araçları, hayvanlar, gökyüzü. Dağ/ibadet yeri/bayrak gibi
// yüklü içerik bilinçli olarak yoktur. ZWJ dizisi içermez (VS16'lı ✈️ ⛵️ ⭐️ 🕊️
// hariç — variation selector tofu üretmez), tüm platformlarda tek glif.
import { unb64 } from '../crypto/bytes';
import { pairMaterial } from '../crypto/fingerprint';

/** 64 emoji — tam 2^6; bayt % 64 ile yansız eşlenir. Test uzunluğu ve
 *  benzersizliği korur; havuza ekleme/çıkarma yapılırsa sayı yine 2^n olmalı. */
export const SAS_POOL: readonly string[] = [
  // ulaşım
  '🚌', '🚲', '🚗', '🏍️', '🚚', '🚜', '🚂', '✈️',
  '🚁', '🚀', '⛵️', '🛶', '🦼', '🛴', '🚠', '🛟',
  // hayvanlar
  '🐘', '🦏', '🦛', '🐪', '🦒', '🦌', '🦘', '🐂',
  '🐄', '🐎', '🐖', '🐏', '🐑', '🦙', '🐕', '🐈',
  '🐓', '🦃', '🦚', '🦜', '🦢', '🕊️', '🐇', '🦔',
  '🐿️', '🦇', '🐻', '🐨', '🦥', '🦦', '🦨', '🐍',
  '🐢', '🦎', '🐙', '🦑', '🦐', '🦀', '🐡', '🐠',
  '🐟', '🐬', '🐳', '🐋', '🦈',
  // gökyüzü
  '🌙', '⭐️', '🌟',
];

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', data as unknown as ArrayBuffer);
  return new Uint8Array(digest);
}

/** özetin ilk N baytını havuzdan emojiye çevirir (N > 32 → özet uzunluğu 32'yi keser) */
function pick(digest: Uint8Array, count: number): string[] {
  return Array.from(digest.slice(0, count), (b) => SAS_POOL[b % SAS_POOL.length]!);
}

/**
 * Tek anahtarlı SAS: cihaz bağlama akışında ephemeral public key üzerinden
 * kullanılır — her iki taraf aynı pubkey b64'ü gördüğünden aynı diziyi üretir.
 * Varsayılan 7 emoji ≈ 42 bit (Element de 7 kullanır).
 */
export async function sasEmoji(pubKeyB64: string, count = 7): Promise<string[]> {
  return pick(await sha256(unb64(pubKeyB64)), count);
}

/**
 * Eşleşme SAS'ı: damga (fingerprintPair) ile AYNI kanonik girdiden üretilir —
 * sıralı X25519 çifti (+ imza anahtarları iki tarafta da biliniyorsa onlar).
 * Böylece iki ekranda emoji eşleşmesi ⇔ 40 hane eşleşmesi; imza anahtarı
 * yayınlanınca ikisi birlikte değişir. Sıra-invariant olduğundan iki taraf
 * birbirinden bağımsız hesaplayıp aynı diziyi görür.
 */
export async function sasEmojiPair(
  myPublicKey: Uint8Array,
  peerPublicKey: Uint8Array,
  mySignPublicKey?: Uint8Array | null,
  peerSignPublicKey?: Uint8Array | null,
  count = 7,
): Promise<string[]> {
  return pick(await sha256(pairMaterial(myPublicKey, peerPublicKey, mySignPublicKey, peerSignPublicKey)), count);
}
