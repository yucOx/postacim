import { useState } from 'react';
import { useT } from '../i18n/I18nProvider';

const themes = ['night', 'ocean', 'amoled'] as const;
try {
  const stored = localStorage.getItem('pgv_theme');
  if (themes.some(name => name === stored)) document.documentElement.dataset.theme = stored!;
} catch { /* Storage can be disabled. */ }

export default function ThemePicker() {
  const { t } = useT();
  const [selected, setSelected] = useState(document.documentElement.dataset.theme ?? 'night');
  return <fieldset className="rounded-xl border border-night-700 p-3">
    <legend className="px-1 text-sm">{t('profile.theme')}</legend>
    <div className="flex flex-wrap gap-2">
      {themes.map(theme => <button key={theme} type="button" aria-pressed={theme === selected}
        className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-night-600 px-2 text-sm aria-pressed:border-lamp-400"
        onClick={() => {
          document.documentElement.dataset.theme = theme;
          setSelected(theme);
          try { localStorage.setItem('pgv_theme', theme); } catch { /* In-memory only. */ }
        }}>
        <span className="size-3 rounded-full border border-white/40" style={{ background: { night: '#e8a33d', ocean: '#53ccb9', amoled: '#000' }[theme] }} />
        {theme === 'amoled' ? 'AMOLED' : t(`profile.${theme}`)}
      </button>)}
    </div>
  </fieldset>;
}
