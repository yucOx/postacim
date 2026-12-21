import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useT } from '../i18n/I18nProvider';

/** 0-4 heuristic score — length dominates, classes add, common patterns sink it */
export function passwordScore(pw: string): number {
  if (!pw) return 0;
  let score = Math.min(pw.length / 4, 3) * 1.33; // length is the main lever
  const classes = [/[a-zğüşöçı]/, /[A-ZĞÜŞÖÇİ]/, /[0-9]/, /[^a-zA-Z0-9ğüşöçıĞÜŞÖÇİ]/].filter((r) =>
    r.test(pw),
  ).length;
  score += (classes - 1) * 0.35;
  if (/^(.)\1+$|^(0123|1234|qwer|asdf|şifre|pass)/i.test(pw)) score = 0.5;
  return Math.max(0, Math.min(4, Math.round(score)));
}

const LABEL_KEYS = ['veryWeak', 'weak', 'medium', 'good', 'strong'] as const;
const COLORS = ['bg-stamp-500', 'bg-stamp-400', 'bg-lamp-500', 'bg-lamp-400', 'bg-paper-50'];

export default function PasswordInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  autoFocus,
  minLength = 6,
  showStrength = true,
  autoComplete = 'new-password',
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  autoFocus?: boolean;
  minLength?: number;
  showStrength?: boolean;
  /** 'new-password' when creating; 'current-password' when re-entering an existing one */
  autoComplete?: 'new-password' | 'current-password';
}) {
  const { t } = useT();
  const [show, setShow] = useState(false);
  const score = passwordScore(value);
  return (
    <div className="flex flex-col gap-1">
      <div className="relative">
        <input
          aria-label={ariaLabel ?? t('auth.labelPassword')}
          required
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="none"
          type={show ? 'text' : 'password'}
          value={value}
          autoFocus={autoFocus}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          minLength={minLength}
          autoComplete={autoComplete}
          className="input min-h-11 pr-12 text-base"
        />
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          aria-label={show ? t('password.hide') : t('password.show')}
          className="ui-tool absolute right-0.5 top-1/2 -translate-y-1/2"
        >
          {show ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </div>
      {showStrength && value.length > 0 && (
        <div role="status" className="flex items-center gap-2 text-xs text-paper-400">
          <div className="flex h-1 flex-1 gap-0.5" aria-hidden>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className={`h-full flex-1 rounded-sm ${i < score ? COLORS[score] : 'bg-night-700'}`} />
            ))}
          </div>
          <span className={score <= 1 ? 'text-stamp-400' : score === 2 ? 'text-lamp-500' : 'text-paper-100'}>
            {t(`password.${LABEL_KEYS[score]}`)}
          </span>
        </div>
      )}
    </div>
  );
}
