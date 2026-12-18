import { useMemo, useState } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import { formatTime } from '../lib/format';
import { parseFileBody } from '../lib/fileshare';
import { useT } from '../i18n/I18nProvider';

export interface SearchableMessage {
  id: number;
  nick: string;
  body: string | null;
  sentAt: number;
}

/** aranabilir metin — dosya zarfı mesajlarında yalnız dosya adı:
 *  marker/JSON gürültüsü eşleşmesin, snippet ham zarf göstermesin */
const textOf = (m: SearchableMessage): string => {
  const f = parseFileBody(m.body ?? '');
  return f ? f.meta.name : (m.body ?? '');
};

/** eşleşme etrafında kısa alıntı — uzun mesajlarda bağlam korur;
 *  eşleşen bölüm ayrı döner ki lamba ile vurgulanabilsin */
function snippetParts(body: string, q: string): { pre: string; hit: string; post: string } {
  const idx = body.toLowerCase().indexOf(q);
  if (idx < 0) return { pre: body.slice(0, 90), hit: '', post: '' };
  const start = Math.max(0, idx - 28);
  const end = Math.min(body.length, idx + q.length + 48);
  return {
    pre: (start > 0 ? '…' : '') + body.slice(start, idx),
    hit: body.slice(idx, idx + q.length),
    post: body.slice(idx + q.length, end) + (end < body.length ? '…' : ''),
  };
}

/**
 * Sohbet içi arama. E2EE'de sunucu metin göremediğinden arama tamamen
 * istemcide: yalnız bu cihazda çözülmüş mesajlar taranır. "Tüm geçmişi
 * tara" sayfaları sırayla indirip çözer — sonuçlar her sayfadan sonra
 * canlı güncellenir.
 */
export default function MessageSearch({
  messages,
  hasMore,
  loadingAll,
  onLoadAll,
  onJump,
  onClose,
}: {
  messages: SearchableMessage[];
  hasMore: boolean;
  loadingAll: boolean;
  onLoadAll: () => void;
  onJump: (id: number) => void;
  onClose: () => void;
}): React.ReactNode {
  const { t } = useT();
  const [q, setQ] = useState('');

  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (needle.length === 0) return [];
    return messages
      .filter((m) => m.body !== null && textOf(m).toLowerCase().includes(needle))
      .slice(-100) // en yeni 100 eşleşme — binlerce sonuç listesi okunmaz
      .reverse(); // en yeni üstte
  }, [messages, q]);

  const scanned = messages.length;

  return (
    <div className="flex flex-col gap-2 border-b border-night-700 bg-night-900/60 px-4 py-2.5">
      <div className="flex items-center gap-2">
        <Search size={13} className="shrink-0 text-paper-500" aria-hidden />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('chat.searchPlaceholder')}
          aria-label={t('chat.searchLabel')}
          className="input !py-1 !text-xs"
        />
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded p-1 text-paper-500 transition-colors hover:bg-night-800 hover:text-paper-100"
          title={t('modal.close')}
          aria-label={t('modal.close')}
        >
          <X size={14} />
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-paper-500">
        {q.trim().length > 0 && (
          <span className="font-mono">
            {results.length > 0 ? t('chat.searchResults', { n: results.length, total: scanned }) : t('chat.searchNone')}
          </span>
        )}
        {q.trim().length > 0 && !hasMore && <span aria-hidden>·</span>}
        {hasMore ? (
          loadingAll ? (
            <span className="flex items-center gap-1.5 text-lamp-300">
              <Loader2 size={11} className="animate-spin" aria-hidden />
              {t('chat.searchLoadingAll')}
            </span>
          ) : (
            <button
              type="button"
              onClick={onLoadAll}
              className="rounded border border-brass-600/70 px-2 py-0.5 font-semibold text-lamp-300 transition-colors hover:border-lamp-500/70 hover:bg-lamp-100/40"
            >
              {t('chat.searchLoadAll')}
            </button>
          )
        ) : (
          q.trim().length > 0 && <span>{t('chat.searchAllScanned')}</span>
        )}
      </div>
      {results.length > 0 && (
        <div className="max-h-56 overflow-y-auto">
          {results.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => onJump(m.id)}
              className="flex w-full flex-col items-start gap-0.5 rounded px-2 py-1.5 text-left transition-colors hover:bg-night-800"
            >
              <span className="flex items-center gap-2">
                <span className="text-xs font-semibold text-paper-200">{m.nick}</span>
                <span className="font-mono text-[10px] text-paper-500">{formatTime(m.sentAt)}</span>
              </span>
              <span className="line-clamp-2 w-full text-xs text-paper-400">
                {(() => {
                  const { pre, hit, post } = snippetParts(textOf(m), q.trim().toLowerCase());
                  return (
                    <>
                      {pre}
                      {hit && <b className="font-semibold text-lamp-300">{hit}</b>}
                      {post}
                    </>
                  );
                })()}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
