// aramadaki uzak sesin yönlendirilmesi — saf kurallar. Uzak sesi TEK oynatıcı
// çalar (Shell'deki GlobalCallAudio); CallStage yalnız bu kuralların sonucunu
// üretir. Aynı track'i iki oynatıcı çalınca yayın ses düğmesi yalnız birini
// kısıyordu, diğeri ana seviyede çalmaya devam ediyordu.

/** dinlenen yayınların kimlikleri. Discord kuralı: aynı anda en fazla bir
 *  yayın dinlenir — ayrı yayın penceresi açıksa penceredeki, yoksa
 *  spotlight'taki (izlenen) yayın; hiçbiri yoksa sessiz. */
export function audibleShareIds(streamWindowId: string | null, watchedScreenId: string | null): string[] {
  const id = streamWindowId ?? watchedScreenId;
  return id ? [id] : [];
}

/** yayın sesi gain'i 0..1: ana seviye × yayın kaydırıcısı. Sağırlaştırma ya
 *  da yayın sessize alma kazanırsa 0 — gain çarpımı ikisini de geçersiz kılmaz. */
export function shareGain(opts: { deafened: boolean; muted: boolean; master: number; level: number }): number {
  if (opts.deafened || opts.muted) return 0;
  return Math.max(0, Math.min(1, opts.master * opts.level));
}
