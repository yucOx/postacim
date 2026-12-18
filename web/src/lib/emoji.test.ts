// emoji havuzu — yapı, benzersizlik ve boyut sözleşmesi + son kullanılanlar
// (localStorage sahte uygulama: keypins testinin deseni).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EMOJI_CATEGORIES, pushRecent, recentEmojis } from './emoji';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});

beforeEach(() => {
  store.clear();
});

describe('EMOJI_CATEGORIES', () => {
  it('tam 8 kategori, bilinen id sırasıyla', () => {
    expect(EMOJI_CATEGORIES.map((c) => c.id)).toEqual([
      'smiles', 'people', 'nature', 'food', 'activity', 'travel', 'objects', 'symbols',
    ]);
  });

  it('her kategori dolu (>= 20 emoji)', () => {
    for (const c of EMOJI_CATEGORIES) expect(c.emojis.length).toBeGreaterThanOrEqual(20);
  });

  it('havuz genelinde hiçbir emoji tekrarlanmaz', () => {
    const all = EMOJI_CATEGORIES.flatMap((c) => c.emojis);
    expect(new Set(all).size).toBe(all.length);
  });

  it('toplam boyut makul aralıkta (400–600)', () => {
    const total = EMOJI_CATEGORIES.reduce((n, c) => n + c.emojis.length, 0);
    expect(total).toBeGreaterThanOrEqual(400);
    expect(total).toBeLessThanOrEqual(600);
  });

  it('girdiler tekil emoji — boşluk/kirli dizge yok', () => {
    for (const c of EMOJI_CATEGORIES) {
      for (const e of c.emojis) {
        expect(e).toBe(e.trim());
        expect(e.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('recentEmojis / pushRecent', () => {
  it('boşlukta boş döner', () => {
    expect(recentEmojis()).toEqual([]);
  });

  it('eklenen en başa düşer, tekilleşir, 24 sınırında kesilir', () => {
    pushRecent('😀');
    pushRecent('😂');
    pushRecent('😀'); // tekrar → başa taşınır, çoğalmaz
    expect(recentEmojis()).toEqual(['😀', '😂']);

    for (let i = 0; i < 30; i++) pushRecent(`e${i}`);
    const list = recentEmojis();
    expect(list).toHaveLength(24);
    expect(list[0]).toBe('e29'); // en son eklenen başta
  });
});
