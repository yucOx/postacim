// Odaksız arama/ses odası düzeninin ızgarası: N eşit 16:9 döşemeyi eldeki
// alana olabildiğince BÜYÜK yerleştirir. Saf hesap — CallStage'teki
// useTileGrid ölçümü yapar, bunu çağırır.
//
// Her satır sayısı için sütun sayısı deneyip döşeme alanı en büyük olan
// dizilimi seçer: 3 kişi → 3 minik sütun yerine 2×2, 6 kişi → 3×2 yerine
// 2×3… Önceden dizilim sabitti (2 kişi yan yana, 3+ tek sıra minik kutular)
// ve geniş ekranda ekranın çoğu boş kalıyordu.

/** ızgara döşe aralığı (px) — hesapta ve çizimde aynı değer */
export const GRID_GAP = 12;

/** İki kişide alışılmış YAN YANA dizilim korunur; alt alta yalnız belirgin
 *  daha büyükse seçilir (en iyi alan / yan yana alan ≥ bu oran). Eşik 1.25:
 *  geniş sahnede (DM araması) yan yana zaten en büyüğü, orta genişlikte
 *  (ses odası) alt alta üst/alt bantları doldurup belirgin büyük. */
const STACK_GAIN = 1.25;

export function tileGrid(count: number, aspect: number, w: number, h: number): { cols: number; tileW: number; tileH: number } {
  const fit = (rows: number) => {
    const cols = Math.ceil(count / rows);
    // döşeme genişliği: satır genişliğine ve satır yüksekliğine (orana
    // çevrilmiş) sığanların küçüğü — döşeme hep 16:9 kalır
    const tw = Math.max(0, Math.min((w - (cols - 1) * GRID_GAP) / cols, ((h - (rows - 1) * GRID_GAP) / rows) * aspect));
    return { cols, w: tw, area: tw * tw };
  };
  let best = fit(1);
  for (let rows = 2; rows <= Math.max(count, 1); rows++) {
    const cur = fit(rows);
    if (cur.area > best.area) best = cur;
  }
  if (count === 2) {
    const side = fit(1); // 1 satır = 2 sütun
    if (side.area * STACK_GAIN >= best.area) best = side;
  }
  return { cols: best.cols, tileW: Math.floor(best.w), tileH: Math.floor(best.w / aspect) };
}
