// Faz 6 — istemci-arası anahtar defteri head gossip (spec: docs/faz6-keygossip-design.md)
// Sunucu opak relay eder; çatışma çözümü alıcıdadır. CONIKS/Keybase modelinin
// basitleştirilmiş hali: tam kanıt zinciri yok, gözlemsel tespit var.
// 4 durum makinesi (saf fonksiyon) + periyodik yayın (5dk + JIT).
import { type KeyLogHead } from './keytransparency';
import { wsSend } from '../ws/socket';
import { b64, unb64 } from '../crypto/bytes';
import { sodium } from '../crypto/sodium';

export const GOSSIP_PERIOD_MS = 5 * 60_000; // 5 dakika — aktif kanallarda çatışma ~5dk içinde

/** WS → istemci yönü: gelen keylog_head frame'i (server eklediği 'from' ile) */
export interface IncomingKeylogHead {
  type: 'keylog_head';
  community_id?: string;
  id: number;
  hash: string;
  from: string;
  signer_id?: string;
  signature?: string;
  communities?: string[];
}

export type GossipAction =
  /** aynı head → sessiz, hiçbir şey yapma */
  | { kind: 'silence' }
  /** biz gerideyiz → sessiz sync tetikle; sync sonucu bant eşlemesi yapacak */
  | { kind: 'sync'; remote: IncomingKeylogHead }
  /** aynı id farklı hash = fork kanıtı; bant tetikle */
  | { kind: 'fork' };

/**
 * Çatışma çözümü saf fonksiyonu. (myHead|null, remote) → aksiyon.
 * myHead null = biz hâlâ doğrulanmış head görmedik → sessiz (kendi
 * senkronumuzun sonucunu bekliyoruz, başkasının head'i ile yargı
> veremeyiz).
 */
export function classifyKeylogHead(
  myHead: KeyLogHead | null,
  remote: IncomingKeylogHead,
): GossipAction {
  if (!myHead) return { kind: 'silence' };
  if (myHead.id === remote.id) {
    if (myHead.entry_hash === remote.hash) return { kind: 'silence' };
    return { kind: 'fork' };
  }
  if (myHead.id < remote.id) return { kind: 'sync', remote };
  // myHead.id > remote.id: karşı taraf geride — açık kalmış eski sekme,
  // cache'lenmiş eski bundle, senkron olmamış cihaz. Bu normal sapmadır,
  // fork kanıti DEĞİL: gerçek view-splitting yalnız aynı id + farklı
  // hash'tir (yukarıda yakalanıyor). Geri alınmış defter, bizim kendi
  // verifyHead zincirimizde (consistency proof / epok kontrolü) yakalanır.
  return { kind: 'silence' };
}

// --- Periyodik yayın: periyot + JIT tetikleyici ---

let timer: ReturnType<typeof setInterval> | null = null;
let myUserId: string | null = null;
let myCommunities: () => string[] = () => [];

/** dışarıdan head'i getHead() ile çekecek callback — döngüsel bağımlılık
 *  için: store hazır olduğunda register edilir, biz tetikleyici olduğumuzda
 *  callback çağrılır */
let getHead: () => KeyLogHead | null = () => null;
let signPrivateKey: Uint8Array | null = null;

export function registerGossipPublisher(opts: {
  userId: string;
  communities: () => string[];
  head: () => KeyLogHead | null;
  signPrivateKey?: Uint8Array | null;
}): void {
  myUserId = opts.userId;
  myCommunities = opts.communities;
  getHead = opts.head;
  signPrivateKey = opts.signPrivateKey ?? null;
}

/** testler için: periyodik zamanlayıcıyı kur/iptal et. JIt tetikleyici
 *  ayrı — her `publishKeylogHead` çağrısı bir frame yollar. */
export function startGossipLoop(): void {
  if (timer) return;
  // ilk tick'i yarım periyot sonra — iki cihaz birbirine çok yakın
  // başlar başlamaz çatışma penceresi açılır
  setTimeout(publishKeylogHead, Math.floor(GOSSIP_PERIOD_MS / 2));
  timer = setInterval(publishKeylogHead, GOSSIP_PERIOD_MS);
}

export function stopGossipLoop(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** bir kez head yayını. Head yoksa frame göndermez (gossip için bir
 *  şeyimiz yok). */
export function publishKeylogHead(): void {
  if (!myUserId) return;
  const head = getHead();
  if (!head) return;
  const communities = myCommunities();
  if (communities.length === 0) return;
  const body = gossipPayload(head.id, head.entry_hash, communities);
  const frame = { type: 'keylog_head' as const, id: head.id, hash: head.entry_hash, communities };
  if (signPrivateKey) {
    wsSend({ ...frame, signer_id: myUserId, signature: b64(sodium.crypto_sign_detached(body, signPrivateKey)) });
  } else wsSend(frame);
}

export const gossipPayload = (id: number, hash: string, _communities: string[] = []): Uint8Array =>
  new TextEncoder().encode(`pgv-keylog-gossip:v1|${id}|${hash}`);

export function verifyGossipSignature(frame: IncomingKeylogHead, signKeys: Uint8Array[] | null): boolean {
  if (!frame.signer_id || frame.signer_id !== frame.from || !frame.signature || !signKeys?.length) return false;
  try {
    const sig = unb64(frame.signature);
    return signKeys.some((key) => sodium.crypto_sign_verify_detached(sig, gossipPayload(frame.id, frame.hash, frame.communities ?? (frame.community_id ? [frame.community_id] : [])), key));
  } catch { return false; }
}

/** gelen frame'in yapısal geçerliliği — sunucu da doğrular ama istemci
 *  de savunmacı kontrol yapar (server değişebilir, biz bağımsız kalırız) */
export function isValidIncomingHead(e: unknown): e is IncomingKeylogHead {
  if (e === null || typeof e !== 'object') return false;
  const o = e as Record<string, unknown>;
  return (
    o.type === 'keylog_head' &&
    typeof o.id === 'number' &&
    Number.isInteger(o.id) &&
    o.id >= 1 &&
    o.id <= 0x7fffffff &&
    typeof o.hash === 'string' &&
    /^[0-9a-f]{64}$/.test(o.hash) &&
    typeof o.from === 'string' &&
    o.from.length > 0 &&
    (o.community_id === undefined || typeof o.community_id === 'string') &&
    (o.signer_id === undefined || typeof o.signer_id === 'string') &&
    (o.signature === undefined || typeof o.signature === 'string')
    && (o.communities === undefined || (Array.isArray(o.communities) && o.communities.every((v) => typeof v === 'string')))
  );
}
