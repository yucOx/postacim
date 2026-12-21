import { create } from 'zustand';
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { useT } from '../i18n/I18nProvider';

export interface Toast {
  id: number;
  text: string;
  kind: 'error' | 'info' | 'success';
}

interface ToastState {
  toasts: Toast[];
  push: (text: string, kind?: Toast['kind']) => void;
  dismiss: (id: number) => void;
}

let nextId = 1;
export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  push: (text, kind = 'info') => {
    const id = nextId++;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, text, kind }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 8000 : 5000);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const toast = {
  error: (t: string): void => useToastStore.getState().push(t, 'error'),
  info: (t: string): void => useToastStore.getState().push(t, 'info'),
  success: (t: string): void => useToastStore.getState().push(t, 'success'),
};

const STYLES: Record<Toast['kind'], string> = {
  error: 'border-stamp-500/70 bg-stamp-100 text-red-200',
  info: 'border-brass-600/70 bg-night-850 text-paper-100',
  success: 'border-verify-400/40 bg-night-850 text-verify-400',
};

const ICONS = { error: CircleAlert, info: Info, success: CircleCheck };

export function ToastContainer(): React.JSX.Element {
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);
  const { t } = useT();
  return (
    <div className="pointer-events-none fixed inset-x-3 top-16 z-[70] flex flex-col items-end gap-2 sm:left-auto sm:w-96">
      {toasts.map((toast) => {
        const Icon = ICONS[toast.kind];
        return (
          <div
            key={toast.id}
            className={`animate-seal-in pointer-events-auto flex w-full items-center gap-2.5 rounded-2xl border py-1.5 pr-1.5 pl-3.5 text-sm shadow-lg ${STYLES[toast.kind]}`}
          >
            <Icon size={18} className="shrink-0" aria-hidden />
            <span role={toast.kind === 'error' ? 'alert' : 'status'} className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {toast.text}
            </span>
            <button type="button" onClick={() => dismiss(toast.id)} aria-label={t('toast.close')} className="ui-tool">
              <X size={17} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
