import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useT } from '../i18n/I18nProvider';

type Picture = { src: string; name: string };
export default function ChatImage({ src, name }: Picture) {
  const { t } = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [index, setIndex] = useState(0);
  const [zoom, setZoom] = useState(1);
  const image = pictures[index];
  const move = (offset: number) => {
    setIndex(i => (i + offset + pictures.length) % pictures.length);
    setZoom(1);
    viewport.current?.scrollTo(0, 0);
  };
  useEffect(() => {
    if (pictures.length) dialog.current?.showModal();
  }, [pictures]);
  return <>
    <button className="block max-w-full" type="button" title={name} onClick={e => {
      // Only already-rendered attachments in this conversation are eligible.
      const root = e.currentTarget.closest('[data-conversation]') ?? e.currentTarget;
      const items = Array.from(root.querySelectorAll<HTMLImageElement>('img[data-chat-image]'));
      setPictures(items.map(img => ({ src: img.src, name: img.alt })));
      setIndex(Math.max(0, items.findIndex(img => img.parentElement === e.currentTarget)));
      setZoom(1);
    }}>
      <img src={src} alt={name} data-chat-image className={name.startsWith('postacim-emoji-') ? 'size-12 cursor-zoom-in object-contain' :
        name.startsWith('postacim-sticker-') ? 'size-32 cursor-zoom-in object-contain' :
        'max-h-80 cursor-zoom-in rounded-xl border border-night-700'} />
    </button>
    {image && <dialog ref={dialog} aria-label={image.name}
      className="fixed inset-0 m-auto h-[92dvh] w-[96vw] max-w-6xl rounded-2xl border border-night-600 bg-night-950 text-paper-100 backdrop:bg-black/85"
      onClose={() => setPictures([])} onClick={e => e.stopPropagation()}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'ArrowRight') move(1);
        if (e.key === 'ArrowLeft') move(-1);
        if (e.key === '+') setZoom(z => Math.min(4, z + .5));
        if (e.key === '-') setZoom(z => Math.max(1, z - .5));
      }}>
      <div className="flex h-full flex-col">
        <header className="flex items-center gap-1 border-b border-night-700 p-2">
          <span className="min-w-0 flex-1 truncate px-1 text-sm" title={image.name}>{image.name}</span>
          <a className="ui-tool" href={image.src} download={image.name} aria-label={t('chat.download')}><Download size={18}/></a>
          <button type="button" className="ui-tool" aria-label={t('call.close')} onClick={() => dialog.current?.close()}><X size={20}/></button>
        </header>
        <div ref={viewport} className="min-h-0 flex-1 overflow-auto overscroll-contain">
          <img alt={image.name} src={image.src} style={{width: zoom * 100 + '%', height: zoom * 100 + '%'}}
            className="max-w-none object-contain" onDoubleClick={() => setZoom(zoom === 1 ? 2 : 1)} />
        </div>
        <footer className="flex flex-wrap items-center justify-center gap-1 border-t border-night-700 py-2">
          <button type="button" disabled={pictures.length < 2} className="ui-tool" aria-label={t('chat.prevImage')} onClick={() => move(-1)}><ChevronLeft size={18}/></button>
          <span className="text-xs tabular-nums" aria-live="polite">{index + 1} / {pictures.length}</span>
          <button type="button" disabled={pictures.length < 2} className="ui-tool" aria-label={t('chat.nextImage')} onClick={() => move(1)}><ChevronRight size={18}/></button>
          <button type="button" className="ui-tool" disabled={zoom === 1} aria-label={t('chat.zoomOut')} onClick={() => setZoom(zoom - .5)}><ZoomOut size={18}/></button>
          <span className="text-xs tabular-nums">{zoom * 100}%</span>
          <button type="button" className="ui-tool" disabled={zoom >= 4} aria-label={t('chat.zoomIn')} onClick={() => setZoom(zoom + .5)}><ZoomIn size={18}/></button>
        </footer>
      </div>
    </dialog>}
  </>;
}
