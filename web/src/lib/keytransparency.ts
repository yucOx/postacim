import { knownIdentity } from './rotation';
// Anahtar şeffaflığı (key transparency) — istemci tarafı doğrulama.
// Sunucu her public key'i append-only bir hash zincirine yazar
// (server/src/routes/keys.ts); burada zinciri baştan doğrular, head'i
// saklar ve kendi kaydımızın key ile eşleştiğini kontrol ederiz.
// Zinciri sessizce geri almak / yeniden yazmak sunucu için imkânsız değil
// ama KANITSIZ değil: aynı id'de farklı hash = yeniden yazım kanıtı.
//
// DÜRÜST SINIR: tam anti-forking (view-splitting'e karşı) istemciler arası
// gossip gerektirir — bu bir 'denetim kanalı'dır: zincir bütünlüğü + head
// parmak izinin bant dışı karşılaştırması + kendi kaydı kontrolü.
import { api } from '../api/client';
import { unb64 } from '../crypto/bytes';
import { ingestSignKeys } from './signkeys';
import { CHECKPOINT_MAX_AGE_MS, fetchCheckpoint, merkleRoot, verifyCheckpointSignature, verifyHead } from '../crypto/keyTransparency';
import { keyLogEntryHash } from '../crypto/keyLogHash';

export interface KeyLogEntry {
  id: number;
  user_id: string;
  public_key: string;
  /** Ed25519 imza anahtarı (gönderen atfı) — v15 sonrası kayıtlarda var */
  sign_public_key: string | null;
  prev_hash: string;
  entry_hash: string;
  created_at: number;
}
export interface KeyLogHead {
  id: number;
  entry_hash: string;
  tree_size?: number;
  root?: string;
}

export const GENESIS_HASH = '0'.repeat(64);
const STORAGE_KEY = 'pgv.keylog.head';
const PAGE_LIMIT = 500;

/** sunucuyla aynı formül: sha256(prev_hash || '\x00' || user_id || '\x00' || public_key)
 *  — imza anahtarı varsa sonuna '\x00' ‖ sign_public eklenir */
export async function entryHash(
  prevHash: string,
  userId: string,
  publicKey: string,
  signPublicKey?: string | null,
): Promise<string> {
  return keyLogEntryHash(prevHash, userId, publicKey, signPublicKey);
}

export async function fetchKeyLogPage(
  after: number,
): Promise<{ entries: KeyLogEntry[]; head: KeyLogHead | null }> {
  return api(`/keys/log?after=${after}&limit=${PAGE_LIMIT}`);
}

async function fetchMerkleHead(): Promise<{ tree_size: number; root: string } | null> {
  try {
    const head = await api<{ tree_size?: number; root?: string }>('/keys/log/head');
    const treeSize = head.tree_size;
    const root = head.root;
    if (typeof treeSize !== 'number' || !Number.isInteger(treeSize) || typeof root !== 'string') return null;
    return { tree_size: treeSize, root };
  } catch { return null; }
}

/** defterin tamamı — after=0'dan sayfa sayfa sonuna kadar */
export async function fetchFullLog(): Promise<{ entries: KeyLogEntry[]; head: KeyLogHead | null }> {
  const entries: KeyLogEntry[] = [];
  let head: KeyLogHead | null = null;
  let after = 0;
  for (;;) {
    const page = await fetchKeyLogPage(after);
    head = page.head;
    if (page.entries.length === 0) break;
    entries.push(...page.entries);
    // kötü sunucu `after`'ı yok sayıp aynı sayfayı döndürürse döngüye girmesin
    if (page.entries[0]!.id <= after) break;
    if (page.entries.length < PAGE_LIMIT) break;
    after = page.entries[page.entries.length - 1]!.id;
  }
  return { entries, head };
}

export type VerifyResult =
  | { ok: true; head: KeyLogHead | null }
  | { ok: false; error: string; staleStored?: boolean };

/**
 * Zincir doğrulaması: her entry'ın hash'i yeniden hesaplanır, prev_hash
 * kopmaz, id'ler 1'er artar (tam defter 1'den başlar), bilinen son head ile
 * çelişki yok — aynı id'de farklı hash yeniden yazımdır.
 */
