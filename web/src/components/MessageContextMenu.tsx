import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n/I18nProvider';

export interface MenuAnchor {
  x: number;
  y: number;
  origin: HTMLElement;
}

/** Portal keeps the action panel clear of scroll clipping and animated rows. */
export default function MessageContextMenu({ anchor, children, onClose }: {
  anchor: MenuAnchor;
  children: ReactNode;
  onClose: () => void;
}) {
  const { t } = useT();
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const doc = anchor.origin.ownerDocument;

  useLayoutEffect(() => {
    const menu = panel.current;
    const win = doc.defaultView;
    if (!menu || !win) return;
    const place = () => {
      menu.style.left = `${Math.max(8, Math.min(anchor.x, win.innerWidth - menu.offsetWidth - 8))}px`;
      menu.style.top = `${Math.max(8, Math.min(anchor.y, win.innerHeight - menu.offsetHeight - 8))}px`;
    };
    place();
    menu.querySelector('button')?.focus({ preventScroll: true });
    const outside = (e: Event) => {
      if (!menu.contains(e.target as Node)) closeRef.current();
    };
    doc.addEventListener('pointerdown', outside);
    doc.addEventListener('focusin', outside);
    doc.addEventListener('scroll', outside, true);
    win.addEventListener('resize', place);
    return () => {
      doc.removeEventListener('pointerdown', outside);
      doc.removeEventListener('focusin', outside);
      doc.removeEventListener('scroll', outside, true);
      win.removeEventListener('resize', place);
    };
  }, [anchor, doc]);

  return createPortal(
    <div
      ref={panel}
      role="menu"
      aria-label={t('delete.actions')}
      className="fixed z-50 max-h-[calc(100dvh-16px)] w-64 max-w-[calc(100vw-16px)] overflow-y-auto overscroll-contain rounded-2xl border border-night-600 bg-night-900 p-2 shadow-2xl [&_button:focus-visible]:outline-offset-[-2px]"
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' || event.key === 'Tab') {
          if (event.key === 'Escape') event.preventDefault();
          event.stopPropagation();
          onClose();
          anchor.origin.focus({ preventScroll: true });
          return;
        }
        const items = Array.from(event.currentTarget.querySelectorAll('button'));
        const current = items.indexOf(doc.activeElement as HTMLButtonElement);
        let next: number;
        switch (event.key) {
          case 'ArrowDown': case 'ArrowRight': next = (current + 1) % items.length; break;
          case 'ArrowUp': case 'ArrowLeft': next = (current + items.length - 1) % items.length; break;
          case 'Home': next = 0; break;
          case 'End': next = items.length - 1; break;
          default: return;
        }
        event.preventDefault();
        event.stopPropagation();
        items[next]?.focus();
      }}
    >
      {children}
    </div>,
    doc.fullscreenElement ?? doc.body,
  );
}
