import { useEffect, useRef, useState } from 'react';
import { ImagePlus, Search, Trash2 } from 'lucide-react';
import { useT } from '../i18n/I18nProvider';
import { mediaCopy } from '../i18n/mediaLibrary';
import { useI18nStore } from '../i18n/store';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_MB } from '../lib/fileshare';
import {
  acceptedTypes, loadMedia, matchesMedia, mediaFile, removeMedia, storeMedia, validMediaHeader,
  type MediaKind, type SavedMedia,
} from '../lib/mediaLibrary';
import { useAuthStore } from '../state/authStore';

type Props = { onPick: (file: File) => void };
const categories = ['gif', 'sticker', 'emoji'] as const;
const tags = {
  joy: 'happy smile laugh mutlu gül kahkaha 😂',
  love: 'kalp aşk heart kiss ❤️',
  star: 'nice harika parıltı güzel cool bravo ⭐',
  angry: 'mad sinir öfke 😡',
  sad: 'cry ağla üzgün gözyaşı 😢',
  wow: 'shock surprised şok şaşır 😮',
};
const emotions = Object.keys(tags) as (keyof typeof tags)[];
const artwork = import.meta.glob<string>('../assets/reactions/*.{gif,png}', {
  eager: true, import: 'default', query: '?inline',
});

function bundled(kind: MediaKind, name: string) {
  return artwork[`../assets/reactions/${kind}-${name}.${kind === 'gif' ? 'gif' : 'png'}`];
}

function pickBundled(kind: MediaKind, name: string) {
  const encoded = bundled(kind, name).split(',')[1];
  const bytes = Uint8Array.from(atob(encoded), (ch) => ch.charCodeAt(0));
  return mediaFile(kind, name, new Blob([bytes], { type: kind === 'gif' ? 'image/gif' : 'image/png' }));
}

function Preview({ file }: { file: File }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return <img loading="lazy" src={url} alt="" className="aspect-square w-full object-contain" />;
}

export default function MediaLibrary({ onPick }: Props) {
  const copy = mediaCopy[useI18nStore((s) => s.locale)];
  const owner = useAuthStore((s) => s.user?.id);
  const [kind, setKind] = useState<MediaKind>('gif');

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-1 rounded-xl bg-night-950 p-1">
        {categories.map((type) => (
          <button key={type} type="button" aria-pressed={kind === type} onClick={() => setKind(type)}
            className="min-h-10 rounded-lg text-sm font-semibold text-paper-300 hover:bg-night-700 aria-pressed:bg-lamp-100 aria-pressed:text-lamp-300">
            {type === 'gif' ? 'GIF' : copy[type]}
          </button>
        ))}
      </div>
      {owner && <Collection key={owner + ':' + kind} {...{ kind, owner, onPick }} />}
    </div>
  );
}

function Collection({ kind, owner, onPick }: Props & { kind: MediaKind; owner: string }) {
  const { t } = useT();
  const copy = mediaCopy[useI18nStore((s) => s.locale)];
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<SavedMedia[]>([]);
  const [removed, setRemoved] = useState<SavedMedia>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    loadMedia(owner, kind).then((rows) => {
      if (!cancelled) setItems(rows);
    }).catch(() => {
      if (!cancelled) setError(copy.storage);
    }).finally(() => {
      if (!cancelled) setBusy(false);
    });
    return () => { cancelled = true; };
  }, [owner, kind, copy]);

  async function change(entry: SavedMedia, deleting: boolean) {
    setBusy(true);
    setError('');
    try {
      if (deleting) {
        await removeMedia(entry);
        setItems((rows) => rows.filter((item) => item.id !== entry.id));
        setRemoved(entry);
      } else {
        await storeMedia(entry);
        setItems((rows) => [entry, ...rows]);
        setRemoved(undefined);
        setQuery('');
      }
    } catch { setError(copy.storage); }
    finally { setBusy(false); }
  }

  async function add(file: File) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setError(t('composer.tooLarge', { max: MAX_ATTACHMENT_MB }));
      return;
    }
    setBusy(true);
    const url = URL.createObjectURL(file);
    try {
      const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
      if (!validMediaHeader(kind, file.type, header)) throw new Error();
      const image = new Image();
      image.src = url;
      await image.decode();
      const name = file.name.replace(/\.[^.]*$/, '').trim() || kind;
      await change({ id: crypto.randomUUID(), owner, kind, name, file }, false);
    } catch {
      setError(copy.invalid + ' (' + (kind === 'gif' ? 'GIF' : 'PNG, JPEG, WebP, GIF') + ')');
      setBusy(false);
    } finally { URL.revokeObjectURL(url); }
  }

  const custom = items.filter((item) => matchesMedia(query, item.name));
  const pack = emotions.filter((name) => matchesMedia(query, [tags[name], ...Object.values(mediaCopy).map((c) => c[name])].join(' ')));
  const tile = 'w-full min-w-0 rounded-xl bg-night-800 p-2 text-xs text-paper-300 hover:bg-night-700 hover:text-paper-50';
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <label className="relative min-w-24 flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-paper-400" />
          <input type="search" className="input min-h-11 !pl-9" placeholder={copy.search} aria-label={copy.search}
            value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <input hidden ref={input} type="file" accept={acceptedTypes(kind)} onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void add(file);
        }} />
        <button type="button" disabled={busy} className="btn-ghost min-h-11" onClick={() => input.current?.click()}>
          <ImagePlus size={16} />{copy.add}
        </button>
      </div>
      <p className="text-xs text-paper-400">{copy.local}</p>
      {error && <p role="alert" className="text-sm text-stamp-400">{error}</p>}
      {removed && (
        <div role="status" className="flex items-center justify-between gap-2 text-sm text-paper-300">
          <span className="truncate">{removed.name}</span>
          <button type="button" disabled={busy} className="btn-ghost shrink-0" onClick={() => void change(removed, false)}>{copy.undo}</button>
        </div>
      )}
      {!busy && !custom.length && !pack.length && <p role="status" className="py-6 text-center text-sm text-paper-400">{t('chat.searchNone')}</p>}
      <div className={`grid max-h-[45dvh] gap-2 overflow-y-auto overscroll-contain p-1 ${kind === 'emoji' ? 'grid-cols-3 sm:grid-cols-5' : 'grid-cols-2 sm:grid-cols-3'}`}>
        {custom.map((item) => (
          <div className="relative min-w-0" key={item.id}>
            <button type="button" className={tile} title={item.name} onClick={() => onPick(mediaFile(kind, item.name, item.file))}>
              <Preview file={item.file} />
              <span className="mt-1 block truncate">{item.name}</span>
            </button>
            <button type="button" disabled={busy} className="ui-tool ui-danger absolute right-0 top-0 !bg-night-950"
              aria-label={copy.remove + ' ' + item.name} title={copy.remove} onClick={() => void change(item, true)}>
              <Trash2 size={15} />
            </button>
          </div>
        ))}
        {pack.map((name) => (
          <button type="button" className={tile} key={name} onClick={() => onPick(pickBundled(kind, name))}>
            <picture>
              {kind === 'gif' && <source media="(prefers-reduced-motion: reduce)" srcSet={bundled('sticker', name)} />}
              <img src={bundled(kind, name)} alt="" className="aspect-square w-full object-contain" />
            </picture>
            <span className="mt-1 block truncate">{copy[name]}</span>
          </button>
        ))}
      </div>
    </>
  );
}
