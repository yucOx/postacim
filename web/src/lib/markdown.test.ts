// Markdown gövde renderer — blok/satır içi sözdizimi + XSS güvenliği.
// React element'leri düz nesne olarak denetlenir (renderer bağımlılığı yok).
import { describe, expect, it } from 'vitest';
import { isValidElement, type ReactNode } from 'react';
import { renderMarkdown } from './markdown';

interface El {
  type: unknown;
  props: { className?: string; href?: string; rel?: string; dangerouslySetInnerHTML?: unknown; children?: unknown };
}

// element ağacını düz listeye indir
function els(node: unknown, out: El[] = []): El[] {
  if (Array.isArray(node)) {
    node.forEach((n) => els(n, out));
    return out;
  }
  if (!isValidElement(node)) return out;
  const e = node as unknown as El;
  out.push(e);
  return els(e.props.children, out);
}

// tüm string çocukları sırada birleştir
function texts(node: unknown): string {
  let s = '';
  const dig = (n: unknown): void => {
    if (Array.isArray(n)) {
      n.forEach(dig);
      return;
    }
    if (typeof n === 'string' || typeof n === 'number') {
      s += n;
      return;
    }
    if (isValidElement(n)) dig((n as unknown as El).props.children);
  };
  dig(node);
  return s;
}

const typesOf = (root: ReactNode): string[] => els(root).map((e) => String(e.type));

describe('renderMarkdown — sözdizimi', () => {
  it('düz metin tek paragraf, satır sonları korunur', () => {
    const b = renderMarkdown('merhaba\ndünya');
    expect(b).toHaveLength(1);
    const p = els(b)[0]!;
    expect(p.type).toBe('p');
    expect(p.props.className).toContain('whitespace-pre-wrap');
    expect(texts(b)).toBe('merhaba\ndünya');
  });

  it('**kalın**, *eğik*, ~~üstü çizili~~ ve iç içe geçiş', () => {
    const b = renderMarkdown('**a *b* c** ~~eski~~');
    expect(typesOf(b)).toEqual(expect.arrayContaining(['strong', 'em', 's']));
    expect(texts(b)).toBe('a b c eski');
  });

  it('satır içi kod — font-mono sınıfı, içerik parse edilmez', () => {
    const b = renderMarkdown('önce `x **y**` sonra');
    const code = els(b).find((e) => e.type === 'code')!;
    expect(code.props.className).toContain('font-mono');
    expect(texts(b)).toBe('önce x **y** sonra');
    expect(typesOf(b)).not.toContain('strong');
  });

  it('kod bloğu — dil etiketi plate + pre, taşma sınırı', () => {
    const b = renderMarkdown('```ts\nconst a = 1;\n```');
    const all = els(b);
    const box = all.find((e) => e.props.className?.includes('bg-night-950'))!;
    expect(box).toBeDefined();
    const plate = all.find((e) => e.props.className?.includes('plate'))!;
    expect(texts([plate])).toBe('ts');
    const pre = all.find((e) => e.type === 'pre')!;
    expect(pre.props.className).toContain('max-h-96');
    expect(texts(b)).toBe('ts' + 'const a = 1;');
  });

  it('dilsiz kod bloğu — plate yok', () => {
    const b = renderMarkdown('```\nx\n```');
    expect(els(b).some((e) => e.props.className?.includes('plate'))).toBe(false);
    expect(texts(b)).toBe('x');
  });

  it('alıntı — sol brass çizgi, satırlar tek blokta', () => {
    const b = renderMarkdown('> a\n> **b**');
    const q = els(b).find((e) => e.type === 'blockquote')!;
    expect(q.props.className).toContain('border-brass-500');
    expect(typesOf(b)).toContain('strong');
    expect(texts(b)).toBe('a\nb');
  });

  it('madde listesi — ul/li', () => {
    const b = renderMarkdown('- bir\n- **iki**');
    const ul = els(b).find((e) => e.type === 'ul')!;
    const items = els(ul.props.children).filter((e) => e.type === 'li');
    expect(items).toHaveLength(2);
    expect(texts(b)).toBe('biriki');
  });

  it('[metin](url) ve çıplak URL aynı bağlantı yolundan geçer', () => {
    const md = renderMarkdown('[sayfa](https://e.com/x) bak');
    const bare = renderMarkdown('bak https://e.com/y');
    const a1 = els(md).find((e) => e.type === 'a')!;
    const a2 = els(bare).find((e) => e.type === 'a')!;
    expect(a1.props.href).toBe('https://e.com/x');
    expect(texts([a1])).toBe('sayfa');
    expect(a2.props.href).toBe('https://e.com/y');
    // tek yol: aynı sınıf, aynı rel
    expect(a1.props.className).toBe(a2.props.className);
    expect(a1.props.rel).toContain('noopener');
  });
});

describe('renderMarkdown — XSS güvenliği', () => {
  it('<script>/<img onerror> JSX düğümlerinde metin olarak kalır, innerHTML yok', () => {
    for (const payload of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>']) {
      const b = renderMarkdown(payload);
      const all = els(b);
      expect(typesOf(b)).toEqual(['p']); // yalnız paragraf, yabancı element yok
      expect(all.some((e) => e.props.dangerouslySetInnerHTML !== undefined)).toBe(false);
      expect(texts(b)).toBe(payload);
    }
  });

  it('javascript: URL bağlantıya dönüşmez', () => {
    const b = renderMarkdown('[tıkla](javascript:alert(1))');
    expect(typesOf(b)).not.toContain('a');
    expect(texts(b)).toContain('javascript:alert(1)');
  });
});

describe('renderMarkdown — tolerans', () => {
  it('eksik sözdizimi düz geçer', () => {
    for (const [src, tag] of [
      ['**kalın', 'strong'],
      ['*eğik', 'em'],
      ['`kod', 'code'],
      ['~~eski', 's'],
    ] as const) {
      const b = renderMarkdown(src);
      expect(typesOf(b)).not.toContain(tag);
      expect(texts(b)).toBe(src);
    }
  });

  it('kapanmamış çit düz metin olarak kalır', () => {
    const b = renderMarkdown('```ts\nkod');
    expect(typesOf(b)).not.toContain('pre');
    expect(texts(b)).toContain('```ts');
  });

  it('boş gövde → blok yok', () => {
    expect(renderMarkdown('')).toHaveLength(0);
    expect(renderMarkdown('  \n \n')).toHaveLength(0);
  });
});

describe('renderMarkdown — plain işleyici', () => {
  it("URL olmayan kısımlara uygulanır, URL'ler anchor kalır", () => {
    const b = renderMarkdown('selam https://e.com dünya', { plain: (t) => `[${t}]` });
    const all = els(b);
    expect(all.filter((e) => e.type === 'a')).toHaveLength(1);
    expect(texts(b)).toBe('[selam ]https://e.com[ dünya]');
  });
});
