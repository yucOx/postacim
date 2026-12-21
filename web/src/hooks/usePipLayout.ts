import { useLayoutEffect, useRef, useState } from 'react';
import { pipPosition, pipWidth, type Point } from '../lib/pipLayout';
import { useVoiceStore } from '../state/voiceStore';

const sizeKey = 'postacim.pipSize';
function loadWidth() {
  try {
    const size = localStorage.getItem(sizeKey);
    if (size === 'large') return 460;
    if (size && Number.isFinite(Number(size))) return Number(size);
  } catch { /* Storage disabled */ }
  return 310;
}

function visibleArea() {
  const view = window.visualViewport;
  const w = view?.width ?? window.innerWidth;
  const h = view?.height ?? window.innerHeight;
  const x = view?.offsetLeft ?? 0;
  const y = view?.offsetTop ?? 0;
  const gap = w < 500 ? 8 : 16;
  let bottom = y + h - gap;
  for (const box of document.querySelectorAll<HTMLElement>('.compose-box')) {
    const rect = box.getBoundingClientRect();
    if (rect.width && rect.height && rect.right > x && rect.left < x + w && rect.top > y + 100) {
      bottom = Math.min(bottom, rect.top - 8);
    }
  }
  return { left: x + gap, top: y + gap, right: x + w - gap, bottom };
}

export function usePipLayout() {
  const ref = useRef<HTMLDivElement>(null);
  const saved = useVoiceStore(s => s.pipPos);
  const save = useVoiceStore(s => s.setPipPos);
  const [preferred, setPreferred] = useState(loadWidth);
  const [bounds, setBounds] = useState(visibleArea);
  const [height, setHeight] = useState(0);
  const [resizeDirection, setResizeDirection] = useState<boolean | null>(null);
  const [draft, setDraft] = useState<Point | null>(null);
  const drag = useRef<{ id: number; start: Point; origin: Point; width: number; resize: boolean; growRight: boolean; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const available = Math.max(0, bounds.right - bounds.left);
  const width = pipWidth(preferred, available);
  const pos = pipPosition(draft ?? saved, bounds, width, height);

  const growRight = pos.x - bounds.left < (available - width) / 2;

  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => {
      setHeight(Math.ceil(el.getBoundingClientRect().height));
      const next = visibleArea();
      setBounds(old => old.left === next.left && old.right === next.right && old.top === next.top && old.bottom === next.bottom ? old : next);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const boxes = new Set<Element>();
    function syncBoxes() {
      const current = new Set(document.querySelectorAll('.compose-box'));
      for (const box of boxes) if (!current.has(box)) {
        observer.unobserve(box);
        boxes.delete(box);
      }
      for (const box of current) if (!boxes.has(box)) {
        boxes.add(box);
        observer.observe(box);
      }
      measure();
    }
    syncBoxes();
    const changes = new MutationObserver(records => {
      if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(n =>
        n instanceof Element && (n.matches('.compose-box') || n.querySelector('.compose-box'))))) syncBoxes();
    });
    changes.observe(document.body, { childList: true, subtree: true });
    const view = window.visualViewport;
    view?.addEventListener('resize', measure);
    view?.addEventListener('scroll', measure);
    window.addEventListener('resize', measure);
    return () => {
      changes.disconnect();
      observer.disconnect();
      view?.removeEventListener('resize', measure);
      view?.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, []);

  function storeWidth(value: number) {
    setPreferred(value);
    try { localStorage.setItem(sizeKey, String(value)); } catch { /* Session only */ }
  }
  function down(e: React.PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || document.fullscreenElement === ref.current) return;
    const target = e.target as Element;
    const resize = !!target.closest('[data-pip-resize]');
    if (!resize && target.closest('button:not([data-pip-stage])')) return;
    suppressClick.current = false;
    if (resize) setResizeDirection(growRight);
    drag.current = { id: e.pointerId, start: { x: e.clientX, y: e.clientY }, origin: pos, width, resize, growRight, moved: false };
    (target.closest<HTMLElement>('[data-pip-stage]') ?? e.currentTarget).setPointerCapture(e.pointerId);
  }
  function move(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.start.x;
    const dy = e.clientY - d.start.y;
    if (!d.moved && Math.hypot(dx, dy) < 5) return;
    d.moved = suppressClick.current = true;
    if (d.resize) {
      const next = pipWidth(d.width + (d.growRight ? dx : -dx), available);
      setPreferred(next);
      setDraft({ x: d.growRight ? d.origin.x : Math.max(bounds.left, d.origin.x + d.width - next), y: d.origin.y });
    } else {
      setDraft({ x: Math.max(bounds.left, d.origin.x + dx), y: Math.max(bounds.top, d.origin.y + dy) });
    }
  }
  function end(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.moved) {
      const h = Math.ceil(e.currentTarget.getBoundingClientRect().height);
      const next = pipPosition(pos, bounds, width, h, true);
      // Keep snapped edges anchored when chat, viewport or widget changes size.
      save({
        x: next.x + width === bounds.right ? -1 : next.x,
        y: next.y + h === bounds.bottom ? -1 : next.y,
      });
      if (d.resize) storeWidth(width);
    }
    setDraft(null);
    setResizeDirection(null);
  }
  return {
    ref, width, available, growRight: resizeDirection ?? growRight, storeWidth, suppressClick,
    style: { left: pos.x, top: pos.y, width, maxHeight: Math.max(0, bounds.bottom - bounds.top) },
    handlers: { onPointerDown: down, onPointerMove: move, onPointerUp: end, onPointerCancel: end, onLostPointerCapture: end },
  };
}
