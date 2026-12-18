import { serverMsg } from '../lib/serverMsg';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

// Auth rides the httpOnly session cookie set by the server — no token in
// JS-readable storage. Same-origin fetches send it automatically.
export async function api<T>(
  path: string,
  opts: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? 'GET',
    credentials: 'same-origin',
    headers: {
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  if (!res.ok) {
    // oturum sunucuda ölümüş (401) — "zombi" yarım giriş ekranı yerine giriş
    // ekranına dön. /auth/* istisna: parola yanlış da 401'dir, çıkış yapma.
    if (res.status === 401 && !path.startsWith('/auth/')) {
      void import('../state/authStore').then((m) => m.useAuthStore.getState().expireSession());
    }
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    // sunucu hataları Türkçe metin döner — kullanıcının diline çevir
    // (tabloda olmayan mesaj ham halinde geçer)
    throw new ApiError(res.status, body.error ? serverMsg(body.error) : `HTTP ${res.status}`);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

// hata eşlemesi api() ile birebir — multipart/ham-yollar da aynı davranış
async function throwIfFailed(res: Response, path: string): Promise<void> {
  if (res.ok) return;
  if (res.status === 401 && !path.startsWith('/auth/')) {
    void import('../state/authStore').then((m) => m.useAuthStore.getState().expireSession());
  }
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  throw new ApiError(res.status, body.error ? serverMsg(body.error) : body.message ? serverMsg(body.message) : `HTTP ${res.status}`);
}

// dosya ekli mesaj POST'u — mevcut mesaj alanları form alanı, şifreli bayt
// `file` parçası olarak gider (sunucu multipart'u JSON gövde gibi açar).
export async function apiMultipart<T>(
  path: string,
  fields: Record<string, string | number>,
  file: { name: string; bytes: Uint8Array },
): Promise<T> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  fd.append('file', new Blob([file.bytes.buffer as ArrayBuffer], { type: 'application/octet-stream' }), file.name);
  const res = await fetch(`/api${path}`, { method: 'POST', credentials: 'same-origin', body: fd });
  await throwIfFailed(res, path);
  return res.status === 204 ? (undefined as T) : res.json();
}

// ham Response — ek indirme gibi ikili yanıtlar için (gövde çağıran tarafta)
export async function apiRaw(path: string): Promise<Response> {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin' });
  await throwIfFailed(res, path);
  return res;
}
