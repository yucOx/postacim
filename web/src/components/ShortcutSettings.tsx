import { useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { useI18nStore } from '../i18n/store';
import { shortcutCopy } from '../i18n/shortcuts';
import { actions, chord, defaults, primary, reserved, shortcutLabel, type Shortcut } from '../lib/shortcuts';
import { useShortcutStore } from '../state/shortcutStore';

export default function ShortcutSettings() {
  const copy = shortcutCopy[useI18nStore(s => s.locale)];
  const { bindings, save } = useShortcutStore();
  const [active, setActive] = useState<Shortcut | null>(null);
  const [error, setError] = useState('');

  function select(action: Shortcut | null) {
    setError('');
    setActive(action);
  }

  function capture(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (!active || event.key === 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') return select(null);
    if (event.repeat || ['Control', 'Meta', 'Shift', 'Alt'].includes(event.key)) return;
    const key = chord(event);
    if (reserved(key)) return setError(copy.invalid);
    const conflict = actions.find(id => id !== active && bindings[id] === key);
    if (conflict) return setError(copy.used + copy[conflict]);
    save({ ...bindings, [active]: key });
    select(null);
  }

  return (
    <section className="space-y-3">
      <h3 className="font-semibold text-paper-50">{copy.title}</h3>
      <p className="text-sm leading-relaxed text-paper-300">{copy.hint.replace('{key}', primary)}</p>
      <div className="divide-y divide-night-700 rounded-xl border border-night-700 bg-night-950/40 px-3">
        {actions.map(action => {
          const listening = active === action;
          const label = listening ? copy.press : shortcutLabel(bindings[action]) || copy.off;
          return (
            <div key={action} className="py-2">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="text-sm text-paper-100">{copy[action]}</span>
                <div className="ml-auto flex max-w-full items-center gap-1">
                  <button type="button" className="btn-ghost min-h-10 min-w-0 !whitespace-normal !text-xs aria-pressed:!border-lamp-300 aria-pressed:!text-lamp-300"
                    aria-label={copy[action] + ' · ' + label} aria-pressed={listening}
                    onClick={e => { e.currentTarget.focus(); select(listening ? null : action); }}
                    onBlur={() => select(null)} onKeyDown={capture}>
                    <kbd>{label}</kbd>
                  </button>
                  <button type="button" className="ui-tool shrink-0" disabled={!bindings[action]}
                    aria-label={copy.clear + ' · ' + copy[action]} title={copy.clear}
                    onClick={() => save({ ...bindings, [action]: '' })}><X size={15} /></button>
                </div>
              </div>
              {listening && error && <p role="alert" className="pt-1 text-xs text-brass-400">{error}</p>}
            </div>
          );
        })}
      </div>
      <button type="button" className="btn-ghost !text-xs" disabled={actions.every(id => defaults[id] === bindings[id])}
        onClick={() => save(defaults)}><RotateCcw size={14} />{copy.reset}</button>
    </section>
  );
}
