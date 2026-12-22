export type MediaKind = 'gif' | 'sticker' | 'emoji';
export interface SavedMedia {
  id: string;
  owner: string;
  kind: MediaKind;
  name: string;
  file: File;
}

const extensions = { 'image/gif': 'gif', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
export const acceptedTypes = (kind: MediaKind) => kind === 'gif' ? 'image/gif' : Object.keys(extensions).join(',');

export function matchesMedia(query: string, text: string) {
  const fold = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ı', 'i');
  const haystack = fold(text);
  return fold(query).trim().split(/\s+/).every((part) => haystack.includes(part));
}

export function validMediaHeader(kind: MediaKind, mime: string, bytes: Uint8Array) {
  if (!acceptedTypes(kind).split(',').includes(mime)) return false;
  const header = String.fromCharCode(...bytes.slice(0, 12));
  switch (mime) {
    case 'image/png': return header.startsWith('\x89PNG\r\n\x1a\n');
    case 'image/gif': return /^GIF8[79]a/.test(header);
    case 'image/jpeg': return header.startsWith('\xff\xd8\xff');
    case 'image/webp': return header.startsWith('RIFF') && header.slice(8) === 'WEBP';
    default: return false;
  }
}

export function mediaFile(kind: MediaKind, name: string, blob: Blob) {
  const ext = extensions[blob.type as keyof typeof extensions];
  if (!ext) throw new Error('Unsupported image');
  const slug = name.replace(/[^\p{L}\p{N}_.-]+/gu, '-').slice(0, 56);
  return new File([blob], `postacim-${kind}-${slug}.${ext}`, { type: blob.type });
}

// A separate account key also protects deletes when another account has the same file.
function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('postacim.media', 1);
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore('images', { keyPath: ['owner', 'kind', 'id'] });
      store.createIndex('byCategory', ['owner', 'kind']);
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('images', mode);
        const request = run(tx.objectStore('images'));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}

export function loadMedia(owner: string, kind: MediaKind): Promise<SavedMedia[]> {
  return transaction('readonly', (store) => store.index('byCategory').getAll([owner, kind]));
}

export function storeMedia(entry: SavedMedia) {
  return transaction('readwrite', (store) => store.put(entry));
}

export function removeMedia({ owner, kind, id }: SavedMedia) {
  return transaction('readwrite', (store) => store.delete([owner, kind, id]));
}
