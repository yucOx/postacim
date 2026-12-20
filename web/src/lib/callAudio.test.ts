// uzak ses yönlendirme kuralları — yayın sesi yalnız izlenen yayına, yalnız
// kaydırıcınca çıkar. Eski hata: izlenmeyen yayın da ayrı bir oynatıcıdan ana
// seviyede çalıyordu (izlemeyi bırak → ses sürüyor, sessize al → ses sürüyor).
import { describe, expect, it } from 'vitest';
import { audibleShareIds, shareGain } from './callAudio';

describe('audibleShareIds', () => {
  it('hiçbir şey izlenmiyorsa yayın sesi yok', () => {
    expect(audibleShareIds(null, null)).toEqual([]);
  });

  it('spotlight’taki yayın dinlenir', () => {
    expect(audibleShareIds(null, 'ali')).toEqual(['ali']);
  });

  it('ayrı yayın penceresi açıkken penceredeki yayın dinlenir (spotlight’taki değil)', () => {
    expect(audibleShareIds('veli', 'ali')).toEqual(['veli']);
  });
});

describe('shareGain', () => {
  it('ana seviye × yayın kaydırıcısı', () => {
    expect(shareGain({ deafened: false, muted: false, master: 0.8, level: 0.5 })).toBeCloseTo(0.4);
  });

  it('yayın sessize alınmışsa 0 — kaydırıcı ve ana seviye ne olursa olsun', () => {
    expect(shareGain({ deafened: false, muted: true, master: 1, level: 1 })).toBe(0);
  });

  it('sağırlaştırmaysa 0', () => {
    expect(shareGain({ deafened: true, muted: false, master: 1, level: 1 })).toBe(0);
  });

  it('0..1 aralığına sıkışır', () => {
    expect(shareGain({ deafened: false, muted: false, master: 2, level: 3 })).toBe(1);
    expect(shareGain({ deafened: false, muted: false, master: -1, level: 1 })).toBe(0);
  });
});