export async function verifyChain(
  entries: KeyLogEntry[],
  lastKnown: KeyLogHead | null,
): Promise<VerifyResult> {
  let prevHash = GENESIS_HASH;
  let prevId = 0;
  let head: KeyLogHead | null = null;
  for (const e of entries) {
    if (e.id !== prevId + 1) return { ok: false, error: 'anahtar defteri kayıt numaraları kopuk — atlama var' };
    if (e.prev_hash !== prevHash) return { ok: false, error: 'anahtar defteri zinciri kopuk' };
    if ((await entryHash(e.prev_hash, e.user_id, e.public_key, e.sign_public_key)) !== e.entry_hash) {
      return { ok: false, error: "anahtar defteri kaydının hash'i doğrulanamıyor" };
    }
    prevHash = e.entry_hash;
    prevId = e.id;
    head = { id: e.id, entry_hash: e.entry_hash };
  }
  if (lastKnown && lastKnown.id > 0) {
    if (head && lastKnown.id > head.id) {
      return { ok: false, error: 'anahtar defteri bilinen son kayıttan geride — geri alınmış olabilir' };
    }
    const at = entries.find((e) => e.id === lastKnown.id);
    if (at && at.entry_hash !== lastKnown.entry_hash) {
      // zincir kendi içinde tutarlı (hash'ler + prev_hash doğrulandı); stored
      // durum checkpoint-öncesi dönemden kalma olabilir. syncKeyLog bunu CI
      // imzalı checkpoint ile çözer — checkpoint geçerliyse yeniden
      // hizalanır, değilse uyarı KALIR.
      return { ok: false, error: 'anahtar defteri bilinen head ile çelişiyor — yeniden yazılmış olabilir', staleStored: true };
    }
  }
  return { ok: true, head };
}

export type OwnEntryStatus = 'match' | 'mismatch' | 'missing';

/** log'da kendi satırımız: en son bizim user_id'li entry (key değişimi
 *  desteklenirse en güncel olanı) eldeki key ile aynı mı? */
export function checkOwnEntry(
  entries: KeyLogEntry[],
  userId: string,
  publicKeyB64: string,
  signPublicKeyB64?: string | null,
): OwnEntryStatus {
  const own = entries.filter((e) => e.user_id === userId);
  if (!own.length) return 'missing';
  // rows from before signing keys existed carry null; that is history, not an attack
  if (own.some((e) => !knownIdentity(publicKeyB64,e) && (e.public_key !== publicKeyB64 || (signPublicKeyB64 && e.sign_public_key && e.sign_public_key !== signPublicKeyB64)))) return 'mismatch';
  return 'match';
}

/** damga — head entry_hash'inin ilk 16 hex'i, 4'lü gruplu (bant dışı karşılaştırma için) */
export function headFingerprint(head: KeyLogHead): string {
  return head.entry_hash.slice(0, 16).replace(/(.{4})(?=.)/g, '$1 ');
}

/** Bant dışı denetim noktası: CI günlük checkpoints branch'ine yazar (keylog-checkpoint.yml),
 *  istemci açılışta karşılaştırır. Geri dönüş null = kanal yok (offline /
 *  erişilemedi) — sessiz atlanır, mevcut zincir doğrulaması aynen sürer. */
const CHECKPOINT_URL = 'https://raw.githubusercontent.com/yucOx/postacim/checkpoints/keylog-checkpoint.json';

export interface CheckpointFile {
  head: { id: number; entry_hash: string } | null;
  count: number;
  checked_at: number;
  tree_size?: number;
  root?: string;
  timestamp?: number;
  server?: string;
  ci_signature?: string;
}

/** independent=false: checkpoint unreachable or stale, so no out-of-band proof (not an alarm) */
export type CheckpointResult = { ok: true; independent: boolean } | { ok: false; warning: string };

