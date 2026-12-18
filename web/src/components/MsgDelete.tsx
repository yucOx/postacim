import { useEffect, useRef, useState } from 'react';
import { EyeOff, MoreHorizontal, Reply, Smile, Trash2 } from 'lucide-react';
import { api } from '../api/client';
import { formatTime } from '../lib/format';
import { QUICK_EMOJIS } from '../lib/reactions';
import { useT } from '../i18n/I18nProvider';
import EmojiPicker from './EmojiPicker';

// dm_/gdm_ channel ids pick their own endpoint + AAD scope; community channels are 'ch'
const scopeOf = (channelId: string): 'ch' | 'dm' | 'gdm' =>
  channelId.startsWith('gdm_') ? 'gdm' : channelId.startsWith('dm_') ? 'dm' : 'ch';

/** delete for everyone — the server tombstones the row and pushes message:deleted */
export async function deleteForEveryone(channelId: string, messageId: number): Promise<void> {
  await api(`/messages/${scopeOf(channelId)}/${channelId}/${messageId}`, { method: 'DELETE' });
}

/** muted placeholder rendered in place of a tombstoned message (or one whose
 *  disappearing-message TTL has run out) */
export function DeletedRow({
  nick,
  sentAt,
  expired = false,
}: {
  nick: string;
  sentAt: number;
  expired?: boolean;
}) {
  const { t } = useT();
  return (
    <div className="flex gap-3 px-4 pt-3 pb-0.5">
      <div className="w-9 shrink-0">
        <div
          className="flex h-9 w-9 items-center justify-center rounded-sm border border-night-700/40 bg-night-900 font-display text-base font-bold text-paper-500"
          aria-hidden
        >
          {nick[0]?.toLocaleUpperCase('tr-TR')}
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="text-sm font-semibold text-paper-500">{nick}</span>
          <span className="font-mono text-[10px] text-paper-500">{formatTime(sentAt)}</span>
        </div>
        <p className="text-sm italic text-paper-500">{t(expired ? 'delete.expired' : 'delete.tombstone')}</p>
      </div>
    </div>
  );
}

/** hover affordance on a live message row: reply, quick reaction chips, delete
 *  for everyone (when allowed) and the always-available local "delete for me" */
export function HoverActions({
  canDeleteAll,
  onReply,
  onReact,
  onDeleteAll,
  onDeleteForMe,
}: {
  canDeleteAll: boolean;
  onReply: () => void;
  onReact: (emoji: string) => void;
  onDeleteAll: () => void;
  onDeleteForMe: () => void;
}) {
  const [picking, setPicking] = useState(false);
  // hızlı set yerine tam seçici mi? ("daha fazla" düğmesi açar)
  const [expanded, setExpanded] = useState(false);
  const [up, setUp] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  // the picker must survive the pointer leaving the row — otherwise it closes
  // the instant the mouse moves away and is unusable. While open: the toolbar
  // stays visible, an outside click or Escape closes it.
  useEffect(() => {
    if (!picking) return;
    const onDown = (e: PointerEvent): void => {
      if (!wrapRef.current?.contains(e.target as Node)) {
        setPicking(false);
        setExpanded(false);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setPicking(false);
        setExpanded(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [picking]);

  // panel alta sığmayacaksa yukarı aç — tam seçici daha uzun, eşiği büyütür
  const flipUp = (tall: boolean): void => {
    const r = wrapRef.current?.getBoundingClientRect();
    setUp(!!r && r.bottom + (tall ? 420 : 180) > window.innerHeight);
  };

  const cls = (active: boolean): string =>
    `rounded border p-1 text-paper-500 transition-colors ${
      active
        ? 'border-brass-500/70 bg-night-800 text-lamp-400'
        : 'border-night-700 bg-night-900 hover:border-stamp-500/70 hover:text-stamp-400'
    }`;
  const { t } = useT();
  return (
    <div
      ref={wrapRef}
      className={`absolute right-4 top-1 z-10 items-center gap-1 coarse-flex ${picking ? 'flex' : 'hidden group-hover:flex group-focus-within:flex'}`}
    >
      <button type="button" onClick={onReply} title={t('delete.reply')} aria-label={t('delete.reply')} className={cls(false)}>
        <Reply size={12} />
      </button>
      <button
        type="button"
        onClick={() => {
          // hızlı set modunda aç/kapa; tam seçici açıkken kapat
          setExpanded(false);
          flipUp(false);
          setPicking((v) => !v);
        }}
        title={t('delete.react')}
        aria-label={t('delete.react')}
        aria-expanded={picking}
        className={cls(picking)}
      >
        <Smile size={12} />
      </button>
      {canDeleteAll && (
        <button type="button" onClick={onDeleteAll} title={t('delete.forAll')} aria-label={t('delete.forAll')} className={cls(false)}>
          <Trash2 size={12} />
        </button>
      )}
      <button type="button" onClick={onDeleteForMe} title={t('delete.forMe')} aria-label={t('delete.forMe')} className={cls(false)}>
        <EyeOff size={12} />
      </button>
      {picking &&
        (expanded ? (
          // tam seçici — tepki modu: seçim doğrudan toggleReaction'a gider
          <EmojiPicker
            onPick={(emoji) => {
              setPicking(false);
              setExpanded(false);
              onReact(emoji);
            }}
            className={`animate-seal-in absolute right-0 z-20 ${
              up ? 'bottom-full mb-1' : 'top-full mt-1'
            }`}
          />
        ) : (
          <div
            className={`animate-seal-in absolute right-0 z-20 flex items-center gap-0.5 rounded-md border border-night-700 bg-night-900 p-1 shadow-[0_10px_30px_-10px_rgba(0,0,0,0.8)] ${
              up ? 'bottom-full mb-1' : 'top-full mt-1'
            }`}
          >
            {QUICK_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => {
                  setPicking(false);
                  onReact(emoji);
                }}
                className="rounded p-0.5 text-sm transition-transform hover:scale-125"
                aria-label={t('delete.reactAria', { emoji })}
              >
                {emoji}
              </button>
            ))}
            {/* hızlı setin sonunda tam seçiciye geçiş */}
            <span className="mx-0.5 h-4 w-px bg-night-700" aria-hidden />
            <button
              type="button"
              onClick={() => {
                flipUp(true);
                setExpanded(true);
              }}
              title={t('composer.moreEmojis')}
              aria-label={t('composer.moreEmojis')}
              aria-expanded={expanded}
              className="rounded p-0.5 text-paper-500 transition-colors hover:text-stamp-400"
            >
              <MoreHorizontal size={12} />
            </button>
          </div>
        ))}
    </div>
  );
}
