// Bağımlılıksız minimal markdown → React düğümleri (Discord hissi).
// dangerouslySetInnerHTML yok: tüm içerik React çocukları olarak basılır
// (XSS-safe), href yalnız http(s) — javascript: URL'leri metin olarak kalır.
// Eksik sözdizimi hata vermez, düz metin olarak akar.
import { createElement, type MouseEvent, type ReactNode } from 'react';

export interface MarkdownOpts {
  /** sıradan metin parçaları için işleyici (mention pill'i gibi) — URL'ler hariç */
  plain?: (text: string) => ReactNode;
}

// URL ayırıcı — MessageRow'dan tek yol olarak taşındı; çıplak URL ve
// [metin](url) aynı anchor kurucudan geçer (çakışma yok)
const URL_SPLIT_RE = /(https?:\/\/[^\s<>"]+)/;
const IS_URL_RE = /^https?:\/\//i;
const FENCE_OPEN_RE = /^\s*```([A-Za-z0-9+#.-]*)\s*$/;
const FENCE_CLOSE_RE = /^\s*```\s*$/;
const QUOTE_RE = /^\s*>\s?/;
const BULLET_RE = /^\s*-\s+/;
const MD_LINK_RE = /^\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/;

const LINK_CLS =
  'break-words text-link underline decoration-link/40 underline-offset-2 transition-colors hover:text-link-hover hover:decoration-link-hover';
const CODE_CLS = 'font-mono text-[13px] rounded border border-night-700 bg-night-800 px-1';

function anchor(href: string, children: ReactNode[], key: number): ReactNode {
  return createElement(
    'a',
    {
      key,
      href,
      target: '_blank',
      rel: 'noopener noreferrer nofollow',
      onClick: (e: MouseEvent) => e.stopPropagation(),
      className: LINK_CLS,
    },
    ...children,
  );
}

// satır içi ayrıştırıcı — öncelik: `kod` > [link](url) > **kalın** > ~~çizili~~ > *eğik*
// kapanış yoksa/boşsa/kenar boşlukluysa işaret düz metin olarak akar
function parseInline(text: string, opts: MarkdownOpts): ReactNode[] {
  const out: ReactNode[] = [];
  const plain = opts.plain;
  let buf = '';
  // birikmiş düz metin: URL'ler anchor, gerisi plain işleyicisi
  const flush = (): void => {
    if (!buf) return;
    for (const part of buf.split(URL_SPLIT_RE)) {
      if (!part) continue;
      if (IS_URL_RE.test(part)) out.push(anchor(part, [part], out.length));
      else if (plain) out.push(createElement('span', { key: out.length }, plain(part)));
      else out.push(part);
    }
    buf = '';
  };

  let i = 0;
  while (i < text.length) {
    // `satır içi kod` — içerik parse edilmez, newline içermez
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1 && !text.slice(i + 1, end).includes('\n')) {
        flush();
        out.push(createElement('code', { key: out.length, className: CODE_CLS }, text.slice(i + 1, end)));
        i = end + 1;
        continue;
      }
    }
    // [metin](https://url) — yalnız http(s)
    if (text[i] === '[') {
      const m = MD_LINK_RE.exec(text.slice(i));
      if (m) {
        flush();
        out.push(anchor(m[2]!, parseInline(m[1]!, opts), out.length));
        i += m[0].length;
        continue;
      }
    }
    // **kalın** / ~~üstü çizili~~ — kenarları boşluk olmayan boş olmayan içerik
    let hit = false;
    for (const [tok, tag] of [
      ['**', 'strong'],
      ['~~', 's'],
    ] as const) {
      if (!text.startsWith(tok, i)) continue;
      const close = text.indexOf(tok, i + 2);
      const inner = close === -1 ? '' : text.slice(i + 2, close);
      if (inner && !/\s/.test(inner[0]!) && !/\s/.test(inner.at(-1)!)) {
        flush();
        out.push(createElement(tag, { key: out.length }, ...parseInline(inner, opts)));
        i = close + 2;
        hit = true;
        break;
      }
    }
    if (hit) continue;
    // *eğik* — tek yıldız (çift yıldız yukarıda denendi)
    if (text[i] === '*' && text[i + 1] !== '*') {
      const close = text.indexOf('*', i + 1);
      const inner = close === -1 ? '' : text.slice(i + 1, close);
      if (inner && !/\s/.test(inner[0]!) && !/\s/.test(inner.at(-1)!)) {
        flush();
        out.push(createElement('em', { key: out.length }, ...parseInline(inner, opts)));
        i = close + 1;
        continue;
      }
    }
    buf += text[i]!;
    i++;
  }
  flush();
  return out;
}

