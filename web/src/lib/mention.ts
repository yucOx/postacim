// @-otomatik tamamlama algılama — Composer'daki textarea akışından bağımsız
// saf fonksiyon: değerin ve imlecin konumundan anda bulunulan @kelime çıkar.
// Kelime karakter kümesi sunucudaki NICK_REGEX ile uyumlu ASCII
// (a-z A-Z 0-9 _ . -); '@' de kelimeye dahil sayılır ki "a@b" gibi
// e-posta kalıplarında yanlış tetiklenme olmasın.

export interface MentionHit {
  /** '@' işaretiyle birlikte kelimenin başlangıç indeksi */
  start: number;
  /** kelimenin bitişi (dahil değil) — seçimde [start, end) aralığı değişir */
  end: number;
  /** '@' sonrası yazılan sorgu; çıplak '@''ta boş kalır (tüm liste açılır) */
  query: string;
}

const WORD = /[A-Za-z0-9_.\-@]/;

/** İmleç bir @kelimenin içindeyse isabet döner: kelime '@' ile başlıyorsa ve
 *  içinde başka '@' yoksa (@@x gibi) öneri açılır; aksi hâlde null. */
export function detectMention(value: string, caret: number): MentionHit | null {
  let start = caret;
  while (start > 0 && WORD.test(value[start - 1]!)) start--;
  let end = caret;
  while (end < value.length && WORD.test(value[end]!)) end++;
  const word = value.slice(start, end);
  if (!word.startsWith('@')) return null;
  const query = word.slice(1);
  if (query.includes('@')) return null;
  return { query, start, end };
}