export async function verifyAgainstCheckpoint(entries: KeyLogEntry[]): Promise<CheckpointResult> {
  let cp: CheckpointFile;
  try {
    const r = await fetch(`${CHECKPOINT_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) return { ok: true, independent: false };
    cp = (await r.json()) as CheckpointFile;
  } catch {
    return { ok: true, independent: false };
  }
  if (!cp || !cp.head || typeof cp.count !== 'number' || cp.count <= 0 || !Number.isInteger(cp.tree_size) || typeof cp.root !== 'string' || typeof cp.timestamp !== 'number' || typeof cp.server !== 'string' || typeof cp.ci_signature !== 'string' || !await verifyCheckpointSignature(cp as Required<Pick<CheckpointFile, 'tree_size' | 'root' | 'timestamp' | 'server' | 'ci_signature'>>) ) return { ok: false, warning: 'imzalı anahtar defteri checkpoint doğrulanamadı' };
  // istemci checkpoint'ten az satır görüyorsa sunucu satır gizliyor olabilir;
  // (fetchFullLog sona kadar çeker — meşru 'geride kalma' durumu yok)
  if (entries.length < cp.count) {
    return {
      ok: false,
      warning: 'anahtar defteri bant dışı denetim noktasından geride — sunucu kayıt gizliyor olabilir',
    };
  }
  const at = entries[cp.count - 1];
  if (!at || at.entry_hash !== cp.head.entry_hash) {
    return {
      ok: false,
      warning: 'anahtar defteri bant dışı denetim noktasıyla çelişiyor — sunucu size başka bir defter gösteriyor olabilir',
    };
  }
  return { ok: true, independent: Date.now() - cp.timestamp! <= CHECKPOINT_MAX_AGE_MS };
}

export function loadHead(): KeyLogHead | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as KeyLogHead) : null;
  } catch {
    return null; // bozuk JSON / kapalı storage — 'hiç bilinmiyor' gibi davran
  }
}

export function saveHead(head: KeyLogHead): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(head));
  } catch {
    // private mode / kota — bu oturumda kalıcılık yok, doğrulama yine çalışır
  }
}

export type SyncResult =
  | { ok: true; head: KeyLogHead; independent: boolean }
  | {
      ok: false;
      warning: string;
      /** yalnız kendi kaydımız uyuşmuyorsa: zinciri doğrulanmış defter — ikinci kez indirilmez */
      verified?: { entries: KeyLogEntry[]; head: KeyLogHead; independent: boolean };
    };

/**
 * Boot akışı: defterin tamamını çek, doğrula, head'i sakla, kendi kaydını
 * kontrol et. Ağ/sunucu hatası fırlar — güvenlik çelişkisi değildir, çağıran
 * sessizce geçer. Çelişkide uyarı döner; head yalnız doğrulanmışsa saklanır.
 */
export async function syncKeyLog(opts: {
  myUserId: string;
  myPublicKeyB64: string;
  mySignPublicKeyB64?: string | null;
}): Promise<SyncResult> {
  const stored = loadHead();
  // head first, then the log cut to that size: a registration in between is not a fork
  const merkleHead = await fetchMerkleHead();
  if (!merkleHead) throw new Error('merkle head alınamadı');
  const entries = (await fetchFullLog()).entries.slice(0, merkleHead.tree_size);
  const tip = entries.at(-1);
  const serverHead = tip ? { id: tip.id, entry_hash: tip.entry_hash } : null;
  if (merkleHead.tree_size !== entries.length || await merkleRoot(entries.map((entry) => entry.entry_hash)) !== merkleHead.root) {
    return { ok: false, warning: 'anahtar defteri Merkle root zincirle uyuşmuyor' };
  }
  let v = await verifyChain(entries, stored);
  if (v.ok === false && v.staleStored) {
    // stored lastKnown güncel zincirle uyuşmuyor; zincir yapıs olarak sağlam.
    // Bant dışı CI checkpoint'i bu zinciri doğruluyorsa stored durum eski
    // dönemdendir (checkpoint sisteminin öncesi) → yeniden hizala; uyarıyı
    // yalnız checkpoint kanıtı yokken bas.
    const era = await verifyAgainstCheckpoint(entries);
    if (era && era.ok) {
      v = await verifyChain(entries, null);
    }
  }
  if (!v.ok) return { ok: false, warning: v.error };
  // bant dışı checkpoint (repo'ya CI'nin yazdığı defter ucu) — view-splitting
  // kanıtı: kanal yoksa (offline) sessiz atlanır
  const cp = await verifyAgainstCheckpoint(entries);
  if (!cp.ok) return { ok: false, warning: cp.warning };
  // doğrulanmış zincirdeki imza anahtarları gönderen doğrulamasına beslenir —
  // yalnız zincir bütünlüğü kanıtlanmış kayıtlar güven kaynağıdır
  ingestSignKeys(entries);
  // doğrulanan zincirin ucu ile sunucunun beyan ettiği head aynı olmalı
  const chainHead = v.head;
  if (
    (chainHead === null) !== (serverHead === null) ||
    (chainHead && serverHead && (chainHead.id !== serverHead.id || chainHead.entry_hash !== serverHead.entry_hash))
  ) {
    return { ok: false, warning: "sunucunun bildirdiği defter ucu zincirle uyuşmuyor" };
  }
  const checkpoint = await fetchCheckpoint();
  const merkleCheck = await verifyHead(merkleHead, checkpoint);
  if (!merkleCheck.ok) return merkleCheck;
  // boş defter + 'match' aynı anda imkânsız (kendi kaydımız bir satırdır);
  // buraya boş defter düşerse own kontrolü zaten 'missing' ile uyarı verir —
  // kalan daraltma TypeScript için
  if (!serverHead) return { ok: false, warning: 'anahtar defteri boş görünüyor' };
  saveHead(serverHead);
  const own = checkOwnEntry(entries, opts.myUserId, opts.myPublicKeyB64, opts.mySignPublicKeyB64);
  if (own === 'mismatch') {
    return {
      ok: false,
      warning: 'sunucu kimliğinizi başka bir anahtarla yayınlıyor',
      verified: { entries, head: serverHead, independent: cp.independent },
    };
  }
  if (own === 'missing') {
    return { ok: false, warning: 'anahtar defterinde sizin kaydınız yok — sunucu kaydınızı gizliyor olabilir' };
  }
  return { ok: true, head: serverHead, independent: cp.independent };
}
