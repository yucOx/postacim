import { useMemo, useRef, useState } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import { searchMessages } from '../lib/messageSearch';
import { useI18nStore } from '../i18n/store';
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
  if (!q || idx < 0) return { pre: body.slice(0, 90), hit: '', post: '' };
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

  const [sender, setSender] = useState('');
  const [day, setDay] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const locale = useI18nStore(s => s.locale);
  const date = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }), [locale]);
  const senders = useMemo(() => Array.from(new Set(messages.map(m => m.nick))).sort(), [messages]);
  const needle = q.trim().toLowerCase();
  const searching = Boolean(needle || sender || day);
  const results = useMemo(() => searchMessages(messages, needle, sender, day, textOf), [messages, needle, sender, day]);

  const scanned = messages.length;

  return (
    <div className="flex min-h-0 max-h-[55dvh] flex-col gap-2 overflow-y-auto border-b border-night-700 bg-night-900/60 px-4 py-2.5"
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }
        const buttons = list.current?.querySelectorAll('button');
        if (!buttons?.length) return;
        const index = Array.from(buttons).indexOf(event.target as HTMLButtonElement);
        if (index < 0 && event.target !== input.current) return;
        if (event.key === 'Enter' && index < 0) {
          event.preventDefault();
          buttons[0]?.click();
          return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const next = event.key === 'ArrowDown' ? index + 1 : index < 0 ? buttons.length - 1 : index - 1;
        (buttons[next] ?? input.current)?.focus();
      }}>
      <div className="flex items-center gap-2">
        <Search size={13} className="shrink-0 text-paper-500" aria-hidden />
        <input
          ref={input}
          data-conversation-search
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('chat.searchPlaceholder')}
          aria-label={t('chat.searchLabel')}
          className="input min-w-0 !text-sm"
        />
        <button
          type="button"
          onClick={onClose}
          className="ui-tool"
          title={t('modal.close')}
          aria-label={t('modal.close')}
        >
          <X size={14} />
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        <select className="input min-w-0 flex-1 basis-32 !py-1 !text-xs" aria-label={t('chat.searchSenders')}
          value={sender} onChange={event => setSender(event.target.value)}>
          <option value="">{t('chat.searchSenders')}</option>
          {senders.map(nick => <option key={nick} value={nick}>{nick}</option>)}
        </select>
        <input type="date" className="input min-w-0 flex-1 basis-32 !py-1 !text-xs" value={day}
          aria-label={t('chat.searchDay')} title={t('chat.searchDay')} onChange={event => setDay(event.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-paper-500">
        {searching && (
          <span role="status" className="font-mono">
            {results.length > 0 ? t('chat.searchResults', { n: results.length, total: scanned }) : t('chat.searchNone')}
          </span>
        )}
        {searching && !hasMore && <span aria-hidden>·</span>}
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
          searching && <span>{t('chat.searchAllScanned')}</span>
        )}
      </div>
      {results.length > 0 && (
        <div ref={list} className="min-h-16 max-h-56 overflow-y-auto">
          {results.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => onJump(m.id)}
              className="flex w-full flex-col items-start gap-0.5 rounded px-2 py-1.5 text-left transition-colors hover:bg-night-800 focus-visible:bg-night-700"
            >
              <span className="flex w-full items-center gap-2">
                <span className="truncate text-xs font-semibold text-paper-200">{m.nick}</span>
                <span className="shrink-0 font-mono text-[10px] text-paper-500">{date.format(m.sentAt)}</span>
              </span>
              <span className="line-clamp-2 w-full text-xs text-paper-400">
                {(() => {
                  const { pre, hit, post } = snippetParts(textOf(m), needle);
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
