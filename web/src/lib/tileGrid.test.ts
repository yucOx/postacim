// odaksız düzen ızgarası: döşemeler alanı dolduracak biçimde, 16:9 kalarak
// en büyük olur. Önceden 3 kişi tek sıra minik kutulardı (292×166) ve geniş
// ekranda ekranın çoğu boş kalıyordu.
import { describe, expect, it } from 'vitest';
import { GRID_GAP, tileGrid } from './tileGrid';

const A = 16 / 9;

/** dizilim alana sığıyor mu (genişlik/yükseklik aşmıyor, döşemeler 16:9) */
function expectFits(n: number, w: number, h: number): void {
  const g = tileGrid(n, A, w, h);
  const rows = Math.ceil(n / g.cols);
  expect(g.tileW * g.cols + GRID_GAP * (g.cols - 1)).toBeLessThanOrEqual(w + 0.5);
  expect(g.tileH * rows + GRID_GAP * (rows - 1)).toBeLessThanOrEqual(h + 0.5);
  expect(Math.round((g.tileW / g.tileH) * 100) / 100).toBeCloseTo(A, 1);
}

describe('tileGrid', () => {
  it('tek kişi: alanı kaplayan en büyük 16:9', () => {
    const g = tileGrid(1, A, 900, 623);
    expect(g.cols).toBe(1);
    expect(g.tileW).toBe(900);
    expect(g.tileH).toBe(506);
  });

  it('üç kişi: üç minik sütun yerine 2×2 — döşeme çok daha büyük', () => {
    const g = tileGrid(3, A, 900, 623);
    expect(g.cols).toBe(2);
    expect(g.tileW).toBe(444); // eski tek sıra dizilimde 292'ydi
    expect(g.tileH).toBe(249);
  });

  it('iki kişi geniş sahnede yan yana kalır (alışılmış dizilim, zaten en büyük)', () => {
    expect(tileGrid(2, A, 1136, 623).cols).toBe(2); // DM araması, sohbet kapalı
    expect(tileGrid(2, A, 1000, 623).cols).toBe(2);
    expect(tileGrid(2, A, 820, 490).cols).toBe(2); // alt alta yalnız %10 büyük → yan yana
  });

  it('iki kişi orta genişlikte alt alta — yan yana üst/alt bantlar boş kalıyordu', () => {
    const g = tileGrid(2, A, 900, 623); // ses odası görünümü
    expect(g.cols).toBe(1);
    expect(g.tileW).toBe(543); // yan yana olsaydı 444
    expect(g.tileH).toBe(305);
  });

  it('iki kişi dar alanda alt alta — yan yana belirgin daha küçük kalırdı', () => {
    const narrow = tileGrid(2, A, 580, 623);
    expect(narrow.cols).toBe(1); // 1 sütun = alt alta
    expect(narrow.tileW).toBe(543); // yüksekliğe bağlı; yan yana olsaydı 284
    expect(tileGrid(2, A, 354, 500).cols).toBe(1); // telefon
  });

  it('altı kişi: 3×2 yerine 2×3 (döşeme alanı büyük olan)', () => {
    expect(tileGrid(6, A, 900, 623).cols).toBe(2);
    expect(tileGrid(6, A, 1600, 800).cols).toBe(3);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 12, 20, 50].flatMap((n) => [[n, 900, 623], [n, 354, 500], [n, 1300, 800]] as [number, number, number][]))(
    '%i kişi %ix%i alana sığar',
    (n, w, h) => expectFits(n, w, h),
  );

  it('alan henüz ölçülmediyse döşeme 0 (ilk karede ölçülür)', () => {
    expect(tileGrid(3, A, 0, 0)).toEqual({ cols: 3, tileW: 0, tileH: 0 });
  });
});