// kod bloğu — dil etiketi plate + uzun blok taşma sınırı (max-h-96)
function codeBlock(code: string, lang: string, key: number): ReactNode {
  const kids: ReactNode[] = [];
  if (lang) kids.push(createElement('div', { key: 'lang', className: 'plate border-b border-night-700 px-3 pb-1 pt-2' }, lang));
  kids.push(createElement('pre', { key: 'code', className: 'max-h-96 overflow-auto p-3 font-mono text-xs leading-relaxed text-paper-200' }, code));
  return createElement('div', { key, className: 'overflow-hidden rounded-md border border-night-700 bg-night-950' }, ...kids);
}

// gövde → blok dizisi: kod bloğu, alıntı, liste, paragraf.
// Paragraf satır sonları whitespace-pre-wrap ile aynen korunur (eski görünüm).
export function renderMarkdown(body: string, opts: MarkdownOpts = {}): ReactNode[] {
  const lines = body.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    // ```dilli kod bloğu — kapanış yoksa düz metin akar (paragraf kolu)
    const open = FENCE_OPEN_RE.exec(line);
    if (open) {
      const end = lines.findIndex((l, j) => j > i && FENCE_CLOSE_RE.test(l));
      if (end !== -1) {
        blocks.push(codeBlock(lines.slice(i + 1, end).join('\n'), open[1] ?? '', blocks.length));
        i = end + 1;
        continue;
      }
    }
    // > alıntı — ardışık satırlar tek blokta, sol brass çizgi
    if (QUOTE_RE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i]!)) {
        quoted.push(lines[i]!.replace(QUOTE_RE, ''));
        i++;
      }
      blocks.push(
        createElement(
          'blockquote',
          { key: blocks.length, className: 'whitespace-pre-wrap break-words border-l-2 border-brass-500 pl-3' },
          ...parseInline(quoted.join('\n'), opts),
        ),
      );
      continue;
    }
    // - madde listesi — ardışık satırlar tek <ul>
    if (BULLET_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && BULLET_RE.test(lines[i]!)) {
        items.push(lines[i]!.replace(BULLET_RE, ''));
        i++;
      }
      blocks.push(
        createElement(
          'ul',
          { key: blocks.length, className: 'list-disc break-words pl-5' },
          ...items.map((it, k) => createElement('li', { key: k }, ...parseInline(it, opts))),
        ),
      );
      continue;
    }
    if (line.trim() === '') {
      i++;
      continue;
    }
    // paragraf — sonraki özel satıya (boş/alıntı/madde/kapalı çit) kadar topla
    const para: string[] = [];
    while (i < lines.length) {
      const l = lines[i]!;
      if (l.trim() === '' || QUOTE_RE.test(l) || BULLET_RE.test(l)) break;
      if (FENCE_OPEN_RE.test(l) && lines.some((x, j) => j > i && FENCE_CLOSE_RE.test(x))) break;
      para.push(l);
      i++;
    }
    blocks.push(createElement('p', { key: blocks.length, className: 'whitespace-pre-wrap break-words' }, ...parseInline(para.join('\n'), opts)));
  }
  return blocks;
}
