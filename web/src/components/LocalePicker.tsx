import { useState, useRef, useEffect } from 'react';
import { Check, Globe } from 'lucide-react';
import { useI18nStore } from '../i18n/store';
import { useT } from '../i18n/I18nProvider';
import { LOCALES, LOCALE_LABEL, LOCALE_FLAG, type Locale } from '../i18n/types';

/** Compact language switcher. Two visual variants:
 *  - "icon"  : just the globe + active flag, used in dense headers
 *  - "full"  : flag + native name, used on the login screen
 * Click opens a small dropdown listing every supported locale with a check
 * next to the active one. Selection writes the i18n store + localStorage
 * (handled in the store) and is reflected on the next render. */
export default function LocalePicker({ variant = 'icon' }: { variant?: 'icon' | 'full' }): React.ReactNode {
  const { t } = useT();
  const locale = useI18nStore((s) => s.locale);
  const setLocale = useI18nStore((s) => s.setLocale);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  // dış tıklama → kapat
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  return (
    <div ref={ref} className="relative"
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          ref.current?.querySelector('button')?.focus();
        }
      }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={t('settings.language')}
        aria-label={variant === 'full' ? [t('settings.language'), LOCALE_LABEL[locale]].join(' ') : t('settings.language')}
        className={variant === 'full' ? 'btn-ghost px-2 py-1 text-xs' : 'ui-tool'}
      >
        <Globe size={variant === 'full' ? 14 : 18} />
        {variant === 'full' && <span aria-hidden>{LOCALE_FLAG[locale]}</span>}
        {variant === 'full' && <span>{LOCALE_LABEL[locale]}</span>}
      </button>
      {open && (
        <ul
          aria-label={t('settings.language')}
          className="absolute right-0 top-full z-50 mt-1 max-h-[min(18rem,65dvh)] min-w-[10rem] overflow-y-auto rounded-xl border border-brass-600/70 bg-night-900 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.85)]"
        >
          {LOCALES.map((l) => (
            <LocaleOption
              key={l}
              code={l}
              active={locale === l}
              onPick={(c) => {
                setLocale(c);
                ref.current?.querySelector('button')?.focus();
                setOpen(false);
              }}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function LocaleOption({
  code,
  active,
  onPick,
}: {
  code: Locale;
  active: boolean;
  onPick: (l: Locale) => void;
}): React.ReactNode {
  return (
    <li>
      <button
        type="button"
        aria-pressed={active}
        onClick={() => onPick(code)}
        className={`flex min-h-10 w-full items-center gap-2 px-2.5 py-1.5 text-left text-sm transition-colors ${
          active ? 'bg-lamp-100/40 text-paper-50' : 'text-paper-300 hover:bg-night-800 hover:text-paper-100'
        }`}
      >
        <span aria-hidden className="text-base leading-none">
          {LOCALE_FLAG[code]}
        </span>
        <span className="flex-1">{LOCALE_LABEL[code]}</span>
        {active && <Check size={13} className="text-lamp-300" aria-hidden />}
      </button>
    </li>
  );
}
