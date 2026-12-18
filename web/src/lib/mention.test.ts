// @-algılama — detectMention sözleşmesi: imleç @kelimenin içindeyse isabet,
// e-posta/çift-@/bağlamsız durumda null.
import { describe, expect, it } from 'vitest';
import { detectMention } from './mention';

describe('detectMention', () => {
  it('kelime sonunda imleç — sorgu ve aralık doğru', () => {
    // 'selam @yuc' — imleç dizge sonunda (10)
    expect(detectMention('selam @yuc', 10)).toEqual({ query: 'yuc', start: 6, end: 10 });
  });

  it('kelimenin ortasında imleç de tetikler — aralık kelimenin tamamını kapsar', () => {
    // seçim @kelimenin tamamını değiştireceği için end imleçten ileri uzanır
    expect(detectMention('merhaba @yuc nerde', 10)).toEqual({ query: 'yuc', start: 8, end: 12 });
  });

  it('çıplak @ tüm listeyi açar (boş sorgu)', () => {
    expect(detectMention('selam @', 7)).toEqual({ query: '', start: 6, end: 7 });
  });

  it('e-posta kalıbı tetiklemez — kelime @ ile başlamıyor', () => {
    expect(detectMention('a@b', 3)).toBeNull();
    expect(detectMention('posta@postacim.app', 18)).toBeNull();
  });

  it('@öncesinde boşluk şart değil — metin başındaki @ de geçerli', () => {
    expect(detectMention('@yuc', 4)).toEqual({ query: 'yuc', start: 0, end: 4 });
  });

  it('@@çift önek tetiklemez', () => {
    expect(detectMention('@@yuc', 5)).toBeNull();
  });

  it('@kelimeden sonraki boşlukta imleç — kelime bitti, öneri yok', () => {
    expect(detectMention('selam @yuc ', 11)).toBeNull();
    expect(detectMention('selam @yuc nasilsin', 11)).toBeNull();
  });

  it('@ yoksa hiçbir konumda tetiklemez', () => {
    expect(detectMention('selam millet', 12)).toBeNull();
    expect(detectMention('', 0)).toBeNull();
  });

  it('nick karakter kümesi dışındaki karakter kelimeyi keser', () => {
    // '@y' + 'ü' (ASCII dışı) — imleç ü'den sonraysa kelime boş, öneri yok
    expect(detectMention('@yüc', 4)).toBeNull();
    // imleç hâlâ '@y' içindeyse sorgu 'y' ile sürer
    expect(detectMention('@yüc', 2)).toEqual({ query: 'y', start: 0, end: 2 });
  });

  it('büyük-küçük harf sorguya aynen girer (filtreleme karşılaştırmada küçükültür)', () => {
    expect(detectMention('@YUC', 4)).toEqual({ query: 'YUC', start: 0, end: 4 });
  });
});
